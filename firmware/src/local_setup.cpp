#include "local_setup.h"

#include <string.h>

#include "provisioning_codec.h"

namespace LocalSetup {
namespace {

using ProvisioningCodec::JsonType;

enum Field : uint8_t { kSchema = 0, kUtc, kName, kTimezone, kDayReset, kRecipe, kTarget, kConfirmDate, kFieldCount };

const char* const kFieldNames[kFieldCount] = {
    "schema_version", "utc", "habit_name", "timezone", "day_reset", "recipe", "weekly_target", "confirm_date",
};

struct Context {
  Request* out;
  bool seen[kFieldCount];
  bool bad[kFieldCount];
  bool duplicate;
};

bool readDigits(const char* begin, const char* end, size_t maxDigits, int64_t& out) {
  const size_t n = static_cast<size_t>(end - begin);
  if (n == 0 || n > maxDigits) return false;
  int64_t value = 0;
  for (const char* p = begin; p < end; ++p) {
    if (*p < '0' || *p > '9') return false;
    value = value * 10 + (*p - '0');
  }
  out = value;
  return true;
}

bool hasControlCharacter(const char* text) {
  for (const char* p = text; *p; ++p) {
    const unsigned char ch = static_cast<unsigned char>(*p);
    if (ch < 0x20 || ch == 0x7F) return true;
  }
  return false;
}

bool readText(JsonType type, const char* begin, const char* end, char* out, size_t maxBytes) {
  return type == JsonType::String && ProvisioningCodec::decodeJsonString(begin, end, out, maxBytes) &&
         out[0] != '\0' && !hasControlCharacter(out);
}

bool isTimeOfDay(const char* text) {
  if (strlen(text) != 5 || text[2] != ':') return false;
  for (int i = 0; i < 5; ++i) {
    if (i != 2 && (text[i] < '0' || text[i] > '9')) return false;
  }
  return (text[0] - '0') * 10 + (text[1] - '0') < 24 && text[3] < '6';
}

bool readField(Request& out, int field, JsonType type, const char* begin, const char* end) {
  int64_t number = 0;
  char recipe[16];
  switch (field) {
    case kSchema:
      return type == JsonType::Number && readDigits(begin, end, 1, number) && number == 1;
    case kUtc:
      return type == JsonType::Number && readDigits(begin, end, 11, out.utc);
    case kName:
      return readText(type, begin, end, out.habitName, kNameMaxBytes);
    case kTimezone:
      return readText(type, begin, end, out.timezone, kTimezoneMaxBytes);
    case kDayReset:
      return readText(type, begin, end, out.dayReset, sizeof(out.dayReset) - 1) && isTimeOfDay(out.dayReset);
    case kRecipe:
      if (!readText(type, begin, end, recipe, sizeof(recipe) - 1)) return false;
      out.weeklyGoal = strcmp(recipe, "weekly_goal") == 0;
      return out.weeklyGoal || strcmp(recipe, "simple") == 0;
    case kConfirmDate:
      out.confirmDate = type == JsonType::Literal && *begin == 't';
      return out.confirmDate || (type == JsonType::Literal && *begin == 'f');
    case kTarget:
    default:
      if (type != JsonType::Number || !readDigits(begin, end, 1, number) || number < 1 || number > 7) return false;
      out.weeklyTarget = static_cast<uint8_t>(number);
      return true;
  }
}

bool onMember(void* raw, const char* key, JsonType type, const char* begin, const char* end) {
  Context& ctx = *static_cast<Context*>(raw);
  for (int field = 0; field < kFieldCount; ++field) {
    if (strcmp(key, kFieldNames[field]) != 0) continue;
    if (ctx.seen[field]) ctx.duplicate = true;
    ctx.seen[field] = true;
    ctx.bad[field] = !readField(*ctx.out, field, type, begin, end);
    break;
  }
  return true;
}

const char* check(const Context& ctx) {
  static const char* const kMessages[kFieldCount] = {
      "Unsupported setup version.",
      "The time is missing or not valid.",
      "The habit name is missing or too long.",
      "The time zone is missing or not valid.",
      "The time the day starts is missing or not valid.",
      "The habit type is missing or not known.",
      "The weekly goal must be 1 to 7 days.",
      "The date check must be true or false.",
  };
  if (ctx.duplicate) return "The setup repeats a field.";
  for (int field = 0; field < kTarget; ++field) {
    if (!ctx.seen[field] || ctx.bad[field]) return kMessages[field];
  }
  // A goal needs its number of days; Simple has none.
  if (ctx.bad[kTarget] || ctx.seen[kTarget] != ctx.out->weeklyGoal) return kMessages[kTarget];
  if (ctx.bad[kConfirmDate]) return kMessages[kConfirmDate];
  return nullptr;
}

} // namespace

uint16_t minutesOfDay(const char* t) {
  return static_cast<uint16_t>(((t[0] - '0') * 10 + (t[1] - '0')) * 60 + (t[3] - '0') * 10 + (t[4] - '0'));
}

const char* parse(const char* json, size_t length, Request& out) {
  memset(&out, 0, sizeof(out));
  Context ctx;
  memset(&ctx, 0, sizeof(ctx));
  ctx.out = &out;
  const char* error = ProvisioningCodec::forEachJsonMember(json, length, onMember, &ctx)
                          ? check(ctx)
                          : "The setup is not valid JSON.";
  if (error) memset(&out, 0, sizeof(out));
  return error;
}

} // namespace LocalSetup
