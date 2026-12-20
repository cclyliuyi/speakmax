import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isSilent,
  joinTexts,
  planWindows,
  scanIncrementalClauses,
  splitPoints,
  splitSpeechClauses,
  trimSilence,
} from "../../../src/server/asr/segment.mjs";

const RATE = 16_000;
/** 一段"录音"：说话（440 Hz 的音）和停顿（静音）交替，单位秒 */
function speech(pattern) {
  const parts = pattern.map(([kind, seconds]) =>
    Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) =>
      kind === "talk" ? 0.3 * Math.sin((2 * Math.PI * 440 * i) / RATE) : 0,
    ),
  );
  const all = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    all.set(part, offset);
    offset += part.length;
  }
  return all;
}

test("分段：不超过上限的录音整段交出去", () => {
  assert.deepEqual(splitPoints(speech([["talk", 12]]), RATE, 20), [[0, 12 * RATE]]);
});

test("分段：长录音切在停顿里，每段都不超过上限，首尾相接不丢一个样本", () => {
  // 说 9 秒、停 0.6 秒、说 9 秒、停 0.6 秒、说 9 秒、停 0.6 秒、说 9 秒 ≈ 37.8 秒
  const samples = speech([
    ["talk", 9],
    ["quiet", 0.6],
    ["talk", 9],
    ["quiet", 0.6],
    ["talk", 9],
    ["quiet", 0.6],
    ["talk", 9],
  ]);
  const segments = splitPoints(samples, RATE, 20);
  assert.ok(segments.length >= 2);
  assert.equal(segments[0][0], 0);
  assert.equal(segments.at(-1)[1], samples.length);
  for (let i = 1; i < segments.length; i++) assert.equal(segments[i][0], segments[i - 1][1], "首尾相接");
  for (const [start, end] of segments) assert.ok(end - start <= 20 * RATE, `${(end - start) / RATE} 秒`);
  // 每个切点都落在某一段静音里
  const quiet = [
    [9, 9.6],
    [18.6, 19.2],
    [28.2, 28.8],
  ].map(([a, b]) => [a * RATE, b * RATE]);
  for (const [, end] of segments.slice(0, -1)) {
    assert.ok(
      quiet.some(([a, b]) => end >= a && end <= b),
      `切在 ${end / RATE} 秒`,
    );
  }
});

test("分段：一直在说、没有停顿，也按上限切开，不会切出超长的一段", () => {
  const segments = splitPoints(speech([["talk", 50]]), RATE, 20);
  assert.equal(segments.at(-1)[1], 50 * RATE);
  for (const [start, end] of segments) assert.ok(end - start <= 20 * RATE);
});

test("接文字：中文直接接，两边都是英文或数字时加一个空格；空的段跳过", () => {
  assert.equal(joinTexts(["我们后天开会。", "记得带上数据。"]), "我们后天开会。记得带上数据。");
  assert.equal(joinTexts(["把代码推到 GitHub", "然后开 PR"]), "把代码推到 GitHub然后开 PR");
  assert.equal(joinTexts(["deploy to", "staging now"]), "deploy to staging now");
  assert.equal(joinTexts(["", " 好的 ", ""]), "好的");
});

test("静音：整段最响的一下都不到门槛就是静音；有一点声音就不是", () => {
  assert.equal(isSilent(speech([["quiet", 3]])), true);
  assert.equal(
    isSilent(
      speech([
        ["quiet", 3],
        ["talk", 0.1],
      ]),
    ),
    false,
  );
  assert.equal(isSilent(new Float32Array(0)), true);
});

test("交给模型的段：切好之后去掉全是静音的段；整段静音的录音一段都不交", () => {
  const samples = speech([
    ["talk", 15],
    ["quiet", 0.6],
    ["talk", 3],
    ["quiet", 25],
  ]);
  const windows = planWindows(samples, RATE, 20);
  assert.ok(windows.length > 0);
  for (const [start, end] of windows) assert.equal(isSilent(samples.subarray(start, end)), false);
  assert.ok(samples.length - windows.at(-1)[1] >= 15 * RATE, "结尾那一大段纯静音没交");
  assert.deepEqual(planWindows(speech([["quiet", 5]]), RATE, 20), []);
  assert.deepEqual(planWindows(speech([["talk", 5]]), RATE, null), [[0, 5 * RATE]], "没有上限就整段交");
});

