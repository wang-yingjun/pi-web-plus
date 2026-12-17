// @ts-nocheck
// Recovered from Next dev build cache on 2026-10-17.

import * as server from "next/server";
import * as dot_state from "@/lib/dot-state";
import * as dot_dispatch_worker from "@/lib/dot-dispatch-worker";

export const dynamic = "force-dynamic";

async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const planId = typeof body?.planId === "string" ? body.planId : "";
  if (!planId) return server["NextResponse"].json({ error: "planId is required" }, { status: 400 });
  const plan = (0, dot_state["listDotPlans"])().find(entry => entry.planId === planId);
  if (!plan) return server["NextResponse"].json({ error: "计划不存在" }, { status: 404 });
  if (!["approved", "running"].includes(plan.status)) {
    return server["NextResponse"].json({ error: `计划当前状态为 ${plan.status}，不能派发` }, { status: 409 });
  }
  const queued = (plan.tasks ?? []).some(task => task.action === "dispatch" && task.status === "queued");
  if (!queued) return server["NextResponse"].json({ error: "计划中没有等待派发的任务" }, { status: 409 });
  (0, dot_dispatch_worker["enqueueDotDispatch"])(planId);
  (0, dot_dispatch_worker["startDotDispatchWorker"])();
  return server["NextResponse"].json({ ok: true, planId, queued: true });
}

export { POST };
