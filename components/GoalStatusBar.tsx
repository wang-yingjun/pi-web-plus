"use client";

import { useEffect, useState } from "react";

type Goal = { id: string; version: number; name: string | null; status: string; execution: string; reason: string | null; iterations: number; maxIterations: number | null; deadline: number | null; exhausted: boolean; runtimeMs: number | null; cumulativeExhausted: boolean; nextTurns: number | null; canResume: boolean };
const statuses: Record<string, string> = { active: "活动", paused: "暂停", blocked: "阻塞", budget_limited: "预算停止", complete: "完成" };
const phases: Record<string, string> = { busy: "会话忙碌", offline: "Web 会话未加载", unknown: "扩展状态未知", evaluating: "评估中", claimed: "已排队", deferred: "等待重试", started: "正在启动", idle: "空闲" };

export function GoalStatusBar({ sessionId }: { sessionId: string }) {
  const [goal, setGoal] = useState<Goal | null>(null);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [now, setNow] = useState(Date.now);
  const url = `/api/agent/${encodeURIComponent(sessionId)}/goal`;
  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (alive) setGoal(data.goal);
      } catch {
        if (alive) setGoal(null);
      } finally {
        if (alive) timer = setTimeout(poll, 3000);
      }
    }
    void poll();
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => { alive = false; controller.abort(); clearTimeout(timer); clearInterval(clock); };
  }, [url]);
  if (!goal) return null;
  const seconds = goal.deadline === null ? null : Math.max(0, Math.ceil((goal.deadline - now) / 1000));
  const unexpected = goal.status === "active" && (goal.exhausted || ["idle", "unknown", "offline"].includes(goal.execution));
  async function resume() {
    if (!goal?.canResume || submitting || !window.confirm((goal.status === "blocked" ? "确认阻塞原因已解决。" : "") + "恢复原 Goal，重新开启 " + (goal.runtimeMs === null ? "不限时" : Math.round(goal.runtimeMs / 60000) + " 分钟") + " 的运行窗口，新增 " + (goal.nextTurns === null ? "不限" : goal.nextTurns + " 轮") + " 迭代额度？累计迭代与资源消耗保留。")) return;
    setSubmitting(true);
    setError("");
    try {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: goal.id, version: goal.version, confirmed: true }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "恢复失败");
      setGoal(data.goal);
    } catch (e) { setError(e instanceof Error ? e.message : "恢复失败"); }
    finally { setSubmitting(false); }
  }
  return <section aria-label="Goal 状态" style={{ padding: "8px 12px", marginBottom: 6, border: "1px solid currentColor", borderInlineStartWidth: 4, borderRadius: 8, flexShrink: 0 }}>
    <div style={{ display: "flex", gap: "4px 12px", alignItems: "center", flexWrap: "wrap" }}>
      <strong>Goal{goal.name ? ` · ${goal.name}` : ""} · {statuses[goal.status] ?? goal.status}</strong>
      <span>执行：{phases[goal.execution] ?? goal.execution}</span>
      <span>累计迭代 {goal.iterations} · 剩余轮次 {goal.maxIterations === null ? "不限" : Math.max(0,goal.maxIterations-goal.iterations)}</span>
      <span>剩余运行时间：{seconds === null ? "不限" : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`}</span>
      {["paused","blocked","budget_limited"].includes(goal.status) && <button type="button" disabled={!goal.canResume || submitting} onClick={resume} style={{ border: "1px solid currentColor", borderRadius: 6, padding: "2px 8px", fontWeight: 700 }}> {submitting ? "恢复中…" : "恢复 Goal"}</button>}
    </div>
    {unexpected && <div><strong>{goal.exhausted ? "预算已耗尽，等待扩展结算" : "目标为活动状态，但未观察到 Web 续跑"}</strong></div>}
    {goal.cumulativeExhausted && <div>显式 Token 或系统硬性轮次上限已耗尽，请先手动调整对应预算。</div>}
    {goal.reason && <div>{goal.reason}</div>}
    {error && <div role="alert">{error}</div>}
  </section>;
}
