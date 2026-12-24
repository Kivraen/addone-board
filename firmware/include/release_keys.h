#pragma once

// Who may sign firmware that boards take over the internet: two P-256 public
// keys, the one in use and a spare (130 hex digits each, from
// `node tools/firmware-release/sign.mjs new-key`). A file signed with neither
// is refused. Both empty: no signature is asked for.
// This is only about updates from the server. USB and the board's own Wi-Fi
// page, which needs a press of the button, take any firmware.
#ifndef ADDONE_RELEASE_KEY
#define ADDONE_RELEASE_KEY "049bedac38567f1c7cc7679777c5c3e81fef4c3b2d826eaf9b0f908685a2b30cb0fb7c9b66ebd6f430b5a1ca0e73cfeea1235025e2384800cd867897ee70d2168c"
#endif
#ifndef ADDONE_RELEASE_SPARE_KEY
#define ADDONE_RELEASE_SPARE_KEY "04c21d22308266e5e4a682b0a1733facd5f558a61ed1ae5c24121ce3bf1d0849ae8f3cd0a1a74ce711af7177d63eb0161a6b0f55d8c329f0bdd6021866ad82a05e"
#endif
