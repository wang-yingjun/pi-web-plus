import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  appendTranscript,
  composeTranscript,
  DEFAULT_VOICE_INPUT_LOCALE,
  normalizeVoiceInputLocale,
  VOICE_INPUT_LOCALES,
} = await createJiti(import.meta.url).import("./voice.ts");

test("recognition defaults to Simplified Chinese", () => {
  assert.equal(DEFAULT_VOICE_INPUT_LOCALE, "zh-CN");
  // The exposed list starts with Simplified Chinese so it is the first option.
  assert.equal(VOICE_INPUT_LOCALES[0].id, "zh-CN");
});

test("normalizeVoiceInputLocale accepts known tags and defaults otherwise", () => {
  assert.equal(normalizeVoiceInputLocale("zh-TW"), "zh-TW");
  assert.equal(normalizeVoiceInputLocale("en-US"), "en-US");
  assert.equal(normalizeVoiceInputLocale("fr-FR"), "zh-CN");
  assert.equal(normalizeVoiceInputLocale(null), "zh-CN");
  assert.equal(normalizeVoiceInputLocale(undefined), "zh-CN");
});

test("composeTranscript joins final and interim without doubling spaces", () => {
  assert.equal(composeTranscript("hello", "world"), "hello world");
  assert.equal(composeTranscript("hello ", " world"), "hello world");
  assert.equal(composeTranscript("", "world"), "world");
  assert.equal(composeTranscript("hello", ""), "hello");
  // Chinese runs are concatenated without a space.
  assert.equal(composeTranscript("你好", "世界"), "你好世界");
});

test("appendTranscript preserves existing composer text", () => {
  assert.equal(appendTranscript("", "hello"), "hello");
  assert.equal(appendTranscript("hello", "world"), "hello world");
  assert.equal(appendTranscript("hello ", "world"), "hello world");
  assert.equal(appendTranscript("看", "这个"), "看这个");
  // Whitespace-only additions are ignored.
  assert.equal(appendTranscript("hello", "   "), "hello");
});
