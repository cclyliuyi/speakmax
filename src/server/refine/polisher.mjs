import { LocalizedError, msg } from "../../i18n/index.mjs";
import { matchCorrectionsForTranscript } from "../../storage/corrections.mjs";
import { findPhoneticVocabularyHints } from "../../vocabulary/phonetics.mjs";
import { orderTermsForPrompt } from "../../vocabulary/rank.mjs";
import { PROMPT_VOCABULARY } from "../../vocabulary/support.mjs";
import { normalizeTerm, termKey } from "../../vocabulary/terms.mjs";
import { createChatClient } from "../chat/client.mjs";
import { toModelError } from "../providers/errors.mjs";
import { createMeter } from "./meter.mjs";

// 整理：转出来的原文 → 成品。混合方式的第二步，交给哪一家的哪个纯文字模型由用户选（chat/vendors.mjs）。
// 让模型做什么（系统提示词、用户消息、成品怎么收）由每次交进来的任务定（../tasks，用它的 polish 那一副），
// 这里只管怎么交、怎么记账、出错怎么认。和直出的 refiner.mjs 是兄弟，记账（meter.mjs）共用。

/** 一次请求最多等多久。实测 DeepSeek 关掉思考后一两句话 0.7 秒，长段落几秒，留足余量 */
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * @param {object} options
 * @param {{ id: string, name: string }} options.endpoint 是哪一家（记账用 id，报错时称呼 name）
 * @param {{ ping(o: { signal: AbortSignal }): Promise<{ usage: object }>, complete(request: object): Promise<{ text: string | null, problem: object | null, usage: object }> }} options.client
 *   协议客户端（chat/openai-chat.mjs 的 createClient）
 * @param {(error: unknown, detail: string) => object | null} [options.classify] 这个协议的报错怎么认
 * @param {string} [options.apiKey] 只用来从报错里抹掉它
 * @param {(record: object) => void} [options.onCall] 记账，见 meter.mjs
 * @returns {{ warmUp(): Promise<void>,
 *   polish(transcript: string, o: { task: object, signal?: AbortSignal, audioId?: string, vocabulary?: readonly string[] }): Promise<{ text: string, source: string | null }> }}
 *   task 是定下了这一次做法的任务（../tasks 的 bind 回的）。出错时抛的都是 ModelError
 */
