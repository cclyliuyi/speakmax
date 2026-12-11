import { msg, problemOf } from "../../i18n/index.mjs";
import { findModel } from "../../models/catalog.mjs";
import { matchCorrectionsForTranscript } from "../../storage/corrections.mjs";
import { findPhoneticVocabularyHints } from "../../vocabulary/phonetics.mjs";
import { orderTermsForPrompt, rankVocabularyForContext } from "../../vocabulary/rank.mjs";
import { findVadClauseCuts, isSilent, joinTexts } from "../asr/segment.mjs";
import { SPEECH_SAMPLE_RATE } from "../audio/pcm.mjs";
import { toSpeech } from "../audio/transcode.mjs";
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
const PREVIEW_DISPLAY_MAX_CHARS = 48;
const MAX_CLAUSE_SESSIONS = 8;
const NOTE_ENTITY_TIMEOUT_MS = 15;
const FAST_SHORT_MAX_SECONDS = 3.5;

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
const FAST_SHORT_MAX_CHARS = 12;
const FILLER_OR_SELF_EDIT =
  /(嗯|呃|啊|哦|噢|唉|那个|这个|就是|然后|对吧|不对|不是|应该是|我是说|说错了|讲错了|等一下我|先不做)/;
const ALLOWED_ONE_COLLOQUIALS = /(一下|一起|一定|一样|一直|一般)/g;
const SPOKEN_NUMBER_OR_ASCII = /[A-Za-z0-9零一二三四五六七八九十百千万亿两%]/;
const ALLOWED_REDUPLICATION = /(谢谢|看看|试试|聊聊|说说|想想|等等|慢慢|早早|好好)/g;
const CHAR_STUTTER = /(\p{Script=Han})\1/u;
const UNPUNCTUATED_QUESTION_TAIL = /(吗|呢|什么|怎么|为什么|哪儿|哪里)$/;

/**
 * 判断第一跳识别出的短句是否满足「免二跳直贴」快车道安全条件：
 * 仅限语音输入模式、录音 <= 3.5 秒、字数 2–12 字、纯中文日常回复、零口头禅/结巴/改口、零数字与英文格式转换需求、
 * 且未命中任何历史易错映射或词典同音词风险。
 */
export function canFastPasteShortTranscript(
  transcript,
  { seconds = 0, task = null, vocabulary = [], corrections = [] } = {},
) {
  if (task?.id !== "dictate" || !task?.polish?.finish) return false;
  if (!(seconds > 0 && seconds <= FAST_SHORT_MAX_SECONDS)) return false;
  const trimmed = String(transcript ?? "").trim();
  if (!trimmed) return false;
  const totalLen = [...trimmed].length;
  if (totalLen > FAST_SHORT_MAX_CHARS) return false;

  const bare = trimmed.replace(/[\s\p{P}\p{S}]+/gu, "");
  const bareLen = [...bare].length;
  if (bareLen < 2 || !/^\p{Script=Han}+$/u.test(bare)) return false;
  if (FILLER_OR_SELF_EDIT.test(trimmed)) return false;

  const withoutSafeOne = bare.replace(ALLOWED_ONE_COLLOQUIALS, "");
  if (SPOKEN_NUMBER_OR_ASCII.test(withoutSafeOne)) return false;

  const withoutRedup = bare.replace(ALLOWED_REDUPLICATION, "");
  if (CHAR_STUTTER.test(withoutRedup)) return false;

  if (UNPUNCTUATED_QUESTION_TAIL.test(trimmed)) return false;

  if (corrections.length > 0 && matchCorrectionsForTranscript(trimmed, corrections, { limit: 1 }).length > 0) {
    return false;
  }
  if (vocabulary.length > 0 && findPhoneticVocabularyHints(trimmed, vocabulary, { limit: 1 }).length > 0) {
    return false;
  }
  return true;
}

