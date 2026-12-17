import { isAbsolute, relative, resolve, sep } from "node:path";

/** True only when candidate resolves to root itself or a descendant path. */
export function isPathWithin(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
