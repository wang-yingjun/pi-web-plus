import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyPlanTransition, applyTaskReview, applyTaskRetry, assertPlanVersion, parseStoredArray, settlePlanStatus, shouldRecoverStaleTask, transitionTaskStatus, writeJsonAtomic } from "./dot-state.ts";

const timestamp = "2026-10-24T00:00:00.000Z";
const sample = () => ({
  planId: "plan-test",
  status: "running",
  tasks: [
    { taskId: "running-1", title: "当前任务", status: "running" },
    { taskId: "queued-1", title: "待执行任务", status: "queued" },
    { taskId: "review-1", title: "待复核任务", status: "waiting_for_review" },
  ],
});

test("pause persists paused state and does not claim a running child was stopped", () => {
  const paused = applyPlanTransition(sample(), "pause", timestamp);
  assert.equal(paused.status, "paused");
  assert.equal(paused.updatedAt, timestamp);
  assert.deepEqual(paused.tasks.map(task => task.status), ["running", "paused", "waiting_for_review"]);
});

test("resume re-queues only work that had not started", () => {
  const paused = applyPlanTransition(sample(), "pause", timestamp);
  const resumed = applyPlanTransition(paused, "resume", timestamp);
  assert.equal(resumed.status, "approved");
  assert.deepEqual(resumed.tasks.map(task => task.status), ["running", "queued", "waiting_for_review"]);
});

test("approval queues only dispatch tasks and leaves decisions for the user", () => {
  const plan = {
    planId: "plan-pending",
    status: "awaiting_confirmation",
    tasks: [
      { taskId: "dispatch", action: "dispatch", status: "awaiting_confirmation" },
      { taskId: "decision", action: "ask_user", status: "awaiting_confirmation" },
      { taskId: "draft", action: "draft", status: "awaiting_confirmation" },
    ],
  };
  const approved = applyPlanTransition(plan, "approve", timestamp);
  assert.deepEqual(approved.tasks.map(task => task.status), ["queued", "waiting_for_user", "waiting_for_user"]);
});

test("task review closes work or requeues it with required feedback", () => {
  const plan = {
    planId: "plan-review",
    version: 2,
    status: "running",
    tasks: [{ taskId: "review-1", status: "waiting_for_review", action: "dispatch", lastProgress: "evidence" }],
  };
  const accepted = applyTaskReview(plan, "review-1", "accept", "通过", timestamp);
  assert.equal(accepted.status, "completed");
  assert.equal(accepted.tasks[0].status, "completed");
  assert.throws(() => applyTaskReview(plan, "review-1", "rework", "", timestamp), /必须说明修改意见/);
  const rework = applyTaskReview(plan, "review-1", "rework", "补充证据", timestamp);
  assert.equal(rework.status, "approved");
  assert.equal(rework.tasks[0].status, "queued");
  assert.equal(rework.tasks[0].reviewFeedback, "补充证据");
});

test("manual task retry requires a terminal failure state and stable Session target", () => {
  const plan = {
    planId: "plan-retry",
    status: "blocked",
    tasks: [
      { taskId: "task-1", action: "dispatch", status: "reconciliation_required", sessionId: "session-1", sessionFile: "/tmp/session.jsonl", error: "unknown" },
      { taskId: "task-2", action: "dispatch", status: "blocked", sessionId: "session-2", sessionFile: "/tmp/other.jsonl", error: "failed" },
    ],
  };
  const retried = applyTaskRetry(plan, "task-1", timestamp);
  assert.equal(retried.status, "approved");
  assert.equal(retried.tasks[0].status, "queued");
  assert.equal(retried.tasks[0].error, undefined);
  assert.equal(retried.tasks[1].status, "blocked", "retrying one task must not implicitly requeue another blocked task");
  assert.throws(() => applyTaskRetry({ ...plan, tasks: [{ ...plan.tasks[0], status: "running" }] }, "task-1"), /运行中的任务/);
  assert.throws(() => applyTaskRetry({ ...plan, tasks: [{ ...plan.tasks[0], sessionId: "" }] }, "task-1"), /没有可用的项目 Session/);
});

test("plan mutation increments a version and stale approvals fail closed", () => {
  const original = { ...sample(), version: 4 };
  const paused = applyPlanTransition(original, "pause", timestamp);
  assert.equal(paused.version, 5);
  assert.equal(assertPlanVersion(original, 4), original);
  assert.throws(() => assertPlanVersion(original, 3), /过期版本/);
  assert.throws(() => assertPlanVersion(original, undefined), /有效 planVersion/);
});

test("plan settlement never reports unfinished work as completed", () => {
  assert.equal(settlePlanStatus([{ status: "running" }]), "running");
  assert.equal(settlePlanStatus([{ status: "waiting_for_review" }]), "running");
  assert.equal(settlePlanStatus([{ status: "waiting_for_user" }]), "running");
  assert.equal(settlePlanStatus([{ status: "queued" }]), "approved");
  assert.equal(settlePlanStatus([{ status: "reconciliation_required" }]), "blocked");
  assert.equal(settlePlanStatus([{ status: "completed" }, { status: "cancelled" }]), "completed");
});

test("cancel marks all plan tasks cancelled and terminal plans cannot be changed", () => {
  const cancelled = applyPlanTransition(sample(), "cancel", timestamp);
  assert.equal(cancelled.status, "cancelled");
  assert.ok(cancelled.tasks.every(task => task.status === "cancelled"));
  assert.throws(() => applyPlanTransition(cancelled, "pause"), /不能暂停/);
  assert.throws(() => applyPlanTransition(cancelled, "cancel"), /不能取消/);
});

test("pause is idempotent and task state transitions include pause/resume", () => {
  const paused = applyPlanTransition(sample(), "pause", timestamp);
  assert.equal(applyPlanTransition(paused, "pause"), paused);
  assert.equal(transitionTaskStatus("queued", "paused"), true);
  assert.equal(transitionTaskStatus("paused", "queued"), true);
  assert.equal(transitionTaskStatus("completed", "paused"), false);
  assert.equal(transitionTaskStatus("reconciliation_required", "queued"), true);
});

test("stale-task recovery never reclassifies live, paused, cancelled, or timestamp-less tasks", () => {
  const old = { status: "running", updatedAt: "2026-10-23T23:00:00.000Z" };
  const now = Date.parse("2026-10-24T00:00:00.000Z");
  assert.equal(shouldRecoverStaleTask({ status: "running" }, old, false, now), true);
  assert.equal(shouldRecoverStaleTask({ status: "running" }, old, true, now), false);
  assert.equal(shouldRecoverStaleTask({ status: "paused" }, old, false, now), false);
  assert.equal(shouldRecoverStaleTask({ status: "cancelled" }, old, false, now), false);
  assert.equal(shouldRecoverStaleTask({ status: "running" }, { status: "running" }, false, now), false);
  assert.equal(shouldRecoverStaleTask({ status: "running" }, { ...old, updatedAt: "2026-10-23T23:59:59.000Z" }, false, now), false);
});

test("stored state parsing fails closed on corrupt or unexpected JSON shapes", () => {
  assert.deepEqual(parseStoredArray("[]", "测试状态"), []);
  assert.throws(() => parseStoredArray("{broken", "测试状态"), /格式损坏/);
  assert.throws(() => parseStoredArray("{}", "测试状态"), /根节点必须为数组/);
});

test("atomic JSON writes leave a complete document and no temporary files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dot-state-test-"));
  try {
    const file = path.join(dir, "nested", "state.json");
    const value = { tasks: [{ id: "a", status: "queued" }] };
    writeJsonAtomic(file, value);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), value);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ["state.json"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
