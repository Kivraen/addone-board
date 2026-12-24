#pragma once

#include <stdint.h>

// The drawing tools the animations share (board_animation, checkin_animation, board_art): whole
// numbers only, no Arduino. Time and shares run from 0 to 1024, a full turn is 1024, brightness
// runs from 0 to 256. A frame is 168 lights, row by row, each red, green, blue.
namespace BoardDraw {

constexpr int kDrawRows = 8;
constexpr int kDrawCols = 21;
constexpr int kLights = kDrawRows * kDrawCols;
constexpr int kOne = 1024;

extern const uint8_t kWhite[3];
extern const uint8_t kGreen[3];
extern const uint8_t kRed[3];

// The frame being drawn, and whether left and right are swapped. The board draws one at a time.
extern uint8_t* canvas;
extern bool flipped;

int low(int a, int b);
int high(int a, int b);
int size(int value);
int root(int value);  // up to 511
int ease(int p);
// How far t is between a and b.
int part(int t, int a, int b);
// Close to a sine, from -256 to 256.
int wave(int angle);
// Always the same "random" number for n, 0 to 255.
int dice(int n);

int offset(int row, int col);
// Adds a light; where two meet, the brighter one shows. Outside the board it does nothing.
void put(int row, int col, const uint8_t* color, int level);
// The same for a place between lights, in 1024ths.
void place(int row, int col, const uint8_t* color, int level);
// A color between two.
void blend(const uint8_t* x, const uint8_t* y, int p, uint8_t* out);
void putMix(int row, int col, const uint8_t* x, const uint8_t* y, int p, int level);

}  // namespace BoardDraw
