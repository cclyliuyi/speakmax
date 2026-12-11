import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  formatCorrectionsBlock,
  matchCorrectionsForTranscript,
  openCorrections,
} from "../../src/storage/corrections.mjs";

const temps = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("corrections store and prompt formatting", () => {
  it("records, deduplicates, promotes, and persists mistake-to-target pairs atomically", () => {
    const dir = mkdtempSync(join(tmpdir(), "speakmax-corr-"));
    temps.push(dir);
    const file = join(dir, "corrections.json");
    const store = openCorrections(file);

    assert.deepEqual(store.list(), []);
    store.record("Adobe", "Anthropic", { now: () => "2026-11-29T00:00:00Z" });
    store.record("Lean", "Neon", { now: () => "2026-11-29T00:01:00Z" });
    assert.deepEqual(
      store.list().map(({ from, to, count }) => ({ from, to, count })),
      [
        { from: "Lean", to: "Neon", count: 1 },
        { from: "Adobe", to: "Anthropic", count: 1 },
      ],
    );

    // 重复记录同一误识别词（大小写不论）增加计数并提到最前
    store.record("adobe", "Anthropic", { now: () => "2026-11-29T00:02:00Z" });
    const reloaded = openCorrections(file).list();
    assert.equal(reloaded[0].from, "adobe");
    assert.equal(reloaded[0].count, 2);

    // 无效词或前后相同不保存
    assert.equal(store.record("张", "张"), null);
    assert.equal(store.record("GitHub", "github"), null);
    assert.equal(store.record("123", "456"), null);

    // 删掉
    assert.equal(store.remove("ADOBE"), true);
    assert.equal(openCorrections(file).list().length, 1);
  });

  it("throws LocalizedError on malformed JSON and matches only pairs present in transcript", () => {
    const dir = mkdtempSync(join(tmpdir(), "speakmax-corr-bad-"));
    temps.push(dir);
    const file = join(dir, "corrections.json");
    writeFileSync(file, "{broken");
    assert.throws(() => openCorrections(file).list(), /format|格式/i);

    const pairs = [
      { from: "Adobe", to: "Anthropic", count: 2 },
      { from: "Lean", to: "Neon", count: 1 },
      { from: "卡本", to: "Carbon", count: 1 },
    ];
    assert.deepEqual(
      matchCorrectionsForTranscript("Adobe 发布了新模型，还有谷歌的 Lean", pairs).map((p) => p.to),
      ["Anthropic", "Neon"],
    );
    const block = formatCorrectionsBlock(pairs, { transcript: "我觉得 Adobe 和 Lean 很强" });
    assert.match(block, /<易错映射>/);
    assert.match(block, /- Adobe → Anthropic/);
    assert.match(block, /- Lean → Neon/);
    assert.doesNotMatch(block, /卡本/);
    assert.equal(formatCorrectionsBlock(pairs, { transcript: "今天天气不错" }), "");
  });

  it("recalls homophone and near-sound variants in transcript even when exact characters were never seen before", () => {
    const pairs = [
      { from: "安索匹克", to: "Anthropic", count: 2 },
      { from: "章伟", to: "张伟", count: 3 },
      { from: "get hub", to: "GitHub", count: 1 },
    ];
    // 原文变成了“安索皮克”“张唯”“githb”，与历史记录的“安索匹克”“章伟”“get hub”字面不同但同音/音近
    const matched = matchCorrectionsForTranscript("安索皮克的模型由张唯传到了 githb 上", pairs);
    assert.deepEqual(
      matched.map((p) => p.to),
      ["Anthropic", "张伟", "GitHub"],
    );

    const block = formatCorrectionsBlock(pairs, { transcript: "明天让安索皮克和张唯对接" });
    assert.match(block, /安索皮克.*→ Anthropic/);
    assert.match(block, /张唯.*→ 张伟/);
  });
});
