/*
 * RwsRoutines.hpp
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

#ifndef R_RWS_ROUTINES_HPP
#define R_RWS_ROUTINES_HPP

#include <rws.h>

// Shared by the embedding application and the module loaded by script jobs.
// rws_init() is a no-op after the first successful call. A read can be the
// first use of rws, even when writing with it has been turned off.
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

SEXP saveEnvironment(SEXP envSEXP, SEXP fileSEXP, SEXP compressSEXP)
{
   rws_init();

   rws_options options = saveOptions(compressSEXP);
   rws_save(envSEXP, filePath(fileSEXP), &options);
   return R_NilValue;
}

SEXP loadEnvironment(SEXP fileSEXP, SEXP envSEXP)
{
   rws_init();

   return rws_load(filePath(fileSEXP), envSEXP);
}

} // anonymous namespace

#endif // R_RWS_ROUTINES_HPP
