/*
 * RExec.cpp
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

#define R_INTERNAL_FUNCTIONS
#include <r/RExec.hpp>

#include <boost/scoped_ptr.hpp>

#include <shared_core/FilePath.hpp>

#include <core/Log.hpp>
#include <core/StringUtils.hpp>
#include <core/Thread.hpp>
#include <core/system/Environment.hpp>

#include <r/session/RSession.hpp>
#include <r/RErrorCategory.hpp>
#include <r/RSourceManager.hpp>
#include <r/RInterface.hpp>
#include <r/ROptions.hpp>

#include <R_ext/Parse.h>

#include <R_ext/libextern.h>

extern "C" {
LibExtern Rboolean R_interrupts_suspended;
LibExtern int R_interrupts_pending;
#ifdef _WIN32
LibExtern int UserBreak;
#endif
}

// avoid TRUE, FALSE defines masking Rboolean TRUE, FALSE enum
#undef FALSE
#undef TRUE

using namespace rstudio::core;

namespace rstudio {
namespace r {
   
namespace exec {

namespace {

// was the R session interrupted?
std::atomic<bool> s_wasInterrupted(false);

// how many times the user requested an interrupt; a change over a stretch of
// code says that one was requested inside it
std::atomic<unsigned> s_interruptRequests(0);

// are we currently executing R code? note that only one thread can ever
// be executing code at a time, but we allow for an integer count so that
// execution scope helpers can be nested
std::atomic<int> s_executionCount(0);

class CodeExecutingScope : boost::noncopyable
{
public:
   
   CodeExecutingScope()
   {
      ++s_executionCount;
   }
   
   ~CodeExecutingScope()
   {
      --s_executionCount;
   }
};

// create a scope for disabling any installed error handlers (e.g. recover)
// we need to do this so that recover isn't invoked while we are running
// R code within an r::exec scope -- when the user presses 0 to exit
// from recover and jump_to_top it gets eaten by the R_ToplevelExecute
// context so the console becomes unresponsive
class DisableErrorHandlerScope : boost::noncopyable
{
public:
   DisableErrorHandlerScope()
      : didDisable_(false)
   {
      // allow users to enable / disable suppression of error handlers
      // (primarily for debugging when behind-the-scenes R code emits an error
      // that we'd like to learn a bit more about)
      bool suppressed = r::options::getOption("rstudio.errors.suppressed", true, false);
      if (!suppressed)
         return;
      
      SEXP handlerSEXP = r::options::setErrorOption(R_NilValue);
      if (handlerSEXP != R_NilValue)
      {
         preservedSEXP_.set(handlerSEXP);
         didDisable_ = true;
      }
   }
   virtual ~DisableErrorHandlerScope()
   {
      try
      {
         if (didDisable_)
            r::options::setErrorOption(preservedSEXP_.get());
      }
      catch(...)
      {
      }
   }

private:
   bool didDisable_;
   r::sexp::PreservedSEXP preservedSEXP_;
};

// R_ToplevelExec() and R_tryEval() report alike an R error and code that was
// abandoned to top level some other way (an interrupt, a restart). An error
// writes R's error message as it unwinds and the others write none, so the
// message R holds after abandoned code is from some earlier error.
//
// The two aren't told apart, as the ways to do it have side effects:
//
// - Clearing the message while the code runs (#19936) would leave one only
//   after an error. But R code run for the user (an addin, say) may look up
//   their last error with geterrmessage(), and read "" (#19937).
// - globalCallingHandlers() raises an error in code run under a calling
//   error handler.
//
// So the message R holds is what's reported, as the error it most likely is,
// with a note when it's the same as before the code ran: it may then be an
// earlier error's (#19935).
Error incompleteExecutionError(const std::string& previousMessage,
                               const ErrorLocation& location)
{
   std::string message = getErrorMessage();
   if (message.empty())
   {
      return rCodeExecutionError(
               "R code execution was abandoned (by an interrupt, or a restart to top level)",
               location);
   }

   Error error = rCodeExecutionError(message, location);
   if (message == previousMessage)
   {
      error.addProperty(
               "note",
               "R's error message is the same as before the code ran, so may be "
               "from an earlier error: the code failed the same way, or was "
               "abandoned (by an interrupt, or a restart to top level)");
   }

   return error;
}

struct ParseStringData
{
   SEXP codeSEXP;
   SEXP resultSEXP;
   ParseStatus parseStatus;
};

void parseStringImpl(void* data)
{
   ParseStringData* parseData = (ParseStringData*) data;
   parseData->resultSEXP =
      R_ParseVector(parseData->codeSEXP, -1, &parseData->parseStatus, R_NilValue);
}

} // end anonymous namespace

Error parseString(const std::string& code, SEXP* pSEXP, sexp::Protect* pProtect)
{
   // R would raise an error making a string with an embedded nul, before the
   // parse below runs protected; R code can't contain one in any case
   if (sexp::containsNul(code))
   {
      Error error(errc::ExpressionParsingError, ERROR_LOCATION);
      error.addProperty("code", code);
      error.addProperty("reason", "code contains an embedded nul");
      return error;
   }

   // string to parse
   SEXP codeSEXP = sexp::create(code, pProtect);

   // NOTE: R_ParseVector can emit an R parse error, so we need
   // to defend against such longjmps here
   ParseStringData parseData;
   parseData.codeSEXP = codeSEXP;
   parseData.resultSEXP = R_NilValue;
   parseData.parseStatus = PARSE_NULL;

   // perform the parse
   Rboolean success = R_ToplevelExec(parseStringImpl, (void*) &parseData);
   if (!success)
   {
      Error error(errc::ExpressionParsingError, ERROR_LOCATION);
      error.addProperty("code", code);
      error.addProperty("reason", getErrorMessage());
      return error;
   }

   // check for other parse failures
   if (parseData.parseStatus != PARSE_OK)
   {
      Error error(errc::ExpressionParsingError, ERROR_LOCATION);
      error.addProperty("code", code);
      return error;
   }

   // set parse result
   *pSEXP = parseData.resultSEXP;
   pProtect->add(*pSEXP);

   return Success();
}

namespace {

// evaluate expressions without altering the error handler (use with caution--
// a user-supplied error handler may be invoked if the expression raises
// an error!)
enum EvalType {
   EvalTry,    // use R_tryEval
   EvalDirect  // use Rf_eval directly
};

Error evaluateExpressionsUnsafe(SEXP expr,
                                SEXP envir,
                                SEXP* pSEXP,
                                sexp::Protect* pProtect,
                                EvalType evalType)
{
   // callers may read the result before checking the error, so it's only
   // written again by an evaluation that succeeds
   *pSEXP = R_NilValue;

   if (!ASSERT_MAIN_THREAD())
   {
      return rCodeExecutionError(
               "Attempted to evaluate R code on non-main thread",
               ERROR_LOCATION);
   }
   
   // detect if an error occurred (only relevant for EvalTry)
   int errorOccurred = 0;

   // R's error message from before, for the error if the code doesn't
   // complete (an R error raised under EvalDirect unwinds past this function)
   std::string previousMessage;
   if (evalType == EvalTry)
      previousMessage = getErrorMessage();
   
   // if we have an entire expression list, evaluate its contents one-by-one 
   // and return only the last one
   if (TYPEOF(expr) == EXPRSXP) 
   {
      DisableDebugScope disableStepInto(envir);

      for (int i = 0, n = LENGTH(expr); i < n; i++)
      {
         if (evalType == EvalTry)
         {
            SEXP result = R_tryEval(VECTOR_ELT(expr, i), envir, &errorOccurred);
            if (errorOccurred == 0)
               *pSEXP = result;
         }
         else
         {
            *pSEXP = Rf_eval(VECTOR_ELT(expr, i), envir);
         }
      }
   }
   
   // otherwise, evaluate a single expression / call
   else
   {
      DisableDebugScope disableStepInto(envir);
      
      if (evalType == EvalTry)
      {
         SEXP result = R_tryEval(expr, envir, &errorOccurred);
         if (errorOccurred == 0)
            *pSEXP = result;
      }
      else
      {
         *pSEXP = Rf_eval(expr, envir);
      }
   }
   
   if (errorOccurred)
   {
      // an expression before the one that failed may have left its value
      *pSEXP = R_NilValue;
      return incompleteExecutionError(previousMessage, ERROR_LOCATION);
   }

   // protect the result
   pProtect->add(*pSEXP);

   return Success();
}
   
Error evaluateExpressions(SEXP expr,
                          SEXP env,
                          SEXP* pSEXP,
                          sexp::Protect* pProtect)
{
   // disable custom error handlers while we execute code
   DisableErrorHandlerScope disableErrorHandler;
   
   // note that we're executing R code in this scope
   CodeExecutingScope executingScope;

   return evaluateExpressionsUnsafe(expr, env, pSEXP, pProtect, EvalTry);
}

void topLevelExec(void *data)
{
   boost::function<void()>* pFunction = (boost::function<void()>*)data;
   pFunction->operator()();
}
   
} // anonymous namespace


bool isExecuting()
{
   return s_executionCount > 0;
}

Error executeSafely(boost::function<void()> function,
                    ExecuteSafelyOptions options)
{
   if (!ASSERT_MAIN_THREAD())
   {
      return rCodeExecutionError(
               "Attempted to execute R code on non-main thread",
               ERROR_LOCATION);
   }
   
   // disable custom error handlers while we execute code (unless the
   // caller needs them left in place)
   boost::scoped_ptr<DisableErrorHandlerScope> disableErrorHandler;
   if ((options & ExecuteSafelyKeepErrorHandler) == 0)
      disableErrorHandler.reset(new DisableErrorHandlerScope());

   DisableDebugScope disableStepInto(R_GlobalEnv);
   
   // note that we're executing code in this scope
   CodeExecutingScope executingScope;

   std::string previousMessage = getErrorMessage();
   Rboolean success = R_ToplevelExec(topLevelExec, (void*) &function);
   if (!success)
   {
      return incompleteExecutionError(previousMessage, ERROR_LOCATION);
   }
   else
   {
      return Success();
   }
}
   
Error executeCallUnsafe(SEXP callSEXP,
                        SEXP envirSEXP,
                        SEXP *pResultSEXP,
                        sexp::Protect *pProtect)
{
   return evaluateExpressionsUnsafe(callSEXP,
                                    envirSEXP,
                                    pResultSEXP,
                                    pProtect,
                                    EvalDirect);
}

Error executeString(const std::string& str)
{
   sexp::Protect rProtect;
   SEXP ignoredSEXP;
   return evaluateString(str, &ignoredSEXP, &rProtect);
}

Error evaluateString(const std::string& str, 
                     SEXP* pSEXP, 
                     sexp::Protect* pProtect,
                     EvalFlags flags)
{
   return evaluateString(str, R_GlobalEnv, pSEXP, pProtect, flags);
}

Error evaluateString(const std::string& str,
                     SEXP envirSEXP,
                     SEXP* pSEXP,
                     sexp::Protect* pProtect,
                     EvalFlags flags)
{
   if (!ASSERT_MAIN_THREAD())
   {
      return rCodeExecutionError(
               "Attempted to evaluate R code on non-main thread (" + str + ")",
               ERROR_LOCATION);
   }
   
   // refresh source if necessary (no-op in production)
   r::sourceManager().reloadIfNecessary();

   // surround the string with try in silent mode so we can capture error text
   // wrap in curly braces to properly handle multi-line code
   std::string rCode = "base::try({" + str + "}, silent = TRUE)";
   
   // suppress warnings if requested
   if (flags & EvalFlagsSuppressWarnings)
      rCode = "base::suppressWarnings(" + rCode + ")";
   
   if (flags & EvalFlagsSuppressMessages)
      rCode = "base::suppressMessages(" + rCode + ")";

   // parse expression
   SEXP parsedSEXP = R_NilValue;
   Error parseError = parseString(rCode, &parsedSEXP, pProtect);
   if (parseError)
      return parseError;

   // evaluate the expression
   Error evalError = evaluateExpressions(parsedSEXP, envirSEXP, pSEXP, pProtect);
   if (evalError)
   {
      evalError.addProperty("code", str);
      return evalError;
   }
   
   // check for try-error
   if (Rf_inherits(*pSEXP, "try-error"))
   {
      // get error message (merely log on failure so we can continue
      // and return the real error)
      std::string errorMsg;
      Error extractError = sexp::extract(*pSEXP, &errorMsg);
      if (extractError)
         LOG_ERROR(extractError);
   
      // add it to the error
      return rCodeExecutionError(errorMsg, ERROR_LOCATION);
   }
   
   return Success();
}
   
bool atTopLevelContext()
{
   return session::isAtTopLevel();
}

bool RFunction::requireMainThread(const char* method, const core::ErrorLocation& location)
{
   if (core::thread::isMainThread())
      return true;

   // poison this object so that a later call(), even one made from the
   // main thread, fails cleanly instead of executing with missing state
   functionSEXP_ = nullptr;

   // the exchange also latches logging, so only the first offense per object
   // logs -- even when two threads race to poison the same object; repeated
   // uses of a poisoned object would just repeat the same diagnostic (and,
   // in developer builds, the same backtrace)
   if (!offMainThreadUse_.exchange(true))
   {
      // build the diagnostic only on this (cold) failure path
      std::string reason = "R function '" +
            (functionName_.empty() ? std::string("<unknown>") : functionName_) + "'";
      core::thread::assertMainThread(reason, method, location);
   }

   return false;
}

RFunction::RFunction(SEXP functionSEXP)
{
   // the R runtime is not thread-safe; leave the function unset so that
   // call() fails cleanly instead of racing code running on the main thread
   if (!REQUIRE_MAIN_THREAD())
      return;

   functionSEXP_ = functionSEXP;
   preserver_.add(functionSEXP_);
}
   
RFunction::~RFunction()
{
}

RFunction& RFunction::addQuotedParam(SEXP paramSEXP)
{
   return addQuotedParam(std::string(), paramSEXP);
}

RFunction& RFunction::addQuotedParam(const std::string& name, SEXP paramSEXP)
{
   // no-op off the main thread; the R runtime is not thread-safe
   if (!REQUIRE_MAIN_THREAD())
      return *this;

   if (!acceptParam(name, false))
      return *this;

   static SEXP s_quote = Rf_install("quote");
   SEXP quotedSEXP = Rf_lang2(s_quote, paramSEXP);
   preserver_.add(quotedSEXP);
   params_.push_back(Param(name, quotedSEXP));
   return *this;
}

bool RFunction::acceptParam(const std::string& name, bool valueContainsNul)
{
   if (!paramProblem_.empty())
      return false;

   // call() passes a name to Rf_install() as a C string, which cuts it off at
   // a nul and raises an R error if it's longer than R's limit on symbol names
   if (valueContainsNul || name.find('\0') != std::string::npos)
      paramProblem_ = "a string with an embedded nul";
   else if (name.size() > sexp::kMaxSymbolNameBytes)
      paramProblem_ = "a parameter name longer than " + std::to_string(sexp::kMaxSymbolNameBytes) + " bytes";
   else
      return true;

   return false;
}

void RFunction::commonInit(const std::string& functionName)
{
   // record functionName (used later for diagnostics)
   functionName_ = functionName;
   functionSEXP_ = nullptr;

   // the R runtime is not thread-safe; leave the function unresolved (and
   // this object poisoned) so that call() fails cleanly instead of racing
   // code running on the main thread. this must precede everything below,
   // including the empty-name early return, so that off-thread construction
   // is always poisoned
   if (!REQUIRE_MAIN_THREAD())
      return;

   // refresh source if necessary (no-op in production)
   r::sourceManager().reloadIfNecessary();

   // handle empty function names up front
   if (functionName.empty())
      return;

   // otherwise, build call to function
   // check for namespace qualifier and handle that if set
   auto pos = functionName.find(":::");
   if (pos == std::string::npos)
   {
      functionSEXP_ = Rf_install(functionName.c_str());
   }
   else
   {
      functionSEXP_ = Rf_lang3(
               Rf_install(":::"),
               Rf_install(functionName.substr(0, pos).c_str()),
               Rf_install(functionName.substr(pos + 3).c_str()));
      preserver_.add(functionSEXP_);
   }
}
   
Error RFunction::callUnsafe()
{
   return call(R_GlobalEnv, false);
}

Error RFunction::call(SEXP evalNS, bool safely)
{
   sexp::Protect rProtect;
   SEXP ignoredResultSEXP;
   return call(evalNS, safely, &ignoredResultSEXP, &rProtect);
}

Error RFunction::call(SEXP* pResultSEXP, sexp::Protect* pProtect)
{
   return call(R_GlobalEnv, pResultSEXP, pProtect);
}
   
Error RFunction::call(SEXP evalNS, SEXP* pResultSEXP, sexp::Protect* pProtect)
{
   return call(evalNS, true, pResultSEXP, pProtect);
}

Error RFunction::call(SEXP evalNS,
                      bool safely,
                      SEXP* pResultSEXP,
                      sexp::Protect* pProtect)
{
   // callers may pass the result on before checking the error, so it's only
   // written again by a call that succeeds
   *pResultSEXP = R_NilValue;

   // make sure we're on the main thread, and that this function wasn't
   // previously touched from another thread; this must come before anything
   // below touches the R runtime (including the function-exists evaluation)
   if (!REQUIRE_MAIN_THREAD() || offMainThreadUse_)
   {
      std::string functionName = functionName_.empty() ? "<unknown>" : functionName_;
      Error error = rCodeExecutionError(
               "R function '" + functionName + "' was used from a non-main thread",
               ERROR_LOCATION);
      if (!functionName_.empty())
         error.addProperty("symbol", functionName_);
      return error;
   }

   if (!paramProblem_.empty())
   {
      std::string functionName = functionName_.empty() ? "<unknown>" : functionName_;
      Error error = rCodeExecutionError(
               "R function '" + functionName + "' was passed " + paramProblem_,
               ERROR_LOCATION);
      if (!functionName_.empty())
         error.addProperty("symbol", functionName_);
      return error;
   }

   // note that we're executing R code in this scope
   CodeExecutingScope executingScope;

   // check that the function exists. what its name evaluates to stays out of
   // the caller's result, which would hold the function if the call then failed
   if (functionSEXP_ != nullptr)
   {
      sexp::Protect existsProtect;
      SEXP existsSEXP = R_NilValue;
      Error existsError = safely ?
               evaluateExpressions(functionSEXP_, evalNS, &existsSEXP, &existsProtect) :
               evaluateExpressionsUnsafe(functionSEXP_, evalNS, &existsSEXP, &existsProtect, EvalTry);

      if (existsError)
         functionSEXP_ = nullptr;
   }

   // verify the function
   if (functionSEXP_ == nullptr)
   {
      Error error(errc::SymbolNotFoundError, ERROR_LOCATION);
      if (!functionName_.empty())
         error.addProperty("symbol", functionName_);
      return error;
   }

   // create the call object (LANGSXP) with the correct number of elements
   SEXP callSEXP;
   pProtect->add(callSEXP = Rf_allocVector(LANGSXP, 1 + params_.size()));
   SET_TAG(callSEXP, R_NilValue); // just like do_ascall() does 
   
   // assign the function to the first element of the call
   SETCAR(callSEXP, functionSEXP_);
   
   // assign parameters to the subsequent elements of the call
   SEXP nextSlotSEXP = CDR(callSEXP);
   for (auto it = params_.begin(); it != params_.end(); ++it)
   {
      SETCAR(nextSlotSEXP, it->valueSEXP);
      // parameters can optionally be named
      if (!(it->name.empty()))
         SET_TAG(nextSlotSEXP, Rf_install(it->name.c_str()));
      nextSlotSEXP = CDR(nextSlotSEXP);
   }
   
   // call the function
   Error error = safely ?
            evaluateExpressions(callSEXP, evalNS, pResultSEXP, pProtect) :
            evaluateExpressionsUnsafe(callSEXP, evalNS, pResultSEXP, pProtect,
                  EvalTry);
   if (error)
      return error;
   
   // return success
   return Success();
}

FilePath rBinaryPath()
{
   FilePath binPath = FilePath(R_HomeDir()).completePath("bin");
#ifdef _WIN32
   return binPath.completePath("Rterm.exe");
#else
   return binPath.completePath("R");
#endif
}
   
Error system(const std::string& command, std::string* pOutput)
{
   r::exec::RFunction system("system", command);
   system.addParam("intern", true);
   system.addParam("ignore.stderr", true);
   
   // call it
   Error error = system.call(pOutput);
   if (error)
   {
      // if it is NoDataAvailable this means empty output
      if (error == r::errc::NoDataAvailableError)
      {
         pOutput->clear();
         return Success();
      }
      else
      {
         return error;
      }
   }
   else
   {
      return Success();
   }
}
   

void error(const std::string& message)   
{
   Rf_error("%s", message.c_str());
}

void errorCall(SEXP call, const std::string& message)
{
   Rf_errorcall(call, "%s", message.c_str());
}
   
std::string getErrorMessage()
{
   return R_curErrorBuf();
}
   

void warning(const std::string& warning)
{
   Rf_warning("%s", warning.c_str());
}

void message(const std::string& message)
{
   Error error = r::exec::RFunction("message", message).call();
   if (error)
      LOG_ERROR(error);
}

bool interruptsPending()
{
#ifdef _WIN32
   return UserBreak == 1 ? true : false;
#else
   return R_interrupts_pending == 1 ? true : false;
#endif
}
   
void setInterruptsPending(bool pending)
{
   setWasInterrupted(pending);
   
#ifdef _WIN32
   UserBreak = pending ? 1 : 0;
#else
   R_interrupts_pending = pending ? 1 : 0;
#endif
}

void requestInterrupt()
{
   s_interruptRequests++;
   setInterruptsPending(true);
}

namespace {

// on Windows a request starts out in UserBreak, and R moves one it meets
// while interrupts are suspended to R_interrupts_pending
bool interruptWaiting()
{
#ifdef _WIN32
   if (UserBreak != 0)
      return true;
#endif
   return R_interrupts_pending != 0;
}

} // anonymous namespace

void executePolledWork(void (*work)(), bool (*isCodeRunning)())
{
   bool requested = interruptWaiting();
   unsigned requests = s_interruptRequests;

   // an interrupt that nothing in the work catches unwinds past here, to the
   // running code
   work();

   requested = requested || s_interruptRequests != requests;
   if (requested && !interruptWaiting() && isCodeRunning())
      setInterruptsPending(true);
}

bool takeInterrupt()
{
   bool requested = interruptWaiting();

   // only a request that was seen is cleared: clearing the flags regardless
   // would drop one made since they were read
   if (requested)
   {
      setInterruptsPending(false);
      R_interrupts_pending = 0;
   }

   return requested;
}

void checkUserInterrupt()
{   
   R_CheckUserInterrupt();
}
   
IgnoreInterruptsScope::IgnoreInterruptsScope()
   : pSignalBlocker_(new core::system::SignalBlocker())
{
   // save suspend state and set suspend flag
   previousInterruptsSuspended_ = (R_interrupts_suspended == TRUE);
   R_interrupts_suspended = TRUE;
   
   // clear existing 
   setInterruptsPending(false);
      
   // enable signal blocker
   Error error = pSignalBlocker_->block(core::system::SigInt);
   if (error)
      LOG_ERROR(error);
}
   
IgnoreInterruptsScope::~IgnoreInterruptsScope()
{
   try
   {
      // delete signal blocker (may cause delivery of one of the blocked
      // interrupts, but we restore the previous interrupt state below
      // so this is no problem)
      pSignalBlocker_.reset();
      
      // restore suspended state
      R_interrupts_suspended = previousInterruptsSuspended_ ? TRUE : FALSE;
      
      // clear state
      setInterruptsPending(false);
   }
   catch(...)
   {
   }
}

DisableDebugScope::DisableDebugScope(SEXP env)
   : rdebug_(0), 
     env_(nullptr)
{
   // nothing to do if no environment 
   if (env == nullptr)
      return;
   
   // check to see whether there's a debug flag set on this environment
   rdebug_ = r::sexp::sxpinfo::getDebug(env);

   // if there is, turn it off and save the old flag for restoration
   if (rdebug_ != 0)
   {
      r::sexp::sxpinfo::setDebug(env, 0);
      env_ = env;
   } 
}

DisableDebugScope::~DisableDebugScope()
{
   // if we disabled debugging and debugging didn't end during the command 
   // evaluation, restore debugging
   if (env_ != nullptr && !atTopLevelContext()) 
   {
      r::sexp::sxpinfo::setDebug(env_, rdebug_);
   }
}

bool getWasInterrupted()
{
   return s_wasInterrupted;
}

void setWasInterrupted(bool wasInterrupted)
{
   s_wasInterrupted = wasInterrupted;
}

} // namespace exec   
} // namespace r
} // namespace rstudio



