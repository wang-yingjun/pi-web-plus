const ACTIVE_PLAN_STATUSES = new Set(["awaiting_confirmation", "approved", "running", "blocked", "paused"]);

export function formatDotStatus(plans: Array<any>, selectedPlanId?: string): string {
  const selected = selectedPlanId ? plans.find(plan => plan.planId === selectedPlanId) : undefined;
  if (selectedPlanId && !selected) return "指定计划不存在或已不在状态列表中，请刷新 Dot 面板。";
  const visible = selected
    ? [selected]
    : plans.filter(plan => ACTIVE_PLAN_STATUSES.has(plan.status)).slice(0, 5);
  if (visible.length === 0) return "当前没有进行中的计划。";
  return visible.map(plan => {
    const lines = [`计划：${plan.goal}`, `状态：${plan.status} · 版本 v${plan.version ?? 1}`];
    const tasks = plan.tasks ?? [];
    if (tasks.length) {
      lines.push("任务：");
      for (const task of tasks) {
        const note = task.error || task.lastProgress;
        lines.push(`· [${task.status}] ${task.title}${note ? `：${String(note).replace(/\s+/g, " ").slice(0, 120)}` : ""}`);
      }
    }
    return lines.join("\n");
  }).join("\n\n");
}
