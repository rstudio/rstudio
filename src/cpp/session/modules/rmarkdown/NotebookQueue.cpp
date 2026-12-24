/*
 * NotebookQueue.cpp
 *
 * Copyright (C) 2022 by Posit Software, PBC
 *
 * Unless you have received this program directly from Posit Software pursuant
 * to the terms of a commercial license agreement with Posit Software, then
 * this program is licensed to you under the terms of version 3 of the
 * GNU Affero General Public License. This program is distributed WITHOUT
 * ANY EXPRESS OR IMPLIED WARRANTY, INCLUDING THOSE OF NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE. Please refer to the
 * AGPL (http://www.gnu.org/licenses/agpl-3.0.txt) for more details.
 *
 */

#if defined(_WIN32)
// Necessary to avoid compile error on Win x64
#include <winsock2.h>
#endif


#include "SessionRmdNotebook.hpp"
#include "SessionRMarkdown.hpp"
#include "NotebookQueue.hpp"
#include "NotebookQueueUnit.hpp"
#include "NotebookChunkDefs.hpp"
#include "NotebookExec.hpp"
#include "NotebookDocQueue.hpp"
#include "NotebookCache.hpp"
#include "NotebookAlternateEngines.hpp"
#include "NotebookChunkOptions.hpp"
#include "NotebookWorkingDir.hpp"

#include "../../SessionConsoleInput.hpp"
#include "../SessionJulia.hpp"

#include <r/RInterface.hpp>
#include <r/ROptions.hpp>
#include <r/session/RSession.hpp>
#include <r/RExec.hpp>
#include <r/RJson.hpp>
#include <r/RSexp.hpp>
#include <r/session/RSession.hpp>

#include <core/Exec.hpp>
#include <core/StringUtils.hpp>
#include <core/Thread.hpp>

#include <session/SessionModuleContext.hpp>
#include <session/SessionClientEvent.hpp>
#include <session/SessionClientEventService.hpp>
#include <session/http/SessionRequest.hpp>

#define kThreadQuitCommand "thread_quit"

using namespace rstudio::core;
using namespace boost::placeholders;

namespace rstudio {
namespace session {
namespace modules {
namespace rmarkdown {
namespace notebook {
namespace {

enum ChunkExecState
{
   ChunkExecStarted   = 0,
   ChunkExecFinished  = 1,
   ChunkExecCancelled = 2
};

// Does the console's Julia run chunks with the julia engine? Not with the
// Julia console off (see modules::julia::isEnabled): those chunks then run
// through knitr's julia engine, like any other engine without a console
bool isJuliaConsoleEngine(const std::string& engine)
{
   return engine == "julia" && modules::julia::isEnabled();
}

// The console language that runs a chunk with this (lowercase) engine; one
// with no console of its own runs through R
std::string consoleLanguage(const std::string& engine)
{
   if (engine == "python")
      return "Python";
   else if (isJuliaConsoleEngine(engine))
      return "Julia";
   else
      return "R";
}

// Does the console run a chunk with this engine, rather than a knitr engine
// that RStudio calls?
bool isConsoleEngine(const std::string& engine)
{
   return engine == "r" || engine == "python" || isJuliaConsoleEngine(engine);
}

// A Julia string literal with the given contents
std::string juliaStringLiteral(const std::string& value)
{
   std::string literal = "\"";
   for (char c : value)
   {
      if (c == '\\' || c == '"' || c == '$')
         literal += '\\';
      literal += c;
   }
   return literal + "\"";
}

// The document whose queue a chunk's error cancelled, until chunks are next
// executed. Outlives the queue, for the sake of updateExecQueue.
std::string s_cancelledDocId;

// represents the global queue of work 
class NotebookQueue : boost::noncopyable
{
public:
   NotebookQueue() 
   {
      prevReticulateReplQuiet_ = false;
      prevJuliaReplQuiet_ = false;
      juliaReplQuietSet_ = false;
      // launch a thread to process console input
      pInput_ = 
         boost::make_shared<core::thread::ThreadsafeQueue<std::string> >();
      thread::safeLaunchThread(boost::bind(
               &NotebookQueue::consoleThreadMain, this), &console_);

      // register handler for chunk exec complete
      handlers_.push_back(events().onChunkExecCompleted.connect(
               boost::bind(&NotebookQueue::onChunkExecCompleted, this, _1, _2, _3)));
   }

