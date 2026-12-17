import test from "node:test";
import assert from "node:assert/strict";
import { createKeyedLock } from "./keyed-lock.ts";

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test("keyed lock serializes one Session while allowing independent Sessions concurrently", async () => {
  const lock = createKeyedLock();
  let activeA = 0;
  let maxA = 0;
  const runA = () => lock("session-a", async () => {
    activeA++;
    maxA = Math.max(maxA, activeA);
    await delay(10);
    activeA--;
  });
  await Promise.all([runA(), runA(), lock("session-b", async () => delay(2))]);
  assert.equal(maxA, 1);
});

test("a rejected operation releases the lock for its next waiter", async () => {
  const lock = createKeyedLock();
  await assert.rejects(() => lock("session", async () => { throw new Error("expected"); }), /expected/);
  assert.equal(await lock("session", async () => "next"), "next");
});
