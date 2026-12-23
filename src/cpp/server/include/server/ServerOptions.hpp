/*
 * ServerOptions.hpp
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

#ifndef SERVER_SERVER_OPTIONS_HPP
#define SERVER_SERVER_OPTIONS_HPP

#include <string>
#include <map>
#include <vector>
#include <iosfwd>

#include <boost/regex.hpp>
#include <boost/utility.hpp>

#include <shared_core/FilePath.hpp>
#include <core/ProgramOptions.hpp>
#include <shared_core/SafeConvert.hpp>
#include <core/system/Types.hpp>

#include <server/ServerOptions.gen.hpp>

namespace rstudio {
namespace server {

// singleton
class Options;
Options& options();

// add overlay-specific args and/or environment variables
void sessionProcessConfigOverlay(core::system::Options* pArgs, core::system::Options* pEnvironment);

class Options : public GeneratedOptions,
                boost::noncopyable
{
private:
   Options() {}
   friend Options& options();
   // COPYING: boost::noncopyable
   
public:
   virtual ~Options() {}
   core::ProgramStatus read(int argc,
                            char * const argv[],
                            std::ostream& osWarnings) override;

   std::string gwtPrefix() const;

   std::string wwwPort(bool secure = false) const
   {
      if (!wwwPort_.empty())
      {
         return wwwPort_;
      }
      else if (secure)
      {
         return "443";
      }
      else
      {
         return "8787";
      }
   }

   std::string wwwSocket() const
   {
      return wwwSocket_;
   }

   // The options rserver.conf accepts, as read() registered them.
   const std::vector<std::string>& configFileOptionNames() const
   {
      return configFileOptionNames_;
   }

   bool hasOverlayOption(const std::string& name) const
   {
      return overlayOptions_.count(name) > 0;
   }

   bool hasOverlayListOption(const std::string& name) const
   {
      return overlayListOptions_.count(name) > 0;
   }

   std::string monitorSharedSecret() const
   {
      return monitorSharedSecret_;
   }

   bool serverOffline() const
   {
      return serverOffline_;
   }

   bool checkConfigMode() const { return checkConfigMode_; }
   bool setupDbMode() const { return setupDbMode_; }

   std::string getOverlayOption(const std::string& name) const
   {
      auto it = overlayOptions_.find(name);
      return it != overlayOptions_.end() ? it->second : std::string();
   }

   // The values of an overlay option that may be given more than once.
   std::vector<std::string> getOverlayListOption(const std::string& name) const
   {
      auto it = overlayListOptions_.find(name);
      return it != overlayListOptions_.end() ? it->second : std::vector<std::string>();
   }

private:
   std::string monitorSharedSecret_;
   std::vector<std::string> configFileOptionNames_;
   bool serverOffline_;
   bool checkConfigMode_ = false;
   bool setupDbMode_ = false;
   core::FilePath installPath_;

   std::map<std::string,std::string> overlayOptions_;
   std::map<std::string,std::vector<std::string>> overlayListOptions_;

   void resolvePath(const core::FilePath& basePath,
                    std::string* pPath) const;

   void addOverlayOptions(boost::program_options::options_description* pVerify,
                          boost::program_options::options_description* pServer,
                          boost::program_options::options_description* pWWW,
                          boost::program_options::options_description* pRSession,
                          boost::program_options::options_description* pDatabase,
                          boost::program_options::options_description* pAuth,
                          boost::program_options::options_description* pMonitor,
                          boost::program_options::options_description* pDatabricks,
                          boost::program_options::options_description* pUserProvisioning,
                          boost::program_options::options_description* pSnowflake);

   bool validateOverlayOptions(std::string* pErrMsg, std::ostream& osWarnings);

   void resolveOverlayOptions();

   void setOverlayOption(const std::string& name, const std::string& value)
   {
      overlayOptions_[name] = value;
   }

   void setOverlayOption(const std::string& name, bool value)
   {
      setOverlayOption(name, value ? std::string("1") : std::string("0"));
   }

   void setOverlayOption(const std::string& name, int value)
   {
      setOverlayOption(name, core::safe_convert::numberToString(value));
   }
};
      
} // namespace server
} // namespace rstudio

#endif // SERVER_SERVER_OPTIONS_HPP

