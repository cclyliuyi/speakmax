import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createTranslator } from "../../../src/i18n/index.mjs";
import { ModelError } from "../../../src/server/providers/errors.mjs";
import { createLocalRefiner } from "../../../src/server/refine/local.mjs";
import { findTask } from "../../../src/server/tasks/index.mjs";

/** 流水线不认任务的名字，测的时候拿语音输入这件事跑 */
const DICTATION = findTask("dictate").bind({});

const zh = createTranslator("zh-CN");

function recordingLog() {
  const events = [];
  const record = (level) => (event, fields) => events.push({ level, event, ...fields });
  return { events, info: record("info"), warn: record("warn"), error: record("error") };
}

const SAMPLES = new Float32Array(32_000);

/** 三样都是假的：解码回固定的 2 秒样本，转写回固定的原文，润色把原文加上前缀 */
function parts({ transcript = "原文", transcribeError = null, polishError = null } = {}) {
  const seen = { decoded: [], transcribed: [], polished: [] };
  return {
    seen,
    decode: async (audio, mimeType) => {
      seen.decoded.push({ audio, mimeType });
      return SAMPLES;
    },
    transcriber: {
      async transcribe(samples, options) {
        seen.transcribed.push(samples);
        seen.transcribeOptions = options;
        if (transcribeError) throw transcribeError;
        return { text: transcript };
      },
    },
    polisher: {
      warmUps: 0,
      async warmUp() {
        this.warmUps++;
      },
      async polish(text, options) {
        seen.polished.push({ text, options });
        if (polishError) throw polishError;
        return { text: `成品：${text}`, source: null };
      },
    },
  };
}

test("录音 → 统一格式 → 本地转写 → 润色；和原生链路一样的接口", async () => {
  const log = recordingLog();
  const { seen, decode, transcriber, polisher } = parts();
  const refiner = createLocalRefiner({ transcriber, polisher, log, decode });
  const audio = Buffer.from("webm");
  const signal = new AbortController().signal;
  assert.equal(
    (await refiner.refine(audio, { task: DICTATION, mimeType: "audio/webm", signal, audioId: "a1" })).text,
    "成品：原文",
  );
  assert.deepEqual(seen.decoded, [{ audio, mimeType: "audio/webm" }]);
  assert.equal(seen.transcribed[0], SAMPLES);
  assert.deepEqual(seen.polished, [
    { text: "原文", options: { task: DICTATION, signal, audioId: "a1", vocabulary: [] } },
  ]);
  await refiner.prepare({ task: DICTATION });
  await refiner.warmUp();
  assert.equal(polisher.warmUps, 1);
});

test("用户词典：转写和润色两跳都拿到同一份，各按各的收法用", async () => {
  const { seen, decode, transcriber, polisher } = parts();
  const refiner = createLocalRefiner({ transcriber, polisher, log: recordingLog(), decode });
  const vocabulary = ["Runzo", "埋点"];
  await refiner.refine(Buffer.from("x"), { task: DICTATION, mimeType: "audio/webm", audioId: "a9", vocabulary });
  assert.deepEqual(seen.transcribeOptions.vocabulary, vocabulary);
  assert.deepEqual(seen.polished[0].options.vocabulary, vocabulary);
});

test("用户词典：数据隐私模式不润色，词典只交给转写这一跳", async () => {
  const { seen, decode, transcriber } = parts();
  const refiner = createLocalRefiner({ transcriber, polisher: null, log: recordingLog(), decode });
  await refiner.refine(Buffer.from("x"), { task: DICTATION, mimeType: "audio/webm", vocabulary: ["Runzo"] });
  assert.deepEqual(seen.transcribeOptions.vocabulary, ["Runzo"]);
});

test("每次记一条日志：两跳各花了多久、原文多长，不记原文和成品", async () => {
  const log = recordingLog();
  const { decode, transcriber, polisher } = parts({ transcript: "一二三" });
  await createLocalRefiner({ transcriber, polisher, log, decode }).refine(Buffer.from("x"), {
    task: DICTATION,
    mimeType: "audio/webm",
    audioId: "a2",
  });
  const entry = log.events.find((e) => e.event === "local_refined");
  assert.equal(entry.audio_id, "a2");
  assert.equal(entry.seconds, 2);
  assert.equal(entry.transcript_length, 3);
  for (const field of ["decode_ms", "transcribe_ms", "polish_ms"]) assert.ok(Number.isInteger(entry[field]), field);
  assert.ok(!JSON.stringify(log.events).includes("一二三"));
});

