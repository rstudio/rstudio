/*
 * RSerialization.cpp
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

#define R_INTERNAL_FUNCTIONS
#include <r/RSerialization.hpp>

#include <shared_core/Error.hpp>

#include <core/Log.hpp>

#include <r/RExec.hpp>
#include <r/RInternal.hpp>
#include <r/RRoutines.hpp>

// after RInternal.hpp, which says how R's own headers are to be included
#include <rws.h>

using namespace rstudio::core;

namespace rstudio {
namespace r {
namespace serialization {

namespace {

// rws reports failure with an R error, which jumps out of the routines below
// and back into R. None of them may hold an object with a destructor across
// a call into rws, and so they take their arguments apart with R's C API
// instead of our own helpers.

const char* filePath(SEXP fileSEXP)
{
   if (TYPEOF(fileSEXP) != STRSXP || Rf_length(fileSEXP) != 1)
      Rf_error("'file' must be a single string");

   return Rf_translateChar(STRING_ELT(fileSEXP, 0));
}

rws_options saveOptions(SEXP compressSEXP)
{
   rws_options options = {};
   options.compress = Rf_asLogical(compressSEXP) == TRUE;
   return options;
}

SEXP rs_rwsAvailable()
{
   return Rf_ScalarLogical(isAvailable());
}

SEXP rs_rwsSave(SEXP envSEXP, SEXP fileSEXP, SEXP compressSEXP)
{
   isAvailable();

   rws_options options = saveOptions(compressSEXP);
   rws_save(envSEXP, filePath(fileSEXP), &options);
   return R_NilValue;
}

SEXP rs_rwsLoad(SEXP fileSEXP, SEXP envSEXP)
{
   isAvailable();

   return rws_load(filePath(fileSEXP), envSEXP);
}

SEXP rs_rwsWrite(SEXP objectSEXP, SEXP fileSEXP, SEXP compressSEXP)
{
   isAvailable();

   rws_options options = saveOptions(compressSEXP);
   rws_write(objectSEXP, filePath(fileSEXP), &options);
   return R_NilValue;
}

SEXP rs_rwsRead(SEXP fileSEXP)
{
   isAvailable();

   return rws_read(filePath(fileSEXP));
}

} // anonymous namespace

bool isAvailable()
{
   static bool s_initialized = false;
   static bool s_available = false;

   if (!s_initialized)
   {
      s_initialized = true;

      Error error = r::exec::executeSafely(rws_init);
      if (error)
         LOG_ERROR(error);

      s_available = !error;
   }

   return s_available;
}

void initialize()
{
   RS_REGISTER_CALL_METHOD(rs_rwsAvailable);
   RS_REGISTER_CALL_METHOD(rs_rwsSave);
   RS_REGISTER_CALL_METHOD(rs_rwsLoad);
   RS_REGISTER_CALL_METHOD(rs_rwsWrite);
   RS_REGISTER_CALL_METHOD(rs_rwsRead);
}

} // namespace serialization
} // namespace r
} // namespace rstudio
