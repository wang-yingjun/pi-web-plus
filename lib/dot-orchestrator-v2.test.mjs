import test from "node:test";
import assert from "node:assert/strict";
import { classifyDotIntent } from "./dot-orchestrator-v2.ts";

test("status and progress questions never authorize work", () => {
  assert.equal(classifyDotIntent("确认一下当前状态"), "progress_query");
  assert.equal(classifyDotIntent("帮我分析当前项目进展"), "progress_query");
  assert.equal(classifyDotIntent("同意先不执行"), "conversation");
});

test("approval requires a standalone explicit command", () => {
  assert.equal(classifyDotIntent("同意执行"), "approval");
  assert.equal(classifyDotIntent("批准。"), "approval");
  assert.equal(classifyDotIntent("确认一下"), "conversation");
  assert.equal(classifyDotIntent("同意执行这个计划，另外先别发布"), "conversation");
});

test("pause, cancel, and resume are explicit controls and outrank embedded decisions", () => {
  assert.equal(classifyDotIntent("暂停，选择下周再做"), "pause");
  assert.equal(classifyDotIntent("取消计划，改为下周讨论"), "cancel");
  assert.equal(classifyDotIntent("恢复计划"), "resume");
  assert.equal(classifyDotIntent("是否恢复计划"), "conversation");
  assert.equal(classifyDotIntent("重试任务"), "retry");
  assert.equal(classifyDotIntent("是否需要重试任务"), "conversation");
  assert.equal(classifyDotIntent("验收通过任务"), "accept_task");
  assert.equal(classifyDotIntent("退回重做任务"), "rework_task");
});

test("work requests with status vocabulary remain queries unless explicitly actionable", () => {
  assert.equal(classifyDotIntent("分析项目风险和下一步"), "progress_query");
  assert.equal(classifyDotIntent("开始分析项目风险并起草建议"), "new_work_goal");
});