   ~NotebookQueue()
   {
      // let thread clean up asynchronously
      pInput_->enque(kThreadQuitCommand);

      // unregister handlers
      for (RSTUDIO_BOOST_CONNECTION& connection : handlers_)
      {
         connection.disconnect();
      }

      // clear queue state and any active execution contexts
      clear();
   }

   bool complete()
   {
      return queue_.empty();
   }

   Error process(ExpressionMode mode)
   {
      // if list is empty, we're done
      if (queue_.empty())
         return Success();

      // defer if R is currently executing code (we'll initiate processing when
      // the console continues). R running an input handler from the idle loop
      // (a later callback) defers too, although the console is at its prompt
      // and will not prompt again when the handler returns: the chunk then
      // waits for the next console command. A retry on idle would run a chunk
      // the client has dropped on an interrupt meanwhile, since that drop
      // does not reach the server yet (#19257)
      //
      // R is never at top level inside the reticulate or Julia REPL, which
      // is nonetheless only ready for a chunk's code while it waits for input.
      // It counts as active from before its first prompt (as when the client
      // starts it right before running a Python chunk) and while it runs a
      // command; code sent then can still be on its way when that prompt
      // fires, and the prompt would be taken for the chunk finishing. As for
      // R above, an input handler's own console read (readline() in a later
      // callback) marks input executing until the handler returns, and the
      // prompt restored then does not notify modules: a chunk that arrives
      // meanwhile waits for the next console command.
      if (module_context::getActiveLanguage() != "R")
      {
         if (console_input::executing())
            return Success();
      }
      else if (!r::session::isAtTopLevel())
      {
         return Success();
      }

      // if we have a currently executing unit, execute it; otherwise, pop the
      // next unit off the stack
      if (execUnit_)
      {
         if (execContext_ && execContext_->hasErrors())
         {
            // when an error occurs, see what the chunk options say; if they
            // have error = TRUE we can keep going, but in all other
            // circumstances we should stop right away
            if (!execContext_->options().getOverlayOption("error", false))
            {
               // notify client
               enqueueExecStateChanged(
                   ChunkExecFinished,
                   execContext_ ? execContext_->options().chunkOptions() : json::Object());

               // clear execution state
               s_cancelledDocId = execUnit_->docId();
               clear();

               return Success();
            }
         }
         if (execUnit_->complete())
         {
            bool incomplete = false;

            if (mode == ExprModeContinuation &&
                execUnit_->execScope() == ExecScopeChunk)
            {
               // if we're still in continuation mode but we're at the end of
               // the chunk, generate an error
               incomplete = true;
               sendIncompleteError(execUnit_);
            }
            else if (mode == ExprModeNew && execContext_)
            {
               // otherwise let the context know that the last expression 
               // finished evaluation
               execContext_->onExprComplete();
            }

            // unit has finished executing; remove it from the queue
            popUnit(execUnit_);

            // notify client
            enqueueExecStateChanged(ChunkExecFinished, execContext_ ?
                  execContext_->options().chunkOptions() : json::Object());

            // clean up current exec unit 
            if (execContext_)
            {
               execContext_->disconnect();
               execContext_.reset();
            }
            execUnit_.reset();

            // if the unit was incomplete, we need to wait for the interrupt
            // to complete before we execute more code
            if (incomplete)
               return Success();
         }
         else
         {
            // if unit is executing code, execute more code
            if (!execUnit_->executingCode().empty())
               return executeCurrentUnit(mode);
            else
               return Success();
         }
      }

      return executeNextUnit(mode);
   }

