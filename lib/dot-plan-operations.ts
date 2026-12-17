// @ts-nocheck
// Recovered from Next dev build cache on 2026-10-17.

import * as dot_orchestrator_v2 from "@/lib/dot-orchestrator-v2";
import * as dot_state from "@/lib/dot-state";
import * as dot_dispatch_worker from "@/lib/dot-dispatch-worker";
function recordV2Decision(text, source, planId, planVersion) {
  if (!planId || !Number.isInteger(planVersion)) throw new Error("决策必须绑定明确的 planId 和 planVersion");
  const pendingPlans = (0, dot_state["listDotPlans"])().filter(plan => plan.status === "awaiting_confirmation");
  const pending = pendingPlans.find(plan => plan.planId === planId);
  if (!pending) throw new Error("指定计划不存在或当前没有待确认事项");
  (0, dot_state["assertPlanVersion"])(pending, planVersion);
  pending.decisions = [...(pending.decisions ?? []), {
    text,
    source,
    createdAt: new Date().toISOString()
  }];
  pending.updatedAt = new Date().toISOString();
  pending.version = (pending.version ?? 1) + 1;
  (0, dot_state["saveDotPlan"])(pending, planVersion);
  (0, dot_orchestrator_v2["appendDotV2Event"])({
    source,
    type: "system",
    payload: {
      action: "decision_received",
      planId: pending.planId,
      decision: text
    }
  });
  return pending;
}
function operateV2Plan(action, source, planId, taskId, planVersion, note = "") {
  if (!planId || !Number.isInteger(planVersion)) throw new Error("状态变更必须明确提供 planId 和 planVersion");
  const boundPlan = (0, dot_state["listDotPlans"])().find(plan => plan.planId === planId);
  if (!boundPlan) throw new Error("计划不存在");
  (0, dot_state["assertPlanVersion"])(boundPlan, planVersion);
  if (action === "accept_task" || action === "rework_task") {
    const decision = action === "accept_task" ? "accept" : "rework";
    const plan = (0, dot_state["reviewDotTask"])(planId, taskId, decision, note, planVersion);
    if (decision === "rework") {
      (0, dot_dispatch_worker["enqueueDotDispatch"])(plan.planId);
      (0, dot_dispatch_worker["startDotDispatchWorker"])();
    }
    (0, dot_orchestrator_v2["appendDotV2Event"])({
      source,
      type: "system",
      payload: { action: decision === "accept" ? "accept_task" : "rework_task", planId, taskId, note }
    });
    return { plan, idempotent: false };
  }
  if (action === "retry") {
    const plan = (0, dot_state["retryDotTask"])(planId, taskId, planVersion);
    (0, dot_dispatch_worker["enqueueDotDispatch"])(plan.planId);
    (0, dot_dispatch_worker["startDotDispatchWorker"])();
    (0, dot_orchestrator_v2["appendDotV2Event"])({
      source,
      type: "system",
      payload: { action: "retry_task", planId: plan.planId, taskId }
    });
    return { plan, idempotent: false };
  }
  const plans = (0, dot_state["listDotPlans"])();
  const candidates = action === "approve"
    ? plans.filter(plan => plan.status === "awaiting_confirmation")
    : action === "resume"
      ? plans.filter(plan => plan.status === "paused")
      : plans.filter(plan => ["awaiting_confirmation", "approved", "running", "blocked", "paused"].includes(plan.status));
  const existing = planId
    ? candidates.find(plan => plan.planId === planId)
    : candidates.length === 1 ? candidates[0] : null;
  if (planId && !existing) throw new Error("指定计划不存在或当前状态不可操作");
  if (!existing && candidates.length > 1) {
    throw new Error("有多个可操作计划；请先在计划列表中明确选择目标计划，Dot 不会默认操作最新计划");
  }
  if (!existing) throw new Error("当前没有可操作的 Dot 计划");
  if (action === "approve") {
    const plan = (0, dot_state["transitionPlan"])(existing.planId, "approve", planVersion);
    (0, dot_dispatch_worker["enqueueDotDispatch"])(plan.planId);
    (0, dot_dispatch_worker["startDotDispatchWorker"])();
    (0, dot_orchestrator_v2["appendDotV2Event"])({
      source,
      type: "plan_approved",
      payload: {
        planId: plan.planId,
        goal: plan.goal
      }
    });
    return {
      plan,
      idempotent: false
    };
  }
  if (action === "cancel") {
    const plan = (0, dot_state["transitionPlan"])(existing.planId, "cancel", planVersion);
    (0, dot_orchestrator_v2["appendDotV2Event"])({
      source,
      type: "system",
      payload: {
        action: "cancel_plan",
        planId: plan.planId,
        goal: plan.goal
      }
    });
    return {
      plan,
      idempotent: false
    };
  }
  const plan = (0, dot_state["transitionPlan"])(existing.planId, action === "resume" ? "resume" : "pause", planVersion);
  if (action === "resume") {
    (0, dot_dispatch_worker["enqueueDotDispatch"])(plan.planId);
    (0, dot_dispatch_worker["startDotDispatchWorker"])();
  }
  (0, dot_orchestrator_v2["appendDotV2Event"])({
    source,
    type: "system",
    payload: {
      action: action === "resume" ? "resume_plan" : "pause_plan",
      planId: plan.planId,
      goal: plan.goal
    }
  });
  return {
    plan,
    idempotent: false
  };
}
export { operateV2Plan, recordV2Decision };