import { LocalizedError, msg, problemOf } from "../../i18n/index.mjs";
import { findModel } from "../../models/catalog.mjs";
import { matchCorrectionsForTranscript } from "../../storage/corrections.mjs";
import { findPhoneticVocabularyHints } from "../../vocabulary/phonetics.mjs";
import { orderTermsForPrompt, rankVocabularyForContext } from "../../vocabulary/rank.mjs";
import { isSilent, joinTexts, scanIncrementalClauses, splitSpeechClauses, trimSilence } from "../asr/segment.mjs";
import { SPEECH_SAMPLE_RATE } from "../audio/pcm.mjs";
import { createSpeechStream, toSpeech } from "../audio/transcode.mjs";
import { ModelError } from "../providers/errors.mjs";

// 混合和离线：录音 → 统一成 16 kHz 单声道 → 转文字（第一步，本机模型或云端模型）→ 纯文字模型整理（第二步）→ 成品。
// 离线没有第二步：转出来的文字交给任务的 transcribe 那一副收尾。
// 和直出（refiner.mjs）平级，对外的接口一样（warmUp、prepare、refine），服务端不用知道走的是哪一条。
// 两步各是一个策略：转文字用哪个模型由模型清单和转写进程管（asr/），整理交给哪一家由整理器管（polisher.mjs），
// 让模型做什么由每次交进来的任务定（../tasks），这里只管把它们按顺序接起来。
// 记账两跳各记一笔：润色那一笔由润色器记（花钱、有 token），本机转写这一笔在这里记（provider 是 local，不花钱），
// 这样用量里能看出每次听写的时间花在哪一跳、钱花在谁身上。

/**
 * @param {object} options
 * @param {{ transcribe(samples: Float32Array, o: { signal?: AbortSignal, audioId?: string, vocabulary?: readonly string[] }): Promise<{ text: string }> }} options.transcriber
 *   第一跳：本机模型（asr/host.mjs）或云端模型（asr/cloud/transcriber.mjs）。用户词典两跳都交，各按自己的收法用
 *   （收不收、收多少写在模型清单里，见 vocabulary/support.mjs）
 * @param {{ warmUp(): Promise<void>, polish(text: string, o: object): Promise<{ text: string, source: string | null }> } | null} options.polisher
 *   第二步（polisher.mjs）。离线方式不接（null）：原文交给任务的 transcribe 那一副收尾，什么都不往外发
 * @param {{ info: Function, error: Function }} options.log
 * @param {string | null} [options.model] 第一跳是哪个本机模型（models/catalog.mjs 的 id），记账用。
 *   第一跳是云端模型时不写：它自己记账（花钱、按时长或 token 算）
 * @param {(record: object) => void} [options.onCall] 记账，样子同 meter.mjs 的 onCall
 * @param {typeof toSpeech} [options.decode] 测试时换成假的
 */
/**
 * 录音时的预览只转写最近这么多秒。每次都从头转的话越说越慢（Mac 上只用 CPU，136 秒的话一次要近 10 秒，
 * 停口时还得等它跑完），悬浮条上也只放得下最近两行
 */
const PREVIEW_SECONDS = 8;
/** 悬浮条最多展示最近多少字（两行容量），超出在开头加省略号 */
const PREVIEW_DISPLAY_MAX_CHARS = 90;
const MAX_CLAUSE_SESSIONS = 8;
/** 算力充裕的独显（实时倍数 >= 14x）才对尚未停顿的尾句做额外预览；核显/CPU 只跑 100% 可复用的定稿分句 */
const FAST_TAIL_REALTIME = 14;
/** 高速独显尾句探针预览下限与上限（秒）：至少 2s 才探针，避免 0.5s 半截残片诱发外语乱码 */
const FAST_TAIL_MIN_SECONDS = 2.0;
const INITIAL_PROBE_MAX_SECONDS = 6.0;
/** 未经增量定稿的录音不超过此秒数时整段一次识别，保留完整上下文 */
const WHOLE_CLIP_MAX_SECONDS = 15;
const NOTE_ENTITY_TIMEOUT_MS = 25;
const FAST_SHORT_MAX_SECONDS = 3.5;
const FAST_SHORT_REPLY = /^(?:好的(?:[，,、 ]?收到)?|收到|明白了?|知道了|没问题|可以|谢谢|辛苦了)[。！!]?$/;

