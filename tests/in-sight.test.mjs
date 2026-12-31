import assert from "node:assert/strict";
import test from "node:test";

import { LET_GO_MS, watchSight } from "../lib/in-sight.ts";

function stack(parent) {
  const heard = { transitionEnd: new Set(), transitionStart: new Set() };
  const say = (event) => (closing) => heard[event].forEach((moved) => moved({ data: { closing } }));
  return {
    addListener: (event, moved) => (heard[event].add(moved), () => heard[event].delete(moved)),
    end: say("transitionEnd"),
    getParent: () => parent,
    listeners: () => heard.transitionEnd.size + heard.transitionStart.size,
    start: say("transitionStart"),
  };
}
function seen(page) {
  const is = { now: true };
  is.stop = watchSight(page, (isInSight) => (is.now = isInSight));
  return is;
}

test("a page rests once another one lies over it, and moves again as soon as that one leaves", () => {
  const page = stack();
  const is = seen(page);
  page.start(true);
  assert.equal(is.now, true);
  page.end(true);
  assert.equal(is.now, false);
  page.start(false);
  assert.equal(is.now, true);
  page.end(false);
  assert.equal(is.now, true);
});

test("half a swipe back leaves it resting again, and a real one afterwards doesn't", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = stack();
  const is = seen(page);
  page.end(true);
  page.start(false);
  t.mock.timers.tick(LET_GO_MS - 1);
  assert.equal(is.now, true);
  // Again, before the first one is over: the wait begins anew.
  page.start(false);
  t.mock.timers.tick(LET_GO_MS - 1);
  assert.equal(is.now, true);
  t.mock.timers.tick(1);
  assert.equal(is.now, false);
  page.start(false);
  page.end(false);
  t.mock.timers.tick(LET_GO_MS * 2);
  assert.equal(is.now, true);
});

test("a page that opens and is never told that it arrived keeps moving", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = stack();
  const is = seen(page);
  page.start(false);
  t.mock.timers.tick(LET_GO_MS * 2);
  assert.equal(is.now, true);
});

test("a page of the stack around it covers it too, and nothing is left behind", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const root = stack();
  const page = stack(root);
  const is = seen(page);
  page.end(true);
  root.end(true);
  page.end(false);
  assert.equal(is.now, false);
  root.start(false);
  assert.equal(is.now, true);
  is.stop();
  t.mock.timers.tick(LET_GO_MS);
  assert.equal(is.now, true);
  assert.equal(page.listeners() + root.listeners(), 0);
});
