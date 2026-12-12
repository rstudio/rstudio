/*
 * RSerialization.hpp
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

#ifndef R_R_SERIALIZATION_HPP
#define R_R_SERIALIZATION_HPP

namespace rstudio {
namespace r {
namespace serialization {

// Whether rws can be used with the running R. It cannot under a version of
// R that has taken away something rws needs, in which case R's own
// serialization is used in its place (see .rs.rws.enabled() in Tools.R).
bool isAvailable();

// Register the routines that the helpers in Tools.R call.
void initialize();

} // namespace serialization
} // namespace r
} // namespace rstudio

#endif // R_R_SERIALIZATION_HPP
