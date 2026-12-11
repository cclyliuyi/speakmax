import assert from "node:assert/strict";
import { test } from "node:test";
import {
  findVadClauseCuts,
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

test("findVadClauseCuts：说话期间检测 >=550ms 的自然句间停顿并在停顿中点切句，保留双侧 >=150ms 软边且不切短间隙", () => {
  // 2.0s 说话 + 0.25s 词间短停顿（不切）+ 1.5s 说话 + 0.7s 句间停顿（切点 1）+ 2.0s 说话 + 0.7s 句间停顿（切点 2）+ 1.0s 尾句
  const samples = speech([
    ["talk", 2.0],
    ["quiet", 0.25],
    ["talk", 1.5],
    ["quiet", 0.7],
    ["talk", 2.0],
    ["quiet", 0.7],
    ["talk", 1.0],
  ]);
  const cuts = findVadClauseCuts(samples, RATE, 0);
  assert.equal(cuts.length, 2);
  // 第一个切点落在 [3.75s + 0.15s, 4.45s - 0.15s] = [3.90s, 4.30s]
  assert.ok(cuts[0] >= 3.9 * RATE && cuts[0] <= 4.3 * RATE, `cut1=${cuts[0] / RATE}s`);
  // 第二个切点落在 [6.45s + 0.15s, 7.15s - 0.15s] = [6.60s, 7.00s]
  assert.ok(cuts[1] >= 6.6 * RATE && cuts[1] <= 7.0 * RATE, `cut2=${cuts[1] / RATE}s`);
  // 增量从 cuts[0] 往后扫时只返回新增的切点
  assert.deepEqual(findVadClauseCuts(samples, RATE, cuts[0]), [cuts[1]]);
});

test("scanIncrementalClauses：自适应底噪下仍能检出 >=360ms 停顿，跳过长前导静音，并在 10s 连续语流谷底强制切句", () => {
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

  // 1.2s 前导底噪 + 1.5s 说话 + 0.5s 停顿底噪 + 1.0s 尾句
  const withNoise = concat(noisy(1.2, 0.008), noisy(1.5, 0.3), noisy(0.5, 0.008), noisy(1.0, 0.3));
  const res = scanIncrementalClauses(withNoise, 0, RATE);
  assert.equal(res.clauses.length, 1);
  assert.ok(res.cursor >= 0.9 * RATE, `应跳过前导长静音，cursor=${res.cursor / RATE}s`);
  assert.ok(
    res.clauses[0].endCursor >= 2.7 * RATE && res.clauses[0].endCursor <= 3.2 * RATE,
    `切点应在停顿中点附近，endCursor=${res.clauses[0].endCursor / RATE}s`,
  );

  // 连续说话 11.5s 中间仅在 7.0s 处有一小段低能量谷底：应触发 10s 强制切句并切在谷底附近
  const unbroken = concat(noisy(7.0, 0.3), noisy(0.3, 0.03), noisy(4.2, 0.3));
  const forced = scanIncrementalClauses(unbroken, 0, RATE);
  assert.equal(forced.clauses.length, 1);
  assert.ok(
    forced.clauses[0].endCursor >= 6.8 * RATE && forced.clauses[0].endCursor <= 7.5 * RATE,
    `强制切点应落在 7s 低能量谷底，endCursor=${forced.clauses[0].endCursor / RATE}s`,
  );
});

test("trimSilence 与 splitSpeechClauses：裁掉首尾空白并按 >=0.8s 思考长停顿拆成干净短句", () => {
  const padded = speech([
    ["quiet", 1.5],
    ["talk", 1.2],
    ["quiet", 1.5],
  ]);
  const trimmed = trimSilence(padded, RATE);
  assert.ok(trimmed.length < 1.6 * RATE && trimmed.length >= 1.2 * RATE);

  const multi = speech([
    ["quiet", 1.0],
    ["talk", 1.5],
    ["quiet", 1.0],
    ["talk", 1.5],
    ["quiet", 1.0],
  ]);
  const slices = splitSpeechClauses(multi, RATE);
  assert.equal(slices.length, 2);
});
