// @ts-nocheck
// Recovered from Next dev build cache on 2026-10-17.

import * as dot_dispatch from "@/lib/dot-dispatch";
import * as dot_orchestrator_v2 from "@/lib/dot-orchestrator-v2";
import * as dot_events from "@/lib/dot-events";
import * as dot_state from "@/lib/dot-state";
const WORKER_TICK_MS = 15_000;
const STALE_RUNNING_MS = 20 * 60 * 1000;
const MAX_TASK_WAIT_MS = 40 * 60 * 1000;
let workerRunning = false;
const inFlightPlans = new Set();
function readQueue() {
  return (0, dot_state["readDotDispatchQueue"])();
}
function enqueueDotDispatch(planId) {
  (0, dot_state["enqueueDotDispatchPlan"])(planId);
}
function getDotDispatchQueue() {
  return readQueue();
}
async function processPlan(planId) {
  const plans = (0, dot_state["listDotPlans"])();
  const index = plans.findIndex(plan => plan.planId === planId);
  if (index < 0) return;
  const plan = plans[index];
  if (!["approved", "running", "blocked"].includes(plan.status)) return;
  // Failed/uncertain tasks require an explicit user retry action; never retry
  // every blocked task just because another task in the plan was re-queued.
  const runnable = (plan.tasks ?? []).filter(task => task.action === "dispatch" && task.sessionId && task.sessionFile && task.status === "queued");
  if (runnable.length === 0) {
    const tasks = plan.tasks ?? [];
    for (const task of tasks) {
      if (task.status === "queued" && task.action === "dispatch" && (!task.sessionId || !task.sessionFile)) {
        task.status = "blocked";
        task.error = "派发任务缺少有效的项目 Session 信息，未执行。";
        task.updatedAt = new Date().toISOString();
      }
    }
    if (["paused", "cancelled"].includes(plan.status)) return;
    plan.status = (0, dot_state["settlePlanStatus"])(tasks);
    plan.updatedAt = new Date().toISOString();
    (0, dot_state["persistDotPlans"])(plans);
    return;
  }
  plan.status = "running";
  plan.updatedAt = new Date().toISOString();
  (0, dot_state["persistDotPlans"])(plans);
  for (const task of runnable) {
    const current = (0, dot_state["listDotPlans"])().find(entry => entry.planId === planId);
    if (!current || ["paused", "cancelled"].includes(current.status)) break;
    const liveTask = current?.tasks?.find(entry => entry.taskId && task.taskId
      ? entry.taskId === task.taskId
      : entry.title === task.title);
    if (!liveTask || ["cancelled", "paused"].includes(liveTask.status)) continue;
    liveTask.status = "running";
    liveTask.updatedAt = new Date().toISOString();
    (0, dot_state["persistDotPlans"])((0, dot_state["listDotPlans"])().map(entry => entry.planId === planId ? current : entry));
    const executionTaskId = task.taskId || `${planId}-${task.title}`;
    (0, dot_orchestrator_v2["appendDotV2Event"])({
      source: "system",
      type: "task_started",
      payload: {
        planId,
        taskId: executionTaskId,
        title: task.title
      }
    });
    try {
      const text = await (0, dot_dispatch["dispatchToExistingSession"])({
        taskId: executionTaskId,
        sessionId: task.sessionId,
        sessionFile: task.sessionFile,
        cwd: task.projectPath,
        task: `${task.title}\n\n${task.description ?? ""}\n\n验收标准：${(task.acceptanceCriteria ?? []).join("；") || "请返回证据、风险和下一步"}${task.reviewFeedback ? `\n\n用户复核意见：${task.reviewFeedback}` : ""}`
      });
      const after = (0, dot_state["listDotPlans"])();
      const target = after.find(entry => entry.planId === planId);
      const done = target?.tasks?.find(entry => entry.taskId && task.taskId
        ? entry.taskId === task.taskId
        : entry.title === task.title);
      if (done && done.status !== "cancelled") {
        done.status = "waiting_for_review";
        done.lastProgress = text.slice(0, 4000);
        done.updatedAt = new Date().toISOString();
        if (target.status !== "paused") target.status = "running";
        target.updatedAt = new Date().toISOString();
        (0, dot_state["persistDotPlans"])(after);
      }
      const finalTaskStatus = done?.status ?? "unknown";
      (0, dot_orchestrator_v2["appendDotV2Event"])({
        source: "system",
        type: "task_progress",
        payload: {
          planId,
          taskId: executionTaskId,
          title: task.title,
          text: text.slice(0, 4000),
          status: finalTaskStatus
        }
      });
      (0, dot_events["appendDotEvent"])({
        type: "progress",
        source: "pi-web",
        text: finalTaskStatus === "cancelled"
          ? `子任务「${task.title}」的当前执行轮已返回；计划已取消，未将结果标记为待复核。\n\n${text.slice(0, 1200)}`
          : `子任务「${task.title}」已在已有 Session 执行完成，等待你复核。\n\n${text.slice(0, 1200)}`
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const after = (0, dot_state["listDotPlans"])();
      const target = after.find(entry => entry.planId === planId);
      const failed = target?.tasks?.find(entry => entry.taskId && task.taskId
        ? entry.taskId === task.taskId
        : entry.title === task.title);
      if (failed && failed.status !== "cancelled") {
        failed.status = "blocked";
        failed.error = message;
        failed.updatedAt = new Date().toISOString();
        (0, dot_state["persistDotPlans"])(after);
      }
      const finalTaskStatus = failed?.status ?? "unknown";
      (0, dot_orchestrator_v2["appendDotV2Event"])({
        source: "system",
        type: finalTaskStatus === "cancelled" ? "task_progress" : "task_blocked",
        payload: {
          planId,
          taskId: executionTaskId,
          title: task.title,
          status: finalTaskStatus,
          error: message
        }
      });
      (0, dot_events["appendDotEvent"])({
        type: "progress",
        source: "pi-web",
        text: finalTaskStatus === "cancelled"
          ? `子任务「${task.title}」执行遇到错误，但所属计划已取消，任务状态未被覆盖。`
          : `子任务「${task.title}」派发受阻：${message}`
      });
    }
  }
}
/** Recover tasks left in `running` by a crashed or abandoned worker. */
function resetStaleRunningTasks() {
  const plans = (0, dot_state["listDotPlans"])();
  let changed = false;
  for (const plan of plans) {
    for (const task of plan.tasks ?? []) {
      if (!(0, dot_state["shouldRecoverStaleTask"])(plan, task, inFlightPlans.has(plan.planId), Date.now(), STALE_RUNNING_MS)) continue;
      task.status = "reconciliation_required";
      task.error = "上次派发结果不确定。请先检查对应 Session 的实际结果，核实后再决定是否重试。";
      task.updatedAt = new Date().toISOString();
      plan.status = "blocked";
      plan.updatedAt = task.updatedAt;
      changed = true;
    }
  }
  if (changed) (0, dot_state["persistDotPlans"])(plans);
}
/** Process the queue once. Returns true when a dispatch ran. */
async function drainQueueOnce() {
  resetStaleRunningTasks();
  const queue = readQueue();
  const planId = queue.find(id => !inFlightPlans.has(id));
  if (!planId) return false;
  inFlightPlans.add(planId);
  try {
    // Keep the durable queue entry until the plan has been processed. A process
    // crash during execution must not silently lose the only dispatch record.
    await processPlan(planId);
    (0, dot_state["removeDotDispatchPlan"])(planId);
  } finally {
    inFlightPlans.delete(planId);
  }
  return true;
}
function startDotDispatchWorker() {
  if (workerRunning) return;
  workerRunning = true;
  setInterval(() => {
    void drainQueueOnce().catch(error => {
      (0, dot_events["appendDotEvent"])({
        type: "system",
        source: "pi-web",
        text: `Dot 派发工作器出错：${error instanceof Error ? error.message : String(error)}`
      });
    });
  }, WORKER_TICK_MS);
}
export { MAX_TASK_WAIT_MS, enqueueDotDispatch, getDotDispatchQueue, startDotDispatchWorker };