/*
 * RwsModule.cpp
 *
 * Copyright (C) 2026 by Posit Software, PBC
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

// The library that rsession, and the R processes of its script jobs, save and
// restore R workspaces and objects with. See .rs.rws.load() in Tools.R.
//
// The routines are looked up by symbol, not registered: R would look for an
// R_init_rstudio-rws() to register them, which is not a name C can define.

#include <cstring>

#define R_NO_REMAP
#include <R_ext/Visibility.h>

#include <rws.h>

#ifdef _WIN32
# define RWS_MODULE_EXPORT extern "C" __declspec(dllexport)
#else
# define RWS_MODULE_EXPORT extern "C" attribute_visible
#endif

// rws reports failure with an R error, which jumps out of the routines below
// and back into R. None of them may hold an object with a destructor across
// a call into rws.
namespace {

const char* asString(SEXP valueSEXP, const char* name)
{
   if (TYPEOF(valueSEXP) != STRSXP || Rf_length(valueSEXP) != 1)
      Rf_error("'%s' must be a single string", name);

   return Rf_translateChar(STRING_ELT(valueSEXP, 0));
}

rws_write_options saveOptions(SEXP compressSEXP)
{
   const char* mode = asString(compressSEXP, "compress");

   rws_write_options options = RWS_WRITE_OPTIONS_INIT;
   // A resumed session or a job can load a package to find its unwrap
   // method. A wrapper set with options(rws = ...) would be lost.
   options.flags = RWS_PACKAGE_WRAPPERS_ONLY;

   if (std::strcmp(mode, "none") == 0)
      options.compress = RWS_COMPRESS_NONE;
   else if (std::strcmp(mode, "fast") == 0)
      options.compress = RWS_COMPRESS_FAST;
   else if (std::strcmp(mode, "balanced") == 0)
      options.compress = RWS_COMPRESS_BALANCED;
   else if (std::strcmp(mode, "compact") == 0)
      options.compress = RWS_COMPRESS_COMPACT;
   else
      Rf_error("unknown compression mode '%s'", mode);

   return options;
}

// A warning about a completed save can itself become an error. Return the
// condition together with the library's record of replacing the file, so
// the caller knows whether it is safe to try another writer.
struct WriteCall
{
   SEXP object;
   const char* path;
   rws_write_options options;
   bool workspace;
   int committed;
};

SEXP writeFile(void* data)
{
   WriteCall* call = static_cast<WriteCall*>(data);
   if (call->workspace)
      rws_save(call->object, call->path, &call->options);
   else
      rws_write(call->object, call->path, &call->options);

   return R_NilValue;
}

SEXP writeError(SEXP condition, void* data)
{
   WriteCall* call = static_cast<WriteCall*>(data);
   SEXP result = PROTECT(Rf_allocVector(VECSXP, 2));
   SET_VECTOR_ELT(result, 0, Rf_ScalarLogical(call->committed));
   SET_VECTOR_ELT(result, 1, condition);
   UNPROTECT(1);
   return result;
}

SEXP tryWrite(SEXP object, SEXP file, SEXP compress, bool workspace)
{
   WriteCall call = {object, asString(file, "file"), saveOptions(compress), workspace, 0};
   call.options.force = workspace; // evaluate workspace promises as save() does
   call.options.committed = &call.committed;
   return R_tryCatchError(writeFile, &call, writeError, &call);
}

} // anonymous namespace

// Must succeed before the other routines are called. Fails under a version of
// R that has taken away something rws needs.
RWS_MODULE_EXPORT SEXP rs_init_rws()
{
   rws_init();
   return R_NilValue;
}

RWS_MODULE_EXPORT SEXP rs_save_rws(SEXP envSEXP, SEXP fileSEXP, SEXP compressSEXP)
{
   return tryWrite(envSEXP, fileSEXP, compressSEXP, true);
}

RWS_MODULE_EXPORT SEXP rs_load_rws(SEXP fileSEXP, SEXP envSEXP)
{
   return rws_load(asString(fileSEXP, "file"), envSEXP, nullptr);
}

RWS_MODULE_EXPORT SEXP rs_write_rws(SEXP objectSEXP, SEXP fileSEXP, SEXP compressSEXP)
{
   return tryWrite(objectSEXP, fileSEXP, compressSEXP, false);
}

RWS_MODULE_EXPORT SEXP rs_read_rws(SEXP fileSEXP)
{
   return rws_read(asString(fileSEXP, "file"), nullptr);
}
