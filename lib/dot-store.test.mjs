import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DotStore } from "./dot-store.ts";

const makePlan = (overrides = {}) => ({
  planId: "p1",
  version: 1,
  status: "awaiting_confirmation",
  goal: "目标",
  createdAt: "2026-10-24T00:00:00.000Z",
  updatedAt: "2026-10-24T00:00:00.000Z",
  tasks: [{ taskId: "t1", title: "任务", status: "awaiting_confirmation", action: "dispatch" }],
  ...overrides,
});

test("SQLite stores plan/task records atomically and maintains the ordered queue", () => {
  const store = new DotStore(":memory:");
  try {
    store.createPlan(makePlan());
    assert.equal(store.listPlans()[0].tasks[0].taskId, "t1");
    store.enqueue("p1");
    store.enqueue("p1");
    assert.deepEqual(store.readQueue(), ["p1"]);
    store.removeFromQueue("p1");
    assert.deepEqual(store.readQueue(), []);
    const next = makePlan({ version: 2, status: "approved", tasks: [{ ...makePlan().tasks[0], status: "queued" }] });
    store.savePlan(next, 1);
    assert.equal(store.getPlan("p1").status, "approved");
    assert.equal(store.getPlan("p1").version, 2);
  } finally {
    store.close();
  }
});

test("failed task replacement rolls back without corrupting the persisted plan", () => {
  const store = new DotStore(":memory:");
  try {
    store.createPlan(makePlan());
    const broken = makePlan({ version: 2, status: "running", tasks: [
      { taskId: "duplicate", status: "running", title: "a" },
      { taskId: "duplicate", status: "queued", title: "b" },
    ] });
    assert.throws(() => store.savePlan(broken, 1));
    assert.equal(store.getPlan("p1").version, 1);
    assert.equal(store.getPlan("p1").tasks[0].taskId, "t1");
  } finally {
    store.close();
  }
});

test("legacy JSON migration backs up inputs and assigns stable task IDs", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dot-store-migrate-"));
  const plansFile = path.join(dir, "plans.json");
  const queueFile = path.join(dir, "dispatch-queue.json");
  const indexFile = path.join(dir, "index.json");
  fs.writeFileSync(plansFile, JSON.stringify([{ goal: "legacy", status: "approved", tasks: [{ title: "without id", status: "queued" }] }]));
  fs.writeFileSync(queueFile, JSON.stringify(["legacy-plan-1"]));
  fs.writeFileSync(indexFile, "[]");
  const store = new DotStore(path.join(dir, "dot.sqlite"), { plans: plansFile, queue: queueFile, index: indexFile });
  try {
    const migrated = store.listPlans()[0];
    assert.equal(migrated.planId, "legacy-plan-1");
    assert.equal(migrated.tasks[0].taskId, "legacy-plan-1-task-1");
    assert.deepEqual(store.readQueue(), ["legacy-plan-1"]);
    assert.ok(fs.readdirSync(dir).some(name => name.startsWith("plans.json.pre-sqlite-") && name.endsWith(".bak")));
    assert.ok(fs.readdirSync(dir).some(name => name.startsWith("index.json.pre-sqlite-") && name.endsWith(".bak")));
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("corrupt legacy state aborts migration without rewriting the source file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dot-store-corrupt-"));
  const plansFile = path.join(dir, "plans.json");
  fs.writeFileSync(plansFile, "{broken");
  let store;
  try {
    assert.throws(() => { store = new DotStore(path.join(dir, "dot.sqlite"), { plans: plansFile }); }, /JSON|position|property/i);
    assert.equal(fs.readFileSync(plansFile, "utf8"), "{broken");
  } finally {
    store?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("SQLite sequences both event channels and supports incremental event reads", () => {
  const store = new DotStore(":memory:");
  try {
    const first = store.appendLegacyEvent({ type: "user_message", source: "pi-web", text: "hello" });
    const second = store.appendV2Event({ source: "pi-web", type: "dot_reply", payload: { text: "world" } });
    assert.ok(second.sequence > first.sequence);
    assert.equal(store.listLegacyEvents()[0].text, "hello");
    assert.equal(store.listV2Events(0, 10)[0].payload.text, "world");
    assert.deepEqual(store.listV2Events(second.sequence, 10), []);
  } finally {
    store.close();
  }
});

test("plan writes use optimistic versions to reject stale concurrent updates", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dot-store-version-"));
  const dbPath = path.join(dir, "dot.sqlite");
  const first = new DotStore(dbPath);
  const second = new DotStore(dbPath);
  try {
    first.createPlan(makePlan());
    first.savePlan(makePlan({ version: 2, status: "approved" }), 1);
    assert.throws(() => second.savePlan(makePlan({ version: 2, status: "cancelled" }), 1), /并发修改/);
    assert.equal(first.getPlan("p1").status, "approved");
  } finally {
    first.close();
    second.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
