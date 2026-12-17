// Tool-level guardrails for Dot planning and read-only coordination. This is a
// capability restriction, not merely a prompt instruction.
export const DOT_READONLY_TOOL_NAMES = ["read", "grep", "find", "ls"];

export async function enforceDotReadOnlyTools(session: { send: (command: Record<string, unknown>) => Promise<unknown> }) {
  await session.send({ type: "set_tools_exact", toolNames: DOT_READONLY_TOOL_NAMES });
}
