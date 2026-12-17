import test from "node:test";
import assert from "node:assert/strict";
import { DOT_READONLY_TOOL_NAMES, enforceDotReadOnlyTools } from "./dot-permissions.ts";

test("Dot read-only coordination activates only non-mutating file tools", async () => {
  let received;
  await enforceDotReadOnlyTools({ send: async command => { received = command; } });
  assert.deepEqual(received, { type: "set_tools_exact", toolNames: ["read", "grep", "find", "ls"] });
  assert.ok(!DOT_READONLY_TOOL_NAMES.some(name => ["bash", "powershell", "edit", "write"].includes(name)));
});

test("read-only permission failure prevents continuing", async () => {
  await assert.rejects(() => enforceDotReadOnlyTools({ send: async () => { throw new Error("permission update failed"); } }), /permission update failed/);
});
