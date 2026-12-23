#pragma once

// Board recipes v1 (Docs/plans/board-recipes-design.md, "Contract (v1)").
// A recipe is a small validated description, never code. Only the two
// recipes below exist; anything else is refused. Pure: no Arduino.

#include <stddef.h>
#include <stdint.h>

namespace BoardRecipe {

enum class Id : uint8_t {
  Simple = 0,
  WeeklyGoal = 1,
};

struct Recipe {
  uint8_t version;
  Id id;
  uint8_t rows;
  uint8_t block;
  bool alignMonday;  // false: "anchor"
  bool weeklyGoal;   // goal {"per":"week"}; false: null
};

constexpr size_t kMaxJsonBytes = 256;
// Reported as settings.recipe_caps.
constexpr uint8_t kCaps = 1;

extern const char kSimpleJson[];
extern const char kWeeklyGoalJson[];
extern const Recipe kSimple;
extern const Recipe kWeeklyGoal;

const char* toJson(Id id);
const char* idName(Id id);

// Strict: a JSON object of at most 256 bytes with exactly the keys v, id,
// step, mark, layout {rows, block, align} and goal (null or {per}), no
// duplicates, no others, and values equal to one of the two recipes.
bool parse(const char* json, size_t length, Recipe& out);

} // namespace BoardRecipe