test("本地转写出错：报分好类的 ModelError，说是本地转写的事，原话进 detail", async () => {
  const { decode, transcriber, polisher } = parts({ transcribeError: new Error("转写进程退出了（code 3）") });
  const refiner = createLocalRefiner({ transcriber, polisher, log: recordingLog(), decode });
  const error = await refiner.refine(Buffer.from("x"), { task: DICTATION, mimeType: "audio/webm" }).catch((e) => e);
  assert.ok(error instanceof ModelError);
  assert.equal(error.kind, "other");
  assert.match(zh.text(error.problem), /本机转文字失败/);
  assert.match(error.detail, /code 3/);
});

test("润色出的错原样往上报（已经是分好类的）", async () => {
  const failure = new ModelError({ kind: "key", problem: { key: "model.keyInvalid" }, detail: "401" });
  const { decode, transcriber, polisher } = parts({ polishError: failure });
  const refiner = createLocalRefiner({ transcriber, polisher, log: recordingLog(), decode });
  assert.equal(
    await refiner.refine(Buffer.from("x"), { task: DICTATION, mimeType: "audio/webm" }).catch((e) => e),
    failure,
  );
});

test("实时听写遇到润色失败仍返回本地原稿，翻译仍报告失败", async () => {
  const failure = new ModelError({ kind: "unavailable", problem: { key: "model.timeout" }, detail: "503" });
  const { decode, transcriber, polisher } = parts({ transcript: " DeepSeek这次正常。 ", polishError: failure });
  const log = recordingLog();
  const refiner = createLocalRefiner({ transcriber, polisher, log, decode });
  const options = { task: DICTATION, interactive: true, audioId: "a-fallback" };
  const result = await refiner.refine(Buffer.from("x"), options);
  assert.deepEqual(result, { text: "DeepSeek这次正常", source: null, fallback: true });
  assert.ok(log.events.some((entry) => entry.event === "local_polish_fallback" && entry.audio_id === "a-fallback"));
  const translation = findTask("translate").bind({ output_language: "en" });
  await assert.rejects(
    refiner.refine(Buffer.from("x"), { ...options, task: translation }),
    (error) => error === failure,
  );
});

test("听写取消后，晚到的润色错误也不能触发原稿回退", async () => {
  const abort = new AbortController();
  const base = parts();
  base.polisher.polish = async () => {
    abort.abort(new Error("用户已取消"));
    throw new Error("润色失败");
  };
  const refiner = createLocalRefiner({ ...base, log: recordingLog() });
  await assert.rejects(
    refiner.refine(Buffer.from("x"), { task: DICTATION, signal: abort.signal, interactive: true }),
    /用户已取消/,
  );
});

test("实时听写的二跳到预算后取消请求并交付原稿", async () => {
  const base = parts();
  base.polisher.polish = async (_text, { signal }) => {
    await delay(500, null, { signal });
    return { text: "迟到的润色", source: null };
  };
  const refiner = createLocalRefiner({ ...base, log: recordingLog(), polishBudgetFor: () => 10 });
  const result = await refiner.refine(Buffer.from("x"), { task: DICTATION, interactive: true });
  assert.deepEqual(result, { text: "原文", source: null, fallback: true });
});

test("润色改动明确的版本号或时间时保留原稿，明确改口允许删除旧值", async () => {
  const base = parts({ transcript: "v1.2.3 在 18:30 发布" });
  base.polisher.polish = async () => ({ text: "v1.2.4 在 18:30 发布", source: null });
  const refiner = createLocalRefiner({ ...base, log: recordingLog() });
  assert.deepEqual(await refiner.refine(Buffer.from("x"), { task: DICTATION, interactive: true }), {
    text: "v1.2.3 在 18:30 发布",
    source: null,
    fallback: true,
  });
  const corrected = parts({ transcript: "18:30 发布，不对，改成 19:30" });
  corrected.polisher.polish = async () => ({ text: "19:30 发布", source: null });
  const result = await createLocalRefiner({ ...corrected, log: recordingLog() }).refine(Buffer.from("x"), {
    task: DICTATION,
    interactive: true,
  });
  assert.deepEqual(result, { text: "19:30 发布", source: null });
});

