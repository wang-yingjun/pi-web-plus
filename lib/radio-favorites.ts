import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { writePrivateFileAtomicSync } from "./atomic-file";

export type RadioStation = {
  id: string;
  name: string;
  url: string;
  provider: string;
  description?: string;
  homepage?: string;
};

export function isRadioStation(value: unknown): value is RadioStation {
  if (!value || typeof value !== "object") return false;
  const s = value as RadioStation;
  if (![s.id, s.name, s.url, s.provider].every(v => typeof v === "string" && v.length <= 8192)) return false;
  if (!s.id || !s.name) return false;
  try {
    const url = new URL(s.url);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}

const favoritesPath = () => join(homedir(), ".pi", "agent", "radio-favorites.json");

export function readRadioFavorites(path = favoritesPath()): RadioStation[] | null {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  // A single unusable entry (hand edit, an old schema, a stream URL that no
  // longer parses) must not make every favorite unreadable: the dock disables
  // the star buttons whenever the list cannot be loaded, so rejecting the whole
  // file would silently turn "save" into "nothing happens" for the user.
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return value.filter(isRadioStation);
}

// Synchronous read/modify/atomic-write: concurrent tabs cannot overwrite each
// other's unrelated changes with stale snapshots.
export function updateRadioFavorites(station: RadioStation, pinned: boolean, path = favoritesPath()): RadioStation[] {
  const previous = readRadioFavorites(path) ?? [];
  const rest = previous.filter(s => s.id !== station.id && s.url !== station.url);
  const next = pinned ? [station, ...rest] : rest;
  mkdirSync(dirname(path), { recursive: true });
  writePrivateFileAtomicSync(path, JSON.stringify(next, null, 2) + "\n");
  return next;
}
