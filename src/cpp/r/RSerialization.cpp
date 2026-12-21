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
#include "RwsRoutines.hpp"

using namespace rstudio::core;

namespace rstudio {
namespace r {
namespace serialization {

namespace {

SEXP rs_rws_available()
{
   return Rf_ScalarLogical(isAvailable());
}

SEXP rs_save_rws(SEXP envSEXP, SEXP fileSEXP, SEXP compressSEXP)
{
   return saveEnvironment(envSEXP, fileSEXP, compressSEXP);
}

SEXP rs_load_rws(SEXP fileSEXP, SEXP envSEXP)
{
   return loadEnvironment(fileSEXP, envSEXP);
}

SEXP rs_write_rws(SEXP objectSEXP, SEXP fileSEXP, SEXP compressSEXP)
{
   isAvailable();

   rws_options options = saveOptions(compressSEXP);
   rws_write(objectSEXP, filePath(fileSEXP), &options);
   return R_NilValue;
}

SEXP rs_read_rws(SEXP fileSEXP)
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
   RS_REGISTER_CALL_METHOD(rs_rws_available);
   RS_REGISTER_CALL_METHOD(rs_save_rws);
   RS_REGISTER_CALL_METHOD(rs_load_rws);
   RS_REGISTER_CALL_METHOD(rs_write_rws);
   RS_REGISTER_CALL_METHOD(rs_read_rws);
}

} // namespace serialization
} // namespace r
} // namespace rstudio