test("二跳判空时保住有实质内容的 ASR，语气词允许不输出", async () => {
  for (const [transcript, fallback] of [
    ["请检查一下明天的计划", true],
    ["嗯，啊。", false],
  ]) {
    const base = parts({ transcript });
    base.polisher.polish = async () => ({ text: "", source: null });
    const result = await createLocalRefiner({ ...base, log: recordingLog() }).refine(Buffer.from("x"), {
      task: DICTATION,
      interactive: true,
    });
    assert.equal(result.text, fallback ? transcript : "");
    assert.equal(result.fallback === true, fallback);
  }
});

test("录音解不开：报 ModelError，不让解码的原始错误直接冒出去", async () => {
  const { transcriber, polisher } = parts();
  const decode = async () => {
    throw new Error("bad webm");
  };
  const refiner = createLocalRefiner({ transcriber, polisher, log: recordingLog(), decode });
  const error = await refiner.refine(Buffer.from("x"), { task: DICTATION, mimeType: "audio/webm" }).catch((e) => e);
  assert.ok(error instanceof ModelError);
  assert.match(error.detail, /bad webm/);
});

test("转写完时客户端已经断开：不再花润色的钱", async () => {
  const { seen, decode, transcriber, polisher } = parts();
  const abort = new AbortController();
  transcriber.transcribe = async () => {
    abort.abort();
    return { text: "原文" };
  };
  const refiner = createLocalRefiner({ transcriber, polisher, log: recordingLog(), decode });
  await assert.rejects(
    refiner.refine(Buffer.from("x"), { task: DICTATION, mimeType: "audio/webm", signal: abort.signal }),
  );
  assert.equal(seen.polished.length, 0);
});

test("本机转写那一跳也记一笔账：是哪个模型、转了多久，不花钱；记不上不耽误这次听写", async () => {
  const { decode, transcriber, polisher } = parts();
  const calls = [];
  const refiner = createLocalRefiner({
    transcriber,
    polisher,
    log: recordingLog(),
    decode,
    model: "qwen3-asr-0.6b-q8",
    onCall: (call) => calls.push(call),
  });
  await refiner.refine(Buffer.from("webm"), { task: DICTATION, mimeType: "audio/webm", audioId: "a1" });
  assert.equal(calls.length, 1);
  const { latencyMs, createdAt, ...rest } = calls[0];
  assert.deepEqual(rest, {
    purpose: "dictation",
    audioId: "a1",
    provider: "local",
    model: "qwen3-asr-0.6b-q8",
    inputTokens: 0,
    audioTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    costUsd: 0,
  });
  assert.equal(typeof latencyMs, "number");
  assert.ok(Number.isFinite(Date.parse(createdAt)));

  const log = recordingLog();
  const broken = createLocalRefiner({
    transcriber,
    polisher,
    log,
    decode,
    model: "qwen3-asr-0.6b-q8",
    onCall: () => {
      throw new Error("库锁住了");
    },
  });
  assert.equal(
    (await broken.refine(Buffer.from("webm"), { task: DICTATION, mimeType: "audio/webm", audioId: "a2" })).text,
    "成品：原文",
  );
  assert.ok(log.events.some(({ event }) => event === "model_call_not_recorded"));
});

test("预览：只解录音、跑转写，不润色、不记账；整段取代，词典照样带上", async () => {
  const log = recordingLog();
  const { seen, decode, transcriber, polisher } = parts({ transcript: "听到这里" });
  const refiner = createLocalRefiner({ transcriber, polisher, log, decode });
  const vocabulary = ["Runzo"];
  const result = await refiner.preview(Buffer.from("webm"), { mimeType: "audio/webm", vocabulary });
  assert.deepEqual(result, { text: "听到这里" });
  assert.deepEqual(seen.decoded, [{ audio: Buffer.from("webm"), mimeType: "audio/webm" }]);
  assert.equal(seen.transcribed[0], SAMPLES);
  assert.deepEqual(seen.transcribeOptions.vocabulary, vocabulary);
  // 预览不是成品：不走润色，也不记一笔
  assert.deepEqual(seen.polished, []);
  assert.deepEqual(log.events, []);
});

