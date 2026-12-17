// @ts-nocheck
// Recovered from Next dev build cache on 2026-10-17.

import * as dot_state from "@/lib/dot-state";
function appendDotEvent(event) {
  return (0, dot_state["appendStoredDotEvent"])(event);
}
/** Strip protocol blocks and internal suffixes so old and new events compare equal. */
function normalizeForDisplay(text) {
  return text.replace(/<PLAN_JSON>[\s\S]*?<\/PLAN_JSON>/gi, "").replace(/```(?:json|plan-json)\s*[\s\S]*?```/gi, "").replace(/\n{0,2}（[^）]*(?:模型|本次为只读)[^）]*）\s*$/g, "").replace(/\n{3,}/g, "\n\n").trim();
}
function listDotEvents(after, limit = 100) {
  const events = (0, dot_state["listStoredDotEvents"])(after, Math.max(limit * 3, 300)).map(parsed => ({
    ...parsed,
    text: normalizeForDisplay(parsed.text) || parsed.text
  }));
  const legacyEvents = [];
  for (const event of (0, dot_state["listDotV2Events"])(0, 300)) {
    const payload = event.payload ?? {};
    const text = typeof payload.text === "string" ? payload.text : "";
    if (!text && event.type !== "user_message") continue;
    const type = event.type === "user_message" ? "user_message" : event.type === "dot_reply" ? "dot_reply" : event.type === "system" ? "system" : "progress";
    legacyEvents.push({
      id: event.eventId,
      dotId: event.dotId,
      type,
      source: event.source === "scheduler" ? "scheduler" : event.source === "wechat" ? "wechat" : "pi-web",
      text: text || String(payload.action || event.type),
      createdAt: event.createdAt
    });
  }
  events.push(...legacyEvents.sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  events.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const deduped = [];
  for (const event of events) {
    const previous = deduped[deduped.length - 1];
    if (previous && previous.type === event.type && previous.text === event.text) {
      const gap = Math.abs(Date.parse(event.createdAt) - Date.parse(previous.createdAt));
      if (Number.isFinite(gap) && gap < 120_000) continue;
    }
    deduped.push(event);
  }
  return deduped.slice(-limit);
}
export { appendDotEvent, listDotEvents };