   // returns false if the change came too late: the document's queue, or the
   // unit to update, has finished
   bool update(boost::shared_ptr<NotebookQueueUnit> pUnit, QueueOperation op, 
      const std::string& before)
   {
      // find the document queue corresponding to this unit
      for (const boost::shared_ptr<NotebookDocQueue>& queue : queue_)
      {
         if (queue->docId() == pUnit->docId())
            return queue->update(pUnit, op, before);
      }

      return false;
   }

   void add(boost::shared_ptr<NotebookDocQueue> pQueue)
   {
      queue_.push_back(pQueue);
   }

   void clear()
   {
      // clean up any active execution context (once: a cleared queue is
      // cleared again by its destructor)
      if (execContext_)
      {
         execContext_->disconnect();
         execContext_.reset();
      }
      if (execUnit_)
         execUnit_.reset();

      // remove all document queues
      queue_.clear();
   }

   json::Value getDocQueue(const std::string& docId)
   {
      for (boost::shared_ptr<NotebookDocQueue> pQueue : queue_)
      {
         if (pQueue->docId() == docId)
            return pQueue->toJson();
      }
      return json::Value();
   }

   void onConsolePrompt(const std::string& prompt)
   {
      Error error = process(prompt == "+ " ? ExprModeContinuation : 
                                             ExprModeNew);
      if (error)
         LOG_ERROR(error);
   }

private:

   void onChunkExecCompleted(const std::string& docId, 
         const std::string& chunkId, const std::string& nbCtxId)
   {
      if (!execUnit_)
         return;

      // if this is the currently executing chunk but it doesn't have an R
      // execution context, it must be executing with an alternate engine; 
      // this event signals that the alternate engine is finished, so move to
      // the next document in the queue
      if (execUnit_->docId() == docId && 
          execUnit_->chunkId() == chunkId &&
          execUnit_->execScope() != ExecScopeInline &&
          !execContext_)
      {
         // remove from the queue
         popUnit(execUnit_);

         // signal client
         enqueueExecStateChanged(ChunkExecFinished, json::Object());
         
         // execute the next chunk, if any
         execUnit_.reset();
         process(ExprModeNew);
      }

      if (execContext_)
      {
         // get the chunk label to see if this is the setup chunk 
         std::string label;
         json::readObject(execContext_->options().chunkOptions(), "label", label);
         if (label == "setup")
            saveSetupContext();
      }
   }

   // execute the next line or expression in the current execution unit
   Error executeCurrentUnit(ExpressionMode mode)
   {
      // ensure we have a unit to execute 
      if (!execUnit_)
         return Success();

      // if this isn't the continuation of an expression, perform any
      // post-expression operations
      if (mode == ExprModeNew && execContext_)
         execContext_->onExprComplete();
         
      ExecRange range;
      std::string engine = std::string();
      if (execContext_ != nullptr)
         engine = execContext_->engine();

      std::string code = execUnit_->popExecRange(&range, mode, engine);

      if (code.empty())
      {
         // no code to evaluate--skip this unit
         skipUnit();
      }
      else 
      {
         // if we're switching the console between languages, call the
         // appropriate R code to make that happen: a Python or Julia REPL is
         // left by way of R, and entered with its banner suppressed
         const char * const kReticulateQuietOption = "reticulate.repl.quiet";
         const char * const kJuliaQuietOption = "rstudio.julia.repl.quiet";
         std::string prefix;

         std::string activeLanguage = module_context::getActiveLanguage();
         std::string chunkLanguage = consoleLanguage(engine);
         if (activeLanguage != chunkLanguage)
         {
            if (activeLanguage == "Python")
            {
               prefix += "quit\n";
               r::options::setOption(kReticulateQuietOption, prevReticulateReplQuiet_);
            }
            else if (activeLanguage == "Julia")
            {
               prefix += "quit\n";

               // restore the option only if a chunk replaced it: leaving a
               // REPL the user entered by hand leaves their setting alone
               if (juliaReplQuietSet_)
               {
                  r::options::setOption(kJuliaQuietOption, prevJuliaReplQuiet_);
                  juliaReplQuietSet_ = false;
               }
            }

            if (chunkLanguage == "Python")
            {
               prefix += "reticulate::repl_python()\n";
               prevReticulateReplQuiet_ = r::options::getOption<bool>(kReticulateQuietOption, false, false);
               r::options::setOption(kReticulateQuietOption, true);
            }
            else if (chunkLanguage == "Julia")
            {
               // synchronize with isJuliaReplEnter() in SessionConsoleInput.cpp
               prefix += ".rs.julia.repl()\n";

               // the user's own setting, unless a chunk already replaced it
               if (!juliaReplQuietSet_)
               {
                  prevJuliaReplQuiet_ = r::options::getOption<bool>(kJuliaQuietOption, false, false);
                  juliaReplQuietSet_ = true;
               }
               r::options::setOption(kJuliaQuietOption, true);
            }
         }

         // send code to console 
         sendConsoleInput(execUnit_->chunkId(), json::Value(prefix + code));

         // let client know the range has been sent to R
         json::Object exec;
         exec["doc_id"]     = execUnit_->docId();
         exec["chunk_id"]   = execUnit_->chunkId();
         exec["exec_range"] = range.toJson();
         exec["expr_mode"]  = mode;
         exec["code"]       = code;
         module_context::enqueClientEvent(
               ClientEvent(client_events::kNotebookRangeExecuted, exec));
      }

      return Success();
   }

