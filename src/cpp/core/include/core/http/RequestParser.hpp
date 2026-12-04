/*
 * RequestParser.hpp
 *
 * Copyright (C) 2022 by Posit Software, PBC
 * Copyright (c) 2003-2008 Christopher M. Kohlhoff (chris at kohlhoff dot com)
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

#ifndef CORE_HTTP_REQUEST_PARSER_HPP
#define CORE_HTTP_REQUEST_PARSER_HPP

#include <iterator>

#include <boost/algorithm/string.hpp>
#include <boost/function.hpp>
#include <boost/optional.hpp>

#include <core/http/Header.hpp>
#include <core/http/Request.hpp>

#include <core/Log.hpp>

namespace rstudio {
namespace core {
namespace http {

typedef boost::function<bool(const std::string&, bool)> FormHandler;

/// Parser for incoming requests.
class RequestParser
{
public:
  /// Construct ready to parse the request method.
  RequestParser();

  /// Reset to initial parser state.
  void reset();

  // enum for parse results
  enum status
  {
     incomplete,
     headers_parsed,
     pause,
     complete,
     form_complete,
     error
  };

  void setFormHandler(const FormHandler& handler)
  {
     formHandler_ = handler;

     // reserve space in the form buffer
     formBuffer_.reserve(contentLength_ < MAX_BUFFER_SIZE ? contentLength_ : MAX_BUFFER_SIZE);
  }

  /// Body bytes still to arrive for a form handler that is reading the body.
  uintmax_t formBytesRemaining() const
  {
     if (!parsingBody_ || !isForm_ || !formHandler_ || bodyBytesRead_ >= contentLength_)
        return 0;

     return contentLength_ - bodyBytesRead_;
  }

  /// Drop the form handler. If it is still reading the body, first tell it
  /// that no more is coming (e.g. the client went away) with a final empty
  /// call marked complete, short of the Content-Length.
  void abortForm()
  {
     FormHandler handler = formHandler_;
     bool reading = formBytesRemaining() > 0;
     cleanup();

     if (reading)
        handler(std::string(), true);
  }

  /// Whether a form handler's call is the one abortForm makes: marked
  /// complete, with less than the Content-Length received in all.
  static bool isAbandonedForm(const Request& request, uintmax_t bytesReceived, bool complete)
  {
     return complete && bytesReceived < request.contentLength();
  }

  /// Parse the next chunk of input.
  ///
  /// After headers_parsed or pause is returned the parser holds an offset into
  /// the buffer just consumed, so the caller must re-invoke with that exact same
  /// [begin, end) range to resume. A shorter range is rejected with error.
  template <typename InputIterator>
  status parse(Request& req, InputIterator begin, InputIterator end)
  {
    InputIterator originalBegin = begin;

    if (bufferPos_.has_value())
    {
       if (parsingBody_)
       {
          if (contentLength_ == 0)
          {
             cleanup();
             return complete;
          }
       }

       // bufferPos_ is an offset into the buffer we were handed when we
       // returned headers_parsed or pause, so the caller must re-invoke us
       // with that exact same buffer. If it hands us a shorter one instead,
       // advancing by bufferPos_ would run begin past end, and the negative
       // distance that follows wraps into an absurd allocation size. A buffer
       // that still clears bufferPos_ but drops the tail is just as wrong, and
       // loses those body bytes silently, so compare the whole length.
       if (static_cast<uintmax_t>(std::distance(begin, end)) != bufferLen_)
       {
          LOG_ERROR_MESSAGE("RequestParser resumed with a different buffer than the one it "
                            "suspended on for request with uri " + req.uri_);
          cleanup();
          return error;
       }

       begin += bufferPos_.get();
       bufferPos_ = boost::none;
    }

    if (parsingBody_ && isForm_ && formHandler_)
    {
       // if we are resuming from pause, we don't want to recount the body bytes
       // that we have already processed
       if (!paused_)
       {
          // bulk transfer all of the read bytes into the raw buffer
         copyRangeToBuffer(begin, end, formBuffer_, formBuffer_.size());
         bodyBytesRead_ += std::distance(begin, end);
       }
       else
          paused_ = false;

       // deliver body bytes to listener
       bool complete = bodyBytesRead_ >= contentLength_;
       if (formBuffer_.size() >= MAX_BUFFER_SIZE || complete)
       {
          bool keepGoing = formHandler_(formBuffer_, complete);
          if (!keepGoing)
          {
             paused_ = true;
             bufferPos_ = std::distance(originalBegin, begin);
             bufferLen_ = std::distance(originalBegin, end);
             return status::pause;
          }

          formBuffer_.clear();

          if (complete)
          {
             cleanup();
             return status::form_complete;
          }
       }

       return status::incomplete;
    }

    // checked once, when parsing resumes after headers_parsed: by then the
    // headers-parsed handler has had its chance to stream the body to a form
    // handler, so this body is the one that will be held in memory. Checking
    // before any body byte arrives also answers a client that is waiting on
    // "Expect: 100-continue", which we never send.
    if (parsingBody_ && checkContentLength_)
    {
       uintmax_t maxSize = maxBufferedBodySize();
       if (maxSize > 0 && contentLength_ > maxSize)
       {
          LOG_WARNING_MESSAGE("Refusing request with uri " + req.uri_ + ": its body of " +
                              std::to_string(contentLength_) + " bytes is larger than the " +
                              std::to_string(maxSize) + " bytes allowed");
          bodyTooLarge_ = true;
          cleanup();
          return error;
       }

       checkContentLength_ = false;
    }

    while (begin != end)
    {
       // header parsing
       if (!parsingBody_)
       {
          // the request line and headers are held in memory before anything
          // can be asked about the client, so no sign-in lifts this limit
          if (headerBytesRead_ == maxHeaderSize)
          {
             LOG_WARNING_MESSAGE("Refusing request: its request line and headers are larger than the " +
                                 std::to_string(maxHeaderSize) + " bytes allowed");
             headersTooLarge_ = true;
             cleanup();
             return error;
          }
          ++headerBytesRead_;

          status st = consume(req, *begin++);
          if ( st == error )
          {
             cleanup();
             return st;
          }
          else if ( st == complete  )
          {
             if (!readContentLength(req))
             {
                cleanup();
                return error;
             }

             // if we have a body then continue parsing it
             if (contentLength_ > 0)
             {
                if (boost::algorithm::icontains(req.contentType(), "multipart/form-data"))
                   isForm_ = true;
             }

             // save buffer position so we can continue parsing the body when reinvoked
             parsingBody_ = true;
             checkContentLength_ = true;
             bufferPos_ = std::distance(originalBegin, begin);
             bufferLen_ = std::distance(originalBegin, end);
             return headers_parsed;
          }
       }
       // body parsing
       else
       {
          if (contentLength_ == 0)
          {
             cleanup();
             return complete;
          }
          else
          {
             req.body_.push_back(*begin++);
             if (req.body_.size() == contentLength_)
             {
                cleanup();
                return complete;
             }
          }
       }
    }

    bufferPos_ = boost::none;
    return incomplete;
  }

  /// The largest body, in bytes, that a request may have when it is held in
  /// memory rather than streamed to a form handler; 0, the default, means no
  /// limit. Set at startup, before any request is parsed.
  static void setMaxBufferedBodySize(uintmax_t maxSize);
  static uintmax_t maxBufferedBodySize();

  /// Whether parse() returned error because the body was larger than
  /// maxBufferedBodySize().
  bool bodyTooLarge() const
  {
     return bodyTooLarge_;
  }

  /// The most bytes a request line and headers may take together, up to and
  /// including the blank line that ends them. Far more than a proxy in front
  /// of us lets through by default (nginx: 4 buffers of 8k), so that large
  /// cookies are not refused.
  static constexpr uintmax_t maxHeaderSize = 1024*1024; // 1 MB

  /// Whether parse() returned error because the request line and headers
  /// were larger than maxHeaderSize.
  bool headersTooLarge() const
  {
     return headersTooLarge_;
  }

private:
  static constexpr uint64_t defaultMaxBufferSize = 1024*1024; // 1 MB

  /// Handle the next character of input.
  status consume(Request& req, char input);

  void cleanup();

  /// Check if a byte is an HTTP character.
  static bool is_char(int c);

  /// Check if a byte is an HTTP control character.
  static bool is_ctl(int c);

  /// Check if a byte is defined as an HTTP tspecial character.
  static bool is_tspecial(int c);

  /// Check if a byte is a digit.
  static bool is_digit(int c);

  /// Set contentLength_ from the request's finished headers; false when they
  /// do not state one usable length.
  bool readContentLength(const Request& req);

  template <typename Buffer>
  void copyRangeToBuffer(Buffer* begin, Buffer* end, std::string& buffer, uintmax_t bufferOffset)
  {
     auto distance = std::distance(begin, end);
     auto neededCapacity = bufferOffset + distance;
     if (buffer.capacity() < neededCapacity)
        buffer.reserve(neededCapacity);

     buffer.resize(neededCapacity);
     std::memcpy(const_cast<char*>(buffer.c_str() + bufferOffset), begin, distance);
  }

  /// The current state of the parser.
  enum state
  {
    method_start,
    method,
    uri_start,
    uri,
    http_version_h,
    http_version_t_1,
    http_version_t_2,
    http_version_p,
    http_version_slash,
    http_version_major_start,
    http_version_major,
    http_version_minor_start,
    http_version_minor,
    expecting_newline_1,
    header_line_start,
    header_lws,
    header_name,
    space_before_header_value,
    header_value,
    expecting_newline_2,
    expecting_newline_3,
  } state_;
  
  uintmax_t contentLength_;
  bool parsingBody_;
  bool checkContentLength_;
  bool bodyTooLarge_;
  uintmax_t headerBytesRead_;
  bool headersTooLarge_;

  bool isForm_;
  bool paused_;
  FormHandler formHandler_;
  boost::optional<size_t> bufferPos_;
  uintmax_t bufferLen_;
  uintmax_t bodyBytesRead_;

  std::string formBuffer_;

  size_t MAX_BUFFER_SIZE;
};

} // namespace http
} // namespace core
} // namespace rstudio

#endif // CORE_HTTP_REQUEST_PARSER_HPP
