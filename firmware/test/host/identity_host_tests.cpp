// Host tests for the board identity modules (R2 Phase A).
// Run: firmware/test/host/run.sh

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <functional>
#include <map>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include "boot_hold.h"
#include "claim_answer.h"
#include "fakes.h"
#include "firmware_version.h"
#include "host_crypto.h"
#include "identity_core.h"
#include "identity_proof.h"
#include "mini_json.h"
#include "nvs_evidence.h"

namespace {

int gChecks = 0;
int gFailures = 0;
std::string gCurrentTest;

#define CHECK(condition)                                                                       \
  do {                                                                                         \
    ++gChecks;                                                                                 \
    if (!(condition)) {                                                                        \
      ++gFailures;                                                                             \
      std::printf("  FAIL %s: %s (%s:%d)\n", gCurrentTest.c_str(), #condition, __FILE__, __LINE__); \
    }                                                                                          \
  } while (0)

#define CHECK_EQ_STR(actual, expected) CHECK(std::string(actual) == std::string(expected))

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

#define TEST(name)                                     \
  void name();                                         \
  Registrar registrar_##name(#name, name);             \
  void name()

HostCrypto::Crypto gCrypto;
MiniJson::Value gVectors;
const uint8_t kMac[6] = {0x24, 0x0A, 0xC4, 0x12, 0x34, 0x56};

std::vector<uint8_t> fromHex(const std::string& hex) {
  std::vector<uint8_t> out;
  for (size_t index = 0; index + 1 < hex.size(); index += 2) {
    out.push_back(static_cast<uint8_t>(std::stoul(hex.substr(index, 2), nullptr, 16)));
  }
  return out;
}

std::string toHex(const uint8_t* data, size_t length) {
  char buffer[129];
  IdentityProof::toLowerHex(data, length, buffer);
  return buffer;
}

std::string sha256Hex(const std::string& text) {
  uint8_t digest[32];
  gCrypto.sha256(reinterpret_cast<const uint8_t*>(text.data()), text.size(), digest);
  return toHex(digest, 32);
}

// A valid ao_ident/id blob for a given root and mode.
std::vector<uint8_t> makeBlob(const std::vector<uint8_t>& root, IdentityCore::IdMode mode) {
  std::vector<uint8_t> blob(IdentityCore::kBlobBytes, 0);
  blob[0] = IdentityCore::kBlobVersion;
  blob[1] = static_cast<uint8_t>(mode);
  std::copy(root.begin(), root.end(), blob.begin() + 4);
  const uint32_t crc = IdentityCore::crc32(blob.data(), 36);
  blob[36] = static_cast<uint8_t>(crc);
  blob[37] = static_cast<uint8_t>(crc >> 8);
  blob[38] = static_cast<uint8_t>(crc >> 16);
  blob[39] = static_cast<uint8_t>(crc >> 24);
  return blob;
}

IdentityCore::BootEvidence blankBoard() {
  return IdentityCore::BootEvidence();
}

IdentityCore::BootEvidence claimedBoard() {
  IdentityCore::BootEvidence evidence;
  evidence.readyForTracking = IdentityCore::Evidence::Present;
  evidence.deviceAuthToken = IdentityCore::Evidence::Present;
  evidence.resetEpoch = IdentityCore::Evidence::Present;
  evidence.mqttUsername = IdentityCore::Evidence::Present;
  return evidence;
}

// Old firmware ran (token or reset counter), nothing proves a claim.
IdentityCore::BootEvidence provisionalBoard() {
  IdentityCore::BootEvidence evidence;
  evidence.deviceAuthToken = IdentityCore::Evidence::Present;
  return evidence;
}

std::string uidOf(const IdentityCore::Identity& identity) {
  char uid[IdentityProof::kUidBufferBytes];
  identity.hardwareUid(uid, sizeof(uid));
  return uid;
}

// One boot: a fresh Identity over the same storage.
struct Board {
  Fakes::FakeStore store;
  Fakes::FakePlatform platform;
};

// ---------------------------------------------------------------------------
// Proof module against the shared vectors
// ---------------------------------------------------------------------------

TEST(proof_vectors_key_and_uid) {
  const std::vector<uint8_t> root = fromHex(gVectors["root_hex"].str());
  CHECK(root.size() == 32);
  for (const char* env : {"prod", "dev"}) {
    const MiniJson::Value& expected = gVectors["environments"][env];
    uint8_t key[32];
    CHECK(IdentityProof::deriveProofKey(gCrypto, root.data(), env, key));
    CHECK_EQ_STR(toHex(key, 32), expected["k_hex"].str());
    char uid[IdentityProof::kUidBufferBytes];
    CHECK(IdentityProof::uidFromProofKey(gCrypto, key, uid, sizeof(uid)));
    CHECK_EQ_STR(uid, expected["uid"].str());
    CHECK(std::strlen(uid) == IdentityProof::kFingerprintUidChars);
    CHECK(IdentityProof::isWellFormedUid(uid));
  }
}

TEST(proof_vectors_claim_message_and_proof) {
  const MiniJson::Value& claim = gVectors["claim"];
  const std::vector<uint8_t> key = fromHex(gVectors["environments"][claim["environment"].str()]["k_hex"].str());
  CHECK_EQ_STR(sha256Hex(claim["device_auth_token"].str()), claim["token_hash"].str());
  for (const MiniJson::Value& item : claim["cases"].items) {
    const uint32_t epoch = static_cast<uint32_t>(item["reset_epoch"].u64());
    char message[512];
    const size_t length = IdentityProof::buildClaimMessage(gCrypto,
                                                           claim["hardware_uid"].str().c_str(),
                                                           claim["claim_token"].str().c_str(),
                                                           claim["device_auth_token"].str().c_str(),
                                                           epoch,
                                                           message,
                                                           sizeof(message));
    CHECK(length > 0);
    CHECK_EQ_STR(std::string(message, length), item["claim_msg"].str());
    CHECK_EQ_STR(sha256Hex(std::string(message, length)), item["claim_msg_sha256"].str());

    char proof[IdentityProof::kHexDigestBufferBytes];
    CHECK(IdentityProof::claimProofHex(gCrypto,
                                       key.data(),
                                       claim["hardware_uid"].str().c_str(),
                                       claim["claim_token"].str().c_str(),
                                       claim["device_auth_token"].str().c_str(),
                                       epoch,
                                       proof));
    CHECK_EQ_STR(proof, item["proof"].str());
  }
}

TEST(proof_vectors_must_reject) {
  const std::vector<uint8_t> key = fromHex(gVectors["environments"]["prod"]["k_hex"].str());
  int seen = 0;
  for (const MiniJson::Value& item : gVectors["must_reject"].items) {
    ++seen;
    const std::string name = item["name"].str();
    const std::string uid = item["hardware_uid"].str();
    const std::string claimToken = item["claim_token"].str();
    const std::string deviceToken = item["device_auth_token"].str();
    char proof[IdentityProof::kHexDigestBufferBytes];
    char message[512];

    if (name == "claim_token_trailing_space" || name == "device_auth_token_leading_space") {
      // The board refuses to build a message from such a value at all.
      CHECK(IdentityProof::buildClaimMessage(gCrypto, uid.c_str(), claimToken.c_str(), deviceToken.c_str(), 0, message,
                                             sizeof(message)) == 0);
      CHECK(!IdentityProof::claimProofHex(gCrypto, key.data(), uid.c_str(), claimToken.c_str(), deviceToken.c_str(), 0, proof));
      continue;
    }

    if (name == "upper_case_hex_key") {
      char keyHex[65];
      IdentityProof::toLowerHex(key.data(), 32, keyHex);
      CHECK(std::string(keyHex) != item["identity_key"].str());
      std::string lowered = item["identity_key"].str();
      std::transform(lowered.begin(), lowered.end(), lowered.begin(), ::tolower);
      CHECK_EQ_STR(keyHex, lowered);
      continue;
    }

    const uint32_t epoch = static_cast<uint32_t>(item["reset_epoch"].u64());
    CHECK(IdentityProof::claimProofHex(gCrypto, key.data(), uid.c_str(), claimToken.c_str(), deviceToken.c_str(), epoch, proof));
    CHECK(std::strlen(proof) == 64);
    // The board's proof is never the malformed value.
    CHECK(std::string(proof) != item["identity_proof"].str());
    if (name == "upper_case_hex_proof" || name == "proof_63_characters") {
      CHECK_EQ_STR(proof, gVectors["claim"]["cases"].items[0]["proof"].str());
    }
    if (name == "reset_epoch_leading_zero") {
      // The board writes the counter canonically ("1", never "01").
      CHECK_EQ_STR(proof, gVectors["claim"]["cases"].items[1]["proof"].str());
    }
  }
  CHECK(seen == 6);
}

TEST(proof_refuses_bad_inputs_and_small_buffers) {
  const std::vector<uint8_t> key = fromHex(gVectors["environments"]["prod"]["k_hex"].str());
  char proof[IdentityProof::kHexDigestBufferBytes];
  CHECK(!IdentityProof::isWellFormedUid("ak_97D32912D195EDB9315B1824"));
  CHECK(!IdentityProof::isWellFormedUid("AK_1"));
  CHECK(!IdentityProof::isWellFormedUid("A12345678901234567890123456789012345678901"));
  CHECK(IdentityProof::isWellFormedUid("AO_240AC4123456"));
  CHECK(!IdentityProof::isCleanToken(""));
  CHECK(!IdentityProof::isCleanToken("abc\n"));
  CHECK(IdentityProof::isCleanToken("a b"));
  CHECK(!IdentityProof::claimProofHex(gCrypto, key.data(), "AK_X", "token", "auth", 0, proof));
  char tiny[16];
  CHECK(IdentityProof::buildClaimMessage(gCrypto, "AO_240AC4123456", "token", "auth", 0, tiny, sizeof(tiny)) == 0);
  char shortUid[27];
  CHECK(!IdentityProof::uidFromProofKey(gCrypto, key.data(), shortUid, sizeof(shortUid)));
  uint8_t out[32];
  CHECK(!IdentityProof::deriveProofKey(gCrypto, key.data(), "Prod", out));
  CHECK(!IdentityProof::deriveProofKey(gCrypto, key.data(), "", out));
}

// ---------------------------------------------------------------------------
// Storage rules against a fake nvs
// ---------------------------------------------------------------------------

TEST(storage_absent_creates_one_blob_and_nothing_before_it) {
  Board board;
  IdentityCore::Identity identity(board.store, board.platform, gCrypto);
  identity.begin(kMac, "prod", blankBoard());
  CHECK(identity.state() == IdentityCore::State::Absent);
  CHECK(board.store.writeLog.empty());  // begin() reads only
  CHECK(identity.ensure());
  CHECK(identity.state() == IdentityCore::State::Ready);
  CHECK(board.store.writeLog.size() == 1);
  CHECK_EQ_STR(board.store.writeLog[0], "blob:id");
  CHECK(board.store.entries.size() == 1);
  CHECK(board.store.entries["id"].bytes.size() == IdentityCore::kBlobBytes);
  const std::string uid = uidOf(identity);
  CHECK(uid.size() == 27 && uid.compare(0, 3, "AK_") == 0);
  // Cached: a second call does not touch storage.
  CHECK(identity.ensure());
  CHECK(board.store.writeLog.size() == 1);
}

TEST(storage_present_loads_same_identity_without_writes) {
  Board board;
  std::string firstUid;
  {
    IdentityCore::Identity identity(board.store, board.platform, gCrypto);
    identity.begin(kMac, "prod", blankBoard());
    CHECK(identity.ensure());
    firstUid = uidOf(identity);
  }
  board.store.writeLog.clear();
  board.platform.radio = false;
  IdentityCore::Identity rebooted(board.store, board.platform, gCrypto);
  rebooted.begin(kMac, "prod", claimedBoard());  // evidence no longer matters once the blob exists
  CHECK(rebooted.state() == IdentityCore::State::Ready);
  CHECK(rebooted.ensure());  // loading needs no radio
  CHECK(uidOf(rebooted) == firstUid);
  CHECK(rebooted.mode() == IdentityCore::IdMode::FingerprintLocked);
  CHECK(board.store.writeLog.empty());
}

TEST(storage_known_root_matches_vectors) {
  Board board;
  board.store.putBlob("id", makeBlob(fromHex(gVectors["root_hex"].str()), IdentityCore::IdMode::FingerprintLocked));
  IdentityCore::Identity identity(board.store, board.platform, gCrypto);
  identity.begin(kMac, "prod", blankBoard());
  CHECK(identity.hasIdentity());
  CHECK_EQ_STR(uidOf(identity), gVectors["environments"]["prod"]["uid"].str());
  char keyHex[65];
  CHECK(identity.proofKeyHex(keyHex));
  CHECK_EQ_STR(keyHex, gVectors["environments"]["prod"]["k_hex"].str());
  const MiniJson::Value& claim = gVectors["claim"];
  char uid[IdentityProof::kUidBufferBytes];
  char proof[65];
  CHECK(identity.claimProof(claim["claim_token"].str().c_str(), claim["device_auth_token"].str().c_str(), 4294967295u, uid,
                            sizeof(uid), proof));
  CHECK_EQ_STR(uid, claim["hardware_uid"].str());
  CHECK_EQ_STR(proof, claim["cases"].items[2]["proof"].str());

  Board devBoard;
  devBoard.store.putBlob("id", makeBlob(fromHex(gVectors["root_hex"].str()), IdentityCore::IdMode::FingerprintLocked));
  IdentityCore::Identity devIdentity(devBoard.store, devBoard.platform, gCrypto);
  devIdentity.begin(kMac, "dev", blankBoard());
  CHECK_EQ_STR(uidOf(devIdentity), gVectors["environments"]["dev"]["uid"].str());
}

TEST(storage_bad_crc_version_or_size_is_error_and_never_creates) {
  const std::vector<uint8_t> root(32, 0x42);
  std::vector<std::vector<uint8_t>> badBlobs;
  std::vector<uint8_t> badCrc = makeBlob(root, IdentityCore::IdMode::FingerprintLocked);
  badCrc[20] ^= 0x01;
  badBlobs.push_back(badCrc);
  std::vector<uint8_t> badVersion = makeBlob(root, IdentityCore::IdMode::FingerprintLocked);
  badVersion[0] = 2;
  badBlobs.push_back(badVersion);
  std::vector<uint8_t> shortBlob = makeBlob(root, IdentityCore::IdMode::FingerprintLocked);
  shortBlob.resize(39);
  badBlobs.push_back(shortBlob);
  std::vector<uint8_t> longBlob = makeBlob(root, IdentityCore::IdMode::FingerprintLocked);
  longBlob.resize(100, 0);
  badBlobs.push_back(longBlob);
  std::vector<uint8_t> badMode = makeBlob(root, IdentityCore::IdMode::FingerprintLocked);
  badMode[1] = 7;
  badBlobs.push_back(badMode);

  for (const std::vector<uint8_t>& blob : badBlobs) {
    Board board;
    board.store.putBlob("id", blob);
    IdentityCore::Identity identity(board.store, board.platform, gCrypto);
    identity.begin(kMac, "prod", blankBoard());
    CHECK(identity.state() == IdentityCore::State::StorageError);
    CHECK(!identity.ensure());
    CHECK(!identity.hasIdentity());
    CHECK(board.store.writeLog.empty());
    CHECK(uidOf(identity).empty());  // fingerprint-mode board without identity
  }
}

TEST(storage_flag_without_id_is_error) {
  for (const char* flag : {"mode", "reg", "conflict"}) {
    Board board;
    if (std::string(flag) == "reg") {
      board.store.putString(flag, "prod");
    } else {
      board.store.putU8(flag, 1);
    }
    IdentityCore::Identity identity(board.store, board.platform, gCrypto);
    identity.begin(kMac, "prod", blankBoard());
    CHECK(identity.state() == IdentityCore::State::StorageError);
    CHECK(!identity.ensure());
    CHECK(board.store.writeLog.empty());
  }
}

TEST(storage_read_errors_are_transient_and_never_create) {
  {
    Board board;
    board.store.forcedRead["id"] = Fakes::ReadStatus::Error;
    IdentityCore::Identity identity(board.store, board.platform, gCrypto);
    identity.begin(kMac, "prod", claimedBoard());
    CHECK(identity.state() == IdentityCore::State::Unavailable);
    CHECK(!identity.ensure());
    CHECK(board.store.writeLog.empty());
    CHECK(uidOf(identity) == "AO_240AC4123456");  // a claimed board keeps working
  }
  {
    Board board;
    board.store.forcedRead["conflict"] = Fakes::ReadStatus::Error;
    IdentityCore::Identity identity(board.store, board.platform, gCrypto);
    identity.begin(kMac, "prod", blankBoard());
    CHECK(identity.state() == IdentityCore::State::Unavailable);
    CHECK(!identity.ensure());
    CHECK(board.store.writeLog.empty());
    // Next boot the read works: creation is allowed.
    board.store.forcedRead.clear();
    IdentityCore::Identity rebooted(board.store, board.platform, gCrypto);
    rebooted.begin(kMac, "prod", blankBoard());
    CHECK(rebooted.state() == IdentityCore::State::Absent);
    CHECK(rebooted.ensure());
  }
}

TEST(storage_power_cut_before_blob_completes_leaves_absent) {
  Board board;
  {
    IdentityCore::Identity identity(board.store, board.platform, gCrypto);
    identity.begin(kMac, "prod", blankBoard());
    board.store.blobWriteMode = Fakes::FakeStore::BlobWrite::PowerCut;
    CHECK(!identity.ensure());
    CHECK(!identity.hasIdentity());
    CHECK(board.store.entries.empty());
    // One attempt per boot.
    CHECK(!identity.ensure());
    CHECK(board.store.blobWrites == 1);
  }
  board.store.blobWriteMode = Fakes::FakeStore::BlobWrite::Normal;
  IdentityCore::Identity rebooted(board.store, board.platform, gCrypto);
  rebooted.begin(kMac, "prod", blankBoard());
  CHECK(rebooted.state() == IdentityCore::State::Absent);
  CHECK(rebooted.ensure());
  CHECK(rebooted.hasIdentity());
}

TEST(storage_read_back_mismatch_gives_no_identity) {
  Board board;
  IdentityCore::Identity identity(board.store, board.platform, gCrypto);
  identity.begin(kMac, "prod", blankBoard());
  board.store.blobWriteMode = Fakes::FakeStore::BlobWrite::Corrupt;
  CHECK(!identity.ensure());
  CHECK(!identity.hasIdentity());
  CHECK(uidOf(identity).empty());
  // The corrupted blob is an error on the next boot, never a silent new identity.
  board.store.blobWriteMode = Fakes::FakeStore::BlobWrite::Normal;
  IdentityCore::Identity rebooted(board.store, board.platform, gCrypto);
  rebooted.begin(kMac, "prod", blankBoard());
  CHECK(rebooted.state() == IdentityCore::State::StorageError);
  CHECK(!rebooted.ensure());
}

TEST(storage_refuses_degenerate_random) {
  Board board;
  board.platform.zeroRandom = true;
  IdentityCore::Identity identity(board.store, board.platform, gCrypto);
  identity.begin(kMac, "prod", blankBoard());
  CHECK(!identity.ensure());
  CHECK(board.store.writeLog.empty());
  CHECK(board.platform.randomCalls == 4);
}

TEST(storage_two_boards_get_different_roots) {
  Board first;
  Board second;
  second.platform.seed = 99;
  IdentityCore::Identity a(first.store, first.platform, gCrypto);
  IdentityCore::Identity b(second.store, second.platform, gCrypto);
  a.begin(kMac, "prod", blankBoard());
  b.begin(kMac, "prod", blankBoard());
  CHECK(a.ensure() && b.ensure());
  CHECK(uidOf(a) != uidOf(b));
}

// ---------------------------------------------------------------------------
// ID mode table
// ---------------------------------------------------------------------------

TEST(mode_table_rows) {
  using IdentityCore::Evidence;
  using IdentityCore::IdMode;
  IdentityCore::BootEvidence evidence;
  CHECK(IdentityCore::modeFromBootEvidence(evidence) == IdMode::FingerprintLocked);  // blank

  evidence = IdentityCore::BootEvidence();
  evidence.readyForTracking = Evidence::Present;
  CHECK(IdentityCore::modeFromBootEvidence(evidence) == IdMode::MacLocked);

  evidence = IdentityCore::BootEvidence();
  evidence.mqttUsername = Evidence::Present;
  CHECK(IdentityCore::modeFromBootEvidence(evidence) == IdMode::MacLocked);

  evidence = IdentityCore::BootEvidence();
  evidence.deviceAuthToken = Evidence::Present;
  CHECK(IdentityCore::modeFromBootEvidence(evidence) == IdMode::MacProvisional);

  evidence = IdentityCore::BootEvidence();
  evidence.resetEpoch = Evidence::Present;  // factory reset under old firmware
  CHECK(IdentityCore::modeFromBootEvidence(evidence) == IdMode::MacProvisional);

  // A failed read never makes a board look blank.
  for (int which = 0; which < 4; ++which) {
    evidence = IdentityCore::BootEvidence();
    if (which == 0) evidence.readyForTracking = Evidence::Error;
    if (which == 1) evidence.mqttUsername = Evidence::Error;
    if (which == 2) evidence.deviceAuthToken = Evidence::Error;
    if (which == 3) evidence.resetEpoch = Evidence::Error;
    CHECK(IdentityCore::modeFromBootEvidence(evidence) == IdMode::MacProvisional);
  }
}

TEST(mode_is_computed_in_memory_and_stored_at_creation) {
  // Claimed AO_ board after an OTA: MAC, locked, ID from boot, nothing written.
  Board board;
  IdentityCore::Identity identity(board.store, board.platform, gCrypto);
  board.platform.radio = false;
  identity.begin(kMac, "prod", claimedBoard());
  CHECK(identity.mode() == IdentityCore::IdMode::MacLocked);
  CHECK(uidOf(identity) == "AO_240AC4123456");
  CHECK(!identity.ensure());
  CHECK(board.store.writeLog.empty());
  board.platform.radio = true;
  CHECK(identity.ensure());
  CHECK(board.store.entries["id"].bytes[1] == static_cast<uint8_t>(IdentityCore::IdMode::MacLocked));
  CHECK(uidOf(identity) == "AO_240AC4123456");  // the ID never changes for a claimed board

  // Blank board: fingerprint, ID empty until created.
  Board blank;
  IdentityCore::Identity fresh(blank.store, blank.platform, gCrypto);
  fresh.begin(kMac, "prod", blankBoard());
  CHECK(fresh.mode() == IdentityCore::IdMode::FingerprintLocked);
  CHECK(uidOf(fresh).empty());
  CHECK(fresh.ensure());
  CHECK(blank.store.entries["id"].bytes[1] == static_cast<uint8_t>(IdentityCore::IdMode::FingerprintLocked));
}

TEST(mode_lock_on_first_claim) {
  Board board;
  {
    IdentityCore::Identity identity(board.store, board.platform, gCrypto);
    identity.begin(kMac, "prod", provisionalBoard());
    CHECK(identity.mode() == IdentityCore::IdMode::MacProvisional);
    CHECK(identity.ensure());
    CHECK(identity.lockMacMode());
    CHECK(identity.mode() == IdentityCore::IdMode::MacLocked);
    CHECK(board.store.entries.count("mode") == 1);
    CHECK(!identity.switchToFingerprint());
  }
  IdentityCore::Identity rebooted(board.store, board.platform, gCrypto);
  rebooted.begin(kMac, "prod", provisionalBoard());
  CHECK(rebooted.mode() == IdentityCore::IdMode::MacLocked);
  CHECK(!rebooted.switchToFingerprint());
  CHECK(uidOf(rebooted) == "AO_240AC4123456");
}

// Lock before the blob exists: nothing written then; the blob records it.
TEST(mode_lock_before_blob_is_recorded_in_blob) {
  Board board;
  {
    IdentityCore::Identity identity(board.store, board.platform, gCrypto);
    identity.begin(kMac, "prod", provisionalBoard());
    CHECK(identity.lockMacMode());  // no blob yet: in memory only
    CHECK(board.store.writeLog.empty());
    CHECK(identity.mode() == IdentityCore::IdMode::MacLocked);
    CHECK(!identity.switchToFingerprint());
    CHECK(identity.ensure());
    CHECK(board.store.entries["id"].bytes[1] == static_cast<uint8_t>(IdentityCore::IdMode::MacLocked));
    CHECK(board.store.entries.count("mode") == 0);
  }
  // Factory reset later: claim evidence gone, the board must stay AO_.
  IdentityCore::Identity rebooted(board.store, board.platform, gCrypto);
  rebooted.begin(kMac, "prod", provisionalBoard());
  CHECK(rebooted.mode() == IdentityCore::IdMode::MacLocked);
  CHECK(!rebooted.switchToFingerprint());
  CHECK(uidOf(rebooted) == "AO_240AC4123456");
}

// Lock while the identity is unreadable this boot: memory only, never a
// `mode` write without a readable blob.
TEST(mode_lock_while_unavailable_writes_nothing) {
  Board board;
  board.store.forcedRead["id"] = IdentityCore::ReadStatus::Error;
  IdentityCore::Identity identity(board.store, board.platform, gCrypto);
  identity.begin(kMac, "prod", provisionalBoard());
  CHECK(identity.state() == IdentityCore::State::Unavailable);
  CHECK(identity.lockMacMode());
  CHECK(board.store.writeLog.empty());
  CHECK(!identity.switchToFingerprint());
}

// Blob first (provisional), claim seen at a later boot: the lock is written
// at that boot, so a factory reset afterwards cannot make it provisional.
TEST(mode_claim_evidence_after_blob_persists_lock) {
  Board board;
  {
    IdentityCore::Identity identity(board.store, board.platform, gCrypto);
    identity.begin(kMac, "prod", provisionalBoard());
    CHECK(identity.ensure());
    CHECK(board.store.entries["id"].bytes[1] == static_cast<uint8_t>(IdentityCore::IdMode::MacProvisional));
  }
  {
    IdentityCore::Identity claimed(board.store, board.platform, gCrypto);
    claimed.begin(kMac, "prod", claimedBoard());
    CHECK(claimed.mode() == IdentityCore::IdMode::MacLocked);
    CHECK(board.store.entries.count("mode") == 1);
    CHECK(board.store.entries["mode"].bytes[0] == static_cast<uint8_t>(IdentityCore::IdMode::MacLocked));
  }
  IdentityCore::Identity afterReset(board.store, board.platform, gCrypto);
  afterReset.begin(kMac, "prod", provisionalBoard());
  CHECK(afterReset.state() == IdentityCore::State::Ready);
  CHECK(afterReset.mode() == IdentityCore::IdMode::MacLocked);
  CHECK(!afterReset.switchToFingerprint());
  CHECK(uidOf(afterReset) == "AO_240AC4123456");
}

TEST(mode_one_time_switch_for_both_reasons) {
  for (const char* reason : {"not_registered", "legacy_claim_closed"}) {
    const ClaimAnswer::Decision decision = ClaimAnswer::classify(200, "failed", reason);
    CHECK(decision.kind == ClaimAnswer::Kind::Final);
    CHECK(decision.switchToFingerprint);

    Board board;
    std::string switchedUid;
    {
      IdentityCore::Identity identity(board.store, board.platform, gCrypto);
      identity.begin(kMac, "prod", provisionalBoard());
      CHECK(!identity.switchToFingerprint());  // no blob yet
      CHECK(identity.ensure());
      CHECK(uidOf(identity) == "AO_240AC4123456");
      CHECK(identity.switchToFingerprint());
      switchedUid = uidOf(identity);
      CHECK(switchedUid.compare(0, 3, "AK_") == 0);
      CHECK(!identity.switchToFingerprint());  // once
      CHECK(!identity.lockMacMode());
    }
    IdentityCore::Identity rebooted(board.store, board.platform, gCrypto);
    rebooted.begin(kMac, "prod", provisionalBoard());
    CHECK(rebooted.mode() == IdentityCore::IdMode::FingerprintLocked);
    CHECK(uidOf(rebooted) == switchedUid);
  }
  // A locked MAC board never switches.
  Board locked;
  IdentityCore::Identity identity(locked.store, locked.platform, gCrypto);
  identity.begin(kMac, "prod", claimedBoard());
  CHECK(identity.ensure());
  CHECK(!identity.switchToFingerprint());
  CHECK(uidOf(identity) == "AO_240AC4123456");
}

TEST(mode_switch_write_failure_keeps_mac_id) {
  Board board;
  IdentityCore::Identity identity(board.store, board.platform, gCrypto);
  identity.begin(kMac, "prod", provisionalBoard());
  CHECK(identity.ensure());
  board.store.failSmallWrites = true;
  CHECK(!identity.switchToFingerprint());
  CHECK(identity.mode() == IdentityCore::IdMode::MacProvisional);
  CHECK(uidOf(identity) == "AO_240AC4123456");
}

TEST(mode_claimed_since_creation_counts_as_locked) {
  Board board;
  {
    IdentityCore::Identity identity(board.store, board.platform, gCrypto);
    identity.begin(kMac, "prod", provisionalBoard());
    CHECK(identity.ensure());
  }
  IdentityCore::Identity rebooted(board.store, board.platform, gCrypto);
  rebooted.begin(kMac, "prod", claimedBoard());
  CHECK(rebooted.mode() == IdentityCore::IdMode::MacLocked);
  CHECK(!rebooted.switchToFingerprint());
}

TEST(mode_key_inconsistent_with_blob_is_error) {
  Board board;
  board.store.putBlob("id", makeBlob(std::vector<uint8_t>(32, 7), IdentityCore::IdMode::FingerprintLocked));
  board.store.putU8("mode", static_cast<uint8_t>(IdentityCore::IdMode::MacLocked));
  IdentityCore::Identity identity(board.store, board.platform, gCrypto);
  identity.begin(kMac, "prod", claimedBoard());
  CHECK(identity.state() == IdentityCore::State::StorageError);
}

TEST(registration_and_conflict_flags) {
  Board board;
  {
    IdentityCore::Identity identity(board.store, board.platform, gCrypto);
    identity.begin(kMac, "prod", claimedBoard());
    CHECK(!identity.markRegistered());  // no blob yet
    CHECK(identity.ensure());
    CHECK(!identity.isRegistered());
    CHECK(identity.markRegistered());
    identity.markConflict();
    CHECK(identity.hasConflict());
  }
  {
    IdentityCore::Identity rebooted(board.store, board.platform, gCrypto);
    rebooted.begin(kMac, "prod", claimedBoard());
    CHECK(rebooted.isRegistered());
    CHECK(rebooted.hasConflict());
    CHECK(rebooted.clearConflict());
    rebooted.clearRegistered();
    CHECK(!rebooted.isRegistered());
  }
  // `reg` for another environment is not registered here.
  IdentityCore::Identity devBuild(board.store, board.platform, gCrypto);
  board.store.putString("reg", "prod");
  devBuild.begin(kMac, "dev", claimedBoard());
  CHECK(devBuild.hasIdentity());
  CHECK(!devBuild.isRegistered());
}

// ---------------------------------------------------------------------------
// ensure(): once under two threads, nothing with the radio off
// ---------------------------------------------------------------------------

TEST(ensure_runs_once_under_two_threads) {
  for (int round = 0; round < 20; ++round) {
    Board board;
    board.platform.seed = static_cast<uint32_t>(round + 3);
    IdentityCore::Identity identity(board.store, board.platform, gCrypto);
    identity.begin(kMac, "prod", blankBoard());
    bool resultA = false;
    bool resultB = false;
    std::string uidA;
    std::string uidB;
    std::thread first([&]() {
      resultA = identity.ensure();
      uidA = uidOf(identity);
    });
    std::thread second([&]() {
      resultB = identity.ensure();
      uidB = uidOf(identity);
    });
    first.join();
    second.join();
    CHECK(resultA && resultB);
    CHECK(board.store.blobWrites == 1);
    CHECK(uidA == uidB && !uidA.empty());
  }
}

TEST(ensure_with_radio_off_does_nothing) {
  Board board;
  board.platform.radio = false;
  IdentityCore::Identity identity(board.store, board.platform, gCrypto);
  identity.begin(kMac, "prod", blankBoard());
  CHECK(!identity.ensure());
  CHECK(!identity.ensure());
  CHECK(board.store.writeLog.empty());
  CHECK(board.platform.randomCalls == 0);
  CHECK(identity.state() == IdentityCore::State::Absent);
  // Once the radio is on, the same boot creates it.
  board.platform.radio = true;
  CHECK(identity.ensure());
  CHECK(board.store.blobWrites == 1);
}

TEST(ensure_before_begin_does_nothing) {
  Board board;
  IdentityCore::Identity identity(board.store, board.platform, gCrypto);
  CHECK(!identity.ensure());
  CHECK(board.store.writeLog.empty());
}

// ---------------------------------------------------------------------------
// Boot hold state machine
// ---------------------------------------------------------------------------

// Holds from t=0 for holdMs, then follows `after`: a list of (pressed, untilMs)
// segments, sampling every 16 ms. Returns the final result.
BootHold::Result runHold(uint32_t holdMs,
                         const std::vector<std::pair<bool, uint32_t>>& after = {},
                         bool pendingUpdate = false,
                         bool* sawWipeStage = nullptr) {
  BootHold::Machine machine;
  machine.start(0, pendingUpdate);
  uint32_t now = 0;
  BootHold::Result result;
  auto sample = [&](bool pressed) {
    result = machine.step(pressed, now);
    if (sawWipeStage && result.stage == BootHold::Stage::WipeReady) {
      *sawWipeStage = true;
    }
  };
  while (now < holdMs && !result.done) {
    sample(true);
    now += 16;
  }
  std::vector<std::pair<bool, uint32_t>> segments = after;
  if (segments.empty()) {
    segments.push_back({false, holdMs + 20000});
  }
  for (const auto& segment : segments) {
    while (now < segment.second && !result.done) {
      sample(segment.first);
      now += 16;
    }
  }
  while (!result.done && now < holdMs + 60000) {
    sample(false);
    now += 16;
  }
  return result;
}

TEST(boot_hold_short_holds_keep_old_meaning) {
  CHECK(runHold(1000).outcome == BootHold::Outcome::None);
  CHECK(runHold(3500).outcome == BootHold::Outcome::FactoryQaArm);
  CHECK(runHold(7000).outcome == BootHold::Outcome::Recovery);
}

TEST(boot_hold_release_at_12s_resets) {
  bool sawWipe = false;
  const BootHold::Result result = runHold(12000, {}, false, &sawWipe);
  CHECK(result.done);
  CHECK(result.outcome == BootHold::Outcome::FactoryReset);
  CHECK(!sawWipe);
}

TEST(boot_hold_release_at_14500ms_resets_without_wipe_stage) {
  bool sawWipe = false;
  const BootHold::Result result = runHold(14500, {}, false, &sawWipe);
  CHECK(result.outcome == BootHold::Outcome::FactoryReset);
  CHECK(!sawWipe);
}

TEST(boot_hold_15s_shows_wipe_stage) {
  BootHold::Machine machine;
  machine.start(0, false);
  BootHold::Result result;
  for (uint32_t now = 0; now <= 15008; now += 16) {
    result = machine.step(true, now);
  }
  CHECK(!result.done);
  CHECK(result.stage == BootHold::Stage::WipeReady);
  // Not reached earlier.
  BootHold::Machine early;
  early.start(0, false);
  for (uint32_t now = 0; now <= 14992; now += 16) {
    result = early.step(true, now);
  }
  CHECK(result.stage == BootHold::Stage::FactoryResetReady);
}

TEST(boot_hold_wipe_needs_3s_confirm_hold) {
  // Release at 20 s, press at 21 s (after the 500 ms ignore), hold 3.2 s.
  const BootHold::Result result = runHold(20000, {{false, 21000}, {true, 24300}, {false, 40000}});
  CHECK(result.outcome == BootHold::Outcome::Wipe);
}

TEST(boot_hold_tap_does_not_confirm) {
  // Several taps inside the window, then nothing: factory reset.
  const BootHold::Result result =
      runHold(20000, {{false, 21000}, {true, 21200}, {false, 23000}, {true, 23400}, {false, 40000}});
  CHECK(result.outcome == BootHold::Outcome::FactoryReset);
}

TEST(boot_hold_no_press_after_wipe_stage_resets) {
  const BootHold::Result result = runHold(16000);
  CHECK(result.outcome == BootHold::Outcome::FactoryReset);
}

TEST(boot_hold_press_within_500ms_is_ignored) {
  // Pressed 200 ms after release and held for 4 s: began in the ignore period,
  // so it never counts; then released and nothing more: factory reset.
  const BootHold::Result held = runHold(20000, {{false, 20200}, {true, 24200}, {false, 40000}});
  CHECK(held.outcome == BootHold::Outcome::FactoryReset);
  // The same hold started at 600 ms confirms.
  const BootHold::Result later = runHold(20000, {{false, 20600}, {true, 24000}, {false, 40000}});
  CHECK(later.outcome == BootHold::Outcome::Wipe);
}

TEST(boot_hold_confirm_must_complete_inside_window) {
  // Window: 20.5 s .. 30.5 s. A hold starting at 28 s ends after it closes.
  const BootHold::Result late = runHold(20000, {{false, 28000}, {true, 32000}, {false, 40000}});
  CHECK(late.outcome == BootHold::Outcome::FactoryReset);
  // A hold starting after the window: factory reset.
  const BootHold::Result after = runHold(20000, {{false, 31000}, {true, 35000}, {false, 40000}});
  CHECK(after.outcome == BootHold::Outcome::FactoryReset);
}

TEST(boot_hold_stuck_button_boots_normally) {
  const BootHold::Result result = runHold(50000, {{true, 60000}});
  CHECK(result.done);
  CHECK(result.outcome == BootHold::Outcome::StuckButton);
  CHECK(result.heldMs >= 45000 && result.heldMs < 45100);
}

TEST(boot_hold_update_pending_ends_at_10s) {
  bool sawWipe = false;
  const BootHold::Result result = runHold(30000, {{true, 40000}}, true, &sawWipe);
  CHECK(result.done);
  CHECK(result.outcome == BootHold::Outcome::None);
  CHECK(result.heldMs == 10000);
  CHECK(!sawWipe);
  CHECK(runHold(7000, {}, true).outcome == BootHold::Outcome::None);
}

TEST(boot_hold_release_bounce_is_debounced) {
  BootHold::Machine machine;
  machine.start(0, false);
  BootHold::Result result;
  uint32_t now = 0;
  for (; now < 6000; now += 16) {
    result = machine.step(true, now);
  }
  result = machine.step(false, now);  // one bouncing sample
  now += 16;
  for (; now < 12000; now += 16) {
    result = machine.step(true, now);
  }
  CHECK(!result.done);
  for (; now < 12100; now += 16) {
    result = machine.step(false, now);
  }
  CHECK(result.done);
  CHECK(result.outcome == BootHold::Outcome::FactoryReset);
}

// ---------------------------------------------------------------------------
// Redeem answers (3.11) and firmware floor
// ---------------------------------------------------------------------------

TEST(claim_answer_table) {
  using ClaimAnswer::Kind;
  using ClaimAnswer::Next;
  CHECK(ClaimAnswer::classify(200, "claimed", nullptr).kind == Kind::Claimed);
  CHECK(ClaimAnswer::classify(200, "retry", "session_not_bound").kind == Kind::Retry);
  CHECK(ClaimAnswer::classify(200, "retry", "identity_key_required").kind == Kind::RetryWithKey);
  for (const char* reason : {"identity_proof_invalid", "session_bound_to_other_board"}) {
    CHECK(ClaimAnswer::classify(200, "rejected", reason).kind == Kind::Final);
  }
  const ClaimAnswer::Decision mismatch = ClaimAnswer::classify(200, "rejected", "identity_key_mismatch");
  CHECK(mismatch.kind == Kind::Final && mismatch.setConflict && !mismatch.switchToFingerprint);
  for (const char* reason : {"owned_by_other_account", "registration_closed", "registration_limit",
                             "account_registration_limit", "claim_limit", "identity_revoked", "firmware_too_old"}) {
    const ClaimAnswer::Decision decision = ClaimAnswer::classify(200, "failed", reason);
    CHECK(decision.kind == Kind::Final && !decision.switchToFingerprint && !decision.setConflict);
  }
  CHECK(ClaimAnswer::classify(200, "expired", "session_expired").kind == Kind::Final);
  CHECK(ClaimAnswer::classify(200, "expired", "session_invalid").kind == Kind::Final);
  CHECK(ClaimAnswer::classify(404, nullptr, nullptr).kind == Kind::FunctionMissing);
  CHECK(ClaimAnswer::classify(400, nullptr, nullptr).kind == Kind::Malformed);
  CHECK(ClaimAnswer::classify(500, nullptr, nullptr).kind == Kind::Transport);
  CHECK(ClaimAnswer::classify(429, nullptr, nullptr).kind == Kind::Transport);
  CHECK(ClaimAnswer::classify(-1, nullptr, nullptr).kind == Kind::Transport);
  CHECK(ClaimAnswer::classify(200, nullptr, nullptr).kind == Kind::Transport);
  CHECK(ClaimAnswer::classify(200, "something_new", "x").kind == Kind::Transport);

  ClaimAnswer::RetryPolicy policy;
  CHECK(policy.next(ClaimAnswer::classify(200, "retry", "session_not_bound"), false, false).delayMs == 3000);
  CHECK(policy.next(ClaimAnswer::classify(200, "claimed", nullptr), false, false).action == Next::Action::Done);
  CHECK(policy.next(ClaimAnswer::classify(200, "retry", "identity_key_required"), false, false).delayMs == 0);
  CHECK(policy.next(ClaimAnswer::classify(200, "retry", "identity_key_required"), false, true).action == Next::Action::Final);
  CHECK(policy.next(ClaimAnswer::classify(404, nullptr, nullptr), true, false).action == Next::Action::FallbackLegacy);
  const Next fingerprintMissing = policy.next(ClaimAnswer::classify(404, nullptr, nullptr), false, false);
  CHECK(fingerprintMissing.action == Next::Action::RetryAfter && fingerprintMissing.delayMs == 30000);

  // Transport backoff: 3 s doubling to 60 s, never final.
  policy.reset();
  const uint32_t expected[] = {3000, 6000, 12000, 24000, 48000, 60000, 60000, 60000};
  for (uint32_t delay : expected) {
    const Next next = policy.next(ClaimAnswer::classify(503, nullptr, nullptr), false, false);
    CHECK(next.action == Next::Action::RetryAfter && next.delayMs == delay);
  }

  // HTTP 400: five retries, then final.
  policy.reset();
  for (int attempt = 0; attempt < 5; ++attempt) {
    CHECK(policy.next(ClaimAnswer::classify(400, nullptr, nullptr), false, false).action == Next::Action::RetryAfter);
  }
  CHECK(policy.next(ClaimAnswer::classify(400, nullptr, nullptr), false, false).action == Next::Action::Final);
}

TEST(enroll_answers) {
  using ClaimAnswer::EnrollAction;
  CHECK(ClaimAnswer::classifyEnroll(true, "enrolled", "").action == EnrollAction::MarkRegistered);
  CHECK(ClaimAnswer::classifyEnroll(true, "rejected", "identity_key_mismatch").action == EnrollAction::MarkConflict);
  CHECK(ClaimAnswer::classifyEnroll(true, "rejected", "no_owner").action == EnrollAction::StopUntilClaim);
  CHECK(ClaimAnswer::classifyEnroll(true, "rejected", "identity_revoked").action == EnrollAction::StopUntilClaim);
  // token_too_new: wait quietly, no conflict, no reg.
  const ClaimAnswer::EnrollDecision tooNew = ClaimAnswer::classifyEnroll(true, "retry", "token_too_new");
  CHECK(tooNew.action == EnrollAction::RetryLater);
  CHECK(!tooNew.log);
  // Anything unknown: retry later, logged, never final, never a conflict.
  const char* unknown[][2] = {{"retry", "something_new"}, {"rejected", "something_new"}, {"weird", "identity_key_mismatch"},
                              {"", ""}, {"enrolled_maybe", ""}};
  for (const auto& answer : unknown) {
    const ClaimAnswer::EnrollDecision decision = ClaimAnswer::classifyEnroll(true, answer[0], answer[1]);
    CHECK(decision.action == EnrollAction::RetryLater);
    CHECK(decision.log);
  }
  CHECK(ClaimAnswer::classifyEnroll(true, nullptr, nullptr).action == EnrollAction::RetryLater);
  CHECK(ClaimAnswer::classifyEnroll(false, "enrolled", "").action == EnrollAction::RetryLater);  // unparsed
}

TEST(claimed_answer_never_registers_a_mac_board) {
  CHECK(!ClaimAnswer::markRegisteredAfterClaim(true));
  CHECK(ClaimAnswer::markRegisteredAfterClaim(false));
  // A `claimed` answer stays Done for both modes; only `reg` differs.
  ClaimAnswer::RetryPolicy policy;
  const ClaimAnswer::Decision claimed = ClaimAnswer::classify(200, "claimed", "");
  CHECK(claimed.kind == ClaimAnswer::Kind::Claimed);
  CHECK(!claimed.setConflict);
  CHECK(policy.next(claimed, true, false).action == ClaimAnswer::Next::Action::Done);
}

TEST(legacy_refusal_bound_ends_after_15_minutes) {
  ClaimAnswer::LegacyRefusalBound bound;
  const uint32_t start = 4294967295UL - 60000UL;  // crosses the millis() wrap
  CHECK(!bound.noteRefusal(start));
  CHECK(!bound.noteRefusal(start + 3000));
  CHECK(!bound.noteRefusal(start + ClaimAnswer::kLegacyRefusalLimitMs - 1));
  CHECK(bound.noteRefusal(start + ClaimAnswer::kLegacyRefusalLimitMs));
  bound.reset();
  CHECK(!bound.noteRefusal(start + ClaimAnswer::kLegacyRefusalLimitMs + 5));  // starts again
  CHECK(ClaimAnswer::kLegacyRefusalLimitMs == 900000UL);
}

TEST(firmware_floor) {
  int comparison = 0;
  CHECK(FirmwareVersion::compare("2.0.0-beta.23", "2.0.0-beta.3", comparison) && comparison == 1);
  CHECK(FirmwareVersion::compare("2.0.0", "2.0.0-beta.23", comparison) && comparison == 1);
  CHECK(FirmwareVersion::compare("1.0.0", "2.0.0-beta.1", comparison) && comparison == -1);
  CHECK(FirmwareVersion::compare("1.2.3", "1.2.3", comparison) && comparison == 0);
  CHECK(FirmwareVersion::compare("2.0.0-beta", "2.0.0-beta.0", comparison) && comparison == 0);
  CHECK(!FirmwareVersion::compare("2.0", "2.0.0", comparison));
  CHECK(!FirmwareVersion::compare("v2.0.0", "2.0.0", comparison));
  CHECK(!FirmwareVersion::compare("2.0.0-", "2.0.0", comparison));
  CHECK(FirmwareVersion::isBelowFloor("2.0.0-beta.23", "2.0.0-beta.24"));
  CHECK(!FirmwareVersion::isBelowFloor("2.0.0-beta.24", "2.0.0-beta.24"));
  CHECK(!FirmwareVersion::isBelowFloor("2.1.0", "2.0.0-beta.24"));
  CHECK(FirmwareVersion::isOwnBuild("2.0.1-mine.1"));
  CHECK(FirmwareVersion::isOwnBuild("2.0.1-mine"));
  CHECK(!FirmwareVersion::isOwnBuild("2.0.1"));
  CHECK(!FirmwareVersion::isOwnBuild("2.0.1-test.3"));
  CHECK(!FirmwareVersion::isOwnBuild("2.0.1-minea.3"));
  CHECK(!FirmwareVersion::isOwnBuild("garbage"));
  CHECK(FirmwareVersion::isBelowFloor("garbage", "2.0.0-beta.24"));  // unreadable counts as lower
  CHECK(FirmwareVersion::isBelowFloor("", "2.0.0-beta.24"));
  CHECK(!FirmwareVersion::isBelowFloor("1.0.0", ""));  // no floor
}

// ---------------------------------------------------------------------------
// nvs adapter decisions
// ---------------------------------------------------------------------------

TEST(nvs_read_status_mapping) {
  using NvsEvidence::NvsResult;
  using IdentityCore::ReadStatus;
  CHECK(NvsEvidence::readStatusFor(NvsResult::Ok) == ReadStatus::Ok);
  CHECK(NvsEvidence::readStatusFor(NvsResult::NotFound) == ReadStatus::NotFound);
  CHECK(NvsEvidence::readStatusFor(NvsResult::TypeMismatch) == ReadStatus::WrongSize);
  CHECK(NvsEvidence::readStatusFor(NvsResult::InvalidLength) == ReadStatus::WrongSize);
  CHECK(NvsEvidence::readStatusFor(NvsResult::OtherError) == ReadStatus::Error);
  CHECK(NvsEvidence::openStatusFor(NvsResult::Ok) == ReadStatus::Ok);
  CHECK(NvsEvidence::openStatusFor(NvsResult::NotFound) == ReadStatus::NotFound);
  CHECK(NvsEvidence::openStatusFor(NvsResult::OtherError) == ReadStatus::Error);
  CHECK(NvsEvidence::openStatusFor(NvsResult::TypeMismatch) == ReadStatus::Error);
}

TEST(nvs_key_presence) {
  using NvsEvidence::NvsResult;
  using IdentityCore::Evidence;
  const NvsResult none[] = {NvsResult::NotFound, NvsResult::NotFound, NvsResult::NotFound, NvsResult::NotFound};
  const NvsResult asString[] = {NvsResult::NotFound, NvsResult::NotFound, NvsResult::Ok, NvsResult::NotFound};
  const NvsResult otherType[] = {NvsResult::TypeMismatch, NvsResult::NotFound, NvsResult::NotFound, NvsResult::NotFound};
  const NvsResult failed[] = {NvsResult::NotFound, NvsResult::OtherError, NvsResult::NotFound, NvsResult::NotFound};
  const NvsResult failedButFound[] = {NvsResult::OtherError, NvsResult::Ok, NvsResult::NotFound, NvsResult::NotFound};
  CHECK(NvsEvidence::presenceFrom(NvsResult::NotFound, nullptr, 0) == Evidence::Absent);  // no namespace
  CHECK(NvsEvidence::presenceFrom(NvsResult::OtherError, nullptr, 0) == Evidence::Error);
  CHECK(NvsEvidence::presenceFrom(NvsResult::Ok, none, 4) == Evidence::Absent);
  CHECK(NvsEvidence::presenceFrom(NvsResult::Ok, asString, 4) == Evidence::Present);
  CHECK(NvsEvidence::presenceFrom(NvsResult::Ok, otherType, 4) == Evidence::Present);
  CHECK(NvsEvidence::presenceFrom(NvsResult::Ok, failed, 4) == Evidence::Error);
  CHECK(NvsEvidence::presenceFrom(NvsResult::Ok, failedButFound, 4) == Evidence::Present);
  CHECK(NvsEvidence::presenceFrom(NvsResult::Ok, nullptr, 0) == Evidence::Error);
}

TEST(nvs_ready_for_tracking) {
  using NvsEvidence::NvsResult;
  using IdentityCore::Evidence;
  CHECK(NvsEvidence::readyForTrackingFrom(NvsResult::NotFound, NvsResult::OtherError, 0) == Evidence::Absent);
  CHECK(NvsEvidence::readyForTrackingFrom(NvsResult::OtherError, NvsResult::Ok, 1) == Evidence::Error);
  CHECK(NvsEvidence::readyForTrackingFrom(NvsResult::Ok, NvsResult::Ok, 1) == Evidence::Present);
  CHECK(NvsEvidence::readyForTrackingFrom(NvsResult::Ok, NvsResult::Ok, 0) == Evidence::Absent);  // false
  CHECK(NvsEvidence::readyForTrackingFrom(NvsResult::Ok, NvsResult::NotFound, 0) == Evidence::Absent);
  CHECK(NvsEvidence::readyForTrackingFrom(NvsResult::Ok, NvsResult::TypeMismatch, 0) == Evidence::Error);
  CHECK(NvsEvidence::readyForTrackingFrom(NvsResult::Ok, NvsResult::OtherError, 0) == Evidence::Error);
}

// ---------------------------------------------------------------------------
// Every PlatformIO env: firmware version >= identity floor
// ---------------------------------------------------------------------------

std::string readFile(const std::string& path);
std::string gIniPath;
std::string gConfigPath;

std::string trim(const std::string& text) {
  const size_t begin = text.find_first_not_of(" \t\r\n");
  if (begin == std::string::npos) {
    return "";
  }
  const size_t end = text.find_last_not_of(" \t\r\n");
  return text.substr(begin, end - begin + 1);
}

typedef std::map<std::string, std::map<std::string, std::string> > IniSections;

// Minimal reader for platformio.ini: sections, keys, indented continuation
// lines, ';' comment lines.
IniSections parseIni(const std::string& text) {
  IniSections sections;
  std::string section;
  std::string key;
  std::istringstream lines(text);
  std::string line;
  while (std::getline(lines, line)) {
    const std::string trimmed = trim(line);
    if (trimmed.empty() || trimmed[0] == ';' || trimmed[0] == '#') {
      continue;
    }
    if (trimmed[0] == '[') {
      section = trimmed.substr(1, trimmed.find(']') - 1);
      key.clear();
      continue;
    }
    if ((line[0] == ' ' || line[0] == '\t') && !key.empty()) {
      sections[section][key] += "\n" + trimmed;
      continue;
    }
    const size_t equals = trimmed.find('=');
    if (equals == std::string::npos) {
      continue;
    }
    key = trim(trimmed.substr(0, equals));
    sections[section][key] = trim(trimmed.substr(equals + 1));
  }
  return sections;
}

std::string resolveBuildFlags(const IniSections& sections, const std::string& sectionName, int depth) {
  if (depth > 8 || sections.find(sectionName) == sections.end()) {
    return "";
  }
  const std::map<std::string, std::string>& keys = sections.at(sectionName);
  std::string flags;
  if (keys.count("build_flags")) {
    flags = keys.at("build_flags");
  } else if (keys.count("extends")) {
    return resolveBuildFlags(sections, trim(keys.at("extends")), depth + 1);
  } else if (sectionName != "env") {
    return resolveBuildFlags(sections, "env", depth + 1);
  }
  // Expand ${env.build_flags} and ${env:NAME.build_flags}.
  size_t start = 0;
  while ((start = flags.find("${", start)) != std::string::npos) {
    const size_t end = flags.find('}', start);
    const std::string reference = flags.substr(start + 2, end - start - 2);
    const std::string target = reference.substr(0, reference.rfind(".build_flags"));
    const std::string expansion = resolveBuildFlags(sections, target, depth + 1);
    flags.replace(start, end - start + 1, expansion);
    start += expansion.size();
  }
  return flags;
}

// Value of -D NAME=\"value\" in a flag list, or "".
std::string flagValue(const std::string& flags, const std::string& name) {
  const std::string marker = name + "=\\\"";
  const size_t at = flags.find(marker);
  if (at == std::string::npos) {
    return "";
  }
  const size_t begin = at + marker.size();
  return flags.substr(begin, flags.find("\\\"", begin) - begin);
}

// The quoted values of every `#define NAME "value"` in config.h, in order.
std::vector<std::string> configDefaults(const std::string& text, const std::string& name) {
  std::vector<std::string> values;
  const std::string marker = "#define " + name + " \"";
  size_t at = 0;
  while ((at = text.find(marker, at)) != std::string::npos) {
    const size_t begin = at + marker.size();
    values.push_back(text.substr(begin, text.find('"', begin) - begin));
    at = begin;
  }
  return values;
}

TEST(every_env_version_is_at_least_its_identity_floor) {
  const std::string ini = readFile(gIniPath);
  const std::string config = readFile(gConfigPath);
  CHECK(!ini.empty());
  CHECK(!config.empty());
  if (ini.empty() || config.empty()) {
    return;
  }
  const std::vector<std::string> defaultVersion = configDefaults(config, "ADDONE_FIRMWARE_VERSION");
  // config.h: first the prod floor, then the floor of every other profile.
  const std::vector<std::string> defaultFloors = configDefaults(config, "ADDONE_IDENTITY_MIN_FIRMWARE_VERSION");
  // config.h: first the prod default version, then every other profile's.
  CHECK(defaultVersion.size() == 2);
  CHECK(defaultFloors.size() == 2);
  if (defaultVersion.size() != 2 || defaultFloors.size() != 2) {
    return;
  }

  const IniSections sections = parseIni(ini);
  int envCount = 0;
  for (IniSections::const_iterator it = sections.begin(); it != sections.end(); ++it) {
    if (it->first.compare(0, 4, "env:") != 0) {
      continue;
    }
    ++envCount;
    const std::string flags = resolveBuildFlags(sections, it->first, 0);
    const bool prod = flags.find("ADDONE_CONFIG_PROFILE_PROD") != std::string::npos;
    std::string version = flagValue(flags, "ADDONE_FIRMWARE_VERSION");
    std::string floor = flagValue(flags, "ADDONE_IDENTITY_MIN_FIRMWARE_VERSION");
    if (version.empty()) {
      version = prod ? defaultVersion[0] : defaultVersion[1];
    }
    if (floor.empty()) {
      floor = prod ? defaultFloors[0] : defaultFloors[1];
    }
    const bool ok = !FirmwareVersion::isBelowFloor(version.c_str(), floor.c_str());
    std::printf("     %-44s version %-14s floor %s%s\n", it->first.c_str() + 4, version.c_str(), floor.c_str(), ok ? "" : "  BELOW FLOOR");
    CHECK(ok);
  }
  CHECK(envCount >= 1);
}

std::string readFile(const std::string& path) {
  std::ifstream input(path);
  if (!input) {
    return "";
  }
  std::stringstream buffer;
  buffer << input.rdbuf();
  return buffer.str();
}

} // namespace

int main(int argc, char** argv) {
  const std::string vectorPath = argc > 1 ? argv[1] : "test/vectors/identity_proof_v1.json";
  gIniPath = argc > 2 ? argv[2] : "platformio.ini";
  gConfigPath = argc > 3 ? argv[3] : "include/config.h";
  const std::string text = readFile(vectorPath);
  if (text.empty()) {
    std::printf("Cannot read shared vectors at %s\n", vectorPath.c_str());
    return 2;
  }
  try {
    gVectors = MiniJson::Parser(text).parse();
    if (gVectors["scheme"].str() != IdentityProof::kScheme) {
      std::printf("Vector scheme mismatch.\n");
      return 2;
    }
  } catch (const std::exception& error) {
    std::printf("Cannot parse shared vectors: %s\n", error.what());
    return 2;
  }

  int failedTests = 0;
  for (const TestCase& test : registry()) {
    gCurrentTest = test.name;
    const int failuresBefore = gFailures;
    try {
      test.body();
    } catch (const std::exception& error) {
      ++gFailures;
      std::printf("  FAIL %s: exception %s\n", test.name, error.what());
    }
    const bool passed = gFailures == failuresBefore;
    if (!passed) {
      ++failedTests;
    }
    std::printf("%s %s\n", passed ? "ok  " : "FAIL", test.name);
  }
  std::printf("\n%zu tests, %d failed; %d checks, %d failed\n", registry().size(), failedTests, gChecks, gFailures);
  return gFailures == 0 ? 0 : 1;
}