   void sendConsoleInput(const std::string& chunkId, const json::Value& jsonInput)
   {
      using namespace r::session;
      
      std::string input = jsonInput.isString()
            ? jsonInput.getString()
            : std::string();
      
      json::Array arr = RConsoleInput(input, chunkId).toJsonArray();

      // formulate request body
      json::Object rpc;
      rpc["method"] = json::Value("console_input");
      rpc["params"] = arr;
      rpc["clientId"] = json::Value(clientEventService().clientId());

      // serialize RPC body and send it to helper thread for submission
      pInput_->enque(rpc.write());
   }

   Error executeNextUnit(ExpressionMode mode)
   {
      Error error;

      // no work to do if we have no documents
      if (queue_.empty())
         return Success();

      // get the next execution unit from the current queue
      boost::shared_ptr<NotebookDocQueue> docQueue = *queue_.begin();
      if (docQueue->complete())
         return Success();

      // if this is the first unit in the queue, evaluate document-wide 
      // knit parameters if appropriate
      if (docQueue->maxUnits() == docQueue->remainingUnits())
      {
         error = evaluateRmdParams(docQueue->docId());
         if (error)
            LOG_ERROR(error);
      }

      boost::shared_ptr<NotebookQueueUnit> unit = docQueue->firstUnit();

      // extract the default chunk options, then augment with the unit's
      // chunk-specific options
      json::Object chunkOptions;
      Error optionsError = unit->parseOptions(&chunkOptions);

      // R can't take code containing a nul character, so the options of a
      // chunk with one can't be read, and the chunk would run with the
      // document's default engine whatever its own is. run an error in R
      // instead, whatever the default engine
      if (optionsError && r::sexp::containsNul(unit->code()))
      {
         unit->replaceCode("base::stop('This chunk contains a nul character, which R does not support.', call. = FALSE)\n");
         chunkOptions["engine"] = "r";
         optionsError = Success();
      }

      ChunkOptions options(docQueue->defaultChunkOptions(), chunkOptions);

      // establish execution context for the unit

      // in batch mode, make sure unit should be evaluated -- note that
      // eval=FALSE units generally do not get sent up in the first place, so
      // if we're here it's because the unit has eval=<expr>
      if (unit->execMode() == ExecModeBatch &&
         !options.getOverlayOption("eval", true))
      {
         return skipUnit();
      }

      // compute context
      std::string ctx = docQueue->commitMode() == ModeCommitted ?
         kSavedCtx : notebookCtxId();

      // if this is the setup chunk, prepare for its execution by switching
      // knitr chunk defaults
      std::string label;
      json::readObject(chunkOptions, "label", label);
      if (label == "setup")
         prepareSetupContext();

      // compute engine
      std::string engine = options.getOverlayOption("engine", std::string("r"));

      // normalize engine case - if the chunk doesn't have an engine specified
      // it will receive the knitr default of "R"
      if (engine == "R")
         engine = "r";

      // look up the working directory of the document as long as we
      // aren't in an R, Python or Julia setup chunk, which always computes
      // paths relative to the document so that relative paths in the setup
      // chunk, such as those used in root.dir, have a reliable origin
      core::FilePath workingDir;
      if (label != "setup" || !isConsoleEngine(engine))
         workingDir = docQueue->workingDir();

      // is there external code for this chunk? if so, replace the chunk's
      // code with the code from the external file; see:
      // http://yihui.name/knitr/demo/externalization/
      bool codeReplaced = false;
      if (unit->execScope() == ExecScopeChunk)
      {
         std::string external = docQueue->externalChunk(label);
         if (!external.empty())
         {
            unit->replaceCode(external);
            codeReplaced = true;
         }
      }

      // read code from the 'file' chunk option, again only when running the
      // whole chunk; relative paths resolve against the directory the chunk
      // runs in, as knitr's do (an unsaved document has none, so use the
      // current directory)
      Error codeFileError;
      if (unit->execScope() == ExecScopeChunk)
      {
         FilePath baseDir = chunkWorkingDir(unit->docId(), workingDir);
         if (baseDir.isEmpty())
            baseDir = FilePath::safeCurrentPath(module_context::userHomePath());
         bool replaced = false;
         codeFileError = unit->replaceCodeFromFileOption(chunkOptions, baseDir, &replaced);
         codeReplaced = codeReplaced || replaced;
      }

      // if the file can't be read, fail with an error as knitr does rather
      // than run the chunk's own code; output written before the chunk's input
      // reaches R never shows in the chunk, so for R, Python and Julia the error is
      // raised as the chunk's input (the message is converted from the system
      // encoding, as the legacy Windows session isn't UTF-8)
      std::string codeFileMessage;
      if (codeFileError)
      {
         std::string path = codeFileError.getProperty("path");
         codeFileMessage = path.empty()
            ? codeFileError.getMessage()
            : "cannot open file '" + path + "': " + string_utils::systemToUtf8(codeFileError.getMessage());
         std::string escaped = string_utils::singleQuotedStrEscape(codeFileMessage);

         if (engine == "r")
         {
            unit->replaceCode("stop('" + escaped + "', call. = FALSE)\n");
         }
         else if (engine == "python")
         {
            std::string exception = path.empty() ? "ValueError"
                                  : isFileNotFoundError(codeFileError) ? "FileNotFoundError"
                                  : "OSError";
            unit->replaceCode("raise " + exception + "('" + escaped + "')\n");
         }
         else if (isJuliaConsoleEngine(engine))
         {
            unit->replaceCode("error(" + juliaStringLiteral(codeFileMessage) + ")\n");
         }
      }

      // skip unit if it has no code to execute (an unreadable file is still
      // reported below, even if the chunk itself is empty)
      if (!unit->hasPendingRanges() && !codeFileError)
      {
         return skipUnit();
      }

      if (isConsoleEngine(engine))
      {
         // establish execution context unless we're an inline chunk
         if (unit->execScope() != ExecScopeInline)
         {
            execContext_ = boost::make_shared<ChunkExecContext>(
               unit->docId(), unit->chunkId(), unit->code(), label, ctx, engine,
               unit->execScope(), workingDir, options,
               docQueue->pixelWidth(), docQueue->charWidth());
            execContext_->connect();

            // if there was an error parsing the options for the chunk, display
            // that as an error inside the chunk itself
            if (optionsError)
            {
                execContext_->onConsoleOutput(module_context::ConsoleOutputError,
                                              optionsError.getSummary());
            }
         }
         execUnit_ = unit;
         enqueueExecStateChanged(ChunkExecStarted, options.chunkOptions());
      }
      else if (codeFileError)
      {
         // show the error as the chunk's output; other engines produce output
         // through a separate path, so the error can't be raised as input
         execUnit_ = unit;
         enqueueExecStateChanged(ChunkExecStarted, options.chunkOptions());

         Error reportError = reportAlternateEngineChunkError(
            unit->docId(), unit->chunkId(), label, ctx, unit->code(), codeFileMessage);
         if (reportError)
            LOG_ERROR(reportError);
      }
      else
      {
         // execute with alternate engine; code from read_chunk() or 'file'
         // has no fences or option lines to strip, and may contain lines
         // that look like them (e.g. a heredoc writing markdown), so it is
         // passed through whole
         std::string innerCode;
         if (codeReplaced)
            innerCode = unit->code();
         else
            error = unit->innerCode(&innerCode);
         if (error)
         {
            LOG_ERROR(error);
         }
         else
         {
            execUnit_ = unit;

            enqueueExecStateChanged(ChunkExecStarted, options.chunkOptions());

            // actually execute the chunk with the alternate engine; store the error separately
            // and log if necessary
            Error execError = executeAlternateEngineChunk(
               unit->docId(), unit->chunkId(), label, ctx, workingDir,
               engine, innerCode, options, execUnit_->execScope(),
               docQueue->pixelWidth(), docQueue->charWidth());
            if (execError)
            {
               LOG_ERROR(execError);
            }
         }
      }

      // if there was an error, skip the chunk
      if (error)
         return skipUnit();

      if (isConsoleEngine(engine))
      {
         error = executeCurrentUnit(ExprModeNew);
         if (error)
            LOG_ERROR(error);
      }

      return Success();
   }

