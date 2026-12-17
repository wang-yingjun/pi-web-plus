import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NextRequest, NextResponse } from "next/server";
import { getRpcSession, startRpcSession } from "@/lib/rpc-manager";
import { resolveSessionPath } from "@/lib/session-reader";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { PI_WEB_SESSION_COOKIE, isValidWebSessionToken } from "@/lib/web-auth";

export const runtime = "nodejs";
type Params = { params: Promise<{ id: string }> };
type Goal = { id: string; version: number; name: string | null; status: string; blocked_reason: string | null; iterations_used: number; max_iterations: number; max_runtime_ms: number | null; created_at: string; runtime_started_at: string | null; execution: string | null; evaluating: number; exhausted: number; token_exhausted: number };
const operators = () => Reflect.get(globalThis, Symbol.for("pi-web.goal-operator.v2")) as Map<string, (expected: { id: string; version: number }) => Promise<void>> | undefined;
const json = (data: object, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
const goalDbPath = () => process.env.PI_AGENT_GOAL_DB ?? join(homedir(), ".pi", "agent", "agent-goals.sqlite");
function snapshot(id: string) {
  const path = goalDbPath();
  if (!existsSync(path)) return null;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db.prepare(`SELECT g.id, g.version, g.name, g.status, g.blocked_reason, g.iterations_used, g.max_iterations,
      g.max_runtime_ms, g.created_at, g.runtime_started_at, c.state AS execution, p.evaluation_id IS NOT NULL AS evaluating,
      ((g.max_iterations > 0 AND g.iterations_used >= g.max_iterations) OR
        (g.max_tokens IS NOT NULL AND g.tokens_used >= g.max_tokens)) AS exhausted,
      (g.max_tokens IS NOT NULL AND g.tokens_used >= g.max_tokens) AS token_exhausted
      FROM agent_goals g LEFT JOIN agent_goal_continuations c
        ON c.scope_id = g.scope_id AND c.goal_id = g.id AND c.goal_version = g.version AND c.expires_at > ?
      LEFT JOIN agent_goal_pending_evaluations p
        ON p.scope_id = g.scope_id AND p.goal_id = g.id AND p.goal_version = g.version WHERE g.scope_id = ?`)
      .get(new Date().toISOString(), id) as Goal | undefined;
    if (!row) return null;
    const session = getRpcSession(id);
    const deadline = row.max_runtime_ms === null ? null : Date.parse(row.runtime_started_at ?? row.created_at) + row.max_runtime_ms;
    const exhausted = !!row.exhausted || (deadline !== null && deadline <= Date.now());
    const execution = session?.isRunning() ? "busy" : !session?.isAlive() ? "offline" : !operators()?.has(id) ? "unknown" : row.evaluating ? "evaluating" : row.execution ?? "idle";
    const configuredTurnCeiling = process.env.PI_AGENT_GOAL_MAX_ITERATIONS ? Number(process.env.PI_AGENT_GOAL_MAX_ITERATIONS) : null;
    const hardTurnExhausted = configuredTurnCeiling !== null && Number.isFinite(configuredTurnCeiling) && row.iterations_used >= configuredTurnCeiling;
    const hardBudgetExhausted = Boolean(row.token_exhausted) || hardTurnExhausted;
    const nextTurns = row.max_iterations <= 0 ? null : Math.max(0,Math.min(configuredTurnCeiling ?? 100 + row.iterations_used, row.iterations_used + (configuredTurnCeiling ?? 100))-row.iterations_used);
    return { id: row.id, version: row.version, name: row.name, status: row.status, reason: row.blocked_reason,
      iterations: row.iterations_used, maxIterations: row.max_iterations || null, deadline, execution, exhausted, runtimeMs: row.max_runtime_ms, cumulativeExhausted: hardBudgetExhausted, nextTurns,
      canResume: !hardBudgetExhausted && ["paused","blocked","budget_limited"].includes(row.status) && (execution === "idle" || execution === "offline") };
  } finally { db.close(); }
}

export async function GET(_req: NextRequest, { params }: Params) {
  return json({ goal: snapshot((await params).id) });
}

function authorized(req: NextRequest) {
  const password = process.env.PI_WEB_PASSWORD;
  return !!password && isValidWebSessionToken(req.cookies.get(PI_WEB_SESSION_COOKIE)?.value, password) &&
    req.headers.has("origin") && isApiRequestAllowed(req) && hasJsonContentType(req);
}

export async function DELETE(req: NextRequest, { params }: Params) {
  if (!authorized(req)) return json({ error: "关闭需要已登录的同源 Web 会话" }, 403);
  const { id } = await params;
  const body = await req.json().catch(() => null);
  if (body?.confirmed !== true || typeof body.id !== "string" || !Number.isSafeInteger(body.version)) {
    return json({ error: "请明确确认关闭当前目标" }, 400);
  }
  const path = goalDbPath();
  if (!existsSync(path)) return json({ error: "目标已不存在，请刷新状态" }, 409);
  try {
    const db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
    try {
      // Match the extension's compare-and-delete semantics. Foreign keys clear dependent state.
      const result = db.prepare("DELETE FROM agent_goals WHERE scope_id = ? AND id = ? AND version = ?")
        .run(id, body.id, body.version);
      if (!result.changes) return json({ error: "目标已变化，请刷新后重试" }, 409);
      return json({ goal: null });
    } finally { db.close(); }
  } catch {
    return json({ error: "未能关闭 Goal，请稍后重试" }, 503);
  }
}

export async function POST(req: NextRequest, { params }: Params) {
  if (!authorized(req)) {
    return json({ error: "恢复需要已登录的同源 Web 会话" }, 403);
  }
  const { id } = await params;
  const body = await req.json().catch(() => null);
  if (body?.confirmed !== true || typeof body.id !== "string" || !Number.isSafeInteger(body.version)) {
    return json({ error: "请明确确认恢复当前目标" }, 400);
  }
  const goal = snapshot(id);
  if (!goal?.canResume || goal.id !== body.id || goal.version !== body.version) {
    return json({ error: "目标已变化或不可恢复，请刷新状态" }, 409);
  }
  try {
    let session = getRpcSession(id);
    if (!session?.isAlive()) {
      const file = await resolveSessionPath(id);
      if (!file) return json({ error: "会话不存在" }, 404);
      session = (await startRpcSession(id, file, undefined)).session;
    }
    const resume = operators()?.get(id);
    if (!resume || session.isRunning()) return json({ error: "会话繁忙或 Goal 扩展尚未重新加载" }, 409);
    await resume({ id: goal.id, version: goal.version });
    return json({ goal: snapshot(id) });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "恢复失败" }, 409);
  }
}
