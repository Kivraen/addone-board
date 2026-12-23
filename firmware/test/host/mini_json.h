#pragma once

// Just enough JSON to read firmware/test/vectors/identity_proof_v1.json.

#include <cctype>
#include <cstdlib>
#include <map>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

namespace MiniJson {

struct Value {
  enum class Type { Null, Bool, Number, String, Array, Object } type = Type::Null;
  bool boolean = false;
  std::string text;  // String, or the literal of a Number
  std::vector<Value> items;
  std::map<std::string, Value> fields;

  bool has(const std::string& key) const { return type == Type::Object && fields.count(key) > 0; }
  const Value& operator[](const std::string& key) const {
    auto found = fields.find(key);
    if (type != Type::Object || found == fields.end()) {
      throw std::runtime_error("missing JSON field: " + key);
    }
    return found->second;
  }
  const std::string& str() const {
    if (type != Type::String) {
      throw std::runtime_error("JSON value is not a string");
    }
    return text;
  }
  unsigned long long u64() const {
    if (type != Type::Number) {
      throw std::runtime_error("JSON value is not a number");
    }
    return std::strtoull(text.c_str(), nullptr, 10);
  }
};

class Parser {
public:
  explicit Parser(const std::string& input) : input_(input) {}

  Value parse() {
    Value value = parseValue_();
    skipSpace_();
    if (position_ != input_.size()) {
      throw std::runtime_error("trailing JSON content");
    }
    return value;
  }

private:
  void skipSpace_() {
    while (position_ < input_.size() &&
           (input_[position_] == ' ' || input_[position_] == '\n' || input_[position_] == '\r' || input_[position_] == '\t')) {
      ++position_;
    }
  }

  char peek_() {
    skipSpace_();
    if (position_ >= input_.size()) {
      throw std::runtime_error("unexpected end of JSON");
    }
    return input_[position_];
  }

  void expect_(char c) {
    if (peek_() != c) {
      throw std::runtime_error(std::string("expected '") + c + "'");
    }
    ++position_;
  }

  Value parseValue_() {
    const char c = peek_();
    if (c == '{') {
      return parseObject_();
    }
    if (c == '[') {
      return parseArray_();
    }
    if (c == '"') {
      Value value;
      value.type = Value::Type::String;
      value.text = parseString_();
      return value;
    }
    if (input_.compare(position_, 4, "true") == 0) {
      position_ += 4;
      Value value;
      value.type = Value::Type::Bool;
      value.boolean = true;
      return value;
    }
    if (input_.compare(position_, 5, "false") == 0) {
      position_ += 5;
      Value value;
      value.type = Value::Type::Bool;
      return value;
    }
    if (input_.compare(position_, 4, "null") == 0) {
      position_ += 4;
      return Value{};
    }
    Value value;
    value.type = Value::Type::Number;
    while (position_ < input_.size() &&
           (isdigit(static_cast<unsigned char>(input_[position_])) || input_[position_] == '-' || input_[position_] == '.' ||
            input_[position_] == 'e' || input_[position_] == 'E' || input_[position_] == '+')) {
      value.text += input_[position_++];
    }
    if (value.text.empty()) {
      throw std::runtime_error("bad JSON value");
    }
    return value;
  }

  std::string parseString_() {
    expect_('"');
    std::string out;
    while (position_ < input_.size() && input_[position_] != '"') {
      char c = input_[position_++];
      if (c == '\\') {
        if (position_ >= input_.size()) {
          throw std::runtime_error("bad JSON escape");
        }
        const char escaped = input_[position_++];
        switch (escaped) {
          case 'n':
            out += '\n';
            break;
          case 't':
            out += '\t';
            break;
          case 'r':
            out += '\r';
            break;
          case '"':
            out += '"';
            break;
          case '\\':
            out += '\\';
            break;
          case '/':
            out += '/';
            break;
          case 'u': {
            // Only what the board writes: \u00XX for control characters.
            if (position_ + 4 > input_.size()) {
              throw std::runtime_error("bad JSON escape");
            }
            for (size_t i = 0; i < 4; ++i) {
              if (!std::isxdigit(static_cast<unsigned char>(input_[position_ + i]))) {
                throw std::runtime_error("bad JSON escape");
              }
            }
            const unsigned long code = std::strtoul(input_.substr(position_, 4).c_str(), nullptr, 16);
            position_ += 4;
            if (code >= 0x80) {
              throw std::runtime_error("unsupported JSON escape");
            }
            out += static_cast<char>(code);
            break;
          }
          default:
            throw std::runtime_error("unsupported JSON escape");
        }
      } else {
        out += c;
      }
    }
    expect_('"');
    return out;
  }

  Value parseArray_() {
    expect_('[');
    Value value;
    value.type = Value::Type::Array;
    if (peek_() == ']') {
      ++position_;
      return value;
    }
    for (;;) {
      value.items.push_back(parseValue_());
      if (peek_() == ',') {
        ++position_;
        continue;
      }
      expect_(']');
      return value;
    }
  }

  Value parseObject_() {
    expect_('{');
    Value value;
    value.type = Value::Type::Object;
    if (peek_() == '}') {
      ++position_;
      return value;
    }
    for (;;) {
      skipSpace_();
      const std::string key = parseString_();
      expect_(':');
      value.fields[key] = parseValue_();
      if (peek_() == ',') {
        ++position_;
        continue;
      }
      expect_('}');
      return value;
    }
  }

  const std::string& input_;
  size_t position_ = 0;
};

} // namespace MiniJson
