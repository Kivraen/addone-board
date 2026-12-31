import assert from "node:assert/strict";
import test from "node:test";
import { boardFrame, pictureFrame } from "../lib/board-frame.ts";

const palette = {dayOn:"#3682FF",weekSuccess:"#FFFFFF",weekFail:"#000000"};
const today = {weekIndex:0,dayIndex:4};
test("all 147 days address a single column and bit",()=>{
  for(let col=0;col<21;col++) for(let row=0;row<7;row++) {
    const cells = Array.from({length:8},()=>Array(21).fill("future"));
    cells[row][col] = "done";
    const frame = boardFrame(cells,palette,today);
    assert.equal(frame.length,25);
    assert.equal(frame[col],1<<row);
    assert.equal(frame.slice(0,21).filter(Boolean).length,1);
    assert.deepEqual(frame.slice(21),[0x3682ff,0xffffff,0,4]);
  }
});
test("the renderer preserves derived historical results, black LEDs and unfinished weeks",()=>{
  const cells = Array.from({length:8},()=>Array(21).fill("socket"));
  for (let row=0;row<7;row++) cells[row][0]="done";
  cells[7][0]="weekSuccess";
  cells[7][1]="weekFail";
  cells[7][2]="weekSuccess";
  const frame = boardFrame(cells,palette,today);
  assert.deepEqual(frame.slice(0,4),[255,256,128,0]);
});

test("under a picture the lights are dark and only the table keeps their light",()=>{
  const cells = Array.from({length:8},()=>Array(21).fill("socket"));
  cells[0][0]="done";
  cells[6][0]="done";
  cells[7][0]="weekSuccess";
  cells[7][1]="weekFail";
  const frame = boardFrame(cells,palette,today,{tableLight:0.5});
  // Bits 0 to 8 light the board: none. The table reads the days from bit 11 and the weeks from bit 9.
  assert.deepEqual(frame.slice(0,2),[((1|64)<<11)|512,1024]);
  assert.ok(frame.slice(0,21).every((word)=>(word&511)===0));
  assert.deepEqual(frame.slice(21,24),[0x1b4180,0x808080,0]);
  assert.deepEqual(boardFrame(cells,palette,today,{tableLight:0}).slice(21,24),[0,0,0]);
});

test("a picture gives the live board one color for each light", () => {
  const frame = new Uint8Array(504);
  frame.set([255, 128, 1], 3 * (7 * 21 + 20));
  const picture = pictureFrame(frame);
  assert.equal(picture.length, 168);
  assert.equal(picture[167], 0xff8001);
  assert.equal(picture[0], 0);
});