/** 判断一个切片是否明显包含有效人声（非纯静音/底噪），用于决定增量返回空串时是否保留一次收尾合并重试机会 */
function hasClearSpeech(samples, sampleRate) {
  if (!samples || samples.length < Math.round(sampleRate * 0.4) || isSilent(samples)) return false;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) sumSq += samples[i] * samples[i];
  const rms = Math.sqrt(sumSq / samples.length);
  return rms >= 0.008;
}

/** 等待一个 Promise，但支持在 signal 中止时立即退出等待 */
function waitWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(promise).then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function withHardTimeout(promise, ms, fallback) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve(fallback);
    }, ms);
    timer.unref?.();
    Promise.resolve(promise).then(
      (val) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(val);
      },
      () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}
/**
 * 只给经过验证的固定回复免二跳。收到完整语义比限制字数更重要，短指令、问句照常润色。
 */
export function canFastPasteShortTranscript(
  transcript,
  { seconds = 0, task = null, vocabulary = [], corrections = [] } = {},
) {
  if (task?.id !== "dictate" || !task?.polish?.finish) return false;
  if (!(seconds > 0 && seconds <= FAST_SHORT_MAX_SECONDS)) return false;
  const trimmed = String(transcript ?? "").trim();
  if (!FAST_SHORT_REPLY.test(trimmed)) return false;

  if (corrections.length > 0 && matchCorrectionsForTranscript(trimmed, corrections, { limit: 1 }).length > 0) {
    return false;
  }
  if (vocabulary.length > 0 && findPhoneticVocabularyHints(trimmed, vocabulary, { limit: 1 }).length > 0) {
    return false;
  }
  return true;
}

