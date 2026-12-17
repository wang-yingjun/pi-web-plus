// Pure helpers and shared types for browser-native voice input.
// Everything here is environment-free so it can be unit tested without a
// browser: hooks/useVoiceInput.ts owns the actual Web Speech API wiring.

/** BCP-47 tags that the Web Speech API understands for the three UI locales. */
export const VOICE_LOCALES = ["en-US", "zh-CN", "zh-TW"] as const;
export type VoiceLocale = (typeof VOICE_LOCALES)[number];

/** localStorage keys, mirroring the existing `pi-sound-enabled` convention. */
export const VOICE_INPUT_ENABLED_KEY = "pi-voice-input-enabled";
export const VOICE_INPUT_LOCALE_KEY = "pi-voice-input-locale";

/** Speech-recognition languages the UI exposes. */
export const VOICE_INPUT_LOCALES: ReadonlyArray<{ id: VoiceLocale; label: string }> = [
  { id: "zh-CN", label: "中文（简体）" },
  { id: "zh-TW", label: "中文（繁體）" },
  { id: "en-US", label: "English (US)" },
];

/**
 * Recognition defaults to Simplified Chinese regardless of the UI language,
 * because dictation is typically used with a Chinese-speaking model. Users can
 * still change it in the composer's language picker.
 */
export const DEFAULT_VOICE_INPUT_LOCALE: VoiceLocale = "zh-CN";

/** Validate a stored/selected recognition locale, falling back to the default. */
export function normalizeVoiceInputLocale(value: unknown): VoiceLocale {
  return VOICE_LOCALES.includes(value as VoiceLocale) ? value as VoiceLocale : DEFAULT_VOICE_INPUT_LOCALE;
}

/** Read the persisted recognition language, defaulting to Simplified Chinese. */
export function readStoredVoiceInputLocale(): VoiceLocale {
  if (typeof window === "undefined") return DEFAULT_VOICE_INPUT_LOCALE;
  try {
    return normalizeVoiceInputLocale(window.localStorage.getItem(VOICE_INPUT_LOCALE_KEY));
  } catch {
    return DEFAULT_VOICE_INPUT_LOCALE;
  }
}

/** Read a boolean toggle, defaulting when the key is absent or unreadable. */
export function readStoredToggle(key: string, fallback: boolean): boolean {
  if (typeof window === "undefined") return fallback;
  try {
    const stored = window.localStorage.getItem(key);
    return stored === null ? fallback : stored === "true";
  } catch {
    return fallback;
  }
}

/**
 * Join a finalized recognition transcript with the live interim transcript.
 * The Web Speech API reports them separately, and both can contain surrounding
 * whitespace, so callers normalize before inserting into the composer.
 */
export function composeTranscript(finalText: string, interimText: string): string {
  const final = finalText.replace(/\s+$/u, "");
  const interim = interimText.replace(/^\s+/u, "");
  if (!interim) return final;
  if (!final) return interim;
  // Chinese text has no inter-word spaces; insert one only between Latin runs.
  const needsSpace = /[A-Za-z0-9]$/u.test(final) && /^[A-Za-z0-9]/u.test(interim);
  return needsSpace ? `${final} ${interim}` : `${final}${interim}`;
}

/**
 * Append recognized speech to whatever the user already typed, keeping a
 * separating space when the existing text ends in a word character.
 */
export function appendTranscript(existing: string, transcript: string): string {
  const addition = transcript.trim();
  if (!addition) return existing;
  if (!existing) return addition;
  const needsSpace = /[A-Za-z0-9]$/u.test(existing) && /^[A-Za-z0-9]/u.test(addition);
  return needsSpace ? `${existing} ${addition}` : `${existing}${addition}`;
}
