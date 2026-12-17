// @ts-nocheck
// Recovered from Next dev build cache on 2026-10-17.

import * as dot_state from "./dot-state.ts";
const QUERY_RE = /进展|汇总|总结|现状|风险|阻塞|怎么样|下一步|定位|查找|检索|在哪里|哪个\s*(session|会话)|上次讨论|之前讨论|回忆|状态/i;
const LOOKUP_RE = /定位|查找|检索|在哪里|哪个\s*(session|会话)|上次讨论|之前讨论|回忆/i;
const DECISION_RE = /(^|\n)\s*(\d+[\.、:：)]|[一二三四五六七八九十]+[、.)])|选择|选用|决定|暂不|不考虑|同意|否决/i;
const DECISION_MARKER_RE = /选择|选用|决定|暂不|不考虑|否决|^\s*\d+[\.、:：)]/im;
// Approval is deliberately an exact, standalone command. Natural-language
// mentions of confirmation must never authorize dispatch.
const APPROVAL_RE = /^(同意|批准|确认|执行计划|同意执行)[。！!]?$/i;
const PAUSE_RE = /^(暂停|暂停计划)(?:\s|$|[，,。！!])/i;
const CANCEL_RE = /^(取消|取消计划|停止计划)(?:\s|$|[，,。！!])/i;
const RESUME_RE = /^(恢复|恢复计划|继续计划)[。！!]?$/i;
const RETRY_RE = /^(重试任务|重新派发)[。！!]?$/i;
const TASK_ACCEPT_RE = /^验收通过任务[。！!]?$/i;
const TASK_REWORK_RE = /^退回重做任务[。！!]?$/i;
// These verbs express an actual work goal even when the sentence starts with
// "帮我" or is phrased as a question. They must not fall through to chat.
const WORK_RE = /开始|执行|推进|起草|实现|制作|整理|制定|写一份|创建|完成|调研|研究|搜索|搜集|调查|分析|梳理|评估|比较|撰写|准备|发布|验证|测试/i;
const EXPLICIT_WORK_RE = /^(?:请|帮我|请帮我)?\s*(?:开始|执行|推进|起草|实现|制作|整理|制定|写一份|创建|完成|调研|研究|搜索|搜集|调查|撰写|准备|发布|验证|测试)/i;
const APPROVAL_PREFIX_RE = /^(同意|批准|确认|执行计划|同意执行)/i;
const NEGATED_WORK_RE = /不(执行|同意|批准)|先别(执行|发布)|不要(执行|发布)|暂不(执行|推进)/i;
function classifyDotIntent(text) {
  const value = text.trim();
  // Commands that can change execution state take precedence, but only in
  // explicit standalone forms. Questions/negations remain ordinary queries.
  if (APPROVAL_RE.test(value)) return "approval";
  if (PAUSE_RE.test(value)) return "pause";
  if (CANCEL_RE.test(value)) return "cancel";
  if (RESUME_RE.test(value)) return "resume";
  if (RETRY_RE.test(value)) return "retry";
  if (TASK_ACCEPT_RE.test(value)) return "accept_task";
  if (TASK_REWORK_RE.test(value)) return "rework_task";
  if (/^(状态|任务状态|status)$/i.test(value)) return "status_query";
  if (EXPLICIT_WORK_RE.test(value)) return "new_work_goal";
  if (QUERY_RE.test(value)) {
    return LOOKUP_RE.test(value) ? "session_lookup" : "progress_query";
  }
  if (APPROVAL_PREFIX_RE.test(value) || NEGATED_WORK_RE.test(value)) return "conversation";
  if (DECISION_RE.test(value) && DECISION_MARKER_RE.test(value)) return "decision";
  if (WORK_RE.test(value)) return "new_work_goal";
  return "conversation";
}
function appendDotV2Event(input) {
  return (0, dot_state["appendDotV2Event"])(input);
}
function listDotV2Events(afterSequence = 0, limit = 100) {
  return (0, dot_state["listDotV2Events"])(afterSequence, limit);
}
function orchestratorSnapshot(text) {
  const intent = classifyDotIntent(text);
  return {
    intent,
    requiresConfirmation: intent === "new_work_goal",
    // V2 deliberately does not dispatch yet. Dispatch is a separate, explicit phase.
    dispatchAllowed: false
  };
}
export { appendDotV2Event, classifyDotIntent, listDotV2Events, orchestratorSnapshot };