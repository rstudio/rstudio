/*
 * AsyncServerPoolProbeOverlay.hpp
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
 * OVERLAY HEADER: rstudio and Posit Workbench ship different versions of this
 * file. Keep the names that shared code uses in sync.
 *
 */

#ifndef CORE_HTTP_ASYNC_SERVER_POOL_PROBE_OVERLAY_HPP
#define CORE_HTTP_ASYNC_SERVER_POOL_PROBE_OVERLAY_HPP

#include <boost/shared_ptr.hpp>
#include <boost/asio/io_context.hpp>

#include <core/http/AsyncServer.hpp>

namespace rstudio {
namespace core {
namespace http {

// Thread-pool dispatch probe hook for AsyncServerImpl; a no-op in open source.
class PoolProbeOverlay
{
public:
   explicit PoolProbeOverlay(boost::asio::io_context& ioContext)
   {
   }

   void setIntervalMs(int intervalMs)
   {
   }

   void start(const boost::shared_ptr<AsyncServerStatsProvider>& pStatsProvider)
   {
   }
};

} // namespace http
} // namespace core
} // namespace rstudio

#endif // CORE_HTTP_ASYNC_SERVER_POOL_PROBE_OVERLAY_HPP