test("松键与流式解码同时发生时，正式转写复用当前解码器并读完结尾", async () => {
  const log = recordingLog();
  const audio = await readFile(new URL("../../fixtures/audio/tone-1s.webm", import.meta.url));
  const refiner = createLocalRefiner({
    log,
    transcriber: {
      async transcribe() {
        return { text: "收尾完整" };
      },
    },
  });
  const preview = new AbortController();
  const options = { audioId: "stream-while-stopping", mimeType: "audio/webm", task: DICTATION };
  const partial = assert.rejects(refiner.ingest(audio.subarray(0, 1000), { ...options, signal: preview.signal }));
  preview.abort();
  const result = await refiner.refine(audio, options);
  await partial;
  assert.equal(result.text, "收尾完整");
  const metrics = log.events.find((entry) => entry.event === "local_transcribed");
  assert.equal(metrics.streamed_audio_bytes, audio.length);
  assert.equal(metrics.seconds, 1);
});

test("预览只转写最近 8 秒：说得再久每次的开销也不涨，条上放得下的也就是最近这几句；前面截掉了就在开头加省略号", async () => {
  const { seen, transcriber, polisher } = parts({ transcript: "最近这几句" });
  const long = Float32Array.from({ length: 20 * 16_000 }, (_, i) => i);
  const refiner = createLocalRefiner({ transcriber, polisher, log: recordingLog(), decode: async () => long });
  assert.deepEqual(await refiner.preview(Buffer.from("webm"), { mimeType: "audio/webm" }), { text: "…最近这几句" });
  assert.equal(seen.transcribed[0].length, 8 * 16_000);
  assert.equal(seen.transcribed[0][0], 12 * 16_000);
});

test("预览出错照实抛出来（上层丢掉这一次，只记一条警告）；转写照样能继续", async () => {
  const { decode, transcriber } = parts({ transcribeError: new ModelError({ kind: "asr", detail: "坏了" }) });
  const refiner = createLocalRefiner({ transcriber, polisher: parts().polisher, log: recordingLog(), decode });
  await assert.rejects(() => refiner.preview(Buffer.from("webm"), { mimeType: "audio/webm" }), ModelError);
});

test("预览也按这一次的字形收尾：要繁体时条上不会先出现简体", async () => {
  const { decode, transcriber } = parts({ transcript: "设置" });
  const refiner = createLocalRefiner({ transcriber, polisher: parts().polisher, log: recordingLog(), decode });
  const hk = findTask("dictate").bind({ output_script: "traditional-hk" });
  assert.deepEqual(await refiner.preview(Buffer.from("webm"), { mimeType: "audio/webm", task: hk }), {
    text: "設置",
  });
  // 没给任务（或者要的是简体）就照转写原样交出
  assert.deepEqual(await refiner.preview(Buffer.from("webm"), { mimeType: "audio/webm" }), { text: "设置" });
});

