#pragma once

#include <stddef.h>
#include <stdint.h>

// A piece of art for the board: up to 32 pictures of 168 lights in 16 colors. Pure: no Arduino.
//
// The bytes are what the app and the server send (base64url) and what the board keeps:
//   0       format, 1
//   1       number of pictures, 1 to 32
//   2, 3    how long one picture stays, in milliseconds, 40 to 2000, low byte first
//   4       bit 0: fade from picture to picture; bits 1 to 5, times 2: how many seconds the first
//           picture stays before the pictures run through once; bit 6: the last color is a star, which
//           glows and dims by itself; bit 7: a story, whose pictures take hours, up to the next day.
//           Bytes 2 and 3 of a story are the minute of the day it starts at; 1440 or more: the check-in
//   5..52   16 colors, each red, green, blue; the first one is always off
//   53..    the pictures, 84 bytes each: two lights in a byte, the first in the high half
namespace BoardArt {

constexpr size_t kHeadBytes = 53;
constexpr size_t kPictureBytes = 84;
constexpr uint8_t kMaxPictures = 32;
constexpr size_t kMaxBytes = kHeadBytes + kMaxPictures * kPictureBytes;

bool valid(const uint8_t* piece, size_t length);
// A story's whole way, from its first picture to its last.
constexpr int32_t kWhole = 16384;

// The piece must be valid for both. How far a story is, 0 to kWhole; minute is the time on the wall,
// left the minutes until the board's next day.
int32_t storyShare(const uint8_t* piece, uint32_t elapsedMs, int minute, int left);
// How long the pictures take to run through once; 0 for a story.
uint32_t runMs(const uint8_t* piece);
// A cheer plays from its second picture, where the first light stands at the edge, to its last one that
// moves. Around them the server's pictures hold the plain days, at the end for a second; the board changes
// straight from and to what it shows otherwise.
uint32_t movesFromMs(const uint8_t* piece);
uint32_t movingMs(const uint8_t* piece);
// How long the first picture stays before that, when a piece starts.
uint32_t firstRestMs(const uint8_t* piece);
void draw(const uint8_t* piece, uint32_t elapsedMs, int32_t share, uint8_t* out);
// msOfMinute runs from 0 to 59999.
// Both in the color of a lit day.
void drawClock(int hour, int minute, const uint8_t* color, uint8_t* out);
void drawNumber(int number, uint32_t ms, const uint8_t* color, uint8_t* out);
// Light by light from one picture to the next; p runs from 0 to 1024. A light that is the same in both
// stays as it is. out may not be from or to.
void dissolve(const uint8_t* from, const uint8_t* to, int p, uint8_t* out);

}  // namespace BoardArt
