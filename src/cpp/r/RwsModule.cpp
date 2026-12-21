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

// Script jobs run in a separate R process, without rsession's registered
// routines. Export just the two workspace operations they need, under the
// names that rsession registers them with.
//
// The routines are looked up by symbol, not registered: R would look for an
// R_init_rstudio-rws() to register them, which is not a name C can define.
#define R_NO_REMAP
#include <R_ext/Visibility.h>

#include "RwsRoutines.hpp"

#ifdef _WIN32
# define RWS_MODULE_EXPORT __declspec(dllexport)
#else
# define RWS_MODULE_EXPORT attribute_visible
#endif

extern "C" {

RWS_MODULE_EXPORT SEXP rs_save_rws(SEXP envSEXP, SEXP fileSEXP, SEXP compressSEXP)
{
   return saveEnvironment(envSEXP, fileSEXP, compressSEXP);
}

RWS_MODULE_EXPORT SEXP rs_load_rws(SEXP fileSEXP, SEXP envSEXP)
{
   return loadEnvironment(fileSEXP, envSEXP);
}

} // extern "C"