test("两跳路由：仅第一跳按上下文和纠错目标词动态排序热词，第二跳保持原词典顺序与纠错映射以保缓存", async () => {
  const { seen, decode, transcriber, polisher } = parts({ transcript: "K metal 跟章伟确认" });
  const refiner = createLocalRefiner({ transcriber, polisher, log: recordingLog(), decode });
  const pinned = Array.from({ length: 20 }, (_, i) => `Pinned${i}`);
  const padding = Array.from({ length: 120 }, (_, i) => `x${String(i).padStart(3, "0")}`);
  const vocabulary = [...pinned, ...padding, "Anthropic", "Kymeta", "张伟"];
  const corrections = [
    { from: "K metal", to: "Kymeta" },
    { from: "章伟", to: "张伟" },
  ];

  await refiner.refine(Buffer.from("x"), {
    task: DICTATION,
    mimeType: "audio/webm",
    audioId: "a-route",
    vocabulary,
    context: { app: "Code.exe", title: "Anthropic 评测" },
    corrections,
  });

  // 第一跳把命中的上下文词和纠错目标词提至 pinned 之后、padding 之前
  const firstHopTop = seen.transcribeOptions.vocabulary.slice(0, 26);
  assert.deepEqual(firstHopTop.slice(0, 20), pinned);
  assert.ok(firstHopTop.includes("Anthropic"));
  assert.ok(firstHopTop.includes("Kymeta"));
  assert.ok(firstHopTop.includes("张伟"));

  // 第二跳必须保留原始 vocabulary 顺序，避免打碎大模型 system prompt cache，同时传入 corrections
  assert.deepEqual(seen.polished[0].options.vocabulary, vocabulary);
  assert.deepEqual(seen.polished[0].options.corrections, corrections);
});

test("两跳路由支持分离的 stableVocabulary 与 affinity：一跳按活跃词典+领域亲和重排，二跳严格走只追加 stableVocabulary", async () => {
  const { seen, decode, transcriber, polisher } = parts({ transcript: "患者窦性心律" });
  const refiner = createLocalRefiner({ transcriber, polisher, log: recordingLog(), decode });
  const activeVocabulary = ["刚提权的热词", "旧词A", "窦性心律"];
  const stableVocabulary = ["旧词A", "窦性心律", "刚提权的热词"];
  const affinity = { 窦性心律: { "app:hisclient": 3 } };

  await refiner.refine(Buffer.from("x"), {
    task: DICTATION,
    mimeType: "audio/webm",
    audioId: "a-stable",
    vocabulary: activeVocabulary,
    stableVocabulary,
    affinity,
    context: { app: "HISClient.exe", title: "门诊" },
  });

  assert.equal(seen.transcribeOptions.vocabulary[0], "刚提权的热词");
  assert.deepEqual(seen.polished[0].options.vocabulary, stableVocabulary);
});

test("切换本地模型后记账随 transcriber.model 动态更新；云端转写（model 为 null）不记 local", async () => {
  let activeModel = "qwen3-asr-0.6b-q8";
  const calls = [];
  const base = parts();
  const dynamicTranscriber = {
    get model() {
      return activeModel;
    },
    transcribe: base.transcriber.transcribe,
  };
  const local = createLocalRefiner({
    transcriber: dynamicTranscriber,
    polisher: base.polisher,
    log: recordingLog(),
    decode: base.decode,
    model: "qwen3-asr-0.6b-q8",
    onCall: (call) => calls.push(call),
  });
  activeModel = "qwen3-asr-1.7b-q8";
  await local.refine(Buffer.from("x"), { task: DICTATION, mimeType: "audio/webm", audioId: "sw-1" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].provider, "local");
  assert.equal(calls[0].model, "qwen3-asr-1.7b-q8");

  const cloudCalls = [];
  const cloud = createLocalRefiner({
    transcriber: dynamicTranscriber,
    polisher: base.polisher,
    log: recordingLog(),
    decode: base.decode,
    model: null,
    onCall: (call) => cloudCalls.push(call),
  });
  await cloud.refine(Buffer.from("x"), { task: DICTATION, mimeType: "audio/webm", audioId: "sw-2" });
  assert.equal(cloudCalls.length, 0);
});