   // main function for thread which receives console input
   void consoleThreadMain()
   {
      // create our own reference to the threadsafe queue (this prevents it 
      // from getting cleaned up when the parent detaches)
      boost::shared_ptr<core::thread::ThreadsafeQueue<std::string> > pInput = 
         pInput_;

      std::string input;
      while (pInput->deque(&input, boost::posix_time::not_a_date_time))
      {
         // if we were asked to quit, stop processing now
         if (input == kThreadQuitCommand)
            return;

         // loop back console input request to session -- this allows us to treat 
         // notebook console input exactly as user console input
         core::http::Response response;
         Error error = session::module_context::sendSessionRequest(
               "/rpc/console_input", input, &response);

         if (error)
            LOG_ERROR(error);
         else
         {
            // log warning if the response was not successful
            if (response.statusCode() != core::http::status::Ok)
            {
               std::stringstream oss;
               oss << "Received unexpected response when submitting console input: "
                   << response;
               LOG_WARNING_MESSAGE(oss.str());
            }
         }
      }
   }

   void enqueueExecStateChanged(ChunkExecState state, 
         const json::Object& options)
   {
      json::Object event;
      event["doc_id"]     = execUnit_->docId();
      event["chunk_id"]   = execUnit_->chunkId();
      event["exec_state"] = state;
      event["options"]    = options;
      module_context::enqueClientEvent(ClientEvent(
               client_events::kChunkExecStateChanged, event));
   }

