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

// What a light gets for a color at the board's brightness (0 to 255; the board has 2 to 40), as steps of
// the LED itself. Down there a light has only a few steps, and a color rounded to them can become
// another one: at level 2 a fading orange turned red and yellow. So the strongest channel is as before,
// the other two are rounded to fit it, and the lowest step is left out for a color it can't show.
// Everything the board shows goes through here (BoardRenderer::show_), so effects just draw.
// level, up to 256: how far the color is dimmed. Said here and not worked into the color, a fade keeps its
// color in every step. out can be color.
void led(const uint8_t* color, uint8_t brightness, uint8_t* out, int level = 256);

// One light on its way from one picture to the next; p runs from 0 to 1024. Each light goes in its own time:
// out in its old color, then on in the new one, never through a color between. A light that is nearly the
// same in both goes straight over, and one that is the same stays as it is. Returns the level
// for the color in out, which can be from.
int turn(const uint8_t* from, const uint8_t* to, int light, int p, uint8_t* out);

// A number as large as fits, seven lights high: up to three digits six wide, four of them four, five of
// them three. The digits go from left to right; returns how many there are.
int digits(int number, int* list, int& wide, int& left);
// Whether a digit three lights wide and five high has a light here; digitAt is the same at a size of digits().
bool digitLit(int digit, int row, int col);
bool digitAt(int digit, int wide, int row, int col);
constexpr int kMaxDigits = 5;

}  // namespace BoardDraw