test("开口预热与短句免二跳快贴：prepare 触发二跳连接预热；零口头禅零歧义短句直贴，含口头禅/数字/同音风险则仍走二跳", async () => {
  let prewarmed = 0;
  const base = parts({ transcript: "好的，收到。" });
  base.polisher.prepare = async () => {
    prewarmed += 1;
  };
  const refiner = createLocalRefiner({
    transcriber: base.transcriber,
    polisher: base.polisher,
    log: recordingLog(),
    decode: base.decode,
  });
  await refiner.prepare({ task: DICTATION });
  assert.equal(prewarmed, 1);

  // 高频纯净短句（<=3.5s, <=12字, 零口头禅, 零数字英文, 零同音风险）直接免二跳出成品并走标准去句末句号收尾
  const fastOut = await refiner.refine(Buffer.from("x"), {
    task: DICTATION,
    mimeType: "audio/webm",
    audioId: "fast-1",
    fastShortPaste: true,
    vocabulary: ["张伟"],
  });
  assert.equal(fastOut.text, "好的，收到");
  assert.equal(base.seen.polished.length, 0);

  // 含同音专有词风险（原文“找一下章伟”，词典有“张伟”）严禁跳过二跳
  const homo = parts({ transcript: "找一下章伟" });
  const homoRefiner = createLocalRefiner({
    transcriber: homo.transcriber,
    polisher: homo.polisher,
    log: recordingLog(),
    decode: homo.decode,
  });
  await homoRefiner.refine(Buffer.from("x"), {
    task: DICTATION,
    mimeType: "audio/webm",
    fastShortPaste: true,
    vocabulary: ["张伟"],
  });
  assert.equal(homo.seen.polished.length, 1);

  // 含口头禅或数字也严禁跳过二跳
  for (const risky of ["嗯好的收到", "下午三点见", "看一下 React", "我们去不去", "你先检查完"]) {
    const p = parts({ transcript: risky });
    const r = createLocalRefiner({
      transcriber: p.transcriber,
      polisher: p.polisher,
      log: recordingLog(),
      decode: p.decode,
    });
    await r.refine(Buffer.from("x"), { task: DICTATION, mimeType: "audio/webm", fastShortPaste: true });
    assert.equal(p.seen.polished.length, 1, `expected Hop 2 polish for: ${risky}`);
  }
});

test("说话期 VAD 增量切句定稿（合一预览）：边说边定稿已完成分句，松开热键后仅转写最后尾句且零重复重算", async () => {
  const RATE = 16_000;
  const makeTone = (sec, amp = 0.25) =>
    Float32Array.from({ length: Math.round(sec * RATE) }, (_, i) =>
      amp === 0 ? 0 : amp * Math.sin((2 * Math.PI * 440 * i) / RATE),
    );
  const concatF32 = (...arrays) => {
    const out = new Float32Array(arrays.reduce((s, a) => s + a.length, 0));
    let off = 0;
    for (const a of arrays) {
      out.set(a, off);
      off += a.length;
    }
    return out;
  };

  // 三段式长句口述（每句 >= 3s 且句间停顿 >= 900ms 才触发增量定稿）：
  // 阶段 1 (5.3s): 3.4s 人声 + 1.1s 停顿 + 0.8s 下一句开头
  // 阶段 2 (10.3s): + 3.0s 人声 + 1.1s 停顿 + 0.9s 第三句开头
  // 阶段 3 停口 (11.5s): + 1.2s 第三句收尾
  const s1 = concatF32(makeTone(3.4), makeTone(1.1, 0), makeTone(0.8));
  const s2 = concatF32(s1, makeTone(3.0), makeTone(1.1, 0), makeTone(0.9));
  const s3 = concatF32(s2, makeTone(1.2));

  const buffers = new Map([
    ["chunk1", s1],
    ["chunk2", s2],
    ["final", s3],
  ]);

  const transcribeCalls = [];
  const polishedInputs = [];
  const refiner = createLocalRefiner({
    decode: async (buf) => buffers.get(buf.toString("utf8")),
    transcriber: {
      async transcribe(samples) {
        const sec = Math.round((samples.length / RATE) * 100) / 100;
        transcribeCalls.push(sec);
        if (sec >= 3.2 && sec <= 3.7) return { text: "第一点性能要稳，" };
        if (sec >= 3.7 && sec <= 4.6) return { text: "第二点回滚要快，" };
        if (sec < 1.5) return { text: "暂定半句" };
        return { text: "明天上线。" };
      },
    },
    polisher: {
      async warmUp() {},
      async polish(text, options) {
        polishedInputs.push({ text, segments: options.segments });
        return { text: `润色后：${text}`, source: null };
      },
    },
    log: recordingLog(),
  });

  // 区分第 1 句（~3.5s）和第 2 句（~4.0s）：让假转写器按时长分辨
  const p1 = await refiner.preview(Buffer.from("chunk1"), {
    mimeType: "audio/webm",
    audioId: "vad-session-1",
    task: DICTATION,
  });
  assert.match(p1.text, /第一点性能要稳/);

  const p2 = await refiner.preview(Buffer.from("chunk2"), {
    mimeType: "audio/webm",
    audioId: "vad-session-1",
    task: DICTATION,
  });
  assert.match(p2.text, /第一点性能要稳/);

  const callsBeforeStop = transcribeCalls.length;
  const finalOut = await refiner.refine(Buffer.from("final"), {
    task: DICTATION,
    mimeType: "audio/webm",
    audioId: "vad-session-1",
  });

  // 松开热键后只跑了最后 1 次尾句转写（约 2.1s），绝不重新转写整段 11.5s 音频！
  assert.equal(transcribeCalls.length - callsBeforeStop, 1);
  const tailSec = transcribeCalls.at(-1);
  assert.ok(tailSec < 3.0, `expected post-stop ASR only on short tail (<3.0s), got ${tailSec}s`);
  assert.match(polishedInputs[0].text, /^第一点性能要稳，.*明天上线。$/);
  // 不再把机械切句的 segments 传给润色器换行拼接，避免小模型只输出第一行导致截断
  assert.equal(polishedInputs[0].segments, undefined);
  assert.match(finalOut.text, /^润色后：第一点性能要稳，/);
});