   Error skipUnit()
   {
      if (queue_.empty())
         return Success();

      boost::shared_ptr<NotebookDocQueue> docQueue = *queue_.begin();
      if (docQueue->complete())
         return Success();

      boost::shared_ptr<NotebookQueueUnit> unit = docQueue->firstUnit();
      popUnit(unit);

      execUnit_ = unit;
      enqueueExecStateChanged(ChunkExecCancelled, json::Object());

      execUnit_.reset();

      return executeNextUnit(ExprModeNew);
   }

   void popUnit(boost::shared_ptr<NotebookQueueUnit> pUnit)
   {
      if (queue_.empty())
         return;

      // remove this unit from the queue
      boost::shared_ptr<NotebookDocQueue> docQueue = *queue_.begin();
      docQueue->update(pUnit, QueueDelete, "");

      // advance if queue is complete
      if (docQueue->complete())
         queue_.pop_front();
   }

   void sendIncompleteError(boost::shared_ptr<NotebookQueueUnit> unit)
   {
      // raise an error
      r::exec::error("Incomplete expression: " + unit->executingCode());

      // send an interrupt to the console to abort the unterminated 
      // expression
      sendConsoleInput(execUnit_->chunkId(), json::Value());
   }

   // invoked prior to executing the setup chunk; we use this to set notebook-
   // specific defaults for knitr chunk options (since they are persisted after
   // the setup chunk completes)
   void prepareSetupContext()
   {
      Error error = r::exec::RFunction(".rs.setDefaultChunkOptions").call();
      if (error)
         LOG_ERROR(error);
   }

