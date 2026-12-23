// Host tests for hotspot pairing `p256-commit-sas-v1` (R5 S7, board side).
// Run: firmware/test/host/run_pairing.sh

#include <cstdio>
#include <cstring>
#include <fstream>
#include <functional>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

#include "mini_json.h"
#include "pairing_core.h"
#include "pairing_host_crypto.h"

namespace {

int gChecks = 0;
int gFailures = 0;
std::string gCurrentTest;
std::string gVectorPath = "firmware/test/vectors/pairing_p256_commit_sas_v1.json";

#define CHECK(condition)                                                                       \
  do {                                                                                         \
    ++gChecks;                                                                                 \
    if (!(condition)) {                                                                        \
      ++gFailures;                                                                             \
      std::printf("  FAIL %s: %s (%s:%d)\n", gCurrentTest.c_str(), #condition, __FILE__, __LINE__); \
    }                                                                                          \
  } while (0)

struct TestCase {
  const char* name;
  std::function<void()> body;
};

std::vector<TestCase>& registry() {
  static std::vector<TestCase> tests;
  return tests;
}

struct Registrar {
  Registrar(const char* name, std::function<void()> body) { registry().push_back({name, body}); }
};

#define TEST(name)                         \
  void name();                             \
  Registrar registrar_##name(#name, name); \
  void name()

using namespace PairingCore;
using Bytes = std::vector<uint8_t>;

// --- Helpers -----------------------------------------------------------------------

Bytes fromHex(const std::string& text) {
  Bytes out;
  for (size_t i = 0; i + 1 < text.size(); i += 2) {
    out.push_back(static_cast<uint8_t>(std::stoul(text.substr(i, 2), nullptr, 16)));
  }
  return out;
}

std::string toHex(const uint8_t* data, size_t length) {
  static const char* digits = "0123456789abcdef";
  std::string out;
  for (size_t i = 0; i < length; ++i) {
    out += digits[data[i] >> 4];
    out += digits[data[i] & 0x0f];
  }
  return out;
}
std::string toHex(const Bytes& bytes) { return toHex(bytes.data(), bytes.size()); }

std::string b64(const uint8_t* data, size_t length) {
  std::string out(base64urlEncodedLength(length) + 1, '\0');
  if (!base64urlEncode(data, length, &out[0], out.size())) return "<encode failed>";
  out.resize(out.size() - 1);
  return out;
}

Bytes unb64(const std::string& text) {
  Bytes out(text.size());
  size_t length = 0;
  if (!base64urlDecode(text.data(), text.size(), out.data(), out.size(), length)) return Bytes{0xde, 0xad};
  out.resize(length);
  return out;
}

const MiniJson::Value& vectors() {
  static MiniJson::Value value;
  static bool loaded = false;
  if (!loaded) {
    std::ifstream file(gVectorPath);
    std::stringstream buffer;
    buffer << file.rdbuf();
    const std::string text = buffer.str();
    if (text.empty()) {
      std::printf("cannot read %s\n", gVectorPath.c_str());
      std::exit(2);
    }
    value = MiniJson::Parser(text).parse();
    loaded = true;
  }
  return value;
}

const MiniJson::Value& happy() { return vectors()["happy"]; }
Bytes hv(const char* field) { return fromHex(happy()[field].str()); }
const std::string& uid() { return happy()["hardware_uid"].str(); }

std::string codeText(uint32_t code) {
  char text[12];
  std::snprintf(text, sizeof(text), "%05u", static_cast<unsigned>(code));
  return text;
}

Bytes sha(PairingHost::Crypto& crypto, const Bytes& input) {
  Bytes out(32);
  crypto.sha256(input.data(), input.size(), out.data());
  return out;
}

Bytes commitOver(PairingHost::Crypto& crypto, const Bytes& pub, const Bytes& na) {
  Bytes input(kCommitLabel, kCommitLabel + std::strlen(kCommitLabel));
  input.insert(input.end(), pub.begin(), pub.end());
  input.insert(input.end(), na.begin(), na.end());
  return sha(crypto, input);
}

Bytes transcriptOf(const std::string& id, const uint8_t* appPub, const uint8_t* boardPub, const uint8_t* na,
                   const uint8_t* nb) {
  Bytes t(kMaxTranscriptBytes);
  t.resize(buildTranscript(id.data(), id.size(), appPub, boardPub, na, nb, t.data(), t.size()));
  return t;
}

uint32_t codeOf(PairingHost::Crypto& crypto, const Bytes& t) {
  uint32_t code = 0xffffffff;
  deriveCode(crypto, t.data(), t.size(), code);
  return code;
}

// A board core with the vector's randomness, ID and a manual clock, its
// hotspot just opened (pair budget granted).
struct Board {
  PairingHost::Crypto crypto;
  PairingHost::ScriptedRandom random;
  PairingHost::ManualClock clock;
  Core core{crypto, random, clock};

  explicit Board(const Bytes& randomBytes = hv("board_random_hex")) {
    random.bytes = randomBytes;
    core.setHardwareUid(uid().data(), uid().size());
    core.grantFromBoot(ResetReason::PowerOn);
  }
  void addRandom(const Bytes& more) { random.bytes.insert(random.bytes.end(), more.begin(), more.end()); }
  // Another copy of the vector randomness with a changed last byte (so the
  // pair_id differs from the last one).
  void addFreshRandom(uint8_t tweak) {
    Bytes more = hv("board_random_hex");
    more.back() ^= tweak;
    addRandom(more);
  }

  Error pair(const Bytes& commit, PairAnswer& answer) { return core.pair(commit.data(), commit.size(), answer); }
  Error reveal(const std::string& id, const Bytes& pub, const Bytes& na) {
    return core.reveal(id.data(), id.size(), pub.data(), pub.size(), na.data(), na.size());
  }
  Error open(const std::string& id, const Bytes& nonce, const Bytes& ct, Bytes& plain) {
    plain.assign(kMaxPlaintextBytes + 64, 0xAA);
    size_t length = 0;
    const Error error = core.openSession(id.data(), id.size(), nonce.data(), nonce.size(), ct.data(), ct.size(),
                                         plain.data(), plain.size(), length);
    plain.resize(length);
    return error;
  }
  Status status(const std::string& id) { return core.status(id.data(), id.size()); }
  PressResult pressNow() { return core.press(clock.now, clock.now); }
  // A short press that went down at `down` and was let go 100 ms later (or now).
  PressResult pressDown(uint32_t down) {
    const uint32_t up = static_cast<int32_t>(clock.now - (down + 100)) >= 0 ? down + 100 : clock.now;
    return core.press(down, up);
  }
  void waitPairInterval() { clock.advance(kPairIntervalMs); }
};

// The happy pairing from the vectors, advanced to `stage`:
// 1 answered, 2 revealed (code shown), 3 confirmed.
std::string driveHappy(Board& board, int stage) {
  PairAnswer answer;
  if (board.pair(hv("commit_hex"), answer) != Error::Ok) return "";
  if (stage >= 2 && board.reveal(answer.pairId, hv("app_pub_hex"), hv("na_hex")) != Error::Ok) return "";
  if (stage >= 3) {
    board.clock.advance(kPressGuardMs);
    if (board.pressNow() != PressResult::Confirmed) return "";
  }
  return answer.pairId;
}

// The phone's side (or an attacker acting as one), built from the pure
// helpers and the OpenSSL port, with fresh keys.
struct Phone {
  PairingHost::Crypto crypto;
  PairingHost::SystemRandom random;
  uint8_t scalar[kScalarBytes];
  uint8_t pub[kPointBytes];
  uint8_t na[kNonceBytes];
  uint8_t commit[kDigestBytes];
  uint8_t key[kKeyBytes];
  uint32_t code = 0;

  bool start() {
    for (int i = 0; i < 8; ++i) {
      if (!random.fill(scalar, sizeof(scalar))) return false;
      if (crypto.publicKeyFromScalar(scalar, pub) == ScalarResult::Ok) break;
    }
    return random.fill(na, sizeof(na)) && computeCommitment(crypto, pub, na, commit);
  }

  // The code this answer leads to, known BEFORE revealing (the grind).
  uint32_t codeFor(const PairAnswer& answer) { return codeOf(crypto, transcriptOf(uid(), pub, answer.boardPub, na, answer.nb)); }

  bool onAnswer(const PairAnswer& answer) {
    uint8_t z[kCoordinateBytes];
    const Bytes t = transcriptOf(uid(), pub, answer.boardPub, na, answer.nb);
    return !t.empty() && crypto.ecdhSharedX(scalar, answer.boardPub, z) &&
           deriveSessionKey(crypto, z, t.data(), t.size(), key) && deriveCode(crypto, t.data(), t.size(), code);
  }

  Bytes seal(const char* pairId, const std::string& plaintext, Bytes& nonce) {
    nonce.assign(kGcmNonceBytes, 0);
    random.fill(nonce.data(), nonce.size());
    uint8_t aad[kAadBytes];
    const size_t aadLength = buildAad(pairId, kPairIdChars, aad, sizeof(aad));
    Bytes ct;
    crypto.aesGcmSeal(key, nonce.data(), aad, aadLength, reinterpret_cast<const uint8_t*>(plaintext.data()),
                      plaintext.size(), ct);
    return ct;
  }
};

// --- Shared tables ------------------------------------------------------------------

TEST(labels_limits_and_wire_names_match_the_vectors) {
  const MiniJson::Value& v = vectors();
  CHECK(v["scheme"].str() == kScheme);
  CHECK(v["labels"]["commit"].str() == kCommitLabel);
  CHECK(v["labels"]["key"].str() == kKeyLabel);
  CHECK(v["labels"]["sas"].str() == kSasLabel);
  CHECK(v["labels"]["aad"].str() == kAadLabel);
  CHECK(v["labels"]["status_key"].str() == kStatusKeyLabel);
  CHECK(v["labels"]["status_mac"].str() == kStatusMacLabel);
  CHECK(std::strlen(kAadLabel) + kPairIdChars == kAadBytes);
  const MiniJson::Value& limits = v["limits"];
  CHECK(limits["point_bytes"].u64() == kPointBytes);
  CHECK(limits["coordinate_bytes"].u64() == kCoordinateBytes);
  CHECK(limits["nonce_bytes"].u64() == kNonceBytes);
  CHECK(limits["gcm_nonce_bytes"].u64() == kGcmNonceBytes);
  CHECK(limits["tag_bytes"].u64() == kTagBytes);
  CHECK(limits["pair_id_bytes"].u64() == kPairIdBytes);
  CHECK(limits["pair_id_chars"].u64() == kPairIdChars);
  CHECK(limits["transcript_base_bytes"].u64() == kTranscriptBaseBytes);
  CHECK(limits["max_hardware_uid_bytes"].u64() == kMaxUidBytes);
  CHECK(limits["max_plaintext_bytes"].u64() == kMaxPlaintextBytes);
  CHECK(limits["reveal_window_ms"].u64() == kRevealWindowMs);
  CHECK(limits["press_window_ms"].u64() == kPressWindowMs);
  CHECK(limits["press_guard_ms"].u64() == kPressGuardMs);
  CHECK(limits["send_window_ms"].u64() == kSendWindowMs);
  CHECK(limits["pair_budget"].u64() == kPairBudget);
  CHECK(limits["pair_interval_ms"].u64() == kPairIntervalMs);
  CHECK(limits["code_digits"].u64() == kCodeDigits);
  CHECK(limits["interrupted_ms"].u64() == kInterruptedMs);
  CHECK(!limits.has("grant_window_ms"));  // no lapse (review 3)
  CHECK(limits["max_short_press_ms"].u64() == kMaxShortPressMs);
  CHECK(limits["max_failed_opens"].u64() == kMaxFailedOpens);

  const MiniJson::Value& errors = v["wire"]["errors"];
  size_t named = 0;
  for (uint8_t i = 1; i < kErrorCount; ++i) {
    const Error error = static_cast<Error>(i);
    const std::string name = errorWireName(error);
    CHECK(errors.has(name));
    if (errors.has(name)) {
      CHECK(errors[name].u64() == static_cast<unsigned long long>(errorHttpStatus(error)));
      ++named;
    }
  }
  CHECK(named == errors.fields.size());
  const MiniJson::Value& statuses = v["wire"]["statuses"];
  CHECK(statuses.items.size() == kStatusCount);
  for (uint8_t i = 0; i < kStatusCount; ++i) {
    bool found = false;
    for (const MiniJson::Value& item : statuses.items) found = found || item.str() == statusWireName(static_cast<Status>(i));
    CHECK(found);
  }
}

TEST(base64url_is_strict_both_ways) {
  for (const MiniJson::Value& item : vectors()["base64url"]["valid"].items) {
    const Bytes bytes = fromHex(item["hex"].str());
    CHECK(b64(bytes.data(), bytes.size()) == item["text"].str());
    const std::string& text = item["text"].str();
    Bytes out(text.size() + 1);
    size_t length = 99;
    CHECK(base64urlDecode(text.data(), text.size(), out.data(), out.size(), length));
    out.resize(length);
    CHECK(out == bytes);
  }
  for (const MiniJson::Value& item : vectors()["base64url"]["invalid"].items) {
    const std::string& text = item.str();
    uint8_t out[16];
    size_t length = 0;
    CHECK(!base64urlDecode(text.data(), text.size(), out, sizeof(out), length));
  }
  uint8_t small[2];
  size_t length = 0;
  CHECK(!base64urlDecode("AAEC", 4, small, sizeof(small), length));
  char tiny[4];
  const uint8_t three[3] = {0, 1, 2};
  CHECK(!base64urlEncode(three, 3, tiny, sizeof(tiny)));
}

TEST(pair_id_and_hardware_uid_checks_need_no_terminator) {
  // Exactly 22 characters with nothing after them in memory.
  char exact[kPairIdChars];
  std::memcpy(exact, happy()["pair_id"].str().data(), kPairIdChars);
  CHECK(isPairIdShape(exact, sizeof(exact)));
  CHECK(!isPairIdShape(exact, sizeof(exact) - 1));
  CHECK(!isPairIdShape(nullptr, kPairIdChars));
  char nonCanonical[kPairIdChars];
  std::memcpy(nonCanonical, exact, kPairIdChars);
  nonCanonical[kPairIdChars - 1] = 'x';  // low bits set: not 16 whole bytes
  CHECK(!isPairIdShape(nonCanonical, sizeof(nonCanonical)));

  CHECK(isValidHardwareUid(uid().data(), uid().size()));
  CHECK(isValidHardwareUid("AO_24DCC3A1B2C4", 15));
  CHECK(!isValidHardwareUid("", 0));
  CHECK(!isValidHardwareUid("AK 1", 4));
  CHECK(!isValidHardwareUid("AK\x7f", 3));
  const std::string longest(kMaxUidBytes, 'A');
  CHECK(isValidHardwareUid(longest.data(), longest.size()));
  CHECK(!isValidHardwareUid(longest.data(), longest.size() + 1));
}

// --- Every intermediate value ---------------------------------------------------------

TEST(commitment_transcript_key_code_and_aad_match_the_vectors) {
  PairingHost::Crypto crypto;
  const Bytes appPub = hv("app_pub_hex");
  const Bytes boardPub = hv("board_pub_hex");
  const Bytes na = hv("na_hex");
  const Bytes nb = hv("nb_hex");

  uint8_t commit[kDigestBytes];
  CHECK(computeCommitment(crypto, appPub.data(), na.data(), commit));
  CHECK(toHex(commit, sizeof(commit)) == happy()["commit_hex"].str());
  CHECK(b64(commit, sizeof(commit)) == happy()["commit_b64"].str());

  const Bytes t = transcriptOf(uid(), appPub.data(), boardPub.data(), na.data(), nb.data());
  CHECK(toHex(t) == happy()["transcript_hex"].str());
  CHECK(t.size() == 1 + uid().size() + kTranscriptBaseBytes);
  CHECK(toHex(t.data(), 1 + uid().size()) == happy()["hardware_uid_prefix_hex"].str());
  uint8_t small[kTranscriptBaseBytes];
  CHECK(buildTranscript(uid().data(), uid().size(), appPub.data(), boardPub.data(), na.data(), nb.data(), small,
                        sizeof(small)) == 0);
  CHECK(buildTranscript("", 0, appPub.data(), boardPub.data(), na.data(), nb.data(), small, sizeof(small)) == 0);

  uint8_t pub[kPointBytes];
  CHECK(crypto.publicKeyFromScalar(hv("board_private_hex").data(), pub) == ScalarResult::Ok);
  CHECK(toHex(pub, sizeof(pub)) == happy()["board_pub_hex"].str());
  CHECK(crypto.publicKeyFromScalar(hv("app_private_hex").data(), pub) == ScalarResult::Ok);
  CHECK(toHex(pub, sizeof(pub)) == happy()["app_pub_hex"].str());

  uint8_t zBoard[kCoordinateBytes];
  uint8_t zApp[kCoordinateBytes];
  CHECK(crypto.ecdhSharedX(hv("board_private_hex").data(), appPub.data(), zBoard));
  CHECK(crypto.ecdhSharedX(hv("app_private_hex").data(), boardPub.data(), zApp));
  CHECK(toHex(zBoard, sizeof(zBoard)) == happy()["z_hex"].str());
  CHECK(constantTimeEqual(zBoard, zApp, sizeof(zApp)));

  const Bytes salt = sha(crypto, t);
  CHECK(toHex(salt) == happy()["salt_hex"].str());
  uint8_t prk[kDigestBytes];
  crypto.hmacSha256(salt.data(), salt.size(), zBoard, sizeof(zBoard), prk);
  CHECK(toHex(prk, sizeof(prk)) == happy()["prk_hex"].str());
  CHECK(toHex(fromHex(happy()["key_info_hex"].str())) == toHex(reinterpret_cast<const uint8_t*>("addone-ap-key-v1\x01"), 17));
  uint8_t key[kKeyBytes];
  CHECK(deriveSessionKey(crypto, zBoard, t.data(), t.size(), key));
  CHECK(toHex(key, sizeof(key)) == happy()["k_hex"].str());

  const uint32_t code = codeOf(crypto, t);
  CHECK(code == happy()["code"].u64());
  CHECK(codeText(code) == happy()["code_text"].str());
  CHECK(toHex(sha(crypto, hv("sas_input_hex"))) == happy()["sas_digest_hex"].str());
  CHECK((happy()["code_u32"].u64() % 100000) == code);
  CHECK(happy()["code_text"].str().size() == kCodeDigits);

  const std::string& id = happy()["pair_id"].str();
  uint8_t aad[kAadBytes];
  CHECK(buildAad(id.data(), id.size(), aad, sizeof(aad)) == kAadBytes);
  CHECK(toHex(aad, sizeof(aad)) == happy()["aad_hex"].str());
  CHECK(buildAad("short", 5, aad, sizeof(aad)) == 0);
  CHECK(buildAad(id.data(), id.size(), aad, sizeof(aad) - 1) == 0);
}

TEST(the_board_id_is_bound_into_code_and_key) {
  PairingHost::Crypto crypto;
  const MiniJson::Value& other = vectors()["uid_binding"];
  const std::string& otherUid = other["hardware_uid"].str();
  const Bytes t = transcriptOf(otherUid, hv("app_pub_hex").data(), hv("board_pub_hex").data(), hv("na_hex").data(),
                               hv("nb_hex").data());
  CHECK(toHex(t) == other["transcript_hex"].str());
  CHECK(codeText(codeOf(crypto, t)) == other["code_text"].str());
  uint8_t key[kKeyBytes];
  CHECK(deriveSessionKey(crypto, hv("z_hex").data(), t.data(), t.size(), key));
  CHECK(toHex(key, sizeof(key)) == other["k_hex"].str());
  CHECK(other["code_text"].str() != happy()["code_text"].str());
  CHECK(other["k_hex"].str() != happy()["k_hex"].str());

  // The same pairing on a board reporting the other ID shows the other code.
  Board board;
  CHECK(board.core.setHardwareUid(otherUid.data(), otherUid.size()));
  PairAnswer answer;
  CHECK(board.pair(hv("commit_hex"), answer) == Error::Ok);
  CHECK(board.reveal(answer.pairId, hv("app_pub_hex"), hv("na_hex")) == Error::Ok);
  uint32_t shown = 0;
  CHECK(board.core.shownCode(shown));
  CHECK(codeText(shown) == other["code_text"].str());
}

TEST(no_pairing_without_a_hardware_uid) {
  PairingHost::Crypto crypto;
  PairingHost::ScriptedRandom random;
  random.bytes = hv("board_random_hex");
  PairingHost::ManualClock clock;
  Core core(crypto, random, clock);
  core.grantFromBoot(ResetReason::PowerOn);
  PairAnswer answer;
  const Bytes commit = hv("commit_hex");
  CHECK(core.pair(commit.data(), commit.size(), answer) == Error::Internal);
  CHECK(random.position == 0);
  CHECK(!core.setHardwareUid("", 0));
  CHECK(core.pairBudget() == kPairBudget);  // a refused request spends nothing
}

TEST(codes_keep_their_leading_zeros) {
  PairingHost::Crypto crypto;
  for (const MiniJson::Value& item : vectors()["codes"].items) {
    const Bytes t = fromHex(item["transcript_hex"].str());
    const uint32_t code = codeOf(crypto, t);
    CHECK(codeText(code) == item["code_text"].str());
    CHECK(code < kCodeModulus);
  }
}

// --- The board, end to end, against the phone's vector messages ------------------------

TEST(happy_path_from_the_vectors) {
  Board board;
  const MiniJson::Value& bodies = happy()["bodies"];
  const Bytes commit = unb64(bodies["pair_request"]["commit"].str());
  PairAnswer answer;
  CHECK(board.pair(commit, answer) == Error::Ok);
  CHECK(std::string(answer.pairId) == bodies["pair_answer"]["pair_id"].str());
  CHECK(b64(answer.boardPub, kPointBytes) == bodies["pair_answer"]["board_pub"].str());
  CHECK(b64(answer.nb, kNonceBytes) == bodies["pair_answer"]["nb"].str());
  CHECK(board.status(answer.pairId) == Status::Pending);
  CHECK(board.random.position == board.random.bytes.size());
  CHECK(board.core.pairBudget() == kPairBudget - 1);

  uint32_t shown = 1;
  CHECK(!board.core.shownCode(shown));
  CHECK(shown == 0);
  CHECK(board.crypto.ecdhCalls == 0);

  const MiniJson::Value& reveal = bodies["reveal_request"];
  CHECK(board.reveal(reveal["pair_id"].str(), unb64(reveal["app_pub"].str()), unb64(reveal["na"].str())) == Error::Ok);
  CHECK(board.core.shownCode(shown));
  CHECK(codeText(shown) == happy()["code_text"].str());
  CHECK(board.core.secretsWipedForPhase());
  CHECK(board.status(answer.pairId) == Status::Pending);

  board.clock.advance(kPressGuardMs);
  CHECK(board.pressNow() == PressResult::Confirmed);
  CHECK(board.status(answer.pairId) == Status::Confirmed);
  CHECK(!board.core.shownCode(shown));
  CHECK(board.core.secretsWipedForPhase());

  const MiniJson::Value& session = bodies["session_request"];
  CHECK(session["schema_version"].u64() == 2);
  Bytes plain;
  CHECK(board.open(session["pair_id"].str(), unb64(session["nonce"].str()), unb64(session["ct"].str()), plain) == Error::Ok);
  CHECK(std::string(plain.begin(), plain.end()) == happy()["plaintext"].str());
  CHECK(board.status(answer.pairId) == Status::Used);
  CHECK(board.core.allSecretsZero());
  CHECK(!board.core.hasActivePairing());
  CHECK(board.core.pairBudget() == 0);  // pairing mode is over
}

TEST(board_redraws_an_out_of_range_scalar) {
  Board board(fromHex(vectors()["keygen_redraw"]["board_random_hex"].str()));
  PairAnswer answer;
  CHECK(board.pair(hv("commit_hex"), answer) == Error::Ok);
  CHECK(toHex(answer.boardPub, kPointBytes) == vectors()["keygen_redraw"]["expected_board_pub_hex"].str());
  CHECK(std::string(answer.pairId) == happy()["pair_id"].str());
  CHECK(board.crypto.scalarCalls == 3);
}

TEST(board_gives_up_after_eight_bad_scalars_or_no_randomness) {
  Bytes eightBad;
  const Bytes n = fromHex("ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
  for (int i = 0; i < kMaxScalarDraws; ++i) eightBad.insert(eightBad.end(), n.begin(), n.end());
  eightBad.insert(eightBad.end(), 64, 0x11);
  Board board(eightBad);
  PairAnswer answer;
  CHECK(board.pair(hv("commit_hex"), answer) == Error::Internal);
  CHECK(!board.core.hasActivePairing());
  CHECK(board.core.allSecretsZero());
  CHECK(answer.pairId[0] == '\0');
  CHECK(board.core.pairBudget() == kPairBudget);  // not answered: not spent

  Board empty(Bytes{});
  CHECK(empty.pair(hv("commit_hex"), answer) == Error::Internal);
  CHECK(!empty.core.hasActivePairing());

  Board shortRandom(hv("board_private_hex"));
  CHECK(shortRandom.pair(hv("commit_hex"), answer) == Error::Internal);
  CHECK(shortRandom.core.allSecretsZero());
}

// --- Man in the middle -------------------------------------------------------------------

TEST(a_relaying_attacker_shows_different_codes_on_each_side) {
  const MiniJson::Value& m = vectors()["mitm"];
  Board board;
  PairAnswer answer;
  CHECK(board.pair(fromHex(m["attacker_board_side_commit_hex"].str()), answer) == Error::Ok);
  CHECK(board.reveal(answer.pairId, fromHex(m["attacker_board_side_pub_hex"].str()),
                     fromHex(m["attacker_board_side_na_hex"].str())) == Error::Ok);
  uint32_t boardCode = 0;
  CHECK(board.core.shownCode(boardCode));
  CHECK(codeText(boardCode) == m["board_leg_code_text"].str());

  PairingHost::Crypto crypto;
  const Bytes phoneLeg = fromHex(m["phone_leg_transcript_hex"].str());
  const Bytes expected = transcriptOf(uid(), hv("app_pub_hex").data(), fromHex(m["attacker_phone_side_pub_hex"].str()).data(),
                                      hv("na_hex").data(), fromHex(m["attacker_phone_side_nb_hex"].str()).data());
  CHECK(phoneLeg == expected);
  const uint32_t phoneCode = codeOf(crypto, phoneLeg);
  CHECK(codeText(phoneCode) == m["phone_leg_code_text"].str());
  CHECK(phoneCode != boardCode);
}

TEST(an_attacker_who_relays_the_phones_commitment_cannot_reveal_its_own_key) {
  const MiniJson::Value& m = vectors()["mitm"];
  Board board;
  PairAnswer answer;
  CHECK(board.pair(hv("commit_hex"), answer) == Error::Ok);
  CHECK(board.reveal(answer.pairId, fromHex(m["attacker_board_side_pub_hex"].str()), hv("na_hex")) == Error::Refused);
  CHECK(board.status(answer.pairId) == Status::Refused);
  CHECK(board.crypto.ecdhCalls == 0);
  CHECK(board.core.allSecretsZero());
  uint32_t code = 0;
  CHECK(!board.core.shownCode(code));
}

TEST(the_commitment_binds_every_revealed_byte) {
  PairingHost::Crypto crypto;
  const Bytes pub = hv("app_pub_hex");
  const Bytes na = hv("na_hex");
  const Bytes commit = hv("commit_hex");
  int verified = 0;
  for (size_t i = 0; i < pub.size() + na.size(); ++i) {
    Bytes p = pub;
    Bytes n = na;
    if (i < p.size()) {
      p[i] ^= 0x80;
    } else {
      n[i - p.size()] ^= 0x01;
    }
    uint8_t c[kDigestBytes];
    computeCommitment(crypto, p.data(), n.data(), c);
    if (constantTimeEqual(c, commit.data(), kDigestBytes)) ++verified;
  }
  CHECK(verified == 0);
}

TEST(without_the_commitment_an_attacker_could_grind_matching_codes) {
  // Once the phone's key and nonce are known, grinding Nb finds a code in about
  // 10^4 tries. The commitment makes the attacker fix Nb before it learns them.
  const MiniJson::Value& m = vectors()["mitm"];
  PairingHost::Crypto crypto;
  const uint32_t target = codeOf(crypto, fromHex(m["board_leg_transcript_hex"].str()));
  Bytes phoneLeg = fromHex(m["phone_leg_transcript_hex"].str());
  const size_t end = phoneLeg.size();
  int tries = 0;
  bool found = false;
  for (uint32_t i = 0; i < 200000 && !found; ++i) {
    phoneLeg[end - 4] = static_cast<uint8_t>(i >> 24);
    phoneLeg[end - 3] = static_cast<uint8_t>(i >> 16);
    phoneLeg[end - 2] = static_cast<uint8_t>(i >> 8);
    phoneLeg[end - 1] = static_cast<uint8_t>(i);
    ++tries;
    found = codeOf(crypto, phoneLeg) == target;
  }
  CHECK(found);
  std::printf("  (grinding without a commitment matched the codes after %d tries)\n", tries);
}

// --- Abort-and-retry grinding (review B2) --------------------------------------------------

// The reviewer's attack: act as the phone, compute the board's code from each
// answer before revealing, and send a new pair request until the code is the
// one wanted. Returns the answers the board gave before refusing.
int grind(Board& board, Phone& attacker, uint32_t wanted, bool& hit, int maxTries) {
  int answers = 0;
  hit = false;
  for (int i = 0; i < maxTries && !hit; ++i) {
    PairAnswer answer;
    const Error error = board.core.pair(attacker.commit, sizeof(attacker.commit), answer);
    board.waitPairInterval();
    if (error == Error::NeedsButton) break;
    if (error != Error::Ok) continue;
    ++answers;
    hit = attacker.codeFor(answer) == wanted;
    uint32_t shown = 0;
    CHECK(!board.core.shownCode(shown));  // nothing on the LEDs while grinding
  }
  return answers;
}

TEST(abort_and_retry_grinding_is_capped_at_three_answers_per_press) {
  PairingHost::Crypto crypto;
  PairingHost::SystemRandom random;
  PairingHost::ManualClock clock;
  Board board;  // for its helpers; the core below uses real randomness
  Core core(crypto, random, clock);
  core.setHardwareUid(uid().data(), uid().size());
  core.grantFromBoot(ResetReason::PowerOn);
  Phone attacker;
  CHECK(attacker.start());

  // Without a press the attacker gets 3 answers, then nothing more, ever.
  int total = 0;
  bool hit = false;
  for (int round = 0; round < 3; ++round) {
    for (int i = 0; i < 20000; ++i) {
      PairAnswer answer;
      const Error error = core.pair(attacker.commit, sizeof(attacker.commit), answer);
      clock.advance(kPairIntervalMs);
      if (error == Error::NeedsButton) break;
      CHECK(error == Error::Ok);
      ++total;
      hit = hit || attacker.codeFor(answer) == 1234;
    }
    // Hours pass, statuses are polled, reveals and sessions are tried: no refill.
    clock.advance(3600000);
    core.tick();
    const char* fakeId = "AAAAAAAAAAAAAAAAAAAAAA";
    core.status(fakeId, kPairIdChars);
    core.reveal(fakeId, kPairIdChars, attacker.pub, kPointBytes, attacker.na, kNonceBytes);
    CHECK(core.pairBudget() == 0);
  }
  CHECK(total == kPairBudget);
  std::printf("  (grind without a button press: %d answers in total)\n", total);

  // Each grant gives 3 answers, no more; presses give none.
  for (int grant = 0; grant < 10; ++grant) {
    CHECK(core.press(clock.now, clock.now) == PressResult::Ignored);
    CHECK(core.pairBudget() == 0);
    core.grantFromOwnerCommand();
    int answers = 0;
    for (int i = 0; i < 100; ++i) {
      PairAnswer answer;
      const Error error = core.pair(attacker.commit, sizeof(attacker.commit), answer);
      clock.advance(kPairIntervalMs);
      if (error == Error::NeedsButton) break;
      ++answers;
    }
    CHECK(answers == kPairBudget);
  }
  (void)board;
  (void)hit;
}

TEST(the_reviewers_grind_no_longer_reaches_a_chosen_code) {
  // Same attack through the vector board: 3 answers, then pair_needs_button.
  Board board;
  for (int i = 0; i < 40; ++i) board.addFreshRandom(static_cast<uint8_t>(i + 1));
  Phone attacker;
  CHECK(attacker.start());
  bool hit = false;
  const int answers = grind(board, attacker, 1234, hit, 20000);
  CHECK(answers == kPairBudget);
  PairAnswer answer;
  CHECK(board.core.pair(attacker.commit, sizeof(attacker.commit), answer) == Error::NeedsButton);
  CHECK(board.random.position == 3 * hv("board_random_hex").size());  // no key made after the budget
}

TEST(a_press_never_grants_and_confirms_only_a_visible_code) {
  Board board;
  board.core.cancel();  // budget 0
  CHECK(board.pressNow() == PressResult::Ignored);  // idle: nothing granted
  CHECK(board.core.pairBudget() == 0);
  board.core.grantFromOwnerCommand();
  CHECK(board.pressNow() == PressResult::Ignored);  // ready
  CHECK(board.core.pairBudget() == kPairBudget);
  PairAnswer answer;
  CHECK(board.pair(hv("commit_hex"), answer) == Error::Ok);
  board.clock.advance(5000);
  CHECK(board.pressNow() == PressResult::Ignored);  // waiting for a reveal
  CHECK(board.core.pairBudget() == kPairBudget - 1);
  CHECK(board.reveal(answer.pairId, hv("app_pub_hex"), hv("na_hex")) == Error::Ok);
  CHECK(board.status(answer.pairId) == Status::Pending);
  board.clock.advance(kPressGuardMs);
  CHECK(board.pressNow() == PressResult::Confirmed);
  CHECK(board.pressNow() == PressResult::Ignored);  // confirmed
  CHECK(board.core.pairBudget() == kPairBudget - 1);
}

TEST(a_hold_is_never_a_press) {
  Board board;
  const std::string id = driveHappy(board, 2);
  board.clock.advance(kPressGuardMs + 6000);
  const uint32_t down = board.clock.now - 5000;  // a 5 s hold, down well after the guard
  CHECK(board.core.press(down, board.clock.now) == PressResult::Ignored);
  CHECK(board.core.press(down, down + kMaxShortPressMs + 1) == PressResult::Ignored);
  CHECK(board.core.press(down, down - 1) == PressResult::Ignored);  // let go before it went down
  CHECK(board.core.press(board.clock.now, board.clock.now + 1) == PressResult::Ignored);  // in the future
  CHECK(board.status(id) == Status::Pending);
  CHECK(board.core.press(down, down + kMaxShortPressMs) == PressResult::Confirmed);
}

TEST(pair_answers_are_rate_limited_to_one_per_two_seconds) {
  Board board;
  board.addFreshRandom(0x01);
  const std::string first = driveHappy(board, 1);
  const size_t randomUsed = board.random.position;
  PairAnswer answer;
  board.clock.advance(kPairIntervalMs - 1);
  CHECK(board.pair(hv("commit_hex"), answer) == Error::RateLimited);
  CHECK(errorHttpStatus(Error::RateLimited) == 429);
  CHECK(board.random.position == randomUsed);  // no key made
  CHECK(board.status(first) == Status::Pending);  // not replaced
  CHECK(board.core.pairBudget() == kPairBudget - 1);
  board.clock.advance(1);
  CHECK(board.pair(hv("commit_hex"), answer) == Error::Ok);
  CHECK(board.status(first) == Status::Replaced);
}

TEST(the_budget_persists_across_replacement) {
  Board board;
  for (uint8_t i = 1; i <= 4; ++i) board.addFreshRandom(i);
  std::string ids[3];
  for (int i = 0; i < 3; ++i) {
    PairAnswer answer;
    CHECK(board.pair(hv("commit_hex"), answer) == Error::Ok);
    ids[i] = answer.pairId;
    board.waitPairInterval();
  }
  CHECK(board.status(ids[1]) == Status::Replaced);
  CHECK(board.status(ids[2]) == Status::Pending);
  const size_t randomUsed = board.random.position;
  PairAnswer answer;
  CHECK(board.pair(hv("commit_hex"), answer) == Error::NeedsButton);
  CHECK(errorHttpStatus(Error::NeedsButton) == 409);
  CHECK(board.random.position == randomUsed);
  // With the budget spent, the request ends the unconfirmed pairing it found.
  CHECK(board.status(ids[2]) == Status::Replaced);
  CHECK(board.reveal(ids[2], hv("app_pub_hex"), hv("na_hex")) == Error::Replaced);
  CHECK(!board.core.hasActivePairing());
}

TEST(the_budget_is_granted_only_by_a_physical_action_and_does_not_lapse) {
  PairingHost::Crypto crypto;
  PairingHost::ScriptedRandom random;
  PairingHost::ManualClock clock;
  random.bytes = hv("board_random_hex");
  Core core(crypto, random, clock);
  core.setHardwareUid(uid().data(), uid().size());
  CHECK(core.pairBudget() == 0);  // nothing until a physical action
  CHECK(!core.pairReady());
  CHECK(core.display() == Display::Idle);
  PairAnswer answer;
  const Bytes commit = hv("commit_hex");
  CHECK(core.pair(commit.data(), commit.size(), answer) == Error::NeedsButton);
  CHECK(core.press(clock.now, clock.now) == PressResult::Ignored);
  CHECK(core.pairBudget() == 0);
  core.grantFromOwnerCommand();
  CHECK(core.pairBudget() == kPairBudget);
  CHECK(core.pairReady());
  CHECK(core.display() == Display::Ready);
  clock.advance(24u * 3600u * 1000u);  // a first-time user may take a day
  core.tick();
  CHECK(core.pairBudget() == kPairBudget);
  CHECK(core.pairReady());
  CHECK(core.pair(commit.data(), commit.size(), answer) == Error::Ok);
  CHECK(!core.pairReady());  // a pairing in progress
  core.cancel();  // the hotspot closed
  CHECK(core.pairBudget() == 0);
  CHECK(!core.pairReady());
}

TEST(after_a_used_pairing_a_new_one_needs_the_button) {
  Board board;
  board.addFreshRandom(0x08);
  const std::string first = driveHappy(board, 3);
  Bytes plain;
  CHECK(board.open(first, hv("gcm_nonce_hex"), hv("ct_with_tag_hex"), plain) == Error::Ok);
  board.waitPairInterval();
  PairAnswer second;
  CHECK(board.pair(hv("commit_hex"), second) == Error::NeedsButton);
  CHECK(board.pressNow() == PressResult::Ignored);  // a press grants nothing
  CHECK(board.pair(hv("commit_hex"), second) == Error::NeedsButton);
  board.core.grantFromOwnerCommand();  // a re-arm (in the field: unplug and plug back in)
  CHECK(board.pair(hv("commit_hex"), second) == Error::Ok);
  CHECK(board.status(first) == Status::Used);
}

// --- Press timing (review S1) ----------------------------------------------------------------

TEST(a_press_counts_by_when_the_button_went_down) {
  Board board;
  PairAnswer answer;
  CHECK(board.pair(hv("commit_hex"), answer) == Error::Ok);
  CHECK(board.reveal(answer.pairId, hv("app_pub_hex"), hv("na_hex")) == Error::Ok);
  const uint32_t codeAt = board.clock.now;
  board.clock.advance(5000);
  CHECK(board.pressDown(codeAt - 100) == PressResult::Ignored);   // went down before the code
  CHECK(board.pressDown(codeAt + kPressGuardMs - 1) == PressResult::Ignored);
  CHECK(board.pressDown(board.clock.now + 1) == PressResult::Ignored);  // in the future
  CHECK(board.status(answer.pairId) == Status::Pending);
  CHECK(board.pressDown(codeAt + kPressGuardMs) == PressResult::Confirmed);
}

TEST(a_press_that_began_before_the_code_appeared_does_not_count) {
  Board board;
  board.addFreshRandom(0x02);
  const std::string first = driveHappy(board, 1);
  board.waitPairInterval();
  const uint32_t downAt = board.clock.now;  // held down across the replacement
  PairAnswer second;
  CHECK(board.pair(hv("commit_hex"), second) == Error::Ok);
  CHECK(board.status(first) == Status::Replaced);
  CHECK(board.reveal(second.pairId, hv("app_pub_hex"), hv("na_hex")) == Error::Ok);
  board.clock.advance(kInterruptedMs + kPressGuardMs + 500);
  CHECK(board.pressDown(downAt) == PressResult::Ignored);
  CHECK(board.status(second.pairId) == Status::Pending);
  CHECK(board.pressNow() == PressResult::Confirmed);  // a new, deliberate press
}

// --- Bad reveals and bad points ----------------------------------------------------------

TEST(reveals_that_do_not_match_the_commitment_end_the_pairing) {
  for (const MiniJson::Value& item : vectors()["bad_reveals"].items) {
    Board board;
    PairAnswer answer;
    CHECK(board.pair(hv("commit_hex"), answer) == Error::Ok);
    CHECK(board.reveal(answer.pairId, fromHex(item["app_pub_hex"].str()), fromHex(item["na_hex"].str())) == Error::Refused);
    CHECK(board.status(answer.pairId) == Status::Refused);
    CHECK(board.crypto.ecdhCalls == 0);
    CHECK(board.core.allSecretsZero());
    CHECK(board.reveal(answer.pairId, hv("app_pub_hex"), hv("na_hex")) == Error::Refused);
    CHECK(board.crypto.ecdhCalls == 0);
  }
}

TEST(invalid_points_are_refused_even_when_committed_to) {
  PairingHost::Crypto oracle;
  for (const MiniJson::Value& item : vectors()["invalid_points"].items) {
    const Bytes point = fromHex(item["hex"].str());
    CHECK(!hasPointShape(point.data(), point.size()) || item["refused_by"].str() == "curve");
    if (point.size() == kPointBytes) {
      CHECK(!hasPointShape(point.data(), point.size()) || !oracle.validatePublicKey(point.data()));
      uint8_t z[kCoordinateBytes];
      CHECK(!oracle.ecdhSharedX(hv("board_private_hex").data(), point.data(), z));
    }
    Board board;
    PairAnswer answer;
    CHECK(board.pair(commitOver(board.crypto, point, hv("na_hex")), answer) == Error::Ok);
    CHECK(board.reveal(answer.pairId, point, hv("na_hex")) == Error::Refused);
    CHECK(board.status(answer.pairId) == Status::Refused);
    CHECK(board.crypto.ecdhCalls == 0);
    CHECK(board.core.allSecretsZero());
  }
  // The canonical twin of the x + p case is a valid point.
  const Bytes small = fromHex(vectors()["small_x_valid_point_hex"].str());
  CHECK(hasPointShape(small.data(), small.size()));
  CHECK(oracle.validatePublicKey(small.data()));

  Board board;
  PairAnswer answer;
  CHECK(board.pair(commitOver(board.crypto, hv("board_pub_hex"), hv("na_hex")), answer) == Error::Ok);
  CHECK(board.reveal(answer.pairId, hv("board_pub_hex"), hv("na_hex")) == Error::Refused);
  Board shortNa;
  // One value: iterators of two separate temporaries do not make a range.
  const Bytes na = hv("na_hex");
  const Bytes na15(na.begin(), na.begin() + 15);
  CHECK(shortNa.pair(commitOver(shortNa.crypto, hv("app_pub_hex"), na15), answer) == Error::Ok);
  CHECK(shortNa.reveal(answer.pairId, hv("app_pub_hex"), na15) == Error::Refused);
}

// --- Bad sessions ---------------------------------------------------------------------------

TEST(bad_sessions_never_release_plaintext_and_the_third_failed_tag_ends_the_pairing) {
  for (const MiniJson::Value& item : vectors()["bad_sessions"].items) {
    Board board;
    const std::string id = driveHappy(board, 3);
    CHECK(!id.empty());
    const Bytes nonce = fromHex(item["nonce_hex"].str());
    const Bytes ct = fromHex(item["ct_with_tag_hex"].str());
    const bool shape = item["refused_by"].str() == "shape";
    Bytes plain;
    for (uint8_t attempt = 1; attempt <= kMaxFailedOpens; ++attempt) {
      const Error error = board.open(id, nonce, ct, plain);
      CHECK(plain.empty());
      if (shape) {
        CHECK(error == Error::BadRequest);
        CHECK(board.status(id) == Status::Confirmed);
      } else if (attempt < kMaxFailedOpens) {
        CHECK(error == Error::OpenFailed);
        CHECK(board.status(id) == Status::Confirmed);
      } else {
        CHECK(error == Error::Refused);
        CHECK(board.status(id) == Status::Refused);
        CHECK(board.core.allSecretsZero());
      }
    }
    if (shape) {
      CHECK(board.crypto.openCalls == 0);
      CHECK(board.open(id, hv("gcm_nonce_hex"), hv("ct_with_tag_hex"), plain) == Error::Ok);
    } else {
      const int opensBefore = board.crypto.openCalls;
      CHECK(board.open(id, hv("gcm_nonce_hex"), hv("ct_with_tag_hex"), plain) == Error::Refused);
      CHECK(board.crypto.openCalls == opensBefore);
    }
  }
}

TEST(reviewer_attack_a_sniffers_junk_session_does_not_end_the_pairing) {
  Board board;
  const std::string id = driveHappy(board, 3);
  // The pair_id travels in the clear; one junk /session used to end it.
  Bytes junk(64, 0x5a);
  Bytes plain;
  CHECK(board.open(id, hv("gcm_nonce_hex"), junk, plain) == Error::OpenFailed);
  CHECK(errorHttpStatus(Error::OpenFailed) == 400);
  CHECK(board.open(id, Bytes(kGcmNonceBytes, 0x01), junk, plain) == Error::OpenFailed);
  CHECK(board.status(id) == Status::Confirmed);
  CHECK(plain.empty());
  CHECK(board.open(id, hv("gcm_nonce_hex"), hv("ct_with_tag_hex"), plain) == Error::Ok);
  CHECK(std::string(plain.begin(), plain.end()) == happy()["plaintext"].str());
  CHECK(board.status(id) == Status::Used);
}

TEST(a_failed_open_leaves_no_plaintext_in_the_buffer) {
  Board board;
  const std::string id = driveHappy(board, 3);
  Bytes ct = hv("ct_with_tag_hex");
  ct.back() ^= 0x01;
  Bytes out(kMaxPlaintextBytes, 0xAA);
  size_t length = 7;
  const Bytes nonce = hv("gcm_nonce_hex");
  CHECK(board.core.openSession(id.data(), id.size(), nonce.data(), nonce.size(), ct.data(), ct.size(), out.data(),
                               out.size(), length) == Error::OpenFailed);
  CHECK(length == 0);
  bool zero = true;
  for (size_t i = 0; i < ct.size() - kTagBytes; ++i) zero = zero && out[i] == 0;
  CHECK(zero);
}

TEST(oversized_or_unbuffered_sessions_are_refused_without_decrypting) {
  Board board;
  const std::string id = driveHappy(board, 3);
  Bytes huge(kMaxPlaintextBytes + kTagBytes + 1, 0x00);
  Bytes plain;
  CHECK(board.open(id, hv("gcm_nonce_hex"), huge, plain) == Error::BadRequest);
  CHECK(board.crypto.openCalls == 0);
  CHECK(board.status(id) == Status::Confirmed);

  Board small;
  const std::string id2 = driveHappy(small, 3);
  const Bytes ct = hv("ct_with_tag_hex");
  const Bytes nonce = hv("gcm_nonce_hex");
  uint8_t out[8];
  size_t length = 0;
  CHECK(small.core.openSession(id2.data(), id2.size(), nonce.data(), nonce.size(), ct.data(), ct.size(), out, sizeof(out),
                               length) == Error::BadRequest);
  CHECK(small.crypto.openCalls == 0);
}

// --- Order, replays and duplicates ---------------------------------------------------------

TEST(a_session_opens_once) {
  Board board;
  const std::string id = driveHappy(board, 3);
  Bytes plain;
  CHECK(board.open(id, hv("gcm_nonce_hex"), hv("ct_with_tag_hex"), plain) == Error::Ok);
  CHECK(board.open(id, hv("gcm_nonce_hex"), hv("ct_with_tag_hex"), plain) == Error::Used);
  CHECK(plain.empty());
  CHECK(board.crypto.openCalls == 1);
  CHECK(board.status(id) == Status::Used);
  CHECK(board.reveal(id, hv("app_pub_hex"), hv("na_hex")) == Error::Used);
}

TEST(no_payload_is_decrypted_before_the_press) {
  Board board;
  PairAnswer answer;
  CHECK(board.pair(hv("commit_hex"), answer) == Error::Ok);
  Bytes plain;
  CHECK(board.open(answer.pairId, hv("gcm_nonce_hex"), hv("ct_with_tag_hex"), plain) == Error::NotConfirmed);
  CHECK(board.reveal(answer.pairId, hv("app_pub_hex"), hv("na_hex")) == Error::Ok);
  CHECK(board.open(answer.pairId, hv("gcm_nonce_hex"), hv("ct_with_tag_hex"), plain) == Error::NotConfirmed);
  CHECK(board.crypto.openCalls == 0);
  CHECK(board.status(answer.pairId) == Status::Pending);
  board.clock.advance(kPressGuardMs);
  CHECK(board.pressNow() == PressResult::Confirmed);
  CHECK(board.open(answer.pairId, hv("gcm_nonce_hex"), hv("ct_with_tag_hex"), plain) == Error::Ok);
}

TEST(a_repeated_reveal_is_harmless_and_a_different_one_changes_nothing) {
  Board board;
  const std::string id = driveHappy(board, 2);
  uint32_t before = 0;
  CHECK(board.core.shownCode(before));
  CHECK(board.reveal(id, hv("app_pub_hex"), hv("na_hex")) == Error::Ok);  // HTTP retry
  const MiniJson::Value& m = vectors()["mitm"];
  CHECK(board.reveal(id, fromHex(m["attacker_board_side_pub_hex"].str()), fromHex(m["attacker_board_side_na_hex"].str())) ==
        Error::AlreadyRevealed);
  // Same app_pub, different Na.
  Bytes otherNa = hv("na_hex");
  otherNa[15] ^= 0x01;
  CHECK(board.reveal(id, hv("app_pub_hex"), otherNa) == Error::AlreadyRevealed);
  CHECK(board.reveal(id, Bytes(3, 0), Bytes(1, 0)) == Error::AlreadyRevealed);
  uint32_t after = 0;
  CHECK(board.core.shownCode(after));
  CHECK(before == after);
  CHECK(board.crypto.ecdhCalls == 1);
  CHECK(board.status(id) == Status::Pending);
}

TEST(press_counts_only_while_the_code_is_shown_and_after_the_guard) {
  Board board;
  PairAnswer answer;
  CHECK(board.pair(hv("commit_hex"), answer) == Error::Ok);
  CHECK(board.reveal(answer.pairId, hv("app_pub_hex"), hv("na_hex")) == Error::Ok);
  board.clock.advance(kPressGuardMs - 1);
  CHECK(board.pressNow() == PressResult::Ignored);
  CHECK(board.status(answer.pairId) == Status::Pending);
  board.clock.advance(1);
  CHECK(board.pressNow() == PressResult::Confirmed);
  CHECK(board.pressNow() == PressResult::Ignored);
  CHECK(board.status(answer.pairId) == Status::Confirmed);
}

TEST(unknown_and_malformed_pair_ids_are_unknown) {
  Board board;
  const std::string id = driveHappy(board, 1);
  const char* bad[] = {"", "short", "wMHCw8TFxsfIycrLzM3Oz", "wMHCw8TFxsfIycrLzM3Ozw0", "wMHCw8TFxsfIycrLzM3Oz=",
                       "AAAAAAAAAAAAAAAAAAAAAA"};
  for (const char* other : bad) {
    CHECK(board.reveal(other, hv("app_pub_hex"), hv("na_hex")) == Error::UnknownPair);
    CHECK(board.status(other) == Status::None);
  }
  CHECK(board.core.reveal(nullptr, 0, nullptr, 0, nullptr, 0) == Error::UnknownPair);
  CHECK(board.core.status(nullptr, kPairIdChars) == Status::None);
  // The right id with one byte too many (length counts, not a terminator).
  CHECK(board.core.status(id.c_str(), id.size() + 1) == Status::None);
  CHECK(board.status(id) == Status::Pending);
}

TEST(a_malformed_pair_request_does_not_replace_a_pending_pairing) {
  Board board;
  const std::string id = driveHappy(board, 2);
  board.waitPairInterval();
  PairAnswer answer;
  const Bytes shortCommit(31, 0x01);
  CHECK(board.pair(shortCommit, answer) == Error::BadRequest);
  CHECK(board.core.pair(nullptr, 32, answer) == Error::BadRequest);
  CHECK(board.status(id) == Status::Pending);
  CHECK(board.core.pairBudget() == kPairBudget - 1);
  uint32_t code = 0;
  CHECK(board.core.shownCode(code));
}

// --- Replacement -----------------------------------------------------------------------------

TEST(a_new_request_replaces_a_pairing_waiting_for_its_reveal) {
  Board board;
  board.addFreshRandom(0x01);
  const std::string first = driveHappy(board, 1);
  board.waitPairInterval();
  PairAnswer second;
  CHECK(board.pair(hv("commit_hex"), second) == Error::Ok);
  CHECK(first != second.pairId);
  CHECK(board.status(first) == Status::Replaced);
  CHECK(board.reveal(first, hv("app_pub_hex"), hv("na_hex")) == Error::Replaced);
  Bytes plain;
  CHECK(board.open(first, hv("gcm_nonce_hex"), hv("ct_with_tag_hex"), plain) == Error::Replaced);
  CHECK(board.status(second.pairId) == Status::Pending);
}

TEST(a_request_while_a_code_is_shown_ends_it_and_needs_the_button) {
  Board board;
  board.addFreshRandom(0x02);
  const std::string first = driveHappy(board, 2);
  board.clock.advance(kPressGuardMs + 500);
  const size_t randomUsed = board.random.position;
  PairAnswer second;
  CHECK(board.pair(hv("commit_hex"), second) == Error::NeedsButton);
  CHECK(board.random.position == randomUsed);  // no new code made
  CHECK(board.status(first) == Status::Replaced);
  CHECK(board.core.pairBudget() == 0);
  uint32_t code = 0;
  CHECK(!board.core.shownCode(code));
  CHECK(board.core.display() == Display::Interrupted);
  CHECK(board.pressNow() == PressResult::Ignored);  // idle: nothing
  CHECK(board.status(first) == Status::Replaced);
  CHECK(board.pair(hv("commit_hex"), second) == Error::NeedsButton);
  board.core.grantFromOwnerCommand();
  CHECK(board.pair(hv("commit_hex"), second) == Error::Ok);
}

TEST(a_confirmed_pairing_holds_the_board_for_its_send_window_only) {
  Board board;
  board.addFreshRandom(0x04);
  const std::string first = driveHappy(board, 3);
  const size_t randomUsed = board.random.position;
  PairAnswer second;
  CHECK(board.pair(hv("commit_hex"), second) == Error::Busy);
  CHECK(board.random.position == randomUsed);
  CHECK(board.status(first) == Status::Confirmed);
  board.clock.advance(kSendWindowMs - 1);
  CHECK(board.pair(hv("commit_hex"), second) == Error::Busy);
  board.clock.advance(1);
  // The send window ran out after a code was shown: a new code needs a new grant.
  CHECK(board.pair(hv("commit_hex"), second) == Error::NeedsButton);
  CHECK(board.status(first) == Status::Expired);
  CHECK(board.core.pairBudget() == 0);
  board.core.grantFromOwnerCommand();
  CHECK(board.pair(hv("commit_hex"), second) == Error::Ok);
}

TEST(a_new_pairing_never_reuses_the_last_pair_id) {
  Board board;
  const std::string first = driveHappy(board, 1);
  board.addRandom(hv("board_random_hex"));
  board.waitPairInterval();
  PairAnswer second;
  CHECK(board.pair(hv("commit_hex"), second) == Error::Internal);
  CHECK(board.status(first) == Status::Replaced);
  CHECK(!board.core.hasActivePairing());
}

// --- Timeouts -----------------------------------------------------------------------------------

TEST(the_reveal_must_come_within_30_seconds) {
  Board early;
  PairAnswer answer;
  CHECK(early.pair(hv("commit_hex"), answer) == Error::Ok);
  early.clock.advance(kRevealWindowMs - 1);
  CHECK(early.reveal(answer.pairId, hv("app_pub_hex"), hv("na_hex")) == Error::Ok);

  Board late;
  CHECK(late.pair(hv("commit_hex"), answer) == Error::Ok);
  late.clock.advance(kRevealWindowMs);
  CHECK(late.reveal(answer.pairId, hv("app_pub_hex"), hv("na_hex")) == Error::Expired);
  CHECK(late.status(answer.pairId) == Status::Expired);
  CHECK(late.crypto.ecdhCalls == 0);
  CHECK(late.core.allSecretsZero());
}

TEST(the_press_must_come_within_120_seconds) {
  Board board;
  const std::string id = driveHappy(board, 2);
  board.clock.advance(kPressWindowMs - 1);
  board.core.tick();
  CHECK(board.status(id) == Status::Pending);
  board.clock.advance(1);
  board.core.tick();
  CHECK(board.status(id) == Status::Expired);
  CHECK(board.pressNow() != PressResult::Confirmed);
  uint32_t code = 0;
  CHECK(!board.core.shownCode(code));
  CHECK(board.core.allSecretsZero());
}

TEST(the_session_must_come_within_5_minutes_of_the_press) {
  Board early;
  const std::string id = driveHappy(early, 3);
  early.clock.advance(kSendWindowMs - 1);
  Bytes plain;
  CHECK(early.open(id, hv("gcm_nonce_hex"), hv("ct_with_tag_hex"), plain) == Error::Ok);

  Board late;
  const std::string id2 = driveHappy(late, 3);
  late.clock.advance(kSendWindowMs);
  CHECK(late.open(id2, hv("gcm_nonce_hex"), hv("ct_with_tag_hex"), plain) == Error::Expired);
  CHECK(late.crypto.openCalls == 0);
  CHECK(late.core.allSecretsZero());
}

TEST(windows_survive_the_millis_wrap) {
  Board board;
  board.clock.now = 0xFFFFFFFFu - 10000u;
  board.core.grantFromOwnerCommand();  // the clock jumped
  PairAnswer answer;
  CHECK(board.pair(hv("commit_hex"), answer) == Error::Ok);
  board.clock.advance(20000);  // wraps
  CHECK(board.reveal(answer.pairId, hv("app_pub_hex"), hv("na_hex")) == Error::Ok);
  board.clock.advance(kPressGuardMs);
  CHECK(board.pressNow() == PressResult::Confirmed);
  board.clock.advance(kSendWindowMs);
  board.core.tick();
  CHECK(board.status(answer.pairId) == Status::Expired);
}

TEST(a_window_expires_exactly_across_the_millis_wrap) {
  Board board;
  board.clock.now = 0xFFFFFFFFu - 1000u;  // the reveal window ends after the wrap
  board.core.grantFromOwnerCommand();  // the clock jumped
  PairAnswer answer;
  CHECK(board.pair(hv("commit_hex"), answer) == Error::Ok);
  board.clock.advance(kRevealWindowMs - 1);
  CHECK(board.clock.now < 0x80000000u);  // wrapped
  CHECK(board.status(answer.pairId) == Status::Pending);
  board.clock.advance(1);
  CHECK(board.reveal(answer.pairId, hv("app_pub_hex"), hv("na_hex")) == Error::Expired);
  CHECK(board.status(answer.pairId) == Status::Expired);
  // The rate limit is a difference too: 2 s after the wrap-straddling answer.
  board.addFreshRandom(0x10);
  PairAnswer next;
  CHECK(board.pair(hv("commit_hex"), next) == Error::Ok);
}

TEST(cancel_ends_and_wipes_any_pairing) {
  for (int stage = 1; stage <= 3; ++stage) {
    Board board;
    const std::string id = driveHappy(board, stage);
    CHECK(!board.core.allSecretsZero());
    board.core.cancel();
    CHECK(board.core.allSecretsZero());
    CHECK(board.status(id) == Status::Expired);
    CHECK(!board.core.hasActivePairing());
    CHECK(board.core.pairBudget() == 0);
  }
}

// --- Secrets ---------------------------------------------------------------------------------------

TEST(secrets_are_held_only_by_the_phase_that_needs_them) {
  Board board;
  CHECK(board.core.allSecretsZero());
  PairAnswer answer;
  CHECK(board.pair(hv("commit_hex"), answer) == Error::Ok);
  CHECK(!board.core.allSecretsZero());
  CHECK(board.core.secretsWipedForPhase());
  CHECK(board.reveal(answer.pairId, hv("app_pub_hex"), hv("na_hex")) == Error::Ok);
  CHECK(board.core.secretsWipedForPhase());
  board.clock.advance(kPressGuardMs);
  CHECK(board.pressNow() == PressResult::Confirmed);
  CHECK(board.core.secretsWipedForPhase());
  Bytes plain;
  CHECK(board.open(answer.pairId, hv("gcm_nonce_hex"), hv("ct_with_tag_hex"), plain) == Error::Ok);
  CHECK(board.core.allSecretsZero());
}

// --- Review 2: the press that re-arms, and the interrupted interval --------------------------

TEST(reviewer_attack_press_to_start_again_cannot_confirm_the_attackers_code) {
  // The attacker spends the 3 answers and reveals the last, so its digits are
  // on the LEDs; the honest phone is told to press the button.
  Board board;
  for (uint8_t i = 1; i <= 3; ++i) board.addFreshRandom(i);
  Phone attacker;
  CHECK(attacker.start());
  std::string last;
  Bytes attackerPub(attacker.pub, attacker.pub + kPointBytes);
  Bytes attackerNa(attacker.na, attacker.na + kNonceBytes);
  for (int i = 0; i < 3; ++i) {
    PairAnswer answer;
    CHECK(board.core.pair(attacker.commit, sizeof(attacker.commit), answer) == Error::Ok);
    last = answer.pairId;
    board.waitPairInterval();
  }
  CHECK(board.reveal(last, attackerPub, attackerNa) == Error::Ok);
  board.clock.advance(kPressGuardMs);
  uint32_t code = 0;
  CHECK(board.core.shownCode(code));  // the attacker's digits

  PairAnswer honest;
  CHECK(board.pair(hv("commit_hex"), honest) == Error::NeedsButton);
  CHECK(board.status(last) == Status::Replaced);  // the attacker's code is gone
  CHECK(!board.core.shownCode(code));
  board.clock.advance(500);
  CHECK(board.pressNow() == PressResult::Ignored);  // the person's press
  CHECK(board.status(last) == Status::Replaced);
  CHECK(board.core.pairBudget() == 0);
  Bytes plain;
  CHECK(board.open(last, Bytes(kGcmNonceBytes, 0), Bytes(32, 0), plain) == Error::Replaced);
}

TEST(reviewer_attack_press_to_start_again_after_an_unrevealed_last_answer) {
  // Variant: the attacker leaves its last pairing waiting; the budget-less
  // request ends it, so a later reveal cannot put its code up.
  Board board;
  for (uint8_t i = 1; i <= 3; ++i) board.addFreshRandom(i);
  std::string last;
  for (int i = 0; i < 3; ++i) {
    PairAnswer answer;
    CHECK(board.pair(hv("commit_hex"), answer) == Error::Ok);
    last = answer.pairId;
    board.waitPairInterval();
  }
  PairAnswer honest;
  CHECK(board.pair(hv("commit_hex"), honest) == Error::NeedsButton);
  CHECK(board.status(last) == Status::Replaced);
  CHECK(board.pressNow() == PressResult::Ignored);
  CHECK(board.reveal(last, hv("app_pub_hex"), hv("na_hex")) == Error::Replaced);
  uint32_t code = 0;
  CHECK(!board.core.shownCode(code));
}

TEST(reviewer_attack_a_code_swapped_in_during_the_interrupted_interval_cannot_be_confirmed) {
  Board board;
  board.addFreshRandom(0x01);
  const std::string honest = driveHappy(board, 1);  // the honest phone, waiting to reveal
  board.waitPairInterval();
  PairAnswer swap;
  CHECK(board.pair(hv("commit_hex"), swap) == Error::Ok);  // the attacker replaces it
  const uint32_t endedAt = board.clock.now;
  CHECK(board.status(honest) == Status::Replaced);
  CHECK(board.reveal(swap.pairId, hv("app_pub_hex"), hv("na_hex")) == Error::Ok);  // at once
  CHECK(board.core.display() == Display::Interrupted);
  uint32_t code = 0;
  CHECK(!board.core.shownCode(code));
  // Before the fix a press 2 s after the reveal confirmed a never-visible code.
  board.clock.advance(kPressGuardMs + 500);
  CHECK(board.pressNow() == PressResult::Ignored);
  CHECK(board.status(swap.pairId) == Status::Pending);
  board.clock.now = endedAt + kInterruptedMs - 1;
  CHECK(!board.core.shownCode(code));
  board.clock.now = endedAt + kInterruptedMs;
  CHECK(board.core.display() == Display::Code);
  CHECK(board.core.shownCode(code));
  board.clock.now = endedAt + kInterruptedMs + kPressGuardMs + 100;
  CHECK(board.pressDown(endedAt + kInterruptedMs + kPressGuardMs - 1) == PressResult::Ignored);
  CHECK(board.pressDown(endedAt + kInterruptedMs + kPressGuardMs) == PressResult::Confirmed);
}

TEST(refusal_and_expiry_show_interrupted_for_three_seconds) {
  Board board;
  PairAnswer answer;
  CHECK(board.pair(hv("commit_hex"), answer) == Error::Ok);
  CHECK(board.core.display() == Display::Waiting);
  CHECK(board.reveal(answer.pairId, hv("board_pub_hex"), hv("na_hex")) == Error::Refused);
  CHECK(board.core.display() == Display::Interrupted);
  board.clock.advance(kInterruptedMs - 1);
  CHECK(board.core.display() == Display::Interrupted);
  CHECK(board.pressNow() == PressResult::Ignored);  // interrupted
  board.clock.advance(1);
  CHECK(board.core.display() == Display::Ready);

  Board slow;
  CHECK(slow.pair(hv("commit_hex"), answer) == Error::Ok);
  slow.clock.advance(kRevealWindowMs);
  CHECK(slow.core.display() == Display::Interrupted);
  slow.clock.advance(kInterruptedMs);
  CHECK(slow.core.display() == Display::Ready);
}

TEST(display_follows_the_happy_flow) {
  Board board;
  CHECK(board.core.display() == Display::Ready);
  PairAnswer answer;
  CHECK(board.pair(hv("commit_hex"), answer) == Error::Ok);
  CHECK(board.core.display() == Display::Waiting);
  CHECK(board.reveal(answer.pairId, hv("app_pub_hex"), hv("na_hex")) == Error::Ok);
  CHECK(board.core.display() == Display::Code);
  board.clock.advance(kPressGuardMs);
  CHECK(board.pressNow() == PressResult::Confirmed);
  CHECK(board.core.display() == Display::Confirmed);
  Bytes plain;
  CHECK(board.open(answer.pairId, hv("gcm_nonce_hex"), hv("ct_with_tag_hex"), plain) == Error::Ok);
  CHECK(board.core.display() == Display::Idle);  // used: budget spent, not "interrupted"
}

TEST(changing_the_hardware_uid_ends_a_pairing_in_progress) {
  for (int stage = 1; stage <= 3; ++stage) {
    Board board;
    const std::string id = driveHappy(board, stage);
    CHECK(board.core.setHardwareUid(uid().data(), uid().size()));  // same ID: nothing changes
    CHECK(board.core.hasActivePairing());
    CHECK(board.core.setHardwareUid("AO_24DCC3A1B2C4", 15));
    CHECK(!board.core.hasActivePairing());
    CHECK(board.status(id) == Status::Expired);
    CHECK(board.core.allSecretsZero());
    CHECK(!board.core.setHardwareUid("", 0));
  }
}

// --- Review 3: one meaning for a press -------------------------------------------------------------

TEST(reviewer_attack_jammed_status_and_a_pair_during_the_code_then_the_confirming_press) {
  // The honest code is visible, the person tapped "They match" and is about to
  // press. The attacker jams the phone's polls and sends pair.
  Board board;
  for (uint8_t i = 1; i <= 3; ++i) board.addFreshRandom(i);
  const std::string honest = driveHappy(board, 2);
  board.clock.advance(kPressGuardMs + 300);
  board.waitPairInterval();
  PairAnswer answer;
  CHECK(board.pair(hv("commit_hex"), answer) == Error::NeedsButton);  // ends the honest code
  CHECK(board.status(honest) == Status::Replaced);
  CHECK(board.core.display() == Display::Interrupted);
  // The person's press lands now: before this fix it re-armed the budget.
  CHECK(board.pressNow() == PressResult::Ignored);
  CHECK(board.core.pairBudget() == 0);
  // The attacker tries to put its own digits up: refused, no key made.
  const size_t randomUsed = board.random.position;
  board.waitPairInterval();
  CHECK(board.pair(hv("commit_hex"), answer) == Error::NeedsButton);
  CHECK(board.random.position == randomUsed);
  // A second press, 117 s on: nothing to confirm.
  board.clock.advance(117000);
  CHECK(board.pressNow() == PressResult::Ignored);
  uint32_t code = 0;
  CHECK(!board.core.shownCode(code));
  CHECK(!board.core.hasActivePairing());
}

TEST(attacker_first_race_after_a_grant_with_an_extra_press) {
  // Attacker first: its code is up when the honest phone arrives.
  {
    Board board;
    for (uint8_t i = 1; i <= 3; ++i) board.addFreshRandom(i);
    Phone attacker;
    CHECK(attacker.start());
    PairAnswer a;
    CHECK(board.core.pair(attacker.commit, sizeof(attacker.commit), a) == Error::Ok);
    CHECK(board.reveal(a.pairId, Bytes(attacker.pub, attacker.pub + kPointBytes),
                       Bytes(attacker.na, attacker.na + kNonceBytes)) == Error::Ok);
    board.clock.advance(kPressGuardMs);
    PairAnswer h;
    CHECK(board.pair(hv("commit_hex"), h) == Error::NeedsButton);  // the honest phone
    CHECK(board.status(a.pairId) == Status::Replaced);
    CHECK(board.pressNow() == PressResult::Ignored);  // the extra press
    CHECK(board.core.pairBudget() == 0);
    uint32_t code = 0;
    CHECK(!board.core.shownCode(code));
  }
  // Honest first: the attacker's request replaces the honest one before its
  // reveal; the honest phone sees "replaced"; the extra press confirms nothing
  // during "interrupted".
  {
    Board board;
    for (uint8_t i = 1; i <= 3; ++i) board.addFreshRandom(i);
    const std::string honest = driveHappy(board, 1);
    board.waitPairInterval();
    Phone attacker;
    CHECK(attacker.start());
    PairAnswer a;
    CHECK(board.core.pair(attacker.commit, sizeof(attacker.commit), a) == Error::Ok);
    CHECK(board.status(honest) == Status::Replaced);
    CHECK(board.reveal(a.pairId, Bytes(attacker.pub, attacker.pub + kPointBytes),
                       Bytes(attacker.na, attacker.na + kNonceBytes)) == Error::Ok);
    board.clock.advance(kPressGuardMs + 500);
    CHECK(board.pressNow() == PressResult::Ignored);
    CHECK(board.status(a.pairId) == Status::Pending);
  }
}

TEST(a_press_in_every_display_state) {
  int covered = 0;
  // Idle
  {
    Board board;
    board.core.cancel();
    CHECK(board.core.display() == Display::Idle);
    CHECK(board.pressNow() == PressResult::Ignored);
    CHECK(board.core.pairBudget() == 0);
    ++covered;
  }
  // Ready
  {
    Board board;
    CHECK(board.core.display() == Display::Ready);
    CHECK(board.pressNow() == PressResult::Ignored);
    CHECK(board.core.pairBudget() == kPairBudget);
    ++covered;
  }
  // Waiting
  {
    Board board;
    const std::string id = driveHappy(board, 1);
    board.clock.advance(10000);
    CHECK(board.core.display() == Display::Waiting);
    CHECK(board.pressNow() == PressResult::Ignored);
    CHECK(board.core.pairBudget() == kPairBudget - 1);
    ++covered;
  }
  // Interrupted (a new pairing waiting underneath, and with a code revealed underneath)
  {
    Board board;
    board.addFreshRandom(0x01);
    driveHappy(board, 1);
    board.waitPairInterval();
    PairAnswer second;
    CHECK(board.pair(hv("commit_hex"), second) == Error::Ok);
    CHECK(board.reveal(second.pairId, hv("app_pub_hex"), hv("na_hex")) == Error::Ok);
    board.clock.advance(kInterruptedMs - 1);
    CHECK(board.core.display() == Display::Interrupted);
    CHECK(board.pressNow() == PressResult::Ignored);
    CHECK(board.core.pairBudget() == kPairBudget - 2);
    ++covered;
  }
  // Code, < 2 s and >= 2 s
  {
    Board board;
    const std::string id = driveHappy(board, 2);
    CHECK(board.core.display() == Display::Code);
    board.clock.advance(kPressGuardMs - 1);
    CHECK(board.pressNow() == PressResult::Ignored);
    board.clock.advance(1);
    CHECK(board.pressNow() == PressResult::Confirmed);
    CHECK(board.core.pairBudget() == kPairBudget - 1);
    ++covered;
    // Confirmed
    CHECK(board.core.display() == Display::Confirmed);
    CHECK(board.pressNow() == PressResult::Ignored);
    CHECK(board.core.pairBudget() == kPairBudget - 1);
    ++covered;
  }
  CHECK(covered == 6);  // Idle, Ready, Waiting, Interrupted, Code, Confirmed
}

// Random sequences of everything anyone can do, with the board's invariants.
TEST(randomized_sequences_keep_the_board_invariants) {
  uint32_t seed = 0x5eed1234u;
  auto next = [&seed]() {
    seed ^= seed << 13;
    seed ^= seed >> 17;
    seed ^= seed << 5;
    return seed;
  };
  PairingHost::Crypto crypto;
  PairingHost::SystemRandom random;
  PairingHost::ManualClock clock;
  Core core(crypto, random, clock);
  core.setHardwareUid(uid().data(), uid().size());

  struct Live {
    std::unique_ptr<Phone> phone;
    PairAnswer answer;
    bool derived = false;
  };
  std::vector<Live> phones;
  int answersSinceGrant = 0;
  int grants = 0;
  int confirmations = 0;
  int confirmationsSinceGrant = 0;
  int opens = 0;
  uint32_t firstSeenVisible = 0;
  bool seenVisible = false;
  uint32_t seenCode = 0;
  std::string visibleId;
  std::string confirmedId;
  std::vector<std::string> openedIds;
  uint8_t lastBudget = core.pairBudget();
  bool grantedThisStep = false;

  for (int step = 0; step < 20000; ++step) {
    grantedThisStep = false;
    const uint32_t op = next() % 100;
    if (op < 3) {
      core.grantFromOwnerCommand();
      answersSinceGrant = 0;
      confirmationsSinceGrant = 0;
      ++grants;
      grantedThisStep = true;
    } else if (op < 18) {
      Live live;
      live.phone.reset(new Phone());
      CHECK(live.phone->start());
      if (core.pair(live.phone->commit, sizeof(live.phone->commit), live.answer) == Error::Ok) {
        ++answersSinceGrant;
        live.derived = live.phone->onAnswer(live.answer);
        phones.push_back(std::move(live));
        if (phones.size() > 4) phones.erase(phones.begin());
      }
    } else if (op < 30 && !phones.empty()) {
      Live& live = phones[next() % phones.size()];
      Bytes pub(live.phone->pub, live.phone->pub + kPointBytes);
      Bytes na(live.phone->na, live.phone->na + kNonceBytes);
      if (next() % 5 == 0) na[0] ^= 1;
      core.reveal(live.answer.pairId, kPairIdChars, pub.data(), pub.size(), na.data(), na.size());
    } else if (op < 55) {
      // A press: down some time in the last 3 s, short or long.
      const uint32_t down = clock.now - (next() % 3000);
      const uint32_t up = down + (next() % 4 == 0 ? 2000 + next() % 4000 : next() % 400);
      const uint32_t up2 = static_cast<int32_t>(clock.now - up) >= 0 ? up : clock.now;
      uint32_t before = 0;
      const bool visibleBefore = core.shownCode(before);
      const PressResult result = core.press(down, up2);
      if (result == PressResult::Confirmed) {
        ++confirmations;
        ++confirmationsSinceGrant;
        CHECK(confirmationsSinceGrant <= 1);  // at most one confirmation per grant
        CHECK(visibleBefore);
        CHECK(seenVisible && before == seenCode);
        // Visible since some moment in (firstSeenVisible - 100, firstSeenVisible].
        CHECK(static_cast<int32_t>(down - (firstSeenVisible - 100)) >= static_cast<int32_t>(kPressGuardMs));
        CHECK(up2 - down <= kMaxShortPressMs);
        confirmedId = visibleId;
      }
    } else if (op < 65 && !phones.empty()) {
      Live& live = phones[next() % phones.size()];
      Bytes out(kMaxPlaintextBytes);
      size_t length = 0;
      Bytes nonce;
      Bytes ct;
      if (live.derived && next() % 2 == 0) {
        ct = live.phone->seal(live.answer.pairId, "{\"schema_version\":1}", nonce);
      } else {
        nonce.assign(kGcmNonceBytes, 0x11);
        ct.assign(40, 0x22);
      }
      const Error error = core.openSession(live.answer.pairId, kPairIdChars, nonce.data(), nonce.size(), ct.data(),
                                           ct.size(), out.data(), out.size(), length);
      if (error == Error::Ok) {
        ++opens;
        CHECK(std::string(live.answer.pairId) == confirmedId);
        for (const std::string& id : openedIds) CHECK(id != live.answer.pairId);
        openedIds.push_back(live.answer.pairId);
      } else {
        CHECK(length == 0);
      }
    } else if (op < 70) {
      core.tick();
      core.status(phones.empty() ? "AAAAAAAAAAAAAAAAAAAAAA" : phones.back().answer.pairId, kPairIdChars);
    }
    CHECK(answersSinceGrant <= kPairBudget);
    const uint8_t budget = core.pairBudget();
    if (!grantedThisStep) CHECK(budget <= lastBudget);  // only a grant raises it
    lastBudget = budget;

    // Time moves in observed steps of at most 100 ms, so the first moment a
    // code is seen visible is within 100 ms of when it became visible.
    uint32_t remaining = next() % 101;
    if (next() % 50 == 0) remaining += next() % 40000;
    do {
      const uint32_t slice = remaining > 100 ? 100 : remaining;
      clock.advance(slice);
      remaining -= slice;
      uint32_t code = 0;
      if (core.shownCode(code)) {
        if (!seenVisible || code != seenCode) {
          seenVisible = true;
          seenCode = code;
          firstSeenVisible = clock.now;
          visibleId.clear();
          for (const Live& live : phones) {
            if (core.status(live.answer.pairId, kPairIdChars) == Status::Pending) visibleId = live.answer.pairId;
          }
        }
      } else if (core.display() != Display::Confirmed) {
        seenVisible = false;
      }
    } while (remaining > 0);
  }
  std::printf("  (random board run: %d grants, %d confirmations, %d sessions opened)\n", grants, confirmations, opens);
  CHECK(grants > 0);
  CHECK(confirmations > 0);
  CHECK(opens > 0);
}

// --- Review 4: the budget after a shown code; authenticated status ---------------------------

TEST(status_mac_matches_the_vectors) {
  PairingHost::Crypto crypto;
  const MiniJson::Value& m = vectors()["status_mac"];
  uint8_t statusKey[kKeyBytes];
  const Bytes t = hv("transcript_hex");
  CHECK(deriveStatusKey(crypto, hv("z_hex").data(), t.data(), t.size(), statusKey));
  CHECK(toHex(statusKey, sizeof(statusKey)) == m["k_status_hex"].str());
  CHECK(toHex(statusKey, sizeof(statusKey)) != happy()["k_hex"].str());
  const std::string& id = m["pair_id"].str();
  const Bytes nonce = fromHex(m["nonce_hex"].str());
  uint8_t mac[kDigestBytes];
  CHECK(computeStatusMac(crypto, statusKey, id.data(), id.size(), Status::Pending, nonce.data(), mac));
  CHECK(toHex(mac, sizeof(mac)) == m["pending_mac_hex"].str());
  CHECK(computeStatusMac(crypto, statusKey, id.data(), id.size(), Status::Confirmed, nonce.data(), mac));
  CHECK(toHex(mac, sizeof(mac)) == m["confirmed_mac_hex"].str());
  const Bytes other = fromHex(m["other_nonce_hex"].str());
  CHECK(computeStatusMac(crypto, statusKey, id.data(), id.size(), Status::Pending, other.data(), mac));
  CHECK(toHex(mac, sizeof(mac)) == m["pending_other_nonce_mac_hex"].str());
  CHECK(!computeStatusMac(crypto, statusKey, "short", 5, Status::Pending, nonce.data(), mac));
}

TEST(the_board_macs_pending_and_confirmed_only_once_the_key_exists) {
  const MiniJson::Value& m = vectors()["status_mac"];
  const Bytes nonce = fromHex(m["nonce_hex"].str());
  Status status = Status::None;
  uint8_t mac[kDigestBytes];
  bool hasMac = true;
  Board board;
  const std::string id = driveHappy(board, 1);
  CHECK(board.core.authenticatedStatus(id.data(), id.size(), nonce.data(), nonce.size(), status, mac, hasMac) == Error::Ok);
  CHECK(status == Status::Pending);
  CHECK(!hasMac);  // waiting for the reveal: no key yet
  CHECK(board.reveal(id, hv("app_pub_hex"), hv("na_hex")) == Error::Ok);
  CHECK(board.core.authenticatedStatus(id.data(), id.size(), nonce.data(), nonce.size(), status, mac, hasMac) == Error::Ok);
  CHECK(status == Status::Pending && hasMac);
  CHECK(toHex(mac, sizeof(mac)) == m["pending_mac_hex"].str());
  const Bytes other = fromHex(m["other_nonce_hex"].str());
  CHECK(board.core.authenticatedStatus(id.data(), id.size(), other.data(), other.size(), status, mac, hasMac) == Error::Ok);
  CHECK(toHex(mac, sizeof(mac)) == m["pending_other_nonce_mac_hex"].str());  // a replay with another nonce fails
  CHECK(board.core.authenticatedStatus(id.data(), id.size(), nonce.data(), 15, status, mac, hasMac) == Error::BadRequest);
  CHECK(!hasMac);
  board.clock.advance(kPressGuardMs);
  CHECK(board.pressNow() == PressResult::Confirmed);
  CHECK(board.core.authenticatedStatus(id.data(), id.size(), nonce.data(), nonce.size(), status, mac, hasMac) == Error::Ok);
  CHECK(status == Status::Confirmed && hasMac);
  CHECK(toHex(mac, sizeof(mac)) == m["confirmed_mac_hex"].str());
  // Ending statuses and unknown ids carry no MAC.
  const char* unknown = "AAAAAAAAAAAAAAAAAAAAAA";
  CHECK(board.core.authenticatedStatus(unknown, kPairIdChars, nonce.data(), nonce.size(), status, mac, hasMac) == Error::Ok);
  CHECK(status == Status::None && !hasMac);
  board.core.cancel();
  CHECK(board.core.authenticatedStatus(id.data(), id.size(), nonce.data(), nonce.size(), status, mac, hasMac) == Error::Ok);
  CHECK(status == Status::Expired && !hasMac);
  bool zero = true;
  for (uint8_t byte : mac) zero = zero && byte == 0;
  CHECK(zero);
  CHECK(board.core.allSecretsZero());
}

TEST(reviewer_attack_junk_sessions_after_a_confirmation_leave_no_budget) {
  Board board;
  for (uint8_t i = 1; i <= 3; ++i) board.addFreshRandom(i);
  const std::string honest = driveHappy(board, 3);  // B confirmed by the person's press
  CHECK(board.core.pairBudget() == kPairBudget - 1);
  Bytes junk(48, 0x33);
  Bytes plain;
  for (int i = 0; i < 3; ++i) board.open(honest, Bytes(kGcmNonceBytes, static_cast<uint8_t>(i)), junk, plain);
  CHECK(board.status(honest) == Status::Refused);
  CHECK(board.core.pairBudget() == 0);  // was 2 before this fix
  // The attacker tries to put its own code A up.
  board.waitPairInterval();
  const size_t randomUsed = board.random.position;
  Phone attacker;
  CHECK(attacker.start());
  PairAnswer a;
  CHECK(board.core.pair(attacker.commit, sizeof(attacker.commit), a) == Error::NeedsButton);
  CHECK(board.random.position == randomUsed);
  // The person presses again, thinking the first press did not register.
  board.clock.advance(kInterruptedMs + kPressGuardMs);
  CHECK(board.pressNow() == PressResult::Ignored);
  uint32_t code = 0;
  CHECK(!board.core.shownCode(code));
}

TEST(every_ending_path_and_the_budget_after_it) {
  struct Row {
    const char* path;
    int stage;  // 1 waiting for the reveal, 2 code shown, 3 confirmed
    std::function<void(Board&, const std::string&)> end;
    Status status;
    uint8_t budget;
  };
  const Bytes junk(48, 0x44);
  const std::vector<Row> rows = {
      {"replaced by a new pair (waiting)", 1,
       [](Board& b, const std::string&) {
         b.waitPairInterval();
         PairAnswer x;
         b.pair(hv("commit_hex"), x);
       },
       Status::Replaced, kPairBudget - 2},
      {"refused reveal (waiting)", 1,
       [](Board& b, const std::string& id) { b.reveal(id, hv("board_pub_hex"), hv("na_hex")); }, Status::Refused,
       kPairBudget - 1},
      {"reveal window expired (waiting)", 1,
       [](Board& b, const std::string&) {
         b.clock.advance(kRevealWindowMs);
         b.core.tick();
       },
       Status::Expired, kPairBudget - 1},
      {"hardware_uid changed (waiting)", 1,
       [](Board& b, const std::string&) { b.core.setHardwareUid("AO_24DCC3A1B2C4", 15); }, Status::Expired,
       kPairBudget - 1},
      {"pair while the code is shown", 2,
       [](Board& b, const std::string&) {
         b.waitPairInterval();
         PairAnswer x;
         b.pair(hv("commit_hex"), x);
       },
       Status::Replaced, 0},
      {"press window expired (code shown)", 2,
       [](Board& b, const std::string&) {
         b.clock.advance(kPressWindowMs);
         b.core.tick();
       },
       Status::Expired, 0},
      {"hardware_uid changed (code shown)", 2,
       [](Board& b, const std::string&) { b.core.setHardwareUid("AO_24DCC3A1B2C4", 15); }, Status::Expired, 0},
      {"three failed tags (confirmed)", 3,
       [junk](Board& b, const std::string& id) {
         Bytes plain;
         for (int i = 0; i < 3; ++i) b.open(id, Bytes(kGcmNonceBytes, 0), junk, plain);
       },
       Status::Refused, 0},
      {"send window expired (confirmed)", 3,
       [](Board& b, const std::string&) {
         b.clock.advance(kSendWindowMs);
         b.core.tick();
       },
       Status::Expired, 0},
      {"hardware_uid changed (confirmed)", 3,
       [](Board& b, const std::string&) { b.core.setHardwareUid("AO_24DCC3A1B2C4", 15); }, Status::Expired, 0},
      {"used (confirmed)", 3,
       [](Board& b, const std::string& id) {
         Bytes plain;
         b.open(id, hv("gcm_nonce_hex"), hv("ct_with_tag_hex"), plain);
       },
       Status::Used, 0},
  };
  for (const Row& row : rows) {
    Board board;
    board.addFreshRandom(0x01);
    const std::string id = driveHappy(board, row.stage);
    row.end(board, id);
    const bool statusOk = board.status(id) == row.status;
    const bool budgetOk = board.core.pairBudget() == row.budget;
    CHECK(statusOk);
    CHECK(budgetOk);
    if (!statusOk || !budgetOk) std::printf("    row: %s\n", row.path);
  }
  for (int stage = 1; stage <= 3; ++stage) {  // cancel: always 0
    Board board;
    const std::string id = driveHappy(board, stage);
    board.core.cancel();
    CHECK(board.status(id) == Status::Expired);
    CHECK(board.core.pairBudget() == 0);
  }
}

TEST(a_grant_during_a_shown_code_ends_it) {
  Board board;
  const std::string id = driveHappy(board, 2);
  board.clock.advance(kPressGuardMs);
  // The 5 s hold while the setup hotspot is open grants nothing and changes nothing.
  CHECK(!board.core.grantOnEnteringSetup());
  CHECK(board.status(id) == Status::Pending);
  CHECK(board.core.pairBudget() == kPairBudget - 1);
  // The owner's cloud command does grant, and ends the shown code first.
  board.core.grantFromOwnerCommand();
  CHECK(board.status(id) == Status::Replaced);
  CHECK(board.core.pairBudget() == kPairBudget);
  uint32_t code = 0;
  CHECK(!board.core.shownCode(code));
  CHECK(board.core.display() == Display::Interrupted);
  CHECK(board.pressNow() == PressResult::Ignored);

  Board waiting;
  const std::string w = driveHappy(waiting, 1);
  waiting.core.grantFromOwnerCommand();
  CHECK(waiting.status(w) == Status::Replaced);
  CHECK(waiting.core.pairBudget() == kPairBudget);

  Board confirmed;  // a confirmed pairing keeps its send window
  const std::string c = driveHappy(confirmed, 3);
  confirmed.core.grantFromOwnerCommand();
  CHECK(confirmed.status(c) == Status::Confirmed);
}

// --- Review 5: grant triggers ---------------------------------------------------------------------

TEST(only_a_power_on_or_external_reset_boot_grants_and_only_once) {
  const ResetReason refused[] = {ResetReason::Unknown,           ResetReason::Software,      ResetReason::Panic,
                                 ResetReason::InterruptWatchdog, ResetReason::TaskWatchdog,  ResetReason::OtherWatchdog,
                                 ResetReason::DeepSleep,         ResetReason::Brownout,      ResetReason::Sdio};
  for (ResetReason reason : refused) {
    CHECK(!bootMayGrant(reason));
    PairingHost::Crypto crypto;
    PairingHost::ScriptedRandom random;
    PairingHost::ManualClock clock;
    Core core(crypto, random, clock);
    CHECK(!core.grantFromBoot(reason));
    CHECK(core.pairBudget() == 0);
    CHECK(!core.grantFromBoot(ResetReason::PowerOn));  // the boot grant is decided once
    CHECK(core.pairBudget() == 0);
  }
  for (ResetReason reason : {ResetReason::PowerOn, ResetReason::External}) {
    CHECK(bootMayGrant(reason));
    PairingHost::Crypto crypto;
    PairingHost::ScriptedRandom random;
    PairingHost::ManualClock clock;
    Core core(crypto, random, clock);
    CHECK(core.grantFromBoot(reason));
    CHECK(core.pairBudget() == kPairBudget);
    CHECK(core.setupOpen());
    core.cancel();
    CHECK(!core.grantFromBoot(reason));  // exactly one grant per boot
    CHECK(core.pairBudget() == 0);
  }
}

TEST(a_hold_with_the_hotspot_open_grants_nothing_and_entering_setup_sets_the_budget) {
  Board board;  // booted into setup: one grant
  PairAnswer answer;
  CHECK(board.pair(hv("commit_hex"), answer) == Error::Ok);
  CHECK(board.core.pairBudget() == kPairBudget - 1);
  CHECK(!board.core.grantOnEnteringSetup());  // the hold while the hotspot is open
  CHECK(board.core.pairBudget() == kPairBudget - 1);
  CHECK(board.core.hasActivePairing());
  // The board joins Wi-Fi and goes back to tracking: the unused grant is gone.
  board.core.leaveSetup();
  CHECK(!board.core.setupOpen());
  CHECK(board.core.pairBudget() == 0);
  CHECK(!board.core.hasActivePairing());
  // The 5 s hold that enters setup from tracking gives its own grant: set, not add.
  CHECK(board.core.grantOnEnteringSetup());
  CHECK(board.core.pairBudget() == kPairBudget);
  CHECK(!board.core.grantOnEnteringSetup());
  CHECK(board.core.pairBudget() == kPairBudget);
}

// --- Review 6: setup without a grant, the factory-reset grant --------------------------------------

TEST(entering_setup_without_a_grant_opens_setup_so_a_later_hold_grants_nothing) {
  PairingHost::Crypto crypto;
  PairingHost::ScriptedRandom random;
  PairingHost::ManualClock clock;
  Core core(crypto, random, clock);
  CHECK(!core.setupOpen());
  core.enterSetupWithoutGrant();  // a software-reset boot into setup, a USB attempt, an escalation
  CHECK(core.setupOpen());
  CHECK(core.pairBudget() == 0);
  CHECK(!core.pairReady());
  CHECK(core.display() == Display::Idle);
  CHECK(!core.grantOnEnteringSetup());  // the core's own defence, whatever the wiring does
  CHECK(core.pairBudget() == 0);
  core.leaveSetup();
  CHECK(!core.setupOpen());
  CHECK(core.grantOnEnteringSetup());
  CHECK(core.pairBudget() == kPairBudget);
}

TEST(the_factory_reset_grant_is_once_per_boot_and_shares_the_boot_latch) {
  {
    PairingHost::Crypto crypto;
    PairingHost::ScriptedRandom random;
    PairingHost::ManualClock clock;
    Core core(crypto, random, clock);
    CHECK(core.grantAfterFactoryReset());
    CHECK(core.pairBudget() == kPairBudget);
    CHECK(core.setupOpen());
    core.cancel();
    CHECK(!core.grantAfterFactoryReset());  // once per boot
    CHECK(!core.grantFromBoot(ResetReason::PowerOn));  // and it used the boot's one grant
    CHECK(core.pairBudget() == 0);
  }
  {
    PairingHost::Crypto crypto;
    PairingHost::ScriptedRandom random;
    PairingHost::ManualClock clock;
    Core core(crypto, random, clock);
    CHECK(core.grantFromBoot(ResetReason::PowerOn));
    core.cancel();
    CHECK(!core.grantAfterFactoryReset());  // the power-on grant was this boot's
    CHECK(core.pairBudget() == 0);
  }
  {
    PairingHost::Crypto crypto;
    PairingHost::ScriptedRandom random;
    PairingHost::ManualClock clock;
    Core core(crypto, random, clock);
    CHECK(!core.grantFromBoot(ResetReason::Software));  // refused, but decided
    CHECK(!core.grantAfterFactoryReset());
    CHECK(core.pairBudget() == 0);
  }
}

// --- Fresh keys, many times ------------------------------------------------------------------------

TEST(fresh_pairings_agree_on_code_and_payload) {
  PairingHost::Crypto crypto;
  PairingHost::SystemRandom random;
  PairingHost::ManualClock clock;
  Core core(crypto, random, clock);
  core.setHardwareUid(uid().data(), uid().size());
  for (int round = 0; round < 25; ++round) {
    core.grantFromOwnerCommand();  // a fresh grant each round
    Phone phone;
    CHECK(phone.start());
    PairAnswer answer;
    CHECK(core.pair(phone.commit, sizeof(phone.commit), answer) == Error::Ok);
    CHECK(phone.onAnswer(answer));
    CHECK(core.reveal(answer.pairId, kPairIdChars, phone.pub, sizeof(phone.pub), phone.na, sizeof(phone.na)) == Error::Ok);
    uint32_t shown = 0;
    CHECK(core.shownCode(shown));
    CHECK(shown == phone.code);
    clock.advance(kPressGuardMs);
    CHECK(core.press(clock.now, clock.now) == PressResult::Confirmed);
    const std::string payload = "{\"schema_version\":1,\"round\":" + std::to_string(round) + "}";
    Bytes nonce;
    const Bytes ct = phone.seal(answer.pairId, payload, nonce);
    Bytes out(kMaxPlaintextBytes);
    size_t length = 0;
    CHECK(core.openSession(answer.pairId, kPairIdChars, nonce.data(), nonce.size(), ct.data(), ct.size(), out.data(),
                           out.size(), length) == Error::Ok);
    CHECK(std::string(out.begin(), out.begin() + length) == payload);
    CHECK(core.allSecretsZero());
    clock.advance(kPairIntervalMs);
  }
}

}  // namespace

int main(int argc, char** argv) {
  if (argc > 1) gVectorPath = argv[1];
  int failedTests = 0;
  for (const TestCase& test : registry()) {
    gCurrentTest = test.name;
    const int failuresBefore = gFailures;
    test.body();
    const bool passed = gFailures == failuresBefore;
    if (!passed) ++failedTests;
    std::printf("%s %s\n", passed ? "ok  " : "FAIL", test.name);
  }
  std::printf("\n%zu pairing tests, %d failed; %d checks, %d failed\n", registry().size(), failedTests, gChecks, gFailures);
  return gFailures == 0 ? 0 : 1;
}
