/*
 * SessionConsoleOutput.hpp
 *
 * Copyright (C) 2025 by Posit Software, PBC
 *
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

#ifndef RSTUDIO_SESSION_CONSOLE_OUTPUT_HPP
#define RSTUDIO_SESSION_CONSOLE_OUTPUT_HPP

#include <boost/regex_fwd.hpp>

#include <shared_core/Error.hpp>

namespace rstudio {
namespace session {
namespace console_output {

void simulateLatency();

enum PendingOutputType {
   PendingOutputTypeUnknown,
   PendingOutputTypeError,
   PendingOutputTypeWarning,
};

enum OutputStream {
   OutputStreamStdout,
   OutputStreamStderr,
};

enum OutputType {
   OutputTypeError,
   OutputTypeWarning,
   OutputTypeMessage,
};

PendingOutputType getPendingOutputType();
void setPendingOutputType(PendingOutputType type);

// Adds console output written as pending error output to the console text kept
// for the error being raised, if it is being kept; the unhandled error event
// reports that text.
void recordErrorOutput(const std::string& output);

boost::regex reErrorPrefix();
boost::regex reWarningPrefix();
boost::regex reInAdditionPrefix();

bool isErrorAnnotationEnabled();
bool isWarningAnnotationEnabled();
bool isMessageAnnotationEnabled();

// Write a message to the console with appropriate ANSI escape annotations.
// This function is useful for printing error/warning messages that should be
// styled appropriately, without affecting subsequent console output.
void write(OutputStream stream,
           const std::string& message,
           OutputType type);

// Write a message to the console with a trailing newline.
void writeLine(OutputStream stream,
               const std::string& message,
               OutputType type);

core::Error initialize();

} // end namespace console_output
} // end namespace session
} // end namespace rstudio

#endif /* RSTUDIO_SESSION_CONSOLE_OUTPUT_HPP */
