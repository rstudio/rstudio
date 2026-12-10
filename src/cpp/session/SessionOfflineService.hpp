/*
 * SessionOfflineService.hpp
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

#ifndef SESSION_OFFLINE_SERVICE_HPP
#define SESSION_OFFLINE_SERVICE_HPP

#include <chrono>
#include <string>

#include <boost/shared_ptr.hpp>
#include <boost/utility.hpp>

#include <core/BoostThread.hpp>

namespace rstudio {
namespace core {
class Error;
}
}

namespace rstudio {
namespace session {

class HttpConnection;

// answer a json-rpc request that has waited in the main connection queue
// for longer than the async rpc timeout with an async handle, and return
// the connection that takes its place in the queue. returns an empty
// pointer for a connection that stays as it is
boost::shared_ptr<HttpConnection> asyncConnectionConverter(
      boost::shared_ptr<HttpConnection> ptrHttpConn,
      std::chrono::steady_clock::time_point now);

// singleton
class OfflineService;
OfflineService& offlineService();

class OfflineService : boost::noncopyable
{
private:
   OfflineService() {}
   friend OfflineService& offlineService();

public:
   core::Error start();
   void stop();

private:
   void run();
  
private:
   boost::thread offlineThread_;
};


} // namespace session
} // namespace rstudio

#endif // SESSION_OFFLINE_SERVICE_HPP
