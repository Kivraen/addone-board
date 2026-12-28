#pragma once

// The few calls of ArduinoJson that the board's storage code makes, on
// mini_json.h.

#include <memory>
#include <string>
#include <type_traits>

#include "Arduino.h"
#include "mini_json.h"

struct JsonNode {
  using Value = MiniJson::Value;
  std::shared_ptr<Value> value = std::make_shared<Value>();

  bool isNull() const { return value->type == Value::Type::Null; }
  size_t size() const { return value->items.size(); }
  bool containsKey(const char* key) const { return value->has(key); }
  JsonNode operator[](size_t index) const { return copyOf_(value->items.at(index)); }
  JsonNode operator[](const char* key) const { return value->has(key) ? copyOf_((*value)[key]) : JsonNode{}; }

  template <typename T>
  bool is() const;
  template <typename T>
  T as() const;
  template <typename T>
  T to();
  String operator|(const char* fallback) const {
    return value->type == Value::Type::String ? String(value->text.c_str()) : String(fallback);
  }

private:
  static JsonNode copyOf_(const Value& from) {
    JsonNode node;
    *node.value = from;
    return node;
  }
};

struct JsonArrayConst : JsonNode {};
struct JsonObjectConst : JsonNode {};
struct JsonObject : JsonNode {
  struct Field {
    JsonObject& object;
    const char* key;
    operator JsonNode() const { return static_cast<const JsonNode&>(object)[key]; }
    void operator=(const char* text) {
      MiniJson::Value& field = object.value->fields[key];
      field.type = MiniJson::Value::Type::String;
      field.text = text;
    }
  };
  Field operator[](const char* key) { return Field{*this, key}; }
};
using JsonVariant = JsonNode;
using JsonVariantConst = JsonNode;

template <typename T>
bool JsonNode::is() const {
  if (std::is_same<T, int>::value) {
    return value->type == Value::Type::Number && value->text.find_first_of(".eE") == std::string::npos;
  }
  if (std::is_same<T, JsonArrayConst>::value) {
    return value->type == Value::Type::Array;
  }
  return value->type == Value::Type::Object;
}

namespace FakeJson {
template <typename T>
struct As {
  static T from(const JsonNode& node) {
    T out;
    if (node.template is<T>()) {
      out.value = node.value;
    }
    return out;
  }
};
template <>
struct As<int> {
  static int from(const JsonNode& node) { return atoi(node.value->text.c_str()); }
};
template <>
struct As<uint8_t> {
  static uint8_t from(const JsonNode& node) { return static_cast<uint8_t>(atoi(node.value->text.c_str())); }
};
template <>
struct As<bool> {
  static bool from(const JsonNode& node) { return node.value->boolean; }
};
template <>
struct As<const char*> {
  static const char* from(const JsonNode& node) {
    return node.value->type == MiniJson::Value::Type::String ? node.value->text.c_str() : nullptr;
  }
};
} // namespace FakeJson

template <typename T>
T JsonNode::as() const {
  return FakeJson::As<T>::from(*this);
}
template <typename T>
T JsonNode::to() {
  value->type = Value::Type::Object;
  value->fields.clear();
  T out;
  out.value = value;
  return out;
}

struct DynamicJsonDocument : JsonNode {
  explicit DynamicJsonDocument(size_t) {}
};
using DeserializationError = bool;

inline DeserializationError deserializeJson(JsonNode& out, const String& text) {
  try {
    const std::string copy = text.c_str();
    *out.value = MiniJson::Parser(copy).parse();
    return false;
  } catch (const std::exception&) {
    return true;
  }
}

inline std::string jsonText(const MiniJson::Value& value) {
  using Type = MiniJson::Value::Type;
  std::string out;
  switch (value.type) {
    case Type::Null:
      return "null";
    case Type::Bool:
      return value.boolean ? "true" : "false";
    case Type::Number:
      return value.text;
    case Type::String:
      return "\"" + value.text + "\"";
    case Type::Array:
      for (const auto& item : value.items) out += (out.empty() ? "" : ",") + jsonText(item);
      return "[" + out + "]";
    case Type::Object:
      for (const auto& field : value.fields) {
        out += (out.empty() ? "\"" : ",\"") + field.first + "\":" + jsonText(field.second);
      }
      return "{" + out + "}";
  }
  return out;
}
inline void serializeJson(const JsonNode& from, String& out) { out = String(jsonText(*from.value).c_str()); }