   // invoked when the current execContext_ represents a completed setup chunk
   // execution; persists knitr options specified in the chunk into storage
   void saveSetupContext()
   {
      std::string docPath;
      source_database::getPath(execContext_->docId(), &docPath);

      r::sexp::Protect protect;
      SEXP resultSEXP = R_NilValue;

      // record the contents of external code chunks
      Error error = r::exec::evaluateString(
            "knitr:::knit_code$get()", &resultSEXP, &protect);
      if (error)
         LOG_ERROR(error);
      else if (r::sexp::isList(resultSEXP))
      {
         json::Value externals;
         r::json::jsonValueFromList(resultSEXP, &externals);
         if (externals.isObject())
         {
            error = setChunkValue(docPath, execContext_->docId(), 
                  kChunkExternals, externals.getObject());
            if (error)
               LOG_ERROR(error);

            if (!queue_.empty())
               queue_.front()->setExternalChunks(externals.getObject());
         }
      }

      // record the root directory
      error = r::exec::evaluateString(
            "knitr::opts_knit$get(\"root.dir\")", &resultSEXP, &protect);
      if (error)
         LOG_ERROR(error);
      if (TYPEOF(resultSEXP) != NILSXP)
      {
         std::string workingDir = r::sexp::safeAsString(resultSEXP, "");

         // write working dir to the cache (just use unresolved string; the
         // string will be resolved to a path in setWorkingDir)
         Error error = setChunkValue(docPath, execContext_->docId(), 
               kChunkWorkingDir, workingDir);
         if (error)
            LOG_ERROR(error);

         // update running queue if present
         if (!queue_.empty() && !workingDir.empty())
            queue_.front()->setWorkingDir(workingDir, SetupChunkDir);
      }
      else if (!error)
      {
         // we succeeded in checking root.dir but it was set to NULL; clear
         // the root directory stored in the cache
         error = setChunkValue(docPath, execContext_->docId(), 
               kChunkWorkingDir, json::Value());
         if (error)
            LOG_ERROR(error);

         // if the running queue got its working directory from the setup chunk, clear it
         if (!queue_.empty() && queue_.front()->getWorkingDirSource() == SetupChunkDir)
            queue_.front()->setWorkingDir("", SetupChunkDir);
      }

      error = r::exec::RFunction(".rs.defaultChunkOptions")
                                      .call(&resultSEXP, &protect);
      if (error)
         LOG_ERROR(error);
      else
      {
         json::Value defaults;
         r::json::jsonValueFromList(resultSEXP, &defaults);
         if (defaults.isObject())
         {
            // write default chunk options to cache
            Error error = setChunkValue(docPath, execContext_->docId(), 
                  kChunkDefaultOptions, defaults.getObject());
            if (error)
               LOG_ERROR(error);

            // update running queue if present
            if (!queue_.empty())
               queue_.front()->setDefaultChunkOptions(defaults.getObject());
         }
      }
   }

   // previous value for reticulate.repl.quiet
   bool prevReticulateReplQuiet_;

   // previous value for rstudio.julia.repl.quiet, and whether a chunk
   // replaced it (and it is still to be restored)
   bool prevJuliaReplQuiet_;
   bool juliaReplQuietSet_;

