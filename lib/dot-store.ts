import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

type DotPlan = Record<string, any> & { planId: string; version?: number; tasks?: Array<Record<string, any>> };
type LegacyFiles = { plans?: string; queue?: string; index?: string; events?: string; eventsV2?: string };

/** SQLite-backed plan/task/dispatch store. JSON files are migration input and read-only compatibility snapshots. */
export class DotStore {
  private readonly db: DatabaseSync;
  private readonly legacy: LegacyFiles;

  constructor(databasePath: string, legacy: LegacyFiles = {}) {
    if (databasePath !== ":memory:") mkdirSync(dirname(databasePath), { recursive: true });
    this.db = new DatabaseSync(databasePath);
    this.legacy = legacy;
    this.db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    if (databasePath !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS dot_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS dot_plans (
        plan_id TEXT PRIMARY KEY, status TEXT NOT NULL, version INTEGER NOT NULL,
        position INTEGER NOT NULL, created_at TEXT, updated_at TEXT, payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS dot_tasks (
        task_id TEXT PRIMARY KEY, plan_id TEXT NOT NULL REFERENCES dot_plans(plan_id) ON DELETE CASCADE,
        position INTEGER NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS dot_tasks_plan_position ON dot_tasks(plan_id, position);
      CREATE TABLE IF NOT EXISTS dot_dispatch_queue (
        plan_id TEXT PRIMARY KEY, position INTEGER NOT NULL, enqueued_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS dot_events (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
        channel TEXT NOT NULL, event_type TEXT NOT NULL, source TEXT NOT NULL,
        created_at TEXT NOT NULL, payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS dot_events_channel_sequence ON dot_events(channel, sequence);
    `);
    try {
      this.importLegacyOnce();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private backup(file: string): void {
    if (!existsSync(file)) return;
    const backup = `${file}.pre-sqlite-${new Date().toISOString().replace(/[:.]/g, "-")}.bak`;
    copyFileSync(file, backup, 0);
  }

  private importLegacyOnce(): void {
    if (this.db.prepare("SELECT value FROM dot_meta WHERE key = ?").get("legacy_imported")) return;
    const existing = Number(this.db.prepare("SELECT COUNT(*) AS count FROM dot_plans").get()?.count ?? 0);
    let plans: DotPlan[] = [];
    let queue: string[] = [];
    let legacyEvents: Array<{ channel: "legacy" | "v2"; event: Record<string, any> }> = [];
    if (existing === 0 && this.legacy.plans && existsSync(this.legacy.plans)) {
      const parsed = JSON.parse(readFileSync(this.legacy.plans, "utf8"));
      if (!Array.isArray(parsed)) throw new Error("旧计划文件根节点必须为数组；SQLite 迁移已中止");
      plans = parsed;
    }
    if (this.legacy.queue && existsSync(this.legacy.queue)) {
      const parsed = JSON.parse(readFileSync(this.legacy.queue, "utf8"));
      if (!Array.isArray(parsed) || parsed.some(id => typeof id !== "string")) throw new Error("旧派发队列格式无效；SQLite 迁移已中止");
      queue = [...new Set(parsed)];
    }
    legacyEvents = [
      ...this.readLegacyEvents(this.legacy.events, "legacy"),
      ...this.readLegacyEvents(this.legacy.eventsV2, "v2"),
    ].sort((a, b) => String(a.event.createdAt ?? "").localeCompare(String(b.event.createdAt ?? "")));
    for (const file of [this.legacy.plans, this.legacy.queue, this.legacy.index, this.legacy.events, this.legacy.eventsV2]) {
      if (file && existsSync(file)) this.backup(file);
    }

    this.transaction(() => {
      if (existing === 0) plans.forEach((plan, index) => {
        const planId = typeof plan.planId === "string" && plan.planId ? plan.planId : `legacy-plan-${index + 1}`;
        const tasks = (Array.isArray(plan.tasks) ? plan.tasks : []).map((task, taskIndex) => ({
          ...task,
          taskId: typeof task.taskId === "string" && task.taskId ? task.taskId : `${planId}-task-${taskIndex + 1}`,
        }));
        this.insertPlan({ ...plan, planId, version: Number.isInteger(plan.version) ? plan.version : 1, tasks }, index);
      });
      if (this.readQueue().length === 0) queue.forEach((planId, index) => this.db.prepare("INSERT OR IGNORE INTO dot_dispatch_queue(plan_id, position, enqueued_at) VALUES(?, ?, ?)").run(planId, index, new Date().toISOString()));
      if (Number(this.db.prepare("SELECT COUNT(*) AS count FROM dot_events").get()?.count ?? 0) === 0) {
        for (const item of legacyEvents) this.insertEvent(item.channel, item.event);
      }
      this.db.prepare("INSERT OR REPLACE INTO dot_meta(key, value) VALUES(?, ?)").run("legacy_imported", "1");
    });
    this.writeCompatibilitySnapshots();
    this.writeEventSnapshots();
  }

  private insertPlan(plan: DotPlan, position: number): void {
    const { tasks = [], ...payload } = plan;
    this.db.prepare("INSERT INTO dot_plans(plan_id, status, version, position, created_at, updated_at, payload) VALUES(?, ?, ?, ?, ?, ?, ?)")
      .run(plan.planId, plan.status ?? "planning", plan.version ?? 1, position, plan.createdAt ?? null, plan.updatedAt ?? null, JSON.stringify(payload));
    const insertTask = this.db.prepare("INSERT INTO dot_tasks(task_id, plan_id, position, status, payload) VALUES(?, ?, ?, ?, ?)");
    tasks.forEach((task, index) => {
      if (typeof task.taskId !== "string" || !task.taskId) throw new Error(`计划 ${plan.planId} 的任务缺少 taskId`);
      const { taskId, status, ...taskPayload } = task;
      insertTask.run(taskId, plan.planId, index, status ?? "planning", JSON.stringify(taskPayload));
    });
  }

  private readLegacyEvents(file: string | undefined, channel: "legacy" | "v2"): Array<{ channel: "legacy" | "v2"; event: Record<string, any> }> {
    if (!file || !existsSync(file)) return [];
    const result = [];
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line);
        if (event && typeof event === "object" && typeof event.type === "string") result.push({ channel, event });
      } catch {
        // Preserve the original log in its migration backup; valid lines remain searchable.
      }
    }
    return result;
  }

  private insertEvent(channel: "legacy" | "v2", event: Record<string, any>): { sequence: number; event: Record<string, any> } {
    const eventId = event.eventId ?? event.id ?? randomUUID();
    const createdAt = event.createdAt ?? new Date().toISOString();
    const normalized: Record<string, any> = channel === "v2"
      ? { ...event, eventId, createdAt }
      : { ...event, id: eventId, createdAt };
    const result = this.db.prepare("INSERT INTO dot_events(event_id, channel, event_type, source, created_at, payload) VALUES(?, ?, ?, ?, ?, ?)")
      .run(eventId, channel, String(event.type), String(event.source ?? "system"), createdAt, JSON.stringify(normalized));
    const sequence = Number(result.lastInsertRowid);
    normalized.sequence = sequence;
    this.updateEventPayload(eventId, normalized);
    return { sequence, event: normalized };
  }

  appendV2Event(input: Record<string, any>): Record<string, any> {
    const event = this.transaction(() => this.insertEvent("v2", {
      eventId: randomUUID(),
      conversationId: input.conversationId ?? "dot-shared-assistant",
      dotId: input.dotId ?? "project-progress-dot",
      source: input.source,
      type: input.type,
      payload: input.payload,
      createdAt: new Date().toISOString(),
    }));
    this.writeEventSnapshots();
    return event.event;
  }

  private updateEventPayload(eventId: string, event: Record<string, any>): void {
    this.db.prepare("UPDATE dot_events SET payload = ? WHERE event_id = ?").run(JSON.stringify(event), eventId);
  }

  appendLegacyEvent(input: Record<string, any>): Record<string, any> {
    const result = this.transaction(() => this.insertEvent("legacy", {
      id: input.id ?? randomUUID(),
      dotId: input.dotId ?? "project-progress-dot",
      createdAt: input.createdAt ?? new Date().toISOString(),
      type: input.type,
      source: input.source,
      text: input.text,
      ...(input.userId ? { userId: input.userId } : {}),
      ...(input.model ? { model: input.model } : {}),
    }));
    this.writeEventSnapshots();
    return result.event;
  }

  listV2Events(afterSequence = 0, limit = 100): Array<Record<string, any>> {
    return (this.db.prepare("SELECT payload FROM dot_events WHERE channel = 'v2' AND sequence > ? ORDER BY sequence DESC LIMIT ?").all(afterSequence, limit) as Array<{ payload: string }>)
      .reverse().map(row => JSON.parse(row.payload));
  }

  listLegacyEvents(after?: string, limit = 100): Array<Record<string, any>> {
    const rows = after
      ? this.db.prepare("SELECT payload FROM dot_events WHERE channel = 'legacy' AND created_at > ? ORDER BY sequence DESC LIMIT ?").all(after, limit)
      : this.db.prepare("SELECT payload FROM dot_events WHERE channel = 'legacy' ORDER BY sequence DESC LIMIT ?").all(limit);
    return (rows as Array<{ payload: string }>).reverse().map(row => JSON.parse(row.payload));
  }

  private writeEventSnapshots(): void {
    for (const [file, events] of [
      [this.legacy.events, this.db.prepare("SELECT payload FROM dot_events WHERE channel = 'legacy' ORDER BY sequence").all()],
      [this.legacy.eventsV2, this.db.prepare("SELECT payload FROM dot_events WHERE channel = 'v2' ORDER BY sequence").all()],
    ] as Array<[string | undefined, Array<{ payload: string }> ]>) {
      if (!file) continue;
      const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(temp, events.map(row => row.payload).join("\n") + (events.length ? "\n" : ""));
      renameSync(temp, file);
    }
  }

  listPlans(): DotPlan[] {
    const planRows = this.db.prepare("SELECT * FROM dot_plans ORDER BY position, created_at DESC").all() as Array<Record<string, any>>;
    const taskRows = this.db.prepare("SELECT * FROM dot_tasks ORDER BY plan_id, position").all() as Array<Record<string, any>>;
    const byPlan = new Map<string, DotPlan[]>();
    for (const row of taskRows) {
      const tasks = byPlan.get(row.plan_id) ?? [];
      tasks.push({ ...JSON.parse(row.payload), taskId: row.task_id, status: row.status });
      byPlan.set(row.plan_id, tasks);
    }
    return planRows.map(row => ({
      ...JSON.parse(row.payload),
      planId: row.plan_id,
      status: row.status,
      version: row.version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      tasks: byPlan.get(row.plan_id) ?? [],
    }));
  }

  getPlan(planId: string): DotPlan | undefined {
    return this.listPlans().find(plan => plan.planId === planId);
  }

  createPlan(plan: DotPlan): DotPlan {
    this.transaction(() => {
      this.db.exec("UPDATE dot_plans SET position = position + 1");
      this.insertPlan(plan, 0);
    });
    this.writeCompatibilitySnapshots();
    return plan;
  }

  savePlan(plan: DotPlan, expectedVersion: number): DotPlan {
    this.transaction(() => {
      const current = this.db.prepare("SELECT version FROM dot_plans WHERE plan_id = ?").get(plan.planId) as { version?: number } | undefined;
      if (!current) throw new Error("计划不存在");
      if (current.version !== expectedVersion) throw new Error("计划已被并发修改，请刷新后重试");
      const { tasks = [], ...payload } = plan;
      this.db.prepare("UPDATE dot_plans SET status = ?, version = ?, updated_at = ?, payload = ? WHERE plan_id = ?")
        .run(plan.status, plan.version ?? expectedVersion + 1, plan.updatedAt ?? new Date().toISOString(), JSON.stringify(payload), plan.planId);
      this.db.prepare("DELETE FROM dot_tasks WHERE plan_id = ?").run(plan.planId);
      const insertTask = this.db.prepare("INSERT INTO dot_tasks(task_id, plan_id, position, status, payload) VALUES(?, ?, ?, ?, ?)");
      tasks.forEach((task, index) => {
        const { taskId, status, ...taskPayload } = task;
        insertTask.run(taskId, plan.planId, index, status ?? "planning", JSON.stringify(taskPayload));
      });
    });
    this.writeCompatibilitySnapshots();
    return plan;
  }

  persistChangedPlans(plans: DotPlan[]): DotPlan[] {
    this.transaction(() => {
      const currentPlans = this.listPlans();
      const previous = new Map(currentPlans.map(plan => [plan.planId, plan]));
      for (let index = 0; index < plans.length; index++) {
        const plan = plans[index];
        const current = previous.get(plan.planId);
        if (!current) continue;
        const comparable = (value: DotPlan) => {
          const { version, updatedAt, ...rest } = value;
          return JSON.stringify(rest);
        };
        if (comparable(current) === comparable(plan)) continue;
        const currentVersion = current.version ?? 1;
        if (plan.version !== currentVersion && plan.version !== currentVersion + 1) {
          throw new Error(`计划 ${plan.planId} 版本冲突，拒绝覆盖并发更新`);
        }
        this.savePlanInsideTransaction({ ...plan, version: currentVersion + 1 }, currentVersion);
      }
    });
    this.writeCompatibilitySnapshots();
    return this.listPlans();
  }

  private savePlanInsideTransaction(plan: DotPlan, expectedVersion: number): void {
    const current = this.db.prepare("SELECT version FROM dot_plans WHERE plan_id = ?").get(plan.planId) as { version?: number } | undefined;
    if (!current || current.version !== expectedVersion) throw new Error(`计划 ${plan.planId} 版本冲突，拒绝覆盖并发更新`);
    const { tasks = [], ...payload } = plan;
    this.db.prepare("UPDATE dot_plans SET status = ?, version = ?, updated_at = ?, payload = ? WHERE plan_id = ?")
      .run(plan.status, plan.version ?? expectedVersion + 1, plan.updatedAt ?? new Date().toISOString(), JSON.stringify(payload), plan.planId);
    this.db.prepare("DELETE FROM dot_tasks WHERE plan_id = ?").run(plan.planId);
    const insertTask = this.db.prepare("INSERT INTO dot_tasks(task_id, plan_id, position, status, payload) VALUES(?, ?, ?, ?, ?)");
    tasks.forEach((task, index) => {
      const { taskId, status, ...taskPayload } = task;
      insertTask.run(taskId, plan.planId, index, status ?? "planning", JSON.stringify(taskPayload));
    });
  }

  close(): void {
    this.db.close();
  }

  readQueue(): string[] {
    return (this.db.prepare("SELECT plan_id FROM dot_dispatch_queue ORDER BY position").all() as Array<{ plan_id: string }>).map(row => row.plan_id);
  }

  enqueue(planId: string): void {
    this.transaction(() => {
      const existing = this.db.prepare("SELECT 1 FROM dot_dispatch_queue WHERE plan_id = ?").get(planId);
      if (existing) return;
      const position = Number(this.db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS p FROM dot_dispatch_queue").get()?.p ?? 0);
      this.db.prepare("INSERT INTO dot_dispatch_queue(plan_id, position, enqueued_at) VALUES(?, ?, ?)").run(planId, position, new Date().toISOString());
    });
  }

  removeFromQueue(planId: string): void {
    this.transaction(() => {
      this.db.prepare("DELETE FROM dot_dispatch_queue WHERE plan_id = ?").run(planId);
      const ids = this.readQueue();
      const update = this.db.prepare("UPDATE dot_dispatch_queue SET position = ? WHERE plan_id = ?");
      ids.forEach((id, index) => update.run(index, id));
    });
  }

  private writeCompatibilitySnapshots(): void {
    if (!this.legacy.plans) return;
    const file = this.legacy.plans;
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temp, JSON.stringify(this.listPlans(), null, 2));
    renameSync(temp, file);
    if (this.legacy.queue) {
      const queueFile = this.legacy.queue;
      const queueTemp = `${queueFile}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(queueTemp, JSON.stringify(this.readQueue(), null, 2));
      renameSync(queueTemp, queueFile);
    }
  }
}
