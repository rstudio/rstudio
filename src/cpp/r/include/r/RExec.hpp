/*
 * RExec.hpp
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

#ifndef R_R_EXEC_HPP
#define R_R_EXEC_HPP

#include <atomic>
#include <string>
#include <vector>
#include <stdexcept>

#include <shared_core/Error.hpp>

#include <boost/utility.hpp>
#include <boost/scoped_ptr.hpp>
#include <boost/function.hpp>

#include <core/MainThread.hpp>
#include <core/system/System.hpp>

#include <r/RSexp.hpp>
#include <r/RInterface.hpp>


namespace rstudio {
namespace core {
   class FilePath;
}
}

// IMPORTANT NOTE: all code in r::exec must provide "no jump" guarantee.
// See comment in RInternal.hpp for more info on this

namespace rstudio {
namespace r {
namespace exec {

// options for executeSafely
enum ExecuteSafelyOptions
{
   ExecuteSafelyDefault          = 0,

   // leave the user's error handler (options("error")) in place while the
   // function runs, for code which needs to observe it; by default it is
   // disabled so that e.g. recover() cannot be entered from internal code
   ExecuteSafelyKeepErrorHandler = 1
};

// safe (no r error longjump) execution of arbitrary nullary function
core::Error executeSafely(boost::function<void()> function,
                          ExecuteSafelyOptions options = ExecuteSafelyDefault);

typedef boost::function<bool()> MainThreadFunction;

// helper class for variation of executeSafely w/ return value (impl below)
template <typename T>
class ExecuteTargetWithReturn 
{
public:
   ExecuteTargetWithReturn(const boost::function<T()>& function, T* pReturn)
      : function_(function), pReturn_(pReturn) {}

   // COPYING: via compiler (copyable members)

   void operator()() { *pReturn_ = function_(); }
     
private:
   boost::function<T()> function_;
   T* pReturn_;
};
 
// safe (no r error longjump) execution of arbitrary nullary function w/ return
template <typename T>
core::Error executeSafely(boost::function<T()> function, T* pReturn)
{
   ExecuteTargetWithReturn<T> target(function, pReturn);
   return executeSafely(target);
}

// flags that can be set during evaluation
enum EvalFlags
{
   EvalFlagsNone             = 0,
   EvalFlagsSuppressWarnings = 1,
   EvalFlagsSuppressMessages = 2
};

inline EvalFlags operator|(EvalFlags lhs, EvalFlags rhs)
{
   return static_cast<EvalFlags>(static_cast<int>(lhs) | static_cast<int>(rhs));
}

core::Error parseString(const std::string& code,
                        SEXP* pSEXP,
                        sexp::Protect* pProtect);

core::Error executeString(const std::string& str);


core::Error evaluateString(const std::string& str,
                           SEXP* pSEXP,
                           sexp::Protect* pProtect,
                           EvalFlags flags = EvalFlagsNone);

core::Error evaluateString(const std::string& str,
                           SEXP envirSEXP,
                           SEXP* pSEXP,
                           sexp::Protect* pProtect,
                           EvalFlags flags = EvalFlagsNone);

template <typename T>
core::Error evaluateString(const std::string& str,
                           SEXP envirSEXP,
                           T* pValue)
{
   sexp::Protect rProtect;
   SEXP valueSEXP;
   core::Error error = evaluateString(str, envirSEXP, &valueSEXP, &rProtect);
   if (error)
      return error;

   return sexp::extract(valueSEXP, pValue);
}

template <typename T>
core::Error evaluateString(const std::string& str, T* pValue)
{
   return evaluateString(str, R_GlobalEnv, pValue);
}

// use sparingly -- this evaluates an expression without any defense
// against an R longjmp, so any usages of this must be carefully audited
core::Error executeCallUnsafe(SEXP callSEXP,
                              SEXP envirSEXP,
                              SEXP* pResultSEXP,
                              sexp::Protect* pProtect);

// call R functions
class RFunction : boost::noncopyable
{
public:
   
   template <typename... T>
   explicit RFunction(const std::string& name, const T&... params)
      : functionSEXP_(nullptr)
   {
      commonInit(name);
      initParams(params...);
   }
   
   explicit RFunction(SEXP functionSEXP);

   // NOTE: an RFunction holding R objects must also be destroyed on the main
   // thread, as releasing them touches the R runtime; SEXPPreserver
   // deliberately leaks (with a logged error) when destroyed elsewhere
   ~RFunction();

   // COPYING: boost::noncopyable
   
   RFunction& addParam(SEXP paramSEXP)
   {
      addParam(std::string(), paramSEXP);
      return *this;
   }

   // wraps paramSEXP in quote() to prevent evaluation during argument passing
   RFunction& addQuotedParam(SEXP paramSEXP);
   RFunction& addQuotedParam(const std::string& name, SEXP paramSEXP);
   
   template <typename T>
   RFunction& addParam(const T& param)
   {
      addParam(std::string(), param);
      return *this;
   }
   
   RFunction& addParam(const std::string& name, SEXP paramSEXP)
   {
      // no-op off the main thread; the R runtime is not thread-safe
      if (!REQUIRE_MAIN_THREAD())
         return *this;

      if (!acceptParam(name, false))
         return *this;

      preserver_.add(paramSEXP);
      params_.push_back(Param(name, paramSEXP));
      return *this;
   }

   template <typename T>
   RFunction& addParam(const std::string& name, const T& param)
   {
      // no-op off the main thread; the R runtime is not thread-safe
      if (!REQUIRE_MAIN_THREAD())
         return *this;

      // once a parameter is refused, the call won't run, so later ones
      // aren't created
      if (!paramProblem_.empty())
         return *this;

      // R's error on an embedded nul would be raised by create(), outside
      // the protected call, and longjmp past the caller
      r::sexp::Protect protect;
      SEXP paramSEXP = R_NilValue;
      bool paramContainsNul = false;
      {
         sexp::NulCheckScope nulCheck;
         paramSEXP = sexp::create(param, &protect);
         paramContainsNul = nulCheck.foundNul();
      }

      if (!acceptParam(name, paramContainsNul))
         return *this;

      preserver_.add(paramSEXP);
      params_.push_back(Param(name, paramSEXP));
      return *this;
   }

   core::Error call(SEXP evalNS = R_GlobalEnv, bool safely = true);
   core::Error callUnsafe();

   core::Error call(SEXP* pResultSEXP, sexp::Protect* pProtect);
   core::Error call(SEXP evalNS, SEXP* pResultSEXP, sexp::Protect* pProtect);
   core::Error call(SEXP evalNS, bool safely, SEXP* pResultSEXP, sexp::Protect* pProtect);

   template <typename T>
   core::Error call(T* pValue)
   {
      return call(R_GlobalEnv, pValue);
   }

   template <typename T>
   core::Error call(SEXP evalNS, T* pValue)
   {
      // call the function
      sexp::Protect rProtect;
      SEXP resultSEXP;
      core::Error error = call(evalNS, &resultSEXP, &rProtect);
      if (error)
         return error;
      
      // convert result to c++ accessible type
      return sexp::extract(resultSEXP, pValue);
   }

private:
   void commonInit(const std::string& functionName);

   // returns true when on the main thread. otherwise, logs an error against
   // the supplied method and location (normally provided via
   // REQUIRE_MAIN_THREAD()) and poisons this object so that call() fails
   // cleanly -- even if invoked from the main thread later -- rather than
   // executing with missing state. the R runtime is not thread-safe.
   bool requireMainThread(const char* method, const core::ErrorLocation& location);

   // returns true when the parameter can be added. a parameter R would raise
   // an error on while the call is built (a name or value holding a string
   // with an embedded nul, or a name longer than R allows) is refused
   // instead, recording why for call() to report; so is any parameter after
   // one was refused
   bool acceptParam(const std::string& name, bool valueContainsNul);

   void initParams()
   {
   }
   
   template <typename T, typename... Rest>
   void initParams(const T& param, const Rest&... rest)
   {
      addParam(std::string(), param);
      initParams(rest...);
   }
   
private:
   // preserve SEXPs
   r::sexp::SEXPPreserver preserver_;
   
   // function
   SEXP functionSEXP_;

   // set when any method was invoked from a non-main thread; forces call()
   // to fail rather than execute with partially-initialized state. atomic
   // because it is written from the offending thread and read from the main
   // thread; the store also orders the poisoning write to functionSEXP_
   std::atomic<bool> offMainThreadUse_ { false };

   // why acceptParam() refused the first parameter it refused, for call() to
   // report; a string, as a default-constructed Error allocates
   std::string paramProblem_;

   // function name (optional)
   std::string functionName_;

   // params
   struct Param 
   {
      Param(const std::string& name, SEXP valueSEXP)
         : name(name), valueSEXP(valueSEXP)
      {
      }
      std::string name;
      SEXP valueSEXP;
   };
   std::vector<Param> params_;
};

void warning(const std::string& warning);
   
void message(const std::string& message);

// special exception type used to raise R errors. allows for correct
// exiting from c++ context (with destructors called, etc.) while still
// propagating the error to a point where it will be re-raised to r
// using Rf_error
#define R_ERROR_BUFF_SIZE 256
class RErrorException : public std::exception
{
public:
   RErrorException(const std::string& message)
   {
      size_t length = message.copy(msgBuff_, R_ERROR_BUFF_SIZE);
      msgBuff_[length] = '\0';
   }
      
   const char* message() const { return msgBuff_; }
   
private:
   char msgBuff_[R_ERROR_BUFF_SIZE+1];
};
   
   
core::FilePath rBinaryPath();

core::Error system(const std::string& command, std::string* pOutput);
   
// raise error and get last error message
void error(const std::string& message);
void errorCall(SEXP call, const std::string& message);
std::string getErrorMessage();

bool interruptsPending();
void setInterruptsPending(bool pending);

// ask R to interrupt the code it's running, for the user. Safe to call from
// another thread, or from a signal handler
void requestInterrupt();

// Run work that R's event polling does on the side while R code may be running,
// such as answering a request. An interrupt the user requests is meant for the
// running code, but R code the work runs can use it up: the evaluation around
// that code catches an interrupt as it does an error. It's then set pending
// again, for the running code to see when it next checks. isCodeRunning says
// whether there is any (it's called only then), as an interrupt left over would
// stop the user's next command instead.
void executePolledWork(void (*work)(), bool (*isCodeRunning)());

// whether an interrupt has been requested of R; the request is taken, so R
// won't raise it. For code that runs with interrupts suspended, and acts on
// one where it is safe to
bool takeInterrupt();

void checkUserInterrupt();

class IgnoreInterruptsScope : boost::noncopyable
{
public:
   IgnoreInterruptsScope();
   virtual ~IgnoreInterruptsScope();
private:
   bool previousInterruptsSuspended_;
   boost::scoped_ptr<core::system::SignalBlocker> pSignalBlocker_;
};

// returns true if the global context is on the top (i.e. the context stack is
// empty and we're not debugging)
bool atTopLevelContext();

// create a scope for disabling debugging while evaluating an expression in a
// given environment--this is needed to protect internal functions from being
// stepped into when we execute them while the user is stepping while
// debugging. R does this itself for expressions entered at the Browse prompt,
// but we need to do it manually. 
// Discussion here: https://bugs.r-project.org/bugzilla/show_bug.cgi?id=15770
class DisableDebugScope : boost::noncopyable
{
public:
   DisableDebugScope(SEXP env);
   virtual ~DisableDebugScope();

private:
   int rdebug_;  // stored debug flag
   SEXP env_;    // debug environment (or NULL if not debugging)
};


class InterruptException {};

// track whether the session was interrupted
bool getWasInterrupted();
void setWasInterrupted(bool wasInterrupted);

// check whether R code is currently being executed
bool isExecuting();

} // namespace exec   
} // namespace r
} // namespace rstudio


#endif // R_R_EXEC_HPP 