   // the documents with active queues
   std::list<boost::shared_ptr<NotebookDocQueue> > queue_;

   // the execution context for the currently executing chunk
   boost::shared_ptr<NotebookQueueUnit> execUnit_;
   boost::shared_ptr<ChunkExecContext> execContext_;

   // registered signal handlers
   std::vector<RSTUDIO_BOOST_CONNECTION> handlers_;

   // the thread which submits console input, and the queue which feeds it
   boost::thread console_;
   boost::shared_ptr<core::thread::ThreadsafeQueue<std::string> > pInput_;
};

// NOTE: we previously used a shared pointer here but this caused
// issues with deletion of the static object during program shutdown;
// since we already manage the lifetime of the queue appropriately
// we use a raw pointer and let it leak if the user attempts to quit R
// while the notebook queue is running
static NotebookQueue* s_queue = nullptr;

Error updateExecQueue(const json::JsonRpcRequest& request,
                      json::JsonRpcResponse* pResponse)
{
   json::Object unitJson;
   int op = 0;
   std::string before;
   Error error = json::readParams(request.params, &unitJson, &op, &before);
   if (error)
      return error;

   boost::shared_ptr<NotebookQueueUnit> pUnit = 
      boost::make_shared<NotebookQueueUnit>();
   error = NotebookQueueUnit::fromJson(unitJson, &pUnit);
   if (error)
      return error;

   // The client hears that a chunk has finished only some time after the prompt
   // (see enqueueConsolePrompt), so what the user runs in between is sent here,
   // for a queue that is gone. Say so, or the client waits for it forever.
   //
   // Not after an error, though: that cancels what was queued, and the client
   // would run it if this answer got there before the news of the error.
   bool accepted = s_queue && s_queue->update(pUnit, static_cast<QueueOperation>(op), before);
   bool cancelled = pUnit->docId() == s_cancelledDocId;
   pResponse->setResult(accepted || cancelled);

   return Success();
}

Error executeNotebookChunks(const json::JsonRpcRequest& request,
                            json::JsonRpcResponse* pResponse)
{
   json::Object docObj;
   Error error = json::readParams(request.params, &docObj);

   // deserialize queue from json
   boost::shared_ptr<NotebookDocQueue> pQueue;
   error = NotebookDocQueue::fromJson(docObj, &pQueue);
   if (error)
      return error;

   // create queue if it doesn't exist
   if (!s_queue)
      s_queue = new NotebookQueue;

   // add the queue and process after the RPC returns 
   s_cancelledDocId.clear();
   s_queue->add(pQueue);
   pResponse->setAfterResponse(
         boost::bind(&NotebookQueue::process, s_queue, ExprModeNew));

   return Success();
}

void onConsolePrompt(const std::string& prompt)
{
   // Ignore debug prompts
   if (r::session::isBrowseActive())
      return;

   if (s_queue)
   {
      s_queue->onConsolePrompt(prompt);
   }

   // clean up queue if it's finished executing
   if (s_queue && s_queue->complete())
   {
      delete s_queue;
      s_queue = nullptr;
   }
}

void onUserInterrupt()
{
   if (s_queue)
   {
      s_queue->clear();
      delete s_queue;
      s_queue = nullptr;
   }
}

} // anonymous namespace

json::Value getDocQueue(const std::string& docId)
{
   if (!s_queue)
      return json::Value();

   return s_queue->getDocQueue(docId);
}

Error initQueue()
{
   using boost::bind;
   using namespace module_context;

   module_context::events().onConsolePrompt.connect(onConsolePrompt);
   module_context::events().onUserInterrupt.connect(onUserInterrupt);

   ExecBlock initBlock;
   initBlock.addFunctions()
      (bind(registerRpcMethod, "update_notebook_exec_queue", updateExecQueue))
      (bind(registerRpcMethod, "execute_notebook_chunks", executeNotebookChunks));

   return initBlock.execute();
}

} // namespace notebook
} // namespace rmarkdown
} // namespace modules
} // namespace session
} // namespace rstudio