export function createPolisher({
  endpoint,
  client,
  classify,
  apiKey,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  log,
  onCall = () => {},
}) {
  const described = (error) => toModelError(error, { provider: endpoint, apiKey, classify });
  const metered = createMeter({ provider: endpoint, log, onCall });
  const withTimeout = (signal) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  };

  return {
    /** 启动、换 key 时发一个最小的请求：key、地址、模型名不对在这里就暴露，也让之后的第一次润色不慢 */
    async warmUp() {
      try {
        await metered("check", null, () => client.ping({ signal: AbortSignal.timeout(timeoutMs) }));
      } catch (error) {
        throw described(error);
      }
    },

    /** 开口说话时提前建立/复用云端 TLS 连接（零 token 开销），省掉松开热键后的握手等待 */
    async prepare() {
      await client.prewarm?.();
    },

    /**
     * @param {string} transcript 转出来的原文
     * @param {{ task: object, signal?: AbortSignal, audioId?: string, vocabulary?: readonly string[], context?: object | null }} options
     *   task：这一次的任务；vocabulary：用户词典，按先后（按大模型提示词的上限挑好，交给任务写进系统提示词）；
     *   context：光标上下文（只拼进用户消息，不动系统提示词）
     * @returns {Promise<{ text: string, source: string | null }>} 任务收好的成品；原文是空的、
     *   或者模型判断没有要输入的内容时 text 是空字符串
     */
    async polish(
      transcript,
      {
        task,
        signal,
        audioId = null,
        vocabulary = [],
        stableVocabulary = null,
        context = null,
        corrections = [],
        segments,
      },
    ) {
      // 没转出字（静音、只有噪声）就不必花这一次请求
      if (transcript.trim() === "") return { text: "", source: null };
      const terms = orderTermsForPrompt(vocabulary, stableVocabulary, PROMPT_VOCABULARY);
      const sourcePool =
        stableVocabulary && stableVocabulary.length > vocabulary.length ? stableVocabulary : vocabulary;
      if (sourcePool.length > 0) {
        log.info("vocabulary_fitted", { audio_id: audioId, hop: "polish", sent: terms.length, of: sourcePool.length });
      }
      let effectiveCorrections = corrections;
      if (sourcePool.length > 0) {
        // 无论词典是否超出 600 词上限，都对原文做全词典音似召回并仅注入 user 消息：
        // 既保持 system prompt 前缀 100% 稳定以命中 Prompt Cache，又能把埋在数百行词典里的易错专有词（如 Leo→Neon、键盘来→Gemini）显式递到二跳眼前。
        const scanPool = [];
        const seenPoolKeys = new Set();
        for (const term of [...vocabulary, ...(stableVocabulary ?? [])]) {
          const key = termKey(normalizeTerm(term));
          if (!key || seenPoolKeys.has(key)) continue;
          seenPoolKeys.add(key);
          scanPool.push(term);
        }
        // 与本次已命中的历史映射对齐去重：覆盖 from/matchedSpan/to，并尊重 hop:"polish"（避免生成与“保留原文写法”矛盾的映射）
        const matchedExisting = matchCorrectionsForTranscript(transcript, corrections);
        const coveredSpans = new Set();
        const coveredTargets = new Set();
        for (const pair of matchedExisting) {
          const fromKey = termKey(normalizeTerm(pair.from));
          const toKey = termKey(normalizeTerm(pair.to));
          const spanKey = pair.matchedSpan ? termKey(normalizeTerm(pair.matchedSpan)) : "";
          if (fromKey) coveredSpans.add(fromKey);
          if (spanKey) coveredSpans.add(spanKey);
          if (toKey) coveredTargets.add(toKey);
          if (pair.hop === "polish") {
            if (toKey) coveredSpans.add(toKey);
            if (fromKey) coveredTargets.add(fromKey);
          }
        }
        const contextText = context
          ? [
              context.title,
              context.before,
              context.after,
              ...(Array.isArray(context.recentDictations) ? context.recentDictations : []),
              ...(Array.isArray(context.noteEntities) ? context.noteEntities : []),
            ]
              .filter(Boolean)
              .join("\n")
          : "";
        const rescued = findPhoneticVocabularyHints(transcript, scanPool, { limit: 18, contextText })
          .filter(({ span, term }) => {
            const sk = termKey(normalizeTerm(span));
            const tk = termKey(normalizeTerm(term));
            return !coveredSpans.has(sk) && !coveredTargets.has(tk);
          })
          .slice(0, 6)
          .map(({ span, term }) => ({ from: span, to: term }));
        if (rescued.length > 0) effectiveCorrections = [...corrections, ...rescued];
      }
      try {
        const reply = await metered("dictation", audioId, () =>
          client.complete({
            system: task.polish.system(terms),
            user: task.polish.input(transcript, context, effectiveCorrections, segments),
            signal: withTimeout(signal),
          }),
        );
        if (reply.problem) throw new LocalizedError(reply.problem);
        if (task.id === "dictate" && !reply.text?.trim()) {
          throw new LocalizedError(msg("model.unfinished", { provider: endpoint.name, reason: "empty" }));
        }
        return task.polish.finish(reply.text ?? "", transcript, context?.writingStyle);
      } catch (error) {
        throw described(error);
      }
    },
  };
}

/**
 * 按用户选的厂商和模型装出一个润色器：客户端由 ../chat/client.mjs 装（地址、参数、价），这里接上整理的那一套。
 * @param {object} options
 * @param {{ vendor: string, model: string }} options.choice
 * @param {string | null} [options.customUrl] 自定义服务的地址（设置里的 customUrl）
 * @param {Record<string, unknown> | null} [options.customParams] 自定义服务的额外参数（设置里的 customParams）
 * @param {string} options.apiKey
 * @param {typeof fetch} [options.fetch] 测试时换成假的
 */
export async function createChatPolisher({
  choice,
  customUrl = null,
  customParams = null,
  apiKey,
  timeoutMs,
  log,
  onCall,
  fetch,
}) {
  const { endpoint, client, classify } = await createChatClient({ choice, customUrl, customParams, apiKey, fetch });
  return createPolisher({ endpoint, client, classify, apiKey, timeoutMs, log, onCall });
}