test("实时听写遇到二跳大幅截断时自动回退完整原稿并记日志", async () => {
  const log = recordingLog();
  const refiner = createLocalRefiner({
    decode: async () => new Float32Array(16_000),
    transcriber: {
      async transcribe() {
        return { text: "将这篇文章给我。发表在小程序上，就用那个洞见工作流。" };
      },
    },
    polisher: {
      async warmUp() {},
      async polish() {
        return { text: "将这篇文章给我", source: null };
      },
    },
    log,
  });
  const result = await refiner.refine(Buffer.from("a"), {
    task: DICTATION,
    mimeType: "audio/webm",
    audioId: "trunc-1",
    interactive: true,
  });
  assert.equal(result.fallback, true);
  assert.equal(result.text, "将这篇文章给我。发表在小程序上，就用那个洞见工作流");
  assert.ok(log.events.some((entry) => entry.event === "local_polish_fallback" && entry.reason === "truncated_output"));
});

test("笔记实体事中注入在 local 层同样受 15ms 硬超时熔断保护，慢回调绝不拖慢二跳请求", async () => {
  const { seen, decode, transcriber, polisher } = parts({ transcript: "测试一下笔记实体超时熔断" });
  const refiner = createLocalRefiner({ transcriber, polisher, log: recordingLog(), decode });
  const t0 = performance.now();
  await refiner.refine(Buffer.from("x"), {
    task: DICTATION,
    mimeType: "audio/webm",
    recallNoteEntities: () => new Promise((resolve) => setTimeout(() => resolve(["慢实体"]), 300)),
  });
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 120, `expected 15ms circuit breaker to fire quickly, took ${elapsed}ms`);
  assert.equal(seen.polished[0].options.context, undefined);
});

