#include "home_page.h"

#include <stdio.h>
#include <string.h>

#include "json_answer.h"

namespace HomePage {

namespace {

using PairingHttp::Response;
using PairingHttp::Route;
using ProvisioningCodec::JsonType;

struct Field {
  const char* name;
  JsonType type;
  const char* begin;
  const char* end;
  bool seen;
};
struct Fields {
  Field* list;
  size_t count;
};

bool visit(void* context, const char* key, JsonType type, const char* begin, const char* end) {
  Fields& fields = *static_cast<Fields*>(context);
  for (size_t i = 0; i < fields.count; ++i) {
    Field& field = fields.list[i];
    if (strcmp(field.name, key) != 0) continue;
    if (field.seen || field.type != type) return false;
    field.seen = true;
    field.begin = begin;
    field.end = end;
  }
  return true;
}

// Every field once and of its type; others are ignored.
bool readFields(const char* body, size_t length, Field* list, size_t count) {
  Fields fields = {list, count};
  if (!ProvisioningCodec::forEachJsonMember(body, length, visit, &fields)) return false;
  for (size_t i = 0; i < count; ++i) {
    if (!list[i].seen) return false;
  }
  return true;
}

bool isWord(const Field& field, const char* word) {
  const size_t length = static_cast<size_t>(field.end - field.begin);
  return strlen(word) == length && memcmp(field.begin, word, length) == 0;
}

bool readBool(const Field& field, bool& out) {
  out = isWord(field, "true");
  return out || isWord(field, "false");
}

void badRequest(Response& out) {
  JsonAnswer::error(out, 400, "invalid_payload", "The board did not understand this. Reload the page.");
}

} // namespace

bool isHomeRequest(const ProvisioningCodec::ProvisionRequest& request) {
  return strcmp(request.claimToken, kHomeClaimToken) == 0;
}

void Endpoint::handle(Route route, const char* key, size_t keyLength, const char* body, size_t length, Response& out) {
  switch (route) {
    case Route::HomeInfo:
      JsonAnswer(out).raw("{\"connected\":").boolean(access_.allowed(key, keyLength)).end();
      return;
    case Route::HomeConnect:
      showCode_(out);
      return;
    case Route::HomeCode:
      enterCode_(body, length, out);
      return;
    default:
      break;
  }
  if (!access_.allowed(key, keyLength)) {
    JsonAnswer::error(out, 401, "not_connected", "This browser is not connected to the board.");
    return;
  }
  switch (route) {
    case Route::HomeBoard:
      readBoard_(out);
      return;
    case Route::HomeDay:
      setDay_(body, length, out);
      return;
    case Route::HomeLook:
      setLook_(body, length, out);
      return;
    case Route::HomeSetup:
      setUp_(body, length, out);
      return;
    case Route::HomeForget:
      if (access_.forgetOthers(key, keyLength)) {
        JsonAnswer(out).raw("{\"ok\":true").end();
      } else {
        JsonAnswer::error(out, 409, "storage_failed", "The board could not save this. Try again.");
      }
      return;
    default:
      PairingHttp::refuseRequest(Route::None, 404, "not_found", out);
      return;
  }
}

void Endpoint::leaveNetwork(Response& out) {
  if (board_.forgetNetwork() && access_.forgetAll()) {
    JsonAnswer(out).raw("{\"ok\":true").end();
  } else {
    JsonAnswer::error(out, 409, "not_changed", "The board could not do this now. Try again.");
  }
}

void Endpoint::showCode_(Response& out) {
  const uint32_t now = board_.homeNowMs();
  switch (access_.showCode(now)) {
    case HomeAccess::Result::Ok:
      JsonAnswer(out).raw("{\"code_shown\":true").end();
      return;
    case HomeAccess::Result::Wait: {
      char text[80];
      const unsigned seconds = static_cast<unsigned>(access_.waitMs(now) / 1000 + 1);
      if (seconds < 60) {
        snprintf(text, sizeof(text), "Wait %u seconds, then ask for a new code.", seconds);
      } else {
        snprintf(text, sizeof(text), "Wait %u minutes, then ask for a new code.", (seconds + 59) / 60);
      }
      JsonAnswer::error(out, 429, "wait", text);
      return;
    }
    default:
      JsonAnswer::error(out, 429, "locked",
                        "Too many tries. Hold the board's button for 5 seconds, hold it again to go back, and try again.");
      return;
  }
}

void Endpoint::enterCode_(const char* body, size_t length, Response& out) {
  Field fields[] = {{"code", JsonType::String, nullptr, nullptr, false}};
  char code[6];
  if (!readFields(body, length, fields, 1) ||
      !ProvisioningCodec::decodeJsonString(fields[0].begin, fields[0].end, code, sizeof(code) - 1)) {
    badRequest(out);
    return;
  }
  char key[HomeAccess::kKeyChars + 1];
  switch (access_.enter(code, board_.homeNowMs(), key)) {
    case HomeAccess::Result::Ok:
      JsonAnswer(out).raw("{\"key\":").str(key).end();
      return;
    case HomeAccess::Result::WrongCode:
      JsonAnswer::error(out, 403, "wrong_code", "That is not the code on the board. Try again.");
      return;
    case HomeAccess::Result::StorageFailed:
      JsonAnswer::error(out, 409, "storage_failed", "The board could not save this. Try again.");
      return;
    default:
      JsonAnswer::error(out, 403, "no_code", "The code is gone from the board. Ask for a new one.");
      return;
  }
}

void Endpoint::readBoard_(Response& out) {
  State state;
  if (!board_.readState(state)) {
    JsonAnswer::error(out, 503, "busy", "The board is busy. Try again.");
    return;
  }
  JsonAnswer answer(out);
  char dayReset[6] = "";
  snprintf(dayReset, sizeof(dayReset), "%.5s", state.local.dayReset);
  answer.raw("{\"firmware_version\":").str(state.firmwareVersion);
  answer.raw(",\"name\":").str(state.name);
  answer.raw(",\"address\":").str(state.address);
  answer.raw(",\"habit_name\":").str(state.local.habitName);
  answer.raw(",\"timezone\":").str(state.local.timezone);
  answer.raw(",\"day_reset\":").str(dayReset);
  answer.raw(",\"weekly_target\":");
  if (state.local.weeklyGoal) answer.number(state.local.weeklyTarget); else answer.raw("null");
  answer.raw(",\"palette\":").str(state.palette);
  answer.raw(",\"brightness\":").number(state.brightness);
  answer.raw(",\"ambient_auto\":").boolean(state.ambientAuto);
  answer.raw(",\"clock_from_network\":").boolean(state.clockFromNetwork);
  answer.raw(",\"browsers\":").number(access_.browsers());
  if (!state.hasToday) {
    answer.raw(",\"today\":null").end();
    return;
  }
  char date[11];
  DayLog::formatDate(state.today, date);
  answer.raw(",\"today\":").str(date);
  DayLog::formatDate(state.start == DayLog::kNoDate ? state.today : state.start, date);
  answer.raw(",\"start\":").str(date);
  answer.raw(",\"days\":").str(state.days);
  char lights[BoardLayout::kRows * BoardLayout::kCols + 1];
  for (size_t i = 0; i < sizeof(lights) - 1; ++i) {
    lights[i] = static_cast<char>('0' + state.lights[i / BoardLayout::kCols][i % BoardLayout::kCols]);
  }
  lights[sizeof(lights) - 1] = '\0';
  answer.raw(",\"lights\":").str(lights).end();
}

void Endpoint::setDay_(const char* body, size_t length, Response& out) {
  Field fields[] = {{"date", JsonType::String, nullptr, nullptr, false},
                    {"done", JsonType::Literal, nullptr, nullptr, false}};
  char date[11];
  int32_t day = 0;
  bool done = false;
  if (!readFields(body, length, fields, 2) ||
      !ProvisioningCodec::decodeJsonString(fields[0].begin, fields[0].end, date, sizeof(date) - 1) ||
      !DayLog::parseDate(date, day) || !readBool(fields[1], done)) {
    badRequest(out);
    return;
  }
  if (const char* message = board_.setDay(day, done)) {
    JsonAnswer::error(out, 409, "not_changed", message);
    return;
  }
  readBoard_(out);
}

void Endpoint::setLook_(const char* body, size_t length, Response& out) {
  Field fields[] = {{"brightness", JsonType::Number, nullptr, nullptr, false},
                    {"ambient_auto", JsonType::Literal, nullptr, nullptr, false},
                    {"palette", JsonType::String, nullptr, nullptr, false}};
  Look look;
  unsigned brightness = 0;
  if (!readFields(body, length, fields, 3) || fields[0].end - fields[0].begin > 3 ||
      !readBool(fields[1], look.ambientAuto) ||
      !ProvisioningCodec::decodeJsonString(fields[2].begin, fields[2].end, look.palette, sizeof(look.palette) - 1)) {
    badRequest(out);
    return;
  }
  for (const char* p = fields[0].begin; p < fields[0].end; ++p) {
    if (*p < '0' || *p > '9') {
      badRequest(out);
      return;
    }
    brightness = brightness * 10 + static_cast<unsigned>(*p - '0');
  }
  if (brightness > 100) {
    badRequest(out);
    return;
  }
  look.brightness = static_cast<uint8_t>(brightness);
  if (const char* message = board_.setLook(look)) {
    JsonAnswer::error(out, 409, "not_changed", message);
    return;
  }
  readBoard_(out);
}

void Endpoint::setUp_(const char* body, size_t length, Response& out) {
  LocalSetup::Request request;
  if (const char* invalid = LocalSetup::parse(body, length, request)) {
    JsonAnswer::error(out, 400, "invalid_payload", invalid);
    return;
  }
  LocalSetup::Reply reply;
  board_.setUpLocally(request, reply);
  if (reply.error) {
    JsonAnswer::error(out, 409, reply.error, reply.message);
    return;
  }
  readBoard_(out);
}

} // namespace HomePage
