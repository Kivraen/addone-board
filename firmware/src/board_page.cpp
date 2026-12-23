#include "board_page.h"

#include <stdio.h>
#include <string.h>

#include "json_answer.h"

namespace BoardPage {

namespace {

void answerUpdateError(PairingHttp::Response& out, const char* error) {
  JsonAnswer::error(out, strcmp(error, "busy") == 0 ? 409 : 400, error, LocalUpdate::errorMessage(error));
}

} // namespace

void Endpoint::info(PairingHttp::Response& out) {
  Info info;
  board_.readPageInfo(info);
  JsonAnswer answer(out);
  answer.raw("{\"firmware_version\":").str(info.firmwareVersion);
  answer.raw(",\"has_account\":").boolean(info.hasAccount);
  answer.raw(",\"standalone\":").boolean(info.standalone);
  if (info.standalone) {
    char dayReset[6] = "";
    snprintf(dayReset, sizeof(dayReset), "%.5s", info.local.dayReset);
    char target[4];
    snprintf(target, sizeof(target), "%u", static_cast<unsigned>(info.local.weeklyTarget));
    answer.raw(",\"habit_name\":").str(info.local.habitName);
    answer.raw(",\"timezone\":").str(info.local.timezone);
    answer.raw(",\"day_reset\":").str(dayReset);
    answer.raw(",\"weekly_target\":").raw(info.local.weeklyGoal ? target : "null");
  }
  if (info.homeName) {
    answer.raw(",\"home\":{\"name\":").str(info.homeName);
    answer.raw(",\"network\":").str(info.homeNetwork);
    answer.raw(",\"address\":").str(info.homeAddress).raw("}");
  }
  answer.end();
}

void Endpoint::setUp(const char* body, size_t length, PairingHttp::Response& out) {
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
  JsonAnswer(out).raw("{\"keeps_time\":").boolean(reply.keepsTime).raw(",\"today\":").str(reply.today).end();
}

bool Endpoint::updateStart(size_t length, PairingHttp::Response& out) {
  if (const char* refusal = board_.updateRefusal()) {
    JsonAnswer::error(out, 409, refusal,
                strcmp(refusal, "has_account") == 0  ? "This board is in an account and gets its updates over Wi-Fi."
                : strcmp(refusal, "not_set_up") == 0 ? "Save the habit first, then hold the button again to update."
                                                     : "The board is busy right now. Try again in a minute.");
    return false;
  }
  if (const char* error = upload_.start(length)) {
    answerUpdateError(out, error);
    return false;
  }
  return true;
}

bool Endpoint::updateReceive(const uint8_t* data, size_t length, PairingHttp::Response& out) {
  if (const char* error = upload_.receive(data, length)) {
    answerUpdateError(out, error);
    return false;
  }
  return true;
}

void Endpoint::updateFinish(PairingHttp::Response& out) {
  if (const char* error = upload_.finish(board_.pageNowMs())) {
    answerUpdateError(out, error);
    return;
  }
  char code[8];
  snprintf(code, sizeof(code), "%05u", static_cast<unsigned>(upload_.code()));
  JsonAnswer(out).raw("{\"code\":").str(code).raw(",\"version\":").str(upload_.version()).end();
}

} // namespace BoardPage
