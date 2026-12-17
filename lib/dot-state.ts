// @ts-nocheck
// Recovered from Next dev build cache on 2026-10-17.

import * as fs from "node:fs";
import * as path from "node:path";
import { DotStore } from "./dot-store.ts";
const DIR = "/Users/yingjunwang/pi-cwd/project-progress-dot/tasks";
const PLANS = (0, path["join"])(DIR, "plans.json");
const TASK_INDEX = (0, path["join"])(DIR, "index.json");
const QUEUE = (0, path["join"])(DIR, "dispatch-queue.json");
const DATABASE = (0, path["join"])(DIR, "dot.sqlite");
const DOT_DIR = (0, path["dirname"])(DIR);
const EVENTS = (0, path["join"])(DOT_DIR, "events.jsonl");
const EVENTS_V2 = (0, path["join"])(DOT_DIR, "events-v2.jsonl");
let store;
function getStore() {
  if (!store) {
    store = new DotStore(DATABASE, { plans: PLANS, queue: QUEUE, index: TASK_INDEX, events: EVENTS, eventsV2: EVENTS_V2 });
    for (const plan of store.listPlans()) syncTaskIndex(plan);
  }
  return store;
}
function transitionTaskStatus(from, to) {
  const allowed = {
    planning: ["awaiting_confirmation", "cancelled"],
    awaiting_confirmation: ["queued", "cancelled"],
    queued: ["running", "cancelled", "blocked", "paused"],
    running: ["waiting_for_user", "waiting_for_review", "completed", "blocked", "cancelled", "paused", "reconciliation_required"],
    waiting_for_user: ["queued", "cancelled", "blocked", "paused"],
    waiting_for_review: ["queued", "completed", "cancelled", "blocked", "paused"],
    completed: [],
    blocked: ["queued", "cancelled", "paused"],
    reconciliation_required: ["queued", "cancelled", "blocked"],
    paused: ["queued", "cancelled"],
    cancelled: []
  };
  return allowed[from]?.includes(to) ?? false;
}
function parseStoredArray(raw, label) {
  let value;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${label}格式损坏，已停止写入以避免覆盖或丢失状态：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!Array.isArray(value)) throw new Error(`${label}格式无效：根节点必须为数组；已停止写入以避免覆盖或丢失状态`);
  return value;
}
function readPlans() {
  return getStore().listPlans();
}
function writeJsonAtomic(file, value) {
  const parent = (0, path["dirname"])(file);
  (0, fs["mkdirSync"])(parent, { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    (0, fs["writeFileSync"])(temp, JSON.stringify(value, null, 2));
    (0, fs["renameSync"])(temp, file);
  } finally {
    try {
      if ((0, fs["existsSync"])(temp)) (0, fs["unlinkSync"])(temp);
    } catch {}
  }
}
function persistDotPlans(plans) {
  const saved = getStore().persistChangedPlans(plans);
  for (const plan of saved) syncTaskIndex(plan);
  return saved;
}
function saveDotPlan(plan, expectedVersion) {
  const saved = getStore().savePlan(plan, expectedVersion);
  syncTaskIndex(saved);
  return saved;
}
function readDotDispatchQueue() {
  return getStore().readQueue();
}
function enqueueDotDispatchPlan(planId) {
  getStore().enqueue(planId);
}
function removeDotDispatchPlan(planId) {
  getStore().removeFromQueue(planId);
}
function appendDotV2Event(event) {
  return getStore().appendV2Event(event);
}
function listDotV2Events(afterSequence, limit) {
  return getStore().listV2Events(afterSequence, limit);
}
function appendStoredDotEvent(event) {
  return getStore().appendLegacyEvent(event);
}
function listStoredDotEvents(after, limit) {
  return getStore().listLegacyEvents(after, limit);
}
function syncTaskIndex(plan) {
  let tasks = [];
  try {
    tasks = JSON.parse((0, fs["readFileSync"])(TASK_INDEX, "utf8"));
  } catch {
    return;
  }
  const planTasks = plan.tasks ?? [];
  const byId = new Map(planTasks.filter(task => task.taskId).map(task => [task.taskId, task]));
  const byTitle = new Map(planTasks.map(task => [task.title, task]));
  tasks = tasks.map(task => {
    if (task.planId !== plan.planId) return task;
    const matched = task.taskId && byId.has(task.taskId) ? byId.get(task.taskId) : byTitle.get(task.title);
    return !matched ? task : {
      ...task,
      taskId: matched.taskId ?? task.taskId,
      status: matched.status,
      updatedAt: new Date().toISOString()
    };
  });
  writeJsonAtomic(TASK_INDEX, tasks.slice(0, 100));
}
function createDotPlan(plan) {
  const now = new Date().toISOString();
  const planId = plan.planId || `plan-${Date.now()}`;
  const record = {
    ...plan,
    planId,
    version: 1,
    tasks: (plan.tasks ?? []).map((task, index) => ({
      ...task,
      taskId: task.taskId || `${planId}-task-${index + 1}`
    })),
    status: "awaiting_confirmation",
    createdAt: now,
    updatedAt: now
  };
  const saved = getStore().createPlan(record);
  syncTaskIndex(saved);
  return saved;
}
function getLatestPendingPlan() {
  return readPlans().find(plan => plan.status === "awaiting_confirmation") ?? null;
}
function assertPlanVersion(plan, expectedVersion) {
  if (!Number.isInteger(expectedVersion)) throw new Error("计划操作必须提供有效 planVersion");
  if ((plan.version ?? 1) !== expectedVersion) throw new Error("计划已更新，当前操作基于过期版本；请刷新后重新确认");
  return plan;
}
function settlePlanStatus(tasks) {
  if (tasks.every(task => ["completed", "cancelled"].includes(task.status))) return "completed";
  if (tasks.some(task => ["blocked", "reconciliation_required"].includes(task.status))) return "blocked";
  if (tasks.some(task => ["running", "waiting_for_user", "waiting_for_review"].includes(task.status))) return "running";
  if (tasks.some(task => ["queued", "paused"].includes(task.status))) return "approved";
  return "blocked";
}
function shouldRecoverStaleTask(plan, task, planInFlight, now = Date.now(), staleMs = 20 * 60 * 1000) {
  if (task.status !== "running" || planInFlight || ["paused", "cancelled", "completed"].includes(plan.status)) return false;
  const since = Date.parse(task.updatedAt ?? "");
  return Number.isFinite(since) && now - since >= staleMs;
}
function applyPlanTransition(plan, action, now = new Date().toISOString()) {
  let status = plan.status;
  let tasks = plan.tasks ?? [];
  if (action === "pause") {
    if (status === "paused") return plan;
    if (["completed", "cancelled"].includes(status)) throw new Error(`计划当前状态为 ${status}，不能暂停`);
    status = "paused";
    // A running child cannot be synchronously stopped; leave it running and
    // stop only work that has not started yet.
    tasks = tasks.map(task => task.status === "queued" ? { ...task, status: "paused" } : task);
  } else if (action === "resume") {
    if (status !== "paused") throw new Error(`计划当前状态为 ${status}，不能恢复`);
    status = "approved";
    tasks = tasks.map(task => task.status === "paused" ? { ...task, status: "queued" } : task);
  } else if (action === "approve") {
    if (status !== "awaiting_confirmation") throw new Error(`计划当前状态为 ${status}，不能批准`);
    status = "approved";
    tasks = tasks.map(task => ({
      ...task,
      status: task.action === "dispatch" ? "queued" : "waiting_for_user"
    }));
  } else if (action === "cancel") {
    if (["completed", "cancelled"].includes(status)) throw new Error(`计划当前状态为 ${status}，不能取消`);
    status = "cancelled";
    tasks = tasks.map(task => ({ ...task, status: "cancelled" }));
  } else {
    throw new Error(`不支持的计划操作：${action}`);
  }
  return { ...plan, status, tasks, version: (plan.version ?? 1) + 1, updatedAt: now };
}
function transitionPlan(planId, action, expectedVersion) {
  const current = getStore().getPlan(planId);
  if (!current) throw new Error("计划不存在");
  assertPlanVersion(current, expectedVersion ?? current.version ?? 1);
  const plan = applyPlanTransition(current, action);
  if (plan === current) return plan;
  return saveDotPlan(plan, current.version ?? 1);
}
function applyTaskReview(plan, taskId, decision, note = "", now = new Date().toISOString()) {
  if (["cancelled", "completed", "paused"].includes(plan.status)) throw new Error(`计划当前状态为 ${plan.status}，不能验收任务`);
  const index = (plan.tasks ?? []).findIndex(entry => entry.taskId === taskId);
  if (index < 0) throw new Error("任务不存在或缺少稳定 taskId");
  const task = plan.tasks[index];
  if (task.status !== "waiting_for_review") throw new Error(`任务当前状态为 ${task.status}，不在待复核状态`);
  if (decision !== "accept" && decision !== "rework") throw new Error(`不支持的验收决定：${decision}`);
  if (decision === "rework" && !note.trim()) throw new Error("退回重做时必须说明修改意见");
  const tasks = [...plan.tasks];
  tasks[index] = decision === "accept"
    ? { ...task, status: "completed", reviewNote: note.trim() || undefined, updatedAt: now }
    : { ...task, status: "queued", reviewFeedback: note.trim(), updatedAt: now };
  return { ...plan, tasks, status: settlePlanStatus(tasks), version: (plan.version ?? 1) + 1, updatedAt: now };
}
function reviewDotTask(planId, taskId, decision, note, expectedVersion) {
  if (!planId || !taskId) throw new Error("任务验收必须指定 planId 和 taskId");
  const current = getStore().getPlan(planId);
  if (!current) throw new Error("计划不存在");
  assertPlanVersion(current, expectedVersion);
  const plan = applyTaskReview(current, taskId, decision, note);
  return saveDotPlan(plan, current.version ?? 1);
}
function applyTaskRetry(plan, taskId, now = new Date().toISOString()) {
  if (["cancelled", "completed", "paused"].includes(plan.status)) throw new Error(`计划当前状态为 ${plan.status}，不能重试任务`);
  if ((plan.tasks ?? []).some(entry => entry.status === "running")) throw new Error("计划仍有运行中的任务，请等待其返回后再重试");
  const index = (plan.tasks ?? []).findIndex(entry => entry.taskId === taskId);
  if (index < 0) throw new Error("任务不存在或缺少稳定 taskId");
  const task = plan.tasks[index];
  if (!["blocked", "reconciliation_required"].includes(task.status)) throw new Error(`任务当前状态为 ${task.status}，不需要重试`);
  if (task.action !== "dispatch" || !task.sessionId || !task.sessionFile) throw new Error("任务没有可用的项目 Session，不能重试派发");
  const tasks = [...plan.tasks];
  tasks[index] = { ...task, status: "queued", error: undefined, updatedAt: now };
  return { ...plan, tasks, status: "approved", version: (plan.version ?? 1) + 1, updatedAt: now };
}
function retryDotTask(planId, taskId, expectedVersion) {
  if (!planId || !taskId) throw new Error("手动重试必须指定 planId 和 taskId");
  const current = getStore().getPlan(planId);
  if (!current) throw new Error("计划不存在");
  assertPlanVersion(current, expectedVersion);
  const plan = applyTaskRetry(current, taskId);
  return saveDotPlan(plan, current.version ?? 1);
}
function listDotPlans() {
  return readPlans();
}
export { appendDotV2Event, appendStoredDotEvent, applyPlanTransition, applyTaskReview, applyTaskRetry, assertPlanVersion, createDotPlan, enqueueDotDispatchPlan, getLatestPendingPlan, listDotPlans, listDotV2Events, listStoredDotEvents, parseStoredArray, persistDotPlans, readDotDispatchQueue, removeDotDispatchPlan, retryDotTask, reviewDotTask, saveDotPlan, settlePlanStatus, shouldRecoverStaleTask, transitionPlan, transitionTaskStatus, writeJsonAtomic };