#pragma once

// Firmware version comparison, matching public.compare_firmware_versions on
// the server: MAJOR.MINOR.PATCH with an optional -label or -label.N; a release
// without a label sorts after any labelled build of the same number.
// Pure C++ (host-tested).

namespace FirmwareVersion {

// -1, 0 or 1 in `outComparison`; false if either version cannot be read.
bool compare(const char* left, const char* right, int& outComparison);

// True when `version` is below `floor`, or cannot be read. An empty or null
// floor means no floor.
bool isBelowFloor(const char* version, const char* floor);

// True for a changed firmware of someone's own, "2.0.1-mine" or "2.0.1-mine.3".
// It never installs an update from the server (Docs/CORE.md, "Version").
bool isOwnBuild(const char* version);

} // namespace FirmwareVersion
