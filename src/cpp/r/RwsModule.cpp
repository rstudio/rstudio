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
// routines. Register just the two workspace operations they need.
#define R_NO_REMAP
#include <R_ext/Rdynload.h>
#include <R_ext/Visibility.h>

#include "RwsRoutines.hpp"

#ifdef _WIN32
# define RWS_MODULE_EXPORT __declspec(dllexport)
#else
# define RWS_MODULE_EXPORT attribute_visible
#endif

extern "C" RWS_MODULE_EXPORT void R_init_rstudioRws(DllInfo* info)
{
   static const R_CallMethodDef methods[] = {
      {"rstudioRws_save", reinterpret_cast<DL_FUNC>(rs_rwsSave), 3},
      {"rstudioRws_load", reinterpret_cast<DL_FUNC>(rs_rwsLoad), 2},
      {nullptr, nullptr, 0}
   };

   rws_init();
   R_registerRoutines(info, nullptr, methods, nullptr, nullptr);
   R_useDynamicSymbols(info, FALSE);
}