test("全模型静音裁剪：无 maxSeconds 上限的模型也会裁掉首尾空白与超长思考停顿，并保留 150ms 软边缓冲", () => {
  const samples = speech([
    ["quiet", 2.0],
    ["talk", 2.5],
    ["quiet", 2.5],
    ["talk", 2.0],
    ["quiet", 3.0],
  ]);
  const windows = planWindows(samples, RATE, null);
  assert.equal(windows.length, 2, "中间 2.5 秒思考长静音被切掉，拆成两段有效语音");
  const totalEvaluated = windows.reduce((sum, [s, e]) => sum + (e - s), 0);
  // 有效语音 4.5s + 两段前后各 0.15s 软边 ≈ 5.1s，远小于原始 12.0s
  assert.ok(totalEvaluated <= 5.5 * RATE, `裁剪后仅送 ${totalEvaluated / RATE} 秒`);
  assert.ok(windows[0][0] >= 1.8 * RATE && windows[0][0] <= 1.9 * RATE, "前导保留约 150ms 软边");
});

test("纯静音不产生有效切片，避免诱发模型幻听", () => {
  const quiet = speech([["quiet", 4.0]]);
  assert.equal(trimSilence(quiet, RATE).length, 0);
  assert.deepEqual(splitSpeechClauses(quiet, RATE), []);
  assert.deepEqual(planWindows(quiet, RATE, null), []);
});

test("scanIncrementalClauses：不切短停顿和短句，仅在 >=900ms 停顿且满 3s 人声或 18s 谷底切句，且不跳过轻声人声", () => {
  // 带风扇底噪（幅值 0.008 > 固定 SILENT_PEAK 0.005）的停顿，自适应 RMS 仍应识别为安静段
  const noisy = (sec, amp) =>
    Float32Array.from({ length: Math.round(sec * RATE) }, (_, i) => amp * Math.sin((2 * Math.PI * 440 * i) / RATE));
  const concat = (...arrs) => {
    const out = new Float32Array(arrs.reduce((s, a) => s + a.length, 0));
    let off = 0;
    for (const a of arrs) {
      out.set(a, off);
      off += a.length;
    }
    return out;
  };

  // 短句 + 500ms 词间换气停顿不应被切碎（避免 1–2s 孤立短片诱发 ASR 语种误判）
  const briefPause = concat(noisy(1.8, 0.3), noisy(0.5, 0.008), noisy(1.8, 0.3));
  assert.equal(scanIncrementalClauses(briefPause, 0, RATE).clauses.length, 0);

  // 1.2s 风扇底噪前导 + 3.4s 说话 + 1.0s 停顿底噪 + 1.0s 尾句：自适应底噪下仍能在 1.0s 停顿处定稿
  const withNoise = concat(noisy(1.2, 0.008), noisy(3.4, 0.3), noisy(1.0, 0.008), noisy(1.0, 0.3));
  const res = scanIncrementalClauses(withNoise, 0, RATE);
  assert.equal(res.clauses.length, 1);
  assert.ok(
    res.clauses[0].endCursor >= 4.6 * RATE && res.clauses[0].endCursor <= 5.6 * RATE,
    `切点应在停顿中点附近，endCursor=${res.clauses[0].endCursor / RATE}s`,
  );

  // 1.2s 纯静音前导 + 1.0s 说话：仅严格纯静音会推进前导游标
  const leadingSilence = concat(noisy(1.2, 0), noisy(1.0, 0.3));
  const skipped = scanIncrementalClauses(leadingSilence, 0, RATE);
  assert.ok(skipped.cursor >= 0.9 * RATE, `应跳过前导纯静音，cursor=${skipped.cursor / RATE}s`);

  // 前句响亮、后段转为轻声人声（0.012 > SILENT_PEAK）：绝不能把轻声当“前导静音”永久跳过
  const loudThenSoft = concat(noisy(3.5, 0.35), noisy(1.0, 0), noisy(1.2, 0.012), noisy(1.0, 0.3));
  const firstPass = scanIncrementalClauses(loudThenSoft.subarray(0, Math.round(4.7 * RATE)), 0, RATE);
  const afterFirst = firstPass.clauses[0]?.endCursor ?? firstPass.cursor;
  const softPass = scanIncrementalClauses(loudThenSoft.subarray(0, Math.round(5.6 * RATE)), afterFirst, RATE);
  assert.equal(softPass.cursor, afterFirst, "轻声人声不应推进游标而被吞掉");

  // 15.5s 前导风扇底噪 + 3.2s 说话：强制切句从首个有效发声帧算起，绝不把前导底噪切出来送检
  const leadingNoise = concat(noisy(15.5, 0.008), noisy(3.2, 0.3));
  assert.equal(scanIncrementalClauses(leadingNoise, 0, RATE).clauses.length, 0);
  const splitLeadingNoise = splitSpeechClauses(leadingNoise, RATE);
  assert.equal(splitLeadingNoise.length, 1);

  // 3.0s 说话 + 2.0s 尾段风扇底噪：splitSpeechClauses 绝不把尾段纯底噪单独送给 ASR
  const trailingNoise = concat(noisy(3.0, 0.3), noisy(2.0, 0.008));
  assert.equal(splitSpeechClauses(trailingNoise, RATE).length, 1);

  // 18.02s 连续说话（13s 有谷底）+ 0.5s 尾段静音：强切后必须回退扫描 [bestFrame, f]，不能把后半截 5s 语音丢掉
  const forceWithTailSilence = concat(noisy(13.0, 0.3), noisy(0.3, 0.03), noisy(4.72, 0.3), noisy(0.5, 0));
  const forceSplit = splitSpeechClauses(forceWithTailSilence, RATE);
  assert.equal(forceSplit.length, 2, "强切后剩余的 ~5s 人声必须保留为第二片");
  const coveredSec = forceSplit.reduce((sum, slice) => sum + slice.length, 0) / RATE;
  assert.ok(coveredSec >= 17.5, `强切不应丢弃后半段语音，实际保留 ${coveredSec.toFixed(2)}s`);

  // 连续说话 19.5s 中间仅在 13.0s 处有一小段低能量谷底：应触发 18s 强制切句并切在谷底附近
  const unbroken = concat(noisy(13.0, 0.3), noisy(0.3, 0.03), noisy(6.2, 0.3));
  const forced = scanIncrementalClauses(unbroken, 0, RATE);
  assert.equal(forced.clauses.length, 1);
  assert.ok(
    forced.clauses[0].endCursor >= 12.6 * RATE && forced.clauses[0].endCursor <= 13.6 * RATE,
    `强制切点应落在 13s 低能量谷底，endCursor=${forced.clauses[0].endCursor / RATE}s`,
  );
});