export function createLocalRefiner({
  transcriber,
  polisher,
  log,
  model,
  onCall = () => {},
  decode = toSpeech,
  polishBudgetFor = (text) => Math.min(8_000, 2_000 + text.length * 12),
}) {
  /** 说话期 VAD 增量切句定稿状态表（audioId → 已定稿样本游标、分句文本与轻量音频指纹），与正式转写共享零重算 */
  const clauseSessions = new Map();
  /** 实测本机硬件转写实时倍数（音频时长 / 转写耗时），用于自适应决定是否对未停顿尾句做探针预览 */
  let measuredRealtime = null;

  function getOrCreateClauseSession(audioId) {
    let state = clauseSessions.get(audioId);
    if (!state) {
      if (clauseSessions.size >= MAX_CLAUSE_SESSIONS) {
        const oldestKey = clauseSessions.keys().next().value;
        releaseStream(clauseSessions.get(oldestKey));
        clauseSessions.delete(oldestKey);
      }
      state = {
        cursor: 0,
        scanCursor: 0,
        parts: [],
        preMs: 0,
        clauses: 0,
        lastBytes: -1,
        lastAudioHead: null,
        lastAudioTail: null,
        lastSamples: null,
        probeText: "",
        stream: null,
        streamBytes: 0,
        streamReleased: false,
        decodeDone: null,
        decodeMs: 0,
        commitAbort: new AbortController(),
        inFlightClause: null,
        deferredEmpty: null,
        emptyRetries: [],
      };
      clauseSessions.set(audioId, state);
    }
    return state;
  }

  function releaseStream(state) {
    if (!state) return;
    state.streamReleased = true;
    if (!state.decodeDone) {
      try {
        state.stream?.close();
      } catch {
        // WASM 解码器异常后释放失败不该向外炸穿 finally
      }
      state.stream = null;
    }
  }

  async function decodeSnapshot(state, audio, mimeType, signal, { final = false } = {}) {
    try {
      if (final && state?.decodeDone) await state.decodeDone;
      if (state && !state.streamReleased && decode === toSpeech && mimeType === "audio/webm") {
        signal?.throwIfAborted();
        const complete = Promise.withResolvers();
        state.decodeDone = complete.promise;
        try {
          state.stream ??= await createSpeechStream();
          signal?.throwIfAborted();
          if (state.streamBytes > audio.length) throw new Error("累计 WebM 录音变短了");
          const samples = await state.stream.append(audio.subarray(state.streamBytes), { final });
          if (final && samples.length === 0) throw new Error("流式解码未读到音频样本");
          state.streamBytes = audio.length;
          return samples;
        } catch (error) {
          // 只有在“尚未触碰解码器就被取消”时才保留流给正式整理复用；真正解码出错时必须先释放坏流
          const abortedBeforeFailure = Boolean(signal?.aborted && error === signal.reason);
          if (!abortedBeforeFailure) releaseStream(state);
          signal?.throwIfAborted();
          log.warn("local_audio_stream_fallback", { reason: error?.name ?? "unknown" });
        } finally {
          state.decodeDone = null;
          complete.resolve();
          if (state.streamReleased || final) releaseStream(state);
        }
      }
      if (!state?.streamBytes && sameAudioSnapshot(state, audio)) return state.lastSamples;
      return decode(audio, mimeType);
    } finally {
      // 无论正式整理在等待 decodeDone 还是进入前被取消，都确保释放流式 WASM 解码器，避免永久泄漏
      if (final) releaseStream(state);
    }
  }

  function sameAudioSnapshot(state, audio) {
    if (
      !state ||
      !Buffer.isBuffer(audio) ||
      state.lastBytes !== audio.length ||
      !state.lastSamples ||
      !state.lastAudioHead ||
      !state.lastAudioTail
    ) {
      return false;
    }
    const head = audio.subarray(0, Math.min(64, audio.length));
    const tail = audio.subarray(Math.max(0, audio.length - 64));
    return head.equals(state.lastAudioHead) && tail.equals(state.lastAudioTail);
  }

  function updateRealtime(sampleCount, elapsedMs) {
    if (elapsedMs <= 5 || sampleCount < SPEECH_SAMPLE_RATE * 0.4) return;
    const audioMs = (sampleCount / SPEECH_SAMPLE_RATE) * 1000;
    const rt = audioMs / elapsedMs;
    measuredRealtime = measuredRealtime === null ? rt : measuredRealtime * 0.6 + rt * 0.4;
  }

  function formatBarPreview(text, task, truncatedPrefix = false) {
    const shown = task?.transcribe ? task.transcribe.finish(text).text : text;
    if (!shown) return "";
    const chars = [...shown];
    if (chars.length > PREVIEW_DISPLAY_MAX_CHARS) {
      return `…${chars.slice(-PREVIEW_DISPLAY_MAX_CHARS).join("")}`;
    }
    return truncatedPrefix ? `…${shown}` : shown;
  }

  function rankForFirstHop(vocabulary, context, corrections, affinity, committedParts = []) {
    if (vocabulary.length === 0) return vocabulary;
    const priorText = committedParts.length > 0 ? joinTexts(committedParts) : "";
    const hasAffinity = Boolean(affinity && Object.keys(affinity).length > 0);
    if (context === null && corrections.length === 0 && !hasAffinity && !priorText) return vocabulary;
    const mergedContext = priorText
      ? { ...(context ?? {}), before: [context?.before, priorText].filter(Boolean).join("\n") }
      : context;
    const activeModelId = transcriber?.model ?? model;
    const modelMaxChars = activeModelId ? (findModel(activeModelId)?.vocabulary?.maxChars ?? null) : null;
    return rankVocabularyForContext(vocabulary, mergedContext, {
      budgetChars: Number.isFinite(modelMaxChars) ? modelMaxChars : null,
      correctionTargets: corrections.filter((pair) => pair.hop !== "polish").map((pair) => pair.to),
      affinity,
    });
  }

  /**
   * 增量扫描并转写已经出现自然停顿的分句，结果永久存入该次录音的会话缓存。
   */
  async function ingestSession(
    audio,
    { mimeType, signal, audioId, vocabulary = [], context = null, corrections = [], affinity = null },
  ) {
    signal?.throwIfAborted();
    const state = getOrCreateClauseSession(audioId);
    const decodeStarted = performance.now();
    const samples = await decodeSnapshot(state, audio, mimeType, signal);
    signal?.throwIfAborted();
    state.decodeMs += performance.now() - decodeStarted;
    if (Buffer.isBuffer(audio)) {
      state.lastBytes = audio.length;
      state.lastAudioHead = Buffer.from(audio.subarray(0, Math.min(64, audio.length)));
      state.lastAudioTail = Buffer.from(audio.subarray(Math.max(0, audio.length - 64)));
    }
    state.lastSamples = samples;

    // 若收到的录音比已定稿游标还短（异常重开同 id），重置定稿状态
    if (samples.length < Math.max(state.cursor, state.scanCursor)) {
      state.cursor = 0;
      state.scanCursor = 0;
      state.parts = [];
      state.preMs = 0;
      state.clauses = 0;
      state.probeText = "";
      state.deferredEmpty = null;
      state.emptyRetries = [];
    }

    const scanStart = Math.max(state.cursor, state.scanCursor);
    const { clauses, cursor } = scanIncrementalClauses(samples, scanStart, SPEECH_SAMPLE_RATE);
    if (cursor > scanStart) {
      state.scanCursor = cursor;
      if (!state.deferredEmpty) state.cursor = cursor;
    }

    for (const item of clauses) {
      signal?.throwIfAborted();
      if (state.commitAbort.signal.aborted) break;
      const rankedVocabulary = rankForFirstHop(vocabulary, context, corrections, affinity, state.parts);
      const t0 = performance.now();
      const clauseJob = (async () => {
        const { text } = await transcriber.transcribe(item.slice, {
          signal: state.commitAbort.signal,
          queueSignal: signal,
          audioId,
          vocabulary: rankedVocabulary,
        });
        if (state.commitAbort.signal.aborted) return;
        const elapsed = performance.now() - t0;
        updateRealtime(item.slice.length, elapsed);
        state.preMs += elapsed;
        state.clauses += 1;
        state.probeText = "";
        const cleaned = String(text ?? "").trim();
        if (cleaned) {
          if (state.deferredEmpty) {
            if (state.emptyRetries.length < 2) {
              state.emptyRetries.push({ index: state.parts.length, slice: state.deferredEmpty.slice });
            }
            state.deferredEmpty = null;
          }
          state.parts.push(cleaned);
          state.cursor = item.endCursor;
          state.scanCursor = Math.max(state.scanCursor, item.endCursor);
        } else if (hasClearSpeech(item.slice, SPEECH_SAMPLE_RATE)) {
          // 明显存在人声但增量识别返回空串：不推进定稿游标，留给停录收尾合并重试一次；推进 scanCursor 避免说话期死循环重扫
          state.scanCursor = Math.max(state.scanCursor, item.endCursor);
          state.deferredEmpty = { slice: item.slice, endCursor: item.endCursor };
        } else {
          state.cursor = item.endCursor;
          state.scanCursor = Math.max(state.scanCursor, item.endCursor);
        }
      })();
      const settled = clauseJob.catch(() => {});
      state.inFlightClause = settled;
      try {
        await clauseJob;
      } finally {
        if (state.inFlightClause === settled) state.inFlightClause = null;
      }
      signal?.throwIfAborted();
    }

    return { state, samples };
  }

  /** 两跳之外的失败（解不开录音、本地转写出错）也报成 ModelError，服务端按同一套规矩告诉用户 */
  const failed = (problem, error) =>
    new ModelError({ kind: "other", problem, detail: String(error?.message ?? error), origin: error?.stack });

  /** 本机转写这一跳记一笔：没有 token、不花钱，只有转了多久。账没记上只是少一笔统计，不耽误这次听写 */
  function record(audioId, latencyMs) {
    try {
      onCall({
        purpose: "dictation",
        audioId,
        provider: "local",
        model: transcriber?.model ?? model,
        inputTokens: 0,
        audioTokens: 0,
        cachedTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        costUsd: 0,
        latencyMs,
        createdAt: new Date().toISOString(),
      });
    } catch (error) {
      log.error("model_call_not_recorded", { audio_id: audioId, error: String(error?.stack ?? error) });
    }
  }

  return {
    /** 验证润色那一家的 key、地址和模型名，也让第一次润色不慢。转写器在装上的时候已经验过了；不润色时没什么要验的 */
    warmUp: async () => {
      await polisher?.warmUp();
    },

    /** 开口时提前预热二跳云端 TLS 连接（零 token）；按需装载的本机模型由 app/service.mjs 同步启动 */
    async prepare(options) {
      await polisher?.prepare?.(options);
    },

    /** 录音取消或断连时主动回收增量状态 */
    abandon(audioId) {
      if (audioId) {
        const state = clauseSessions.get(audioId);
        state?.commitAbort?.abort(new Error("abandoned"));
        releaseStream(state);
        clauseSessions.delete(audioId);
      }
    },

    /**
     * 后台静默增量定稿（用于语音翻译或关闭悬浮条文字预览时，同样在说话期提前完成已完成分句的本机转写）
     */
    async ingest(
      audio,
      { mimeType, signal, audioId, vocabulary = [], context = null, corrections = [], affinity = null } = {},
    ) {
      if (!audioId) return;
      await ingestSession(audio, { mimeType, signal, audioId, vocabulary, context, corrections, affinity });
    },

    /**
     * 录音时边说边听（合一预览 + 自适应 VAD 句间增量定稿）：
     * - 未提供 audioId 时保持无状态最近 8 秒预览；
     * - 提供 audioId 时，优先执行 VAD 句间增量定稿（100% 复用于最终成品），直接将已定稿文本喂给悬浮条；
     *   仅在高速独显（>= 14x 实时）上补充未停顿短尾探针预览，避免核显/CPU 因无效预览阻塞松键响应。
     */
    async preview(
      audio,
      {
        mimeType,
        signal,
        audioId = null,
        vocabulary = [],
        context = null,
        corrections = [],
        affinity = null,
        task = null,
      } = {},
    ) {
      if (!audioId) {
        const samples = await decode(audio, mimeType);
        const window = PREVIEW_SECONDS * SPEECH_SAMPLE_RATE;
        const recent = samples.length > window ? samples.slice(-window) : samples;
        const rankedVocabulary = rankForFirstHop(vocabulary, context, corrections, affinity);
        const { text } = await transcriber.transcribe(recent, { signal, vocabulary: rankedVocabulary });
        const shown = task?.transcribe ? task.transcribe.finish(text).text : text;
        return { text: recent !== samples && shown ? `…${shown}` : shown };
      }

      const { state, samples } = await ingestSession(audio, {
        mimeType,
        signal,
        audioId,
        vocabulary,
        context,
        corrections,
        affinity,
      });
      signal?.throwIfAborted();

      const tailRaw = samples.subarray(Math.min(state.cursor, samples.length));
      const tailTrimmed = trimSilence(tailRaw, SPEECH_SAMPLE_RATE);

      // 仅在算力充裕的独显（>= 14x 实时）且尾句已满 2s 时顺带预览；避免 0.5s 残片吐乱码
      const canFastTail =
        tailTrimmed.length >= SPEECH_SAMPLE_RATE * FAST_TAIL_MIN_SECONDS &&
        measuredRealtime !== null &&
        measuredRealtime >= FAST_TAIL_REALTIME;

      if (canFastTail) {
        const window = Math.round(INITIAL_PROBE_MAX_SECONDS * SPEECH_SAMPLE_RATE);
        const clip = tailTrimmed.length > window ? tailTrimmed.subarray(tailTrimmed.length - window) : tailTrimmed;
        const rankedVocabulary = rankForFirstHop(vocabulary, context, corrections, affinity, state.parts);
        const t0 = performance.now();
        const { text: tailText } = await transcriber.transcribe(clip, {
          signal,
          audioId,
          vocabulary: rankedVocabulary,
        });
        signal?.throwIfAborted();
        updateRealtime(clip.length, performance.now() - t0);
        state.probeText = tailText.trim();
      } else if (tailTrimmed.length === 0) {
        state.probeText = "";
      }

      const combined = joinTexts([...state.parts, state.probeText]);
      return { text: formatBarPreview(combined, task) };
    },

    /**
     * @param {{ task: object, mimeType: string, signal?: AbortSignal, audioId?: string, vocabulary?: readonly string[], context?: object | null }} options
     *   task：这一次的任务（../tasks 的 bind 回的）
     * @returns {Promise<{ text: string, source: string | null }>} 任务收好的成品
     */
    async refine(
      audio,
      {
        task,
        mimeType,
        signal,
        audioId = null,
        vocabulary = [],
        stableVocabulary = null,
        affinity = null,
        context = null,
        corrections = [],
        fastShortPaste = false,
        recallNoteEntities = null,
        interactive = false,
        checkPolicy = interactive ? "fallback" : "none",
        captureAsrText = false,
      },
    ) {
      const startedAt = performance.now();
      const cached = audioId ? clauseSessions.get(audioId) : null;
      if (audioId) clauseSessions.delete(audioId);

      let samples;
      try {
        samples = await decodeSnapshot(cached, audio, mimeType, signal, { final: true });
      } catch (error) {
        signal?.throwIfAborted();
        throw failed(error?.problem ?? msg("local.undecodable", { reason: problemOf(error) }), error);
      }
      const decodedAt = performance.now();
      // 若停录瞬间已有增量定稿分句正在子进程推理，接管等待其完成提交，避免丢弃算力并重复推理同一段音频
      if (cached?.inFlightClause) {
        await waitWithSignal(cached.inFlightClause, signal);
        signal?.throwIfAborted();
      }
      // 仅对第一跳（受限热词窗口）按光标上下文、前序已定稿文本、领域亲和画像及历史纠错目标词动态排序；
      // 第二跳整理大模型严格沿用只追加 stableVocabulary 顺序以保证提示词前缀稳定、命中 prompt cache。
      const parts = cached ? [...cached.parts] : [];
      const hasIncremental = Boolean(
        cached && (cached.cursor > 0 || cached.parts.length > 0) && cached.cursor <= samples.length,
      );
      let transcript;
      try {
        if (cached?.emptyRetries?.length > 0) {
          let inserted = 0;
          for (const retry of cached.emptyRetries) {
            signal?.throwIfAborted();
            const rankedVocabulary = rankForFirstHop(vocabulary, context, corrections, affinity, parts);
            const t0 = performance.now();
            const { text } = await transcriber.transcribe(retry.slice, {
              signal,
              audioId,
              vocabulary: rankedVocabulary,
            });
            updateRealtime(retry.slice.length, performance.now() - t0);
            if (text.trim()) {
              parts.splice(retry.index + inserted, 0, text.trim());
              inserted += 1;
            }
          }
        }
        if (hasIncremental) {
          const remaining = samples.subarray(Math.min(cached.cursor, samples.length));
          const tailSlices = splitSpeechClauses(remaining, SPEECH_SAMPLE_RATE);
          for (const slice of tailSlices) {
            signal?.throwIfAborted();
            const rankedVocabulary = rankForFirstHop(vocabulary, context, corrections, affinity, parts);
            const t0 = performance.now();
            const { text } = await transcriber.transcribe(slice, {
              signal,
              audioId,
              vocabulary: rankedVocabulary,
            });
            updateRealtime(slice.length, performance.now() - t0);
            if (text.trim()) parts.push(text.trim());
          }
          transcript = joinTexts(parts);
        } else if (
          !transcriber.handlesSegmentation &&
          samples.length > WHOLE_CLIP_MAX_SECONDS * SPEECH_SAMPLE_RATE &&
          !isSilent(samples)
        ) {
          // 未经说话期增量的较长本机录音（如历史重跑或一次性长片段）：按自然停顿剔除长静音并分句识别；
          // 云端转写器自带统一分段与有界并发，不走此处串行循环。
          const slices = splitSpeechClauses(samples, SPEECH_SAMPLE_RATE);
          for (const slice of slices) {
            signal?.throwIfAborted();
            const rankedVocabulary = rankForFirstHop(vocabulary, context, corrections, affinity, parts);
            const t0 = performance.now();
            const { text } = await transcriber.transcribe(slice, {
              signal,
              audioId,
              vocabulary: rankedVocabulary,
            });
            updateRealtime(slice.length, performance.now() - t0);
            if (text.trim()) parts.push(text.trim());
          }
          transcript = joinTexts(parts);
        } else {
          // 短语音或全静音测试缓冲：不再做外层二次裁边（由引擎 planWindows 统一处理长静音），防止轻声起音或句尾单位被误删
          const rankedVocabulary = rankForFirstHop(vocabulary, context, corrections, affinity, parts);
          const t0 = performance.now();
          ({ text: transcript } = await transcriber.transcribe(samples, {
            signal,
            audioId,
            vocabulary: rankedVocabulary,
          }));
          if (!isSilent(samples)) updateRealtime(samples.length, performance.now() - t0);
        }
      } catch (error) {
        // 云端转写已经分好类了（key 不对、暂时够不着……），原样往上交
        if (error instanceof ModelError) throw error;
        if (signal?.aborted) throw error;
        // 自己说得清的（模型还在下载、没装上）照它说的；别的是转写进程或运行库出的错
        const problem =
          error?.problem ?? msg("local.transcribeFailed", { reason: String(error?.message ?? error).slice(0, 200) });
        throw failed(problem, error);
      }
      const transcribedAt = performance.now();
      signal?.throwIfAborted();
      const postStopTranscribeMs = Math.round(transcribedAt - decodedAt);
      const preMs = Math.round(hasIncremental ? cached.preMs : 0);
      const totalTranscribeMs = postStopTranscribeMs + preMs;
      if (model) record(audioId, totalTranscribeMs);
      const audioSeconds = samples.length / SPEECH_SAMPLE_RATE;
      const draftForLearning =
        captureAsrText && task.id === "dictate" && transcript.length > 0 && transcript.length <= 2_000
          ? { asrText: transcript }
          : {};
      const incrementalFields = {
        ...(preMs > 0 ? { pre_transcribed_ms: preMs, incremental_clauses: cached.clauses } : {}),
        ...(cached?.decodeMs > 0 ? { pre_decode_ms: Math.round(cached.decodeMs) } : {}),
        ...(cached?.streamBytes > 0 ? { streamed_audio_bytes: cached.streamBytes } : {}),
      };
      if (!polisher) {
        // 只记长度和耗时：原文是用户说的话
        log.info("local_transcribed", {
          audio_id: audioId,
          seconds: Math.round(audioSeconds * 10) / 10,
          decode_ms: Math.round(decodedAt - startedAt),
          transcribe_ms: postStopTranscribeMs,
          ...incrementalFields,
          transcript_length: transcript.length,
        });
        return task.transcribe.finish(transcript);
      }
      if (
        fastShortPaste &&
        canFastPasteShortTranscript(transcript, {
          seconds: audioSeconds,
          task,
          vocabulary,
          corrections,
        })
      ) {
        const fastFinished = task.polish.finish(transcript, transcript, context?.writingStyle);
        log.info("local_fast_pasted", {
          audio_id: audioId,
          seconds: Math.round(audioSeconds * 10) / 10,
          decode_ms: Math.round(decodedAt - startedAt),
          transcribe_ms: postStopTranscribeMs,
          ...incrementalFields,
          transcript_length: transcript.length,
        });
        return { ...fastFinished, ...draftForLearning };
      }
      // 转写的这段时间里用户已经断开了：润色要花钱，不必再发
      signal?.throwIfAborted();
      let enrichedContext = context;
      if (typeof recallNoteEntities === "function" && transcript.trim().length >= 4) {
        const entities = await withHardTimeout(recallNoteEntities(transcript), NOTE_ENTITY_TIMEOUT_MS, []);
        if (Array.isArray(entities) && entities.length > 0) {
          enrichedContext = { ...(context ?? {}), noteEntities: entities.slice(0, 5) };
        }
      }
      const fittedStable =
        stableVocabulary && stableVocabulary.length > 0 ? orderTermsForPrompt(vocabulary, stableVocabulary) : null;
      const hasStableOverflow = Boolean(fittedStable && fittedStable.length < stableVocabulary.length);
      const preserveDraft = interactive && task.id === "dictate" && transcript.trim() !== "";
      const validatePolish =
        (checkPolicy === "fallback" || checkPolicy === "throw") && task.id === "dictate" && transcript.trim() !== "";
      const budget = preserveDraft ? AbortSignal.timeout(polishBudgetFor(transcript)) : null;
      const polishSignal = budget && signal ? AbortSignal.any([signal, budget]) : (budget ?? signal);
      let refined;
      let fallbackReason;
      try {
        refined = await polisher.polish(transcript, {
          task,
          signal: polishSignal,
          audioId,
          vocabulary: hasStableOverflow ? vocabulary : (fittedStable ?? vocabulary),
          ...(hasStableOverflow ? { stableVocabulary } : {}),
          ...(enrichedContext === null ? {} : { context: enrichedContext }),
          ...(corrections.length > 0 ? { corrections } : {}),
        });
        polishSignal?.throwIfAborted();
        if (validatePolish) {
          const violation = task.polish.check?.(refined.text, transcript);
          if (violation) {
            if (checkPolicy === "throw") throw new LocalizedError(msg("rerun.emptyOrChanged"));
            fallbackReason = violation;
          }
        }
      } catch (error) {
        signal?.throwIfAborted();
        if (!preserveDraft) throw error;
        fallbackReason = budget.aborted ? "budget" : (error?.kind ?? error?.name ?? "unknown");
      }
      if (fallbackReason) {
        log.warn("local_polish_fallback", {
          audio_id: audioId,
          reason: fallbackReason,
          polish_ms: Math.round(performance.now() - transcribedAt),
        });
        refined = { ...task.polish.finish(transcript, transcript, context?.writingStyle), fallback: true };
      }
      // 只记长度和耗时：原文和成品都是用户说的话
      log.info("local_refined", {
        audio_id: audioId,
        seconds: Math.round((samples.length / SPEECH_SAMPLE_RATE) * 10) / 10,
        decode_ms: Math.round(decodedAt - startedAt),
        transcribe_ms: postStopTranscribeMs,
        ...incrementalFields,
        polish_ms: Math.round(performance.now() - transcribedAt),
        transcript_length: transcript.length,
        ...(refined.fallback ? { fallback: true } : {}),
      });
      return { ...refined, ...draftForLearning };
    },
  };
}
