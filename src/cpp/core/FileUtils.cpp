/*
 * FileUtils.cpp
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

#include <algorithm>
#include <fstream>
#include <iostream>

#include <boost/bind/bind.hpp>

#include <core/FileUtils.hpp>
#include <core/FileSerializer.hpp>
#include <shared_core/FilePath.hpp>
#include <core/StringUtils.hpp>

#include <core/system/System.hpp>

#ifndef _WIN32
#include <core/system/PosixUser.hpp>
#endif

using namespace boost::placeholders;

namespace rstudio {
namespace core {
namespace file_utils {

namespace {

#ifdef _WIN32
// Whether dir is the root of a UNC share (//server/share), or the server
// above it.
bool isUncShareRoot(const FilePath& dir)
{
   // the forward-slash form, whichever separator the path was written with
   std::string path = dir.getAbsolutePath();
   if (path.size() < 3 || path[0] != '/' || path[1] != '/' || path[2] == '/')
      return false;

   // past the prefix, //server/share has one separator and //server none; a
   // trailing separator doesn't start another component
   std::size_t last = path.find_last_not_of('/');
   return std::count(path.begin() + 2, path.begin() + last + 1, '/') <= 1;
}
#endif

bool copySourceFile(const FilePath& sourceDir,
                    const FilePath& destDir,
                    const FilePath& sourceFilePath)
{
   // compute the target path
   std::string relativePath = sourceFilePath.getRelativePath(sourceDir);
   FilePath targetPath = destDir.completePath(relativePath);

   // if the copy item is a directory just create it
   if (sourceFilePath.isDirectory())
   {
      Error error = targetPath.ensureDirectory();
      if (error)
         LOG_ERROR(error);
   }
   // otherwise copy it
   else
   {
      Error error = sourceFilePath.copy(targetPath);
      if (error)
         LOG_ERROR(error);
   }

   return true;
}

} // anonymous namespace

// NOTE: Assumes that the path string is UTF-8 encoded.
std::string shortPathName(const std::string& path)
{
#ifdef _WIN32

   std::wstring widePath = string_utils::utf8ToWide(path);
   DWORD length = ::GetShortPathNameW(widePath.c_str(), nullptr, 0);
   if (length == 0)
      return path;

   std::vector<WCHAR> buffer(length, 0);
   DWORD result = ::GetShortPathNameW(widePath.c_str(), &buffer[0], length);

   // a result at or above the size we asked for means the path grew between the two
   // calls and the buffer wasn't filled, so there's nothing to return
   if (result == 0 || result >= length)
      return path;

   return string_utils::wideToUtf8(std::wstring(&buffer[0], result));

#else
   return path;
#endif

}

// NOTE: Assumes that the path string is UTF-8 encoded.
std::string longPathName(const std::string& path)
{
#ifdef _WIN32

   // size the buffer from the API rather than assuming MAX_PATH
   std::wstring widePath = string_utils::utf8ToWide(path);
   DWORD length = ::GetLongPathNameW(widePath.c_str(), nullptr, 0);
   if (length == 0)
      return path;

   std::vector<WCHAR> buffer(length, 0);
   DWORD result = ::GetLongPathNameW(widePath.c_str(), &buffer[0], length);

   // a result at or above the size we asked for means the buffer was too small (the
   // path grew between the two calls), so it holds nothing we can use -- which is
   // indistinguishable from success if only a non-zero return is tested
   if (result == 0 || result >= length)
      return path;

   return string_utils::wideToUtf8(std::wstring(&buffer[0], result));

#else
   return path;
#endif

}

FilePath firstUnusedPath(const FilePath& path)
{
   FilePath candidate = path;
   for (int i = 2; candidate.exists(); ++i)
      candidate = path.getParent().completeChildPath(path.getFilename() + "-" + std::to_string(i));

   return candidate;
}

FilePath uniqueFilePath(const FilePath& parent, const std::string& prefix, const std::string& extension)
{
   // try up to 100 times then fallback to a uuid
   for (int i=0; i<100; i++)
   {
      // get a shortened uuid
      std::string shortentedUuid = core::system::generateShortenedUuid();

      // form full path
      FilePath uniqueDir = parent.completeChildPath(prefix + shortentedUuid + extension);

      // return if it doesn't exist
      if (!uniqueDir.exists())
         return uniqueDir;
   }

   // if we didn't succeed then return prefix + uuid
   return parent.completeChildPath(prefix + core::system::generateUuid(false) + extension);
}

std::string readFile(const FilePath& filePath)
{
   std::ifstream stream(
      filePath.getAbsolutePath().c_str(),
            std::ios::in | std::ios::binary);
   
   std::string content;
   if (stream)
   {
      stream.seekg(0, std::ios::end);
      std::streamsize size = stream.tellg();
      content.resize(static_cast<size_t>(size));
      stream.seekg(0, std::ios::beg);
      stream.read(&content[0], size);
      stream.close();
   }
   
   return content;
}

Error writeFile(const FilePath& filePath, const std::string& content)
{
   std::shared_ptr<std::ostream> stream;
   Error error = filePath.openForWrite(stream);
   if (error)
   {
      return error;
   }
   *stream << content;

   stream->flush();
   stream.reset(); 

   return Success();
}

#ifdef _WIN32
// test a filename to see if it corresponds to a reserved device name on
// Windows
bool isWindowsReservedName(const std::string& name)
{
   const char* reserved[] = { "con", "prn", "aux", "nul", "com1", "com2",
                              "com3", "com4", "com5", "com6", "com7",
                              "com8", "com9", "lpt1", "lpt2", "lpt3",
                              "lpt4", "lpt5", "lpt6", "lpt7", "lpt8",
                              "lpt9" };
   std::string lowerName = string_utils::toLower(name);
   for (int i = 0; i < sizeof(reserved)/sizeof(char*); i++)
   {
       if (lowerName == reserved[i])
       {
           return true;
       }
   }
   return false;
}
#endif

FilePath parentForUpwardSearch(const FilePath& dir)
{
#ifdef _WIN32
   if (isUncShareRoot(dir))
      return FilePath();
#endif

   return dir.getParent();
}

Error copyDirectory(const FilePath& sourceDirectory,
                    const FilePath& targetDirectory)
{
   // create the target directory
   Error error = targetDirectory.ensureDirectory();
   if (error)
      return error;

   // iterate over the source
   return sourceDirectory.getChildrenRecursive(
     boost::bind(copySourceFile, sourceDirectory, targetDirectory, _2));
}

bool isDirectoryWriteable(const FilePath& directory)
{
   std::string prefix(
#ifndef _WIN32
   "."
#endif
   "write-test-");

   FilePath testFile = directory.completePath(prefix + core::system::generateUuid());
   Error error = core::writeStringToFile(testFile, "test");
   if (error)
   {
      return false;
   }
   else
   {
      error = testFile.removeIfExists();
      if (error)
         LOG_ERROR(error);

      return true;
   }
}

} // namespace file_utils
} // namespace core
} // namespace rstudio