test("trimSilence 与 splitSpeechClauses：裁掉首尾空白、按 >=1.2s 长停顿拆分，且纯连续人声不误裁轻声边缘", () => {
  const padded = speech([
    ["quiet", 1.5],
    ["talk", 1.2],
    ["quiet", 1.5],
  ]);
  const trimmed = trimSilence(padded, RATE);
  assert.ok(trimmed.length < 1.6 * RATE && trimmed.length >= 1.2 * RATE);

  // 整段都是人声（首尾轻声 0.014、中间响亮 0.35，无静音帧）：不能因 p05 偏高把轻声边缘裁丢
  const softEdge = Float32Array.from({ length: Math.round(3.0 * RATE) }, (_, i) => {
    const t = i / RATE;
    const amp = t < 0.8 || t > 2.2 ? 0.014 : 0.35;
    return amp * Math.sin((2 * Math.PI * 440 * i) / RATE);
  });
  const kept = trimSilence(softEdge, RATE);
  assert.equal(kept.length, softEdge.length, "无静音的连续人声不应裁掉轻声首尾");

  // 轻声起音（类似 4% 增益“请不要”，峰值约 0.009、RMS 约 0.002 < 旧 STRICT_SILENCE_RMS 0.0035）+ 响亮后半句 + 轻声句尾单位
  const softNegationPrefix = Float32Array.from({ length: Math.round(3.2 * RATE) }, (_, i) => {
    const t = i / RATE;
    if (t < 0.6) {
      // 模拟短促辅音/轻声词：每 20ms 帧内部分发声，峰值 0.009、RMS ~ 0.0022
      return i % 8 < 2 ? 0.009 * Math.sin((2 * Math.PI * 440 * i) / RATE) : 0;
    }
    if (t < 2.6) return 0.35 * Math.sin((2 * Math.PI * 440 * i) / RATE);
    return i % 8 < 2 ? 0.008 * Math.sin((2 * Math.PI * 440 * i) / RATE) : 0;
  });
  const keptSoft = trimSilence(softNegationPrefix, RATE);
  assert.equal(
    keptSoft.length,
    softNegationPrefix.length,
    "轻声起音（如“请不要”）与轻声句尾单位绝不能被 trimSilence 裁掉",
  );

  // 增量扫描也不应把低 RMS 但有明确峰值的轻声起音当成前导静音跳过
  const incSoft = scanIncrementalClauses(softNegationPrefix, 0, RATE);
  assert.equal(incSoft.cursor, 0, "scanIncrementalClauses 不应跳过轻声起音");

  const multi = speech([
    ["quiet", 1.0],
    ["talk", 2.5],
    ["quiet", 1.4],
    ["talk", 2.5],
    ["quiet", 1.0],
  ]);
  const slices = splitSpeechClauses(multi, RATE);
  assert.equal(slices.length, 2);
});