export function createLocalRefiner({ transcriber, polisher, log, model, onCall = () => {}, decode = toSpeech }) {
  /** 说话期 VAD 增量切句定稿状态表（audioId → 已定稿样本偏移与分句文本），与正式转写共享零重算 */
  const clauseSessions = new Map();

  function getOrCreateClauseSession(audioId) {
    let state = clauseSessions.get(audioId);
    if (!state) {
      if (clauseSessions.size >= MAX_CLAUSE_SESSIONS) {
        const oldestKey = clauseSessions.keys().next().value;
        clauseSessions.delete(oldestKey);
      }
      state = {
        committedOffset: 0,
        committedParts: [],
        committedTranscribeMs: 0,
        lastAudio: null,
        lastSamples: null,
      };
      clauseSessions.set(audioId, state);
    }
    return state;
  }

  function rankForFirstHop(vocabulary, context, corrections, affinity) {
    const activeModelId = transcriber?.model ?? model;
    const modelMaxChars = activeModelId ? (findModel(activeModelId)?.vocabulary?.maxChars ?? null) : null;
    const hasAffinity = Boolean(affinity && Object.keys(affinity).length > 0);
    return vocabulary.length > 0 && (context !== null || corrections.length > 0 || hasAffinity)
      ? rankVocabularyForContext(vocabulary, context, {
          budgetChars: Number.isFinite(modelMaxChars) ? modelMaxChars : null,
          correctionTargets: corrections.map((pair) => pair.to),
          affinity,
        })
      : vocabulary;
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

    /**
     * 录音时边说边听（合一预览 + VAD 句间增量定稿）：
     * - 未提供 audioId 时保持无状态最近 8 秒预览；
     * - 提供 audioId 时，检测到 >= 550ms 的自然句间停顿立即把已完成分句正式转写并存入定稿缓存，
     *   未定稿的活跃尾句仅预览最近 8 秒；松开热键后 refine() 直接复用全部已定稿分句、仅转最后尾句。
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
      const samples = await decode(audio, mimeType);
      const window = PREVIEW_SECONDS * SPEECH_SAMPLE_RATE;
      const rankedVocabulary = rankForFirstHop(vocabulary, context, corrections, affinity);

      if (!audioId) {
        const recent = samples.length > window ? samples.slice(-window) : samples;
        const { text } = await transcriber.transcribe(recent, { signal, vocabulary: rankedVocabulary });
        const shown = task?.transcribe ? task.transcribe.finish(text).text : text;
        return { text: recent !== samples && shown ? `…${shown}` : shown };
      }

      const state = getOrCreateClauseSession(audioId);
      // 若收到的录音比已定稿偏移还短（异常重开同 id），重置定稿游标
      if (samples.length < state.committedOffset) {
        state.committedOffset = 0;
        state.committedParts = [];
        state.committedTranscribeMs = 0;
      }
      state.lastAudio = audio;
      state.lastSamples = samples;

      const cuts = findVadClauseCuts(samples, SPEECH_SAMPLE_RATE, state.committedOffset);
      for (const cut of cuts) {
        const clauseSamples = samples.subarray(state.committedOffset, cut);
        if (clauseSamples.length > 0 && !isSilent(clauseSamples)) {
          const t0 = performance.now();
          const { text: part } = await transcriber.transcribe(clauseSamples, {
            signal,
            audioId,
            vocabulary: rankedVocabulary,
          });
          state.committedTranscribeMs += performance.now() - t0;
          if (part.trim()) state.committedParts.push(part);
        }
        state.committedOffset = cut;
      }

      const tail = samples.subarray(state.committedOffset);
      let tailText = "";
      let tailTruncated = false;
      if (tail.length > 0 && !isSilent(tail)) {
        const recent = tail.length > window ? tail.slice(-window) : tail;
        tailTruncated = recent !== tail;
        ({ text: tailText } = await transcriber.transcribe(recent, { signal, vocabulary: rankedVocabulary }));
      }

      const rawCombined = joinTexts([
        ...state.committedParts,
        ...(tailText ? [tailTruncated && state.committedParts.length > 0 ? `…${tailText}` : tailText] : []),
      ]);
      const converted = task?.transcribe ? task.transcribe.finish(rawCombined).text : rawCombined;
      if (!converted) return { text: "" };
      const chars = [...converted];
      if (chars.length > PREVIEW_DISPLAY_MAX_CHARS) {
        return { text: `…${chars.slice(-PREVIEW_DISPLAY_MAX_CHARS).join("")}` };
      }
      if (state.committedOffset === 0 && tailTruncated) {
        return { text: `…${converted}` };
      }
      return { text: converted };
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
      },
    ) {
      const startedAt = performance.now();
      const cached = audioId ? clauseSessions.get(audioId) : null;
      if (audioId) clauseSessions.delete(audioId);

      let samples;
      try {
        if (
          cached?.lastSamples &&
          cached.lastAudio &&
          Buffer.isBuffer(audio) &&
          Buffer.isBuffer(cached.lastAudio) &&
          audio.length === cached.lastAudio.length &&
          Buffer.compare(audio, cached.lastAudio) === 0
        ) {
          samples = cached.lastSamples;
        } else {
          samples = await decode(audio, mimeType);
        }
      } catch (error) {
        throw failed(error?.problem ?? msg("local.undecodable", { reason: problemOf(error) }), error);
      }
      const decodedAt = performance.now();
      // 仅对第一跳（受限热词窗口）按光标上下文、领域亲和画像及历史纠错目标词动态排序（置顶区限 25% 预算防长词挤占）；
      // 第二跳整理大模型严格沿用只追加 stableVocabulary 顺序以保证提示词前缀稳定、命中 prompt cache。
      const rankedVocabulary = rankForFirstHop(vocabulary, context, corrections, affinity);
      const canReuseCommitted = Boolean(
        cached && cached.committedOffset > 0 && cached.committedOffset <= samples.length,
      );
      let transcript;
      try {
        if (canReuseCommitted) {
          const tailSamples = samples.subarray(cached.committedOffset);
          let tailText = "";
          if (tailSamples.length > 0 && !isSilent(tailSamples)) {
            ({ text: tailText } = await transcriber.transcribe(tailSamples, {
              signal,
              audioId,
              vocabulary: rankedVocabulary,
            }));
          }
          transcript = joinTexts([...cached.committedParts, tailText]);
        } else {
          ({ text: transcript } = await transcriber.transcribe(samples, {
            signal,
            audioId,
            vocabulary: rankedVocabulary,
          }));
        }
      } catch (error) {
        // 云端转写已经分好类了（key 不对、暂时够不着……），原样往上交
        if (error instanceof ModelError) throw error;
        // 自己说得清的（模型还在下载、没装上）照它说的；别的是转写进程或运行库出的错
        const problem =
          error?.problem ?? msg("local.transcribeFailed", { reason: String(error?.message ?? error).slice(0, 200) });
        throw failed(problem, error);
      }
      const transcribedAt = performance.now();
      const postStopTranscribeMs = Math.round(transcribedAt - decodedAt);
      const totalTranscribeMs = Math.round(
        postStopTranscribeMs + (canReuseCommitted ? cached.committedTranscribeMs : 0),
      );
      if (model) record(audioId, totalTranscribeMs);
      const audioSeconds = samples.length / SPEECH_SAMPLE_RATE;
      if (!polisher) {
        // 只记长度和耗时：原文是用户说的话
        log.info("local_transcribed", {
          audio_id: audioId,
          seconds: Math.round(audioSeconds * 10) / 10,
          decode_ms: Math.round(decodedAt - startedAt),
          transcribe_ms: Math.round(transcribedAt - decodedAt),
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
        const fastFinished = task.polish.finish(transcript, transcript);
        log.info("local_fast_pasted", {
          audio_id: audioId,
          seconds: Math.round(audioSeconds * 10) / 10,
          decode_ms: Math.round(decodedAt - startedAt),
          transcribe_ms: Math.round(transcribedAt - decodedAt),
          transcript_length: transcript.length,
        });
        return fastFinished;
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
      const refined = await polisher.polish(transcript, {
        task,
        signal,
        audioId,
        vocabulary: hasStableOverflow ? vocabulary : (fittedStable ?? vocabulary),
        ...(hasStableOverflow ? { stableVocabulary } : {}),
        ...(enrichedContext === null ? {} : { context: enrichedContext }),
        ...(corrections.length > 0 ? { corrections } : {}),
      });
      // 只记长度和耗时：原文和成品都是用户说的话
      log.info("local_refined", {
        audio_id: audioId,
        seconds: Math.round((samples.length / SPEECH_SAMPLE_RATE) * 10) / 10,
        decode_ms: Math.round(decodedAt - startedAt),
        transcribe_ms: Math.round(transcribedAt - decodedAt),
        polish_ms: Math.round(performance.now() - transcribedAt),
        transcript_length: transcript.length,
      });
      return refined;
    },
  };
}
