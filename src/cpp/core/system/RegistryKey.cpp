/*
 * RegistryKey.cpp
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
#include <core/system/RegistryKey.hpp>

#include <core/system/System.hpp>
#include <shared_core/Error.hpp>
#include <shared_core/system/Win32StringUtils.hpp>
#include <core/Log.hpp>

namespace rstudio {
namespace core {
namespace system {

RegistryKey::RegistryKey()
   : hKey_(nullptr)
{
}

RegistryKey::~RegistryKey()
{
   try
   {
      if (hKey_)
         ::RegCloseKey(hKey_);
      hKey_ = nullptr;
   }
   catch (...)
   {
   }
}

Error RegistryKey::open(HKEY hKey, std::string subKey, REGSAM samDesired)
{
   if (hKey_)
      ::RegCloseKey(hKey_);
   hKey_ = nullptr;

   std::wstring wideSubKey = string_utils::utf8ToWide(subKey);
   LONG error = ::RegOpenKeyExW(hKey, wideSubKey.c_str(), 0, samDesired, &hKey_);
   if (error != ERROR_SUCCESS)
   {
      hKey_ = nullptr;
      return systemError(error, ERROR_LOCATION);
   }

   return Success();
}

Error RegistryKey::create(HKEY hKey, std::string subKey, REGSAM samDesired)
{
   if (hKey_)
      ::RegCloseKey(hKey_);
   hKey_ = nullptr;

   std::wstring wideSubKey = string_utils::utf8ToWide(subKey);
   LONG error = ::RegCreateKeyExW(hKey,
                                  wideSubKey.c_str(),
                                  0,
                                  nullptr,
                                  REG_OPTION_NON_VOLATILE,
                                  samDesired,
                                  nullptr,
                                  &hKey_,
                                  nullptr);
   if (error != ERROR_SUCCESS)
   {
      hKey_ = nullptr;
      return systemError(error, ERROR_LOCATION);
   }

   return Success();
}

bool RegistryKey::isOpen()
{
   return hKey_;
}

Error RegistryKey::getValue(const std::string& name, std::string* pData, DWORD* pType)
{
   if (!hKey_)
      return systemError(ERROR_INVALID_HANDLE, ERROR_LOCATION);

   std::wstring wideName = string_utils::utf8ToWide(name);
   std::vector<BYTE> buffer(512);
   while (true)
   {
      DWORD type = REG_NONE;
      DWORD size = static_cast<DWORD>(buffer.size());
      LONG result = ::RegQueryValueExW(hKey_, wideName.c_str(), nullptr, &type, &buffer[0], &size);
      if (result == ERROR_MORE_DATA)
      {
         buffer.resize(size);
         continue;
      }

      if (result != ERROR_SUCCESS)
         return systemError(result, ERROR_LOCATION);

      if (type != REG_SZ && type != REG_EXPAND_SZ)
         return systemError(ERROR_INVALID_DATATYPE, ERROR_LOCATION);

      // the stored data may or may not end in a null terminator
      std::wstring data(reinterpret_cast<const wchar_t*>(&buffer[0]), size / sizeof(wchar_t));
      std::size_t idxNull = data.find(L'\0');
      if (idxNull != std::wstring::npos)
         data.resize(idxNull);

      *pData = string_utils::wideToUtf8(data);
      *pType = type;
      return Success();
   }
}

Error RegistryKey::setValue(const std::string& name, const std::string& data, DWORD type)
{
   if (!hKey_)
      return systemError(ERROR_INVALID_HANDLE, ERROR_LOCATION);

   if (type != REG_SZ && type != REG_EXPAND_SZ)
      return systemError(ERROR_INVALID_DATATYPE, ERROR_LOCATION);

   std::wstring wideName = string_utils::utf8ToWide(name);
   std::wstring wideData = string_utils::utf8ToWide(data);
   DWORD size = static_cast<DWORD>((wideData.size() + 1) * sizeof(wchar_t));

   LONG result = ::RegSetValueExW(hKey_,
                                  wideName.c_str(),
                                  0,
                                  type,
                                  reinterpret_cast<const BYTE*>(wideData.c_str()),
                                  size);
   if (result != ERROR_SUCCESS)
      return systemError(result, ERROR_LOCATION);

   return Success();
}

Error RegistryKey::deleteValue(const std::string& name)
{
   if (!hKey_)
      return systemError(ERROR_INVALID_HANDLE, ERROR_LOCATION);

   std::wstring wideName = string_utils::utf8ToWide(name);
   LONG result = ::RegDeleteValueW(hKey_, wideName.c_str());
   if (result != ERROR_SUCCESS)
      return systemError(result, ERROR_LOCATION);

   return Success();
}

HKEY RegistryKey::handle()
{
   return hKey_;
}

std::string RegistryKey::getStringValue(std::string name,
                                        std::string defaultValue)
{
   std::string value;
   Error error = getStringValue(name, &value);
   if (!error)
      return value;
   return defaultValue;
}

Error RegistryKey::getStringValue(std::string name, std::string *pValue)
{
   std::string data;
   DWORD type = REG_NONE;
   Error error = getValue(name, &data, &type);
   if (error)
      return error;

   if (type == REG_EXPAND_SZ)
   {
      error = expandEnvironmentVariables(data, &data);
      if (error)
         return error;
   }

   *pValue = data;
   return Success();
}

std::vector<std::string> RegistryKey::keyNames()
{
   std::vector<std::string> results;
   if (!hKey_)
      return results;

   // room for the documented limit of 255 characters; Windows accepts longer
   // names than that, so the buffer grows when one turns up
   const std::size_t kMaxNameBuffer = 32768;
   std::vector<wchar_t> nameBuffer(256);

   DWORD index = 0;
   while (true)
   {
      DWORD size = static_cast<DWORD>(nameBuffer.size());
      LONG result = ::RegEnumKeyExW(hKey_,
                                    index,
                                    &nameBuffer[0],
                                    &size,
                                    nullptr, nullptr, nullptr, nullptr);

      // the call does not report how much room the name needs
      if (result == ERROR_MORE_DATA && nameBuffer.size() < kMaxNameBuffer)
      {
         nameBuffer.resize(nameBuffer.size() * 2);
         continue;
      }

      if (result == ERROR_NO_MORE_ITEMS)
         break;

      // an error here (access denied, say) comes back for every index, so
      // moving on to the next one would never reach the end
      if (result != ERROR_SUCCESS)
      {
         LOG_ERROR(systemError(result, ERROR_LOCATION));
         break;
      }

      results.push_back(string_utils::wideToUtf8(std::wstring(&nameBuffer[0], size)));
      index++;
   }

   return results;
}

} // namespace system
} // namespace core
} // namespace rstudio
