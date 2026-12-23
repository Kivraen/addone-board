#pragma once

// Writes one JSON object into a PairingHttp::Response (the board's own pages).
// Anything that does not fit makes the whole answer a 500. Pure C++.

#include <stdio.h>
#include <string.h>

#include "pairing_http.h"

class JsonAnswer {
public:
  explicit JsonAnswer(PairingHttp::Response& out) : out_(out) {
    out_.status = 200;
    out_.length = 0;
    out_.body[0] = '\0';
  }
  JsonAnswer& raw(const char* text) {
    const size_t length = strlen(text);
    if (fits_ && length < sizeof(out_.body) - out_.length) {
      memcpy(out_.body + out_.length, text, length + 1);
      out_.length += length;
    } else {
      fits_ = false;
    }
    return *this;
  }
  JsonAnswer& str(const char* text) {
    raw("\"");
    fits_ = fits_ && PairingHttp::appendJsonEscaped(out_.body, sizeof(out_.body), out_.length, text, strlen(text));
    return raw("\"");
  }
  JsonAnswer& boolean(bool value) { return raw(value ? "true" : "false"); }
  JsonAnswer& number(unsigned value) {
    char text[12];
    snprintf(text, sizeof(text), "%u", value);
    return raw(text);
  }
  void end(int status = 200) {
    raw("}");
    out_.status = status;
    if (!fits_) {
      out_.status = 500;
      out_.length = static_cast<size_t>(snprintf(out_.body, sizeof(out_.body), "{\"error\":\"internal\"}"));
    }
  }

  static void error(PairingHttp::Response& out, int status, const char* name, const char* message) {
    JsonAnswer(out).raw("{\"error\":").str(name).raw(",\"message\":").str(message).end(status);
  }

private:
  PairingHttp::Response& out_;
  bool fits_ = true;
};
