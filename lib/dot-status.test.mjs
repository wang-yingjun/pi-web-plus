import test from "node:test";
import assert from "node:assert/strict";
import { formatDotStatus } from "./dot-status.ts";

test("status text is rendered from plan records without a model call", () => {
  const text = formatDotStatus([{ planId: "p1", version: 3, goal: "目标 A", status: "running", tasks: [{ title: "检查", status: "waiting_for_review", lastProgress: "有证据" }] }]);
  assert.match(text, /目标 A/);
  assert.match(text, /版本 v3/);
  assert.match(text, /waiting_for_review/);
  assert.match(text, /有证据/);
});

test("status can be bound to one selected plan and does not silently fall back", () => {
  const plans = [
    { planId: "p1", goal: "A", status: "approved", tasks: [] },
    { planId: "p2", goal: "B", status: "paused", tasks: [] },
  ];
  assert.match(formatDotStatus(plans, "p2"), /计划：B/);
  assert.doesNotMatch(formatDotStatus(plans, "p2"), /计划：A/);
  assert.match(formatDotStatus(plans, "unknown"), /指定计划不存在/);
});
