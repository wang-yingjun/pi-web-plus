import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, symlinkSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPathWithin } from "./path-containment.ts";

test("path containment rejects sibling prefixes and parent traversal", () => {
  const root = "/tmp/pi-cwd";
  assert.equal(isPathWithin(root, root), true);
  assert.equal(isPathWithin(root, `${root}/dot-a`), true);
  assert.equal(isPathWithin(root, "/tmp/pi-cwd-evil/dot-a"), false);
  assert.equal(isPathWithin(root, "/tmp/other/../secret"), false);
});

test("path containment follows a symlink target rather than trusting its lexical path", () => {
  const base = mkdtempSync(join(tmpdir(), "dot-path-test-"));
  try {
    const root = join(base, "root");
    const outside = join(base, "outside");
    mkdirSync(root);
    mkdirSync(outside);
    symlinkSync(outside, join(root, "escape"));
    assert.equal(isPathWithin(realpathSync(root), realpathSync(join(root, "escape"))), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
