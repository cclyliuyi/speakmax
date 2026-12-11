import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  crossLingualSkeleton,
  englishPhoneticCode,
  findPhoneticVocabularyHints,
  fuzzyPinyin,
  toPinyinSyllables,
} from "../../src/vocabulary/phonetics.mjs";

describe("phonetic skeleton and fuzzy homophone recall", () => {
  it("maps Chinese characters to toneless Pinyin syllables and normalizes retroflex/nasal confusions", () => {
    assert.deepEqual(toPinyinSyllables("安索匹克"), ["an", "suo", "pi", "ke"]);
    assert.deepEqual(toPinyinSyllables("安索皮克"), ["an", "suo", "pi", "ke"]);
    assert.deepEqual(toPinyinSyllables("章伟"), toPinyinSyllables("张伟"));
    assert.deepEqual(toPinyinSyllables("华镁钛"), toPinyinSyllables("画梅太"));
    assert.equal(fuzzyPinyin("zhang"), fuzzyPinyin("zang"));
    assert.equal(fuzzyPinyin("cheng"), fuzzyPinyin("cen"));
    assert.equal(fuzzyPinyin("shi"), fuzzyPinyin("si"));
  });

  it("aligns English misspellings and Chinese-to-English transliterations via phonetic skeletons", () => {
    assert.equal(englishPhoneticCode("GitHub"), englishPhoneticCode("get hub"));
    assert.equal(englishPhoneticCode("Claude"), englishPhoneticCode("Klod"));
    assert.equal(crossLingualSkeleton("React"), crossLingualSkeleton("瑞艾克特"));
    assert.equal(crossLingualSkeleton("Claude"), crossLingualSkeleton("克劳德"));
    assert.equal(crossLingualSkeleton("Carbon"), crossLingualSkeleton("卡本"));
  });

  it("recalls phonetic dictionary candidates from transcript without matching single characters or exact hits", () => {
    const vocabulary = ["华镁钛", "次世代", "Anthropic", "React", "张"];
    const hints = findPhoneticVocabularyHints("我们用瑞艾克特开发画梅太的安索皮克次时代面板", vocabulary);
    const targets = hints.map((h) => h.term);
    assert.ok(targets.includes("华镁钛"));
    assert.ok(targets.includes("次世代"));
    assert.ok(targets.includes("React"));
    assert.ok(targets.includes("Anthropic"));
    assert.ok(!targets.includes("张"));

    // 原文已经写对的词不再重复作为音近纠错提示
    const cleanHints = findPhoneticVocabularyHints("我们用 React 开发华镁钛面板", vocabulary);
    assert.equal(cleanHints.length, 0);
  });
});