test("后台静默增量定稿（ingest）、前序分句热词反馈、abandon 回收与预转写耗时日志", async () => {
  const RATE = 16_000;
  const tone = (sec, amp = 0.25) =>
    Float32Array.from({ length: Math.round(sec * RATE) }, (_, i) =>
      amp === 0 ? 0 : amp * Math.sin((2 * Math.PI * 440 * i) / RATE),
    );
  const concatF32 = (...arrays) => {
    const out = new Float32Array(arrays.reduce((s, a) => s + a.length, 0));
    let off = 0;
    for (const a of arrays) {
      out.set(a, off);
      off += a.length;
    }
    return out;
  };

  // 3.4s 说话 + 1.1s 停顿 + 1.2s 第二句
  const full = concatF32(tone(3.4), tone(1.1, 0), tone(1.2));
  const seenVocabs = [];
  const log = recordingLog();
  let callIndex = 0;
  const refiner = createLocalRefiner({
    decode: async () => full,
    transcriber: {
      async transcribe(_samples, { vocabulary }) {
        seenVocabs.push(vocabulary);
        callIndex += 1;
        return { text: callIndex === 1 ? "关于 Kymeta 的架构" : "明天发版" };
      },
    },
    polisher: {
      async warmUp() {},
      async polish(text) {
        return { text: `成品：${text}`, source: null };
      },
    },
    log,
  });

  const vocab = [
    ...Array.from({ length: 20 }, (_, i) => `Pin${i}`),
    ...Array.from({ length: 40 }, (_, i) => `W${i}`),
    "Kymeta",
  ];
  // 1. 先通过 ingest 静默定稿第一句
  await refiner.ingest(Buffer.from("snap-1"), {
    mimeType: "audio/webm",
    audioId: "ing-1",
    vocabulary: vocab,
  });
  assert.equal(callIndex, 1);

  // 2. 相同音频快照直接进 refine：不重复解码，只转写尾句，且前序已定稿文本中的 "Kymeta" 进入第二句热词排前
  const out = await refiner.refine(Buffer.from("snap-1"), {
    task: DICTATION,
    mimeType: "audio/webm",
    audioId: "ing-1",
    vocabulary: vocab,
  });
  assert.equal(callIndex, 2);
  assert.equal(out.text, "成品：关于 Kymeta 的架构明天发版");
  assert.ok(seenVocabs[1].slice(0, 25).includes("Kymeta"), "前序分句提到的热词应动态排到后续分句热词前列");

  // 3. abandon 回收后，同 audioId 不会残留旧分句
  await refiner.ingest(Buffer.from("snap-2"), { mimeType: "audio/webm", audioId: "ab-1", vocabulary: vocab });
  refiner.abandon("ab-1");
  const afterAbandon = await refiner.refine(Buffer.from("snap-2"), {
    task: DICTATION,
    mimeType: "audio/webm",
    audioId: "ab-1",
    vocabulary: vocab,
  });
  assert.equal(afterAbandon.text, "成品：明天发版");
});

test("停录时接管已在途的增量定稿推理（零重复计算），对明显有声但返回空串的分句在收尾时合并重试一次", async () => {
  const RATE = 16_000;
  const pcm = new Float32Array(Math.round(RATE * 4.5)).fill(0.1, 0, Math.round(RATE * 3.4));
  const { spawnTranscriber } = await import("../../../src/server/asr/host.mjs");
  const { EventEmitter } = await import("node:events");

  async function runCase(condition) {
    const sent = Promise.withResolvers();
    const sizes = [];
    function start() {
      const child = new EventEmitter();
      child.connected = true;
      child.send = (msg) => {
        if (msg.type === "load") child.emit("message", { type: "loaded", backend: "mock" });
        if (msg.type !== "transcribe") return;
        sizes.push(msg.samples.length);
        sent.resolve();
        const text = condition === "empty" && sizes.length === 1 ? "" : "第一句";
        setTimeout(() => child.emit("message", { type: "result", id: msg.id, text }), 40);
      };
      child.kill = () => {
        child.connected = false;
      };
      return child;
    }
    const transcriber = await spawnTranscriber({ model: { id: "mock" }, dir: ".", start, log: recordingLog() });
    try {
      const ref = createLocalRefiner({ transcriber, polisher: null, log: recordingLog(), decode: async (x) => x });
      const abort = new AbortController();
      const ingest = ref.ingest(pcm, { audioId: `case-${condition}`, signal: abort.signal }).catch((e) => {
        if (e.name !== "AbortError") throw e;
      });
      if (condition === "inflight") await sent.promise;
      else await ingest;
      abort.abort();
      const result = await ref.refine(pcm, { audioId: `case-${condition}`, task: DICTATION });
      await ingest;
      return { sizes, text: result.text };
    } finally {
      transcriber.dispose();
    }
  }

  // 在途定稿被停录接管：只推理 1 次，不重复送入同一段音频
  const inflight = await runCase("inflight");
  assert.equal(inflight.sizes.length, 1);
  assert.equal(inflight.text, "第一句");

  // 明显有声但增量返回空串：收尾合并重试一次并恢复出“第一句”
  const empty = await runCase("empty");
  assert.equal(empty.sizes.length, 2);
  assert.equal(empty.text, "第一句");
});
