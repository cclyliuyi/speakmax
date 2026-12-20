import { createChatClient } from "../server/chat/client.mjs";
import { normalizeContext } from "../server/context.mjs";
import { createMeter } from "../server/refine/meter.mjs";
import { classifyObservedEdit, extractAnchoredSegment } from "../storage/quality.mjs";
import {
  alignCorrectionPairs,
  classifyConfidenceTier,
  extractExistingVocabMatches,
  extractHighConfidenceLocal,
  extractTermsLocal,
  hasPendingImeOrIncompleteEdit,
  LEARN_SYSTEM_PROMPT,
  learnUserInput,
  locateEditedSegment,
  parseLearnedTerms,
  preScreenForModel,
  stripUiNoiseSuffix,
} from "../vocabulary/learn.mjs";
import { areAcousticallySimilar } from "../vocabulary/phonetics.mjs";
import { normalizeTerm, termKey } from "../vocabulary/terms.mjs";

// 贴字后编辑跟踪与自动词典学习：
// 1. 贴入文字后按 80 / 250 / 600 / 1200ms 最多尝试 4 次读取焦点输入框基线，兼容部分应用粘贴上屏略晚或边粘贴边改的情况；
// 2. 在 60 秒观察窗口内始终锚定最初贴屏的 pastedNormalized（绝不拿半成品覆盖基线），停顿 6 秒且无未完成拼音残留时结算，切窗/回车/下一句 flush 时立即结算；
// 3. online（native / local）先经本地三方声学预筛，通过后再异步调用当前路线大模型终审；private 离线模式全程纯本地严格声学抽取；
// 4. 分级晋升：英文/技术专名、完整中文人名、大模型确认的 3–6 字专名 1 次直通；普通中文 2–4 字同音词按 audioId 去重累计 2 次转正；写入 corrections.json 前强制声学相似锁。

const DEFAULT_TIMINGS = Object.freeze({
  initialDelaysMs: Object.freeze([80, 250, 600, 1200]),
  pollIntervalMs: 350,
  idleSettleMs: 6000,
  noEditTimeoutMs: 30_000,
  maxWindowMs: 60_000,
  modelTimeoutMs: 5_000,
});

const PROMOTE_PROTECT_TOP = 20;

const fullTextOf = (ctx) => `${ctx.before ?? ""}${ctx.selected ?? ""}${ctx.after ?? ""}`;

function findPastedSpan(baseline, pasted, { allowFuzzy = false } = {}) {
  const before = baseline.before ?? "";
  const full = fullTextOf(baseline);
  let idx = before.lastIndexOf(pasted);
  const matchLen = pasted.length;
  if (idx === -1) idx = full.lastIndexOf(pasted);
  if (idx !== -1) {
    return {
      anchorBefore: full.slice(0, idx),
      anchorAfter: full.slice(idx + matchLen),
      baseFull: full,
      pastedNormalized: pasted,
      alreadyEdited: false,
    };
  }
  // 部分编辑器会把换行或连续空格合并掉；降级匹配压缩空白后的片段
  const compact = pasted.replace(/\s+/g, " ");
  const normFull = full.replace(/\s+/g, " ");
  const normIdx = normFull.lastIndexOf(compact);
  if (normIdx !== -1) {
    return {
      anchorBefore: normFull.slice(0, normIdx),
      anchorAfter: normFull.slice(normIdx + compact.length),
      baseFull: normFull,
      pastedNormalized: compact,
      alreadyEdited: false,
    };
  }
  // 用户手速很快（在取基线窗口内已改了几个字）时，按文本长度动态取首/尾/中段锚点兜底捕获
  if (allowFuzzy && pasted.length >= 8) {
    const anchorLen = Math.min(10, Math.max(4, Math.floor(pasted.length / 3)));
    const head = pasted.slice(0, anchorLen);
    const tail = pasted.slice(-anchorLen);
    const headPos = full.lastIndexOf(head);
    if (headPos !== -1) {
      const tailPos = full.indexOf(tail, headPos + head.length);
      return {
        anchorBefore: full.slice(0, headPos),
        anchorAfter: tailPos !== -1 ? full.slice(tailPos + tail.length) : (baseline.after ?? ""),
        baseFull: full,
        pastedNormalized: pasted,
        alreadyEdited: true,
      };
    }
    const tailPos = full.lastIndexOf(tail);
    if (tailPos !== -1) {
      const estStart = Math.max(0, tailPos + tail.length - pasted.length);
      return {
        anchorBefore: estStart <= 4 ? "" : full.slice(0, Math.max(0, estStart - 4)),
        anchorAfter: full.slice(tailPos + tail.length),
        baseFull: full,
        pastedNormalized: pasted,
        alreadyEdited: true,
      };
    }
    // 兜底：若用户恰好把首部和尾部都改了，尝试用中间片段定位整句范围
    const midStart = Math.floor((pasted.length - anchorLen) / 2);
    const mid = pasted.slice(midStart, midStart + anchorLen);
    const midPos = full.lastIndexOf(mid);
    if (midPos !== -1) {
      const estStart = Math.max(0, midPos - midStart);
      const estEnd = Math.min(full.length, estStart + pasted.length);
      return {
        anchorBefore: estStart <= 4 ? "" : full.slice(0, Math.max(0, estStart - 4)),
        anchorAfter: estEnd >= full.length - 4 ? "" : full.slice(estEnd + 4),
        baseFull: full,
        pastedNormalized: pasted,
        alreadyEdited: true,
      };
    }
  }
  return null;
}

function filterCandidates(candidates, topExisting) {
  const topKeys = new Set(topExisting.map((t) => termKey(normalizeTerm(t))));
  const seen = new Set();
  const out = [];
  for (const raw of candidates) {
    const clean = normalizeTerm(raw);
    if (!clean) continue;
    const key = termKey(clean);
    if (topKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

async function defaultGenerateGemini({ apiKey, model, systemPrompt, userPrompt, signal }) {
  const { GoogleGenAI } = await import("@google/genai");
  const sdk = new GoogleGenAI({ apiKey });
  const response = await sdk.models.generateContent({
    model,
    contents: userPrompt,
    config: {
      systemInstruction: systemPrompt,
      thinkingConfig: { thinkingLevel: "MINIMAL" },
      abortSignal: signal,
    },
  });
  const text = response?.text ?? "";
  const usage = response?.usageMetadata ?? {};
  const inputTokens = usage.promptTokenCount ?? 0;
  const cachedTokens = usage.cachedContentTokenCount ?? 0;
  const outputTokens = usage.candidatesTokenCount ?? 0;
  const thinkingTokens = usage.thoughtsTokenCount ?? 0;
  return {
    text,
    usage: {
      model,
      inputTokens,
      audioTokens: 0,
      cachedTokens,
      outputTokens,
      thinkingTokens,
      costUsd: null,
    },
  };
}

/**
 * @param {object} deps
 * @param {() => Promise<object | null>} deps.readContext
 * @param {() => boolean} deps.isEnabled
 * @param {() => object} deps.currentRoute
 * @param {(id: string) => { apiKey: string } | null} deps.keyOf
 * @param {{ terms(): readonly string[], add(term: string): string, learn?: (term: string) => { term: string, action: string } }} deps.vocabulary
 * @param {{ record(from: string, to: string): object | null } | null} [deps.corrections]
 * @param {(call: object) => void} [deps.onCall]
 * @param {(added: string[]) => void} [deps.onLearned]
 * @param {(event: object) => void} [deps.onObserved]
 * @param {{ info: Function, warn: Function }} deps.log
 * @param {typeof createChatClient} [deps.createChat]
 * @param {typeof defaultGenerateGemini} [deps.generateGemini]
 * @param {() => number} [deps.now]
 * @param {typeof globalThis.setTimeout} [deps.setTimer]
 * @param {typeof globalThis.clearTimeout} [deps.clearTimer]
 * @param {Partial<typeof DEFAULT_TIMINGS> & { initialDelayMs?: number }} [deps.timings]
 */
export function createEditTracker({
  readContext,
  isEnabled,
  canLearn = () => true,
  currentRoute,
  keyOf,
  vocabulary,
  corrections = null,
  writingStyle = null,
  onCall = () => {},
  onLearned = () => {},
  onObserved = () => {},
  log,
  createChat = createChatClient,
  generateGemini = defaultGenerateGemini,
  now = () => Date.now(),
  setTimer = globalThis.setTimeout,
  clearTimer = globalThis.clearTimeout,
  timings = {},
}) {
  const initialDelays =
    Array.isArray(timings.initialDelaysMs) && timings.initialDelaysMs.length > 0
      ? timings.initialDelaysMs
      : typeof timings.initialDelayMs === "number"
        ? [timings.initialDelayMs]
        : DEFAULT_TIMINGS.initialDelaysMs;
  const cfg = { ...DEFAULT_TIMINGS, ...timings, initialDelaysMs: initialDelays };

  let active = null;
  const inFlightSettles = new Set();
  // 兼容未实现 stageCandidate 的轻量测试桩：按 audioId 去重累计 2 次转正
  const fallbackCandidates = new Map();

  function stageFallbackCandidate(term, { audioId = null, from = "" } = {}) {
    const key = termKey(term);
    const prev = fallbackCandidates.get(key) ?? { count: 0, audioIds: new Set(), from: "" };
    if (audioId && prev.audioIds.has(audioId)) return { term, action: "staged", count: prev.count };
    const count = prev.count + 1;
    const chosenFrom = from || prev.from;
    if (count >= 2) {
      fallbackCandidates.delete(key);
      if (typeof vocabulary.learn === "function") {
        const res = vocabulary.learn(term);
        return { term: res.term, action: res.action === "kept" ? "kept" : "added", count, from: chosenFrom };
      }
      const added = vocabulary.add(term);
      return { term: added, action: "added", count, from: chosenFrom };
    }
    const nextIds = new Set(prev.audioIds);
    if (audioId) nextIds.add(audioId);
    fallbackCandidates.set(key, { count, audioIds: nextIds, from: chosenFrom });
    return { term, action: "staged", count };
  }

  function stopPolling(session) {
    session.polling = false;
    if (session.timer !== null) {
      clearTimer(session.timer);
      session.timer = null;
    }
  }

  function cancel(reason = "cancelled") {
    if (active) {
      active.aborted = true;
      stopPolling(active);
      active.abortController.abort(new Error(reason));
      active = null;
    }
    for (const controller of inFlightSettles) controller.abort(new Error(reason));
    inFlightSettles.clear();
  }

  function reportObserved(payload) {
    if (!payload?.audioId) return;
    try {
      onObserved(payload);
    } catch (error) {
      log.warn("edit_tracker_observed_failed", {
        audio_id: payload.audioId,
        error: String(error?.message ?? error),
      });
    }
  }

  function flushQuality(session, reason) {
    const q = session.quality;
    if (!q?.audioId) return;
    if (q.pendingRevertClean) {
      q.pendingRevertClean = false;
      q.hasObservedEdit = false;
      q.pendingEdit = false;
      q.editedText = null;
      q.cleanReported = true;
      reportObserved({
        audioId: q.audioId,
        status: "clean",
        app: q.app,
        asrText: q.asrText,
        pastedText: q.initialPasted,
        reason,
      });
    } else if (q.pendingEdit && q.editedText) {
      q.hasObservedEdit = true;
      q.pendingEdit = false;
      q.majorRewrite = false;
      q.cleanReported = false;
      reportObserved({
        audioId: q.audioId,
        status: "edited",
        app: q.app,
        asrText: q.asrText,
        pastedText: q.initialPasted,
        editedText: q.editedText,
        isPrivate: q.isPrivate,
        reason,
      });
    } else if (q.majorRewrite && !q.hasObservedEdit && !q.cleanReported) {
      q.cleanReported = true;
      reportObserved({
        audioId: q.audioId,
        status: "missed",
        app: q.app,
        isPrivate: q.isPrivate,
        reason: "major_rewrite",
      });
    } else if (!q.hasObservedEdit && !q.cleanReported) {
      q.cleanReported = true;
      reportObserved({
        audioId: q.audioId,
        status: "clean",
        app: q.app,
        asrText: q.asrText,
        pastedText: q.initialPasted,
        isPrivate: q.isPrivate,
        reason,
      });
    }
  }

  /**
   * 马上结束当前轮询：如果用户已经改过文字（比如改完直接按热键开始下一句），不丢弃改动，转到后台完成抽取；
   * 还没改过字则静默结束（但若已采到基线，通知质量追踪记为免改句）。
   */
  function flush(reason = "flushed") {
    const session = active;
    if (!session) return;
    active = null;
    stopPolling(session);
    if (session.aborted) return;
    flushQuality(session, reason);
    const snap = session.snapshot;
    session.dirty = false;
    session.snapshot = null;
    if (!snap || (session.settling && session.settledSnapText === snap.latestCurrentText)) {
      session.aborted = true;
      if (!session.settling) session.abortController.abort(new Error(reason));
      return;
    }
    if (session.settling) {
      session.abortController.abort(new Error(reason));
    }
    session.aborted = true;
    const controller = new AbortController();
    inFlightSettles.add(controller);
    void settle({ ...snap, signal: controller.signal })
      .catch((error) => {
        if (!controller.signal.aborted) {
          log.warn("edit_tracker_flush_failed", { reason, error: String(error?.message ?? error) });
        }
      })
      .finally(() => inFlightSettles.delete(controller));
  }

  const sleep = (ms, session) =>
    new Promise((resolve) => {
      if (session.aborted || !session.polling) {
        resolve(false);
        return;
      }
      session.timer = setTimer(() => {
        session.timer = null;
        resolve(!session.aborted && session.polling);
      }, ms);
    });

  async function extractWithRoute({
    asrText = null,
    pastedText,
    editedSegment,
    topProtected,
    signal,
    isPrivate = false,
  }) {
    if (!preScreenForModel({ asrText, pastedText, editedSegment })) {
      return { terms: [], source: "filtered" };
    }

    const route = currentRoute?.();
    if (isPrivate || route?.mode === "private") {
      return {
        terms: filterCandidates(extractTermsLocal(pastedText, editedSegment, { asrText }), topProtected),
        source: "local",
      };
    }

    const requestTimeout = AbortSignal.timeout(cfg.modelTimeoutMs);
    const combinedSignal = AbortSignal.any([signal, requestTimeout]);
    const userPrompt = learnUserInput({ asrText, pastedText, editedSegment });

    try {
      let rawText = "";
      if (route?.mode === "native" && route.model) {
        if (route.model.provider === "gemini") {
          const key = keyOf("gemini")?.apiKey;
          if (key) {
            const metered = createMeter({ provider: { id: "gemini", name: "Gemini" }, log, onCall });
            const reply = await metered("dictation", null, () =>
              generateGemini({
                apiKey: key,
                model: route.model.model,
                systemPrompt: LEARN_SYSTEM_PROMPT,
                userPrompt,
                signal: combinedSignal,
              }),
            );
            rawText = reply?.text ?? "";
          }
        } else if (route.model.provider === "bailian") {
          const key = keyOf("bailian")?.apiKey;
          if (key) {
            const { endpoint, client } = await createChat({
              choice: { vendor: "bailian", model: "qwen3.8-flash" },
              apiKey: key,
            });
            const metered = createMeter({ provider: endpoint, log, onCall });
            const reply = await metered("dictation", null, () =>
              client.complete({ system: LEARN_SYSTEM_PROMPT, user: userPrompt, signal: combinedSignal }),
            );
            rawText = reply?.text ?? "";
          }
        }
      } else if (route?.mode === "local" && route.polish) {
        const key = keyOf(route.polish.vendor)?.apiKey ?? "";
        const urlReady = route.polish.vendor !== "custom" || Boolean(route.customUrl);
        if (urlReady && (key || route.polish.vendor === "custom")) {
          const { endpoint, client } = await createChat({
            choice: route.polish,
            customUrl: route.customUrl ?? null,
            customParams: route.customParams ?? null,
            apiKey: key,
          });
          const metered = createMeter({ provider: endpoint, log, onCall });
          const reply = await metered("dictation", null, () =>
            client.complete({ system: LEARN_SYSTEM_PROMPT, user: userPrompt, signal: combinedSignal }),
          );
          rawText = reply?.text ?? "";
        }
      }

      if (rawText) {
        const modelTerms = parseLearnedTerms(rawText, { pastedText, editedSegment, existingTerms: topProtected });
        if (modelTerms.length > 0) return { terms: modelTerms, source: "model" };
        // 模型过于保守漏提了明确改错的英文词/姓名/同音词时，用严格高置信度规则补漏
        const rescued = filterCandidates(
          extractHighConfidenceLocal(pastedText, editedSegment, { asrText }),
          topProtected,
        );
        if (rescued.length > 0) return { terms: rescued, source: "fallback" };
        return { terms: [], source: "model" };
      }
    } catch (error) {
      if (!signal.aborted) {
        log.warn("auto_learn_model_failed", { error: String(error?.message ?? error).slice(0, 200) });
      }
    }

    return {
      terms: filterCandidates(extractTermsLocal(pastedText, editedSegment, { asrText }), topProtected),
      source: "local",
    };
  }

  async function settle({
    audioId,
    pasted,
    anchorBefore,
    anchorAfter,
    latestCurrentText,
    windowContext = null,
    asrText = null,
    learnStyle = false,
    isPrivate = false,
    settledKeys = null,
    signal,
    reason,
  }) {
    if (signal.aborted || !canLearn()) return null;
    const loc = locateEditedSegment(anchorBefore, pasted, latestCurrentText, anchorAfter, asrText);
    if (!loc) return null;
    if (learnStyle && writingStyle) {
      try {
        writingStyle.observe({ audioId, context: windowContext, before: loc.pastedText, after: loc.editedSegment });
      } catch (error) {
        log.warn("writing_style_record_failed", { audio_id: audioId, error: error?.code ?? error?.name });
      }
    }

    let existingTerms = [];
    try {
      existingTerms = vocabulary.terms();
    } catch (error) {
      log.warn("auto_learn_vocabulary_unreadable", { error: String(error?.message ?? error) });
      return null;
    }

    const topProtected = existingTerms.slice(0, PROMOTE_PROTECT_TOP);
    const { terms: rawTerms, source } = await extractWithRoute({
      asrText,
      pastedText: loc.pastedText,
      editedSegment: loc.editedSegment,
      topProtected,
      signal,
      isPrivate,
    });
    const terms = settledKeys ? rawTerms.filter((t) => !settledKeys.has(termKey(t))) : rawTerms;
    log.info("edit_tracker_settled", {
      audio_id: audioId,
      reason,
      candidates: terms.length,
      source,
      pasted_len: loc.pastedText.length,
      edited_len: loc.editedSegment.length,
    });
    if (signal.aborted) return null;

    // 即使改成的词本来就在词典前 20 位，依然要抽出“听错 → 改对”映射对供下一跳纠偏并提示用户
    const existingMatches = extractExistingVocabMatches(loc.pastedText, loc.editedSegment, existingTerms).filter(
      (t) => !settledKeys?.has(termKey(t)),
    );
    const previewTargets = [...terms];
    const previewKeys = new Set(previewTargets.map((t) => termKey(t)));
    for (const term of existingMatches) {
      const k = termKey(term);
      if (previewKeys.has(k)) continue;
      previewKeys.add(k);
      previewTargets.push(term);
    }

    const alignedPairs =
      previewTargets.length > 0
        ? alignCorrectionPairs(loc.pastedText, loc.editedSegment, previewTargets, { asrText })
        : [];
    const pairByTo = new Map();
    for (const pair of alignedPairs) {
      const tk = termKey(pair.to);
      if (!pairByTo.has(tk)) pairByTo.set(tk, pair);
    }

    const existingAllKeys = new Set(existingTerms.map((t) => termKey(normalizeTerm(t))));
    const changed = [];
    const stagedCount = { value: 0 };
    const promotedFromStage = [];
    if (terms.length > 0) {
      // add/learn 会把新词放到最前面；倒序处理使词典顶部的排列与句中出现顺序一致
      for (const term of [...terms].reverse()) {
        const key = termKey(term);
        const matchedPair = pairByTo.get(key);
        const alreadyInDict = existingAllKeys.has(key);
        const tier = alreadyInDict ? "direct" : classifyConfidenceTier(term, { from: matchedPair?.from ?? "", source });
        try {
          if (tier === "direct") {
            if (typeof vocabulary.learn === "function") {
              const res = vocabulary.learn(term);
              if (res.action === "added" || res.action === "promoted") changed.unshift(res.term);
            } else {
              changed.unshift(vocabulary.add(term));
            }
          } else {
            const res =
              typeof vocabulary.stageCandidate === "function"
                ? vocabulary.stageCandidate(term, { audioId, from: matchedPair?.from ?? "" })
                : stageFallbackCandidate(term, { audioId, from: matchedPair?.from ?? "" });
            if (res.action === "added") {
              changed.unshift(res.term);
              promotedFromStage.push(termKey(res.term));
              if (!pairByTo.has(termKey(res.term)) && res.from) {
                const fallbackPair = { from: res.from, to: res.term, fromPreviousSession: true };
                alignedPairs.push(fallbackPair);
                pairByTo.set(termKey(res.term), fallbackPair);
              }
            } else if (res.action === "promoted") {
              changed.unshift(res.term);
            } else if (res.action === "staged") {
              stagedCount.value += 1;
            }
          }
          settledKeys?.add(key);
        } catch (error) {
          log.warn("auto_learn_add_skipped", { reason: error?.problem?.key ?? error?.code ?? error?.name });
        }
      }
    }

    const pairTargets = [...changed];
    const targetKeys = new Set(pairTargets.map((t) => termKey(t)));
    for (const term of existingMatches) {
      const k = termKey(term);
      settledKeys?.add(k);
      if (targetKeys.has(k)) continue;
      targetKeys.add(k);
      pairTargets.push(term);
    }
    if (changed.length === 0 && pairTargets.length === 0) return loc;

    const recordedPairs = [];
    if (pairTargets.length > 0 && corrections && typeof corrections.record === "function") {
      const raw = asrText?.normalize("NFKC").toLowerCase() ?? "";
      for (const { from, to, hop: alignedHop, fromPreviousSession } of alignedPairs) {
        if (!targetKeys.has(termKey(to))) continue;
        // 声学安全锁：非同音/近音/拼写相似的映射严禁写入 corrections.json
        if (!areAcousticallySimilar(from, to)) continue;
        try {
          const hop = fromPreviousSession
            ? undefined
            : (() => {
                if (alignedHop) return alignedHop;
                const containedWrong = raw.includes(from.normalize("NFKC").toLowerCase());
                const containedRight = raw.includes(to.normalize("NFKC").toLowerCase());
                return containedWrong === containedRight ? undefined : containedWrong ? "asr" : "polish";
              })();
          if (corrections.record(from, to, { hop })) recordedPairs.push({ from, to });
        } catch (error) {
          log.warn("auto_learn_pair_skipped", { reason: error?.problem?.key ?? error?.code ?? error?.name });
        }
      }
    }

    if (pairTargets.length > 0 && windowContext && typeof vocabulary.recordAffinity === "function") {
      try {
        vocabulary.recordAffinity(pairTargets, windowContext);
      } catch (error) {
        log.warn("auto_learn_affinity_skipped", { reason: error?.code ?? error?.name });
      }
    }

    if (changed.length > 0 || recordedPairs.length > 0) {
      // 日志只记数量与来源，绝不记具体词条
      log.info("vocabulary_learned", {
        count: changed.length,
        staged: stagedCount.value,
        promoted_from_stage: promotedFromStage.length,
        pairs: recordedPairs.length,
        source,
      });
      onLearned(changed, recordedPairs);
    }
    return loc;
  }

  async function acquireBaseline(session, pasted) {
    let prevDelay = 0;
    let lastBaseline = null;
    const fuzzyFrom = Math.max(0, cfg.initialDelaysMs.length - 2);
    for (let attempt = 0; attempt < cfg.initialDelaysMs.length; attempt += 1) {
      const targetAt = cfg.initialDelaysMs[attempt];
      const waitMs = Math.max(0, targetAt - prevDelay);
      prevDelay = targetAt;
      if (!(await sleep(waitMs, session))) return null;

      const rawBase = await readContext();
      const baseline = normalizeContext(rawBase);
      if (session.aborted || !session.polling) return null;
      if (!baseline) continue;
      if (session.targetField && baseline.fieldId !== session.targetField) return null;
      lastBaseline = baseline;

      const matched = findPastedSpan(baseline, pasted, { allowFuzzy: attempt >= fuzzyFrom });
      if (matched) return { baseline, ...matched };
    }
    log.info("edit_tracker_baseline_missed", {
      audio_id: session.audioId,
      attempts: cfg.initialDelaysMs.length,
      text_length: pasted.length,
      has_ctx: lastBaseline !== null,
      before_len: lastBaseline?.before?.length ?? 0,
      after_len: lastBaseline?.after?.length ?? 0,
    });
    reportObserved({
      audioId: session.audioId,
      status: "missed",
      app: lastBaseline?.app ?? null,
      reason: "baseline_missed",
    });
    return null;
  }

  async function runSession(session, pastedText) {
    try {
      const pasted = pastedText.replace(/\r\n?/g, "\n").trim();
      const base = await acquireBaseline(session, pasted);
      if (!base) return;

      const { baseline, anchorBefore, anchorAfter, baseFull, pastedNormalized, alreadyEdited } = base;
      const startedAt = now();
      let lastEditAt = startedAt;
      let lastSeenFull = baseFull;
      // 始终锚定最初贴屏的 pastedNormalized，绝不拿半成品覆盖基线；同一会话内已处理词条记入 settledKeys 去重
      const settledKeys = new Set();
      session.quality = {
        audioId: session.audioId,
        initialPasted: pastedNormalized,
        asrText: session.asrText,
        isPrivate: session.isPrivate === true,
        anchorBefore,
        anchorAfter,
        app: baseline.app ?? null,
        editedText: null,
        pendingEdit: false,
        pendingRevertClean: false,
        majorRewrite: false,
        hasObservedEdit: false,
        cleanReported: false,
      };

      const snapshotFor = (pastedTextSnap, latestCurrentText, reason) => ({
        audioId: session.audioId,
        pasted: pastedTextSnap,
        anchorBefore,
        anchorAfter,
        latestCurrentText,
        windowContext: { app: baseline.app, title: baseline.title },
        asrText: session.asrText,
        learnStyle: session.learnStyle && Boolean(baseline.fieldId),
        isPrivate: session.isPrivate === true,
        settledKeys,
        reason,
      });

      if (alreadyEdited) {
        const obsInit = classifyObservedEdit(anchorBefore, pastedNormalized, baseFull, anchorAfter, session.asrText);
        if (obsInit.status === "edited") {
          session.quality.editedText = obsInit.text;
          session.quality.pendingEdit = true;
        } else if (obsInit.status === "major_rewrite") {
          session.quality.majorRewrite = true;
        }
        if (locateEditedSegment(anchorBefore, pastedNormalized, baseFull, anchorAfter, session.asrText)) {
          session.dirty = true;
          session.snapshot = snapshotFor(pastedNormalized, baseFull, "idle");
        }
      }

      while (!session.aborted && session.polling) {
        if (!(await sleep(cfg.pollIntervalMs, session))) return;

        const rawCtx = await readContext();
        const ctx = normalizeContext(rawCtx);
        if (session.aborted || !session.polling) return;

        // 切走窗口或应用：如果用户刚才改过，立即按最后一版改动结算；未改过则记为免改句
        if (
          !ctx ||
          ctx.app !== baseline.app ||
          ctx.title !== baseline.title ||
          ctx.window !== baseline.window ||
          ctx.fieldId !== baseline.fieldId
        ) {
          flushQuality(session, "window_switched");
          if (session.dirty && session.snapshot) {
            await settle({ ...session.snapshot, reason: "window_switched", signal: session.abortController.signal });
          }
          return;
        }

        const currentFull = fullTextOf(ctx);
        // 聊天软件改完或直接回车发送，输入框瞬间清空
        if (currentFull.trim() === "") {
          if (session.dirty && session.snapshot) {
            flushQuality(session, "field_cleared");
            await settle({ ...session.snapshot, reason: "field_cleared", signal: session.abortController.signal });
            return;
          }
          if (session.quality.pendingEdit) {
            flushQuality(session, "field_cleared");
            return;
          }
          if (lastSeenFull.trim() !== "") {
            flushQuality(session, "field_cleared");
            return;
          }
        }

        const elapsed = now() - startedAt;
        if (currentFull !== lastSeenFull) {
          lastSeenFull = currentFull;
          // 任何按键变化（包括退格或输入法选词中间态）都刷新编辑时间，避免在选词停顿时提前结算
          lastEditAt = now();
          const anchoredNow = extractAnchoredSegment(anchorBefore, currentFull, anchorAfter);
          if (anchoredNow === pastedNormalized) {
            // 仅当确认用户撤销回与原贴出文本一字不差时，才清除待报修改（若此前 idle 已上报过 edited，则标记覆盖回 clean）
            session.quality.pendingEdit = false;
            session.quality.editedText = null;
            session.quality.majorRewrite = false;
            if (session.quality.hasObservedEdit) session.quality.pendingRevertClean = true;
          } else {
            const obs = classifyObservedEdit(anchorBefore, pastedNormalized, currentFull, anchorAfter, session.asrText);
            if (obs.status === "edited") {
              session.quality.editedText = obs.text;
              session.quality.pendingEdit = true;
              session.quality.majorRewrite = false;
              session.quality.pendingRevertClean = false;
            } else if (
              obs.status === "major_rewrite" &&
              !session.quality.pendingEdit &&
              !session.quality.hasObservedEdit
            ) {
              session.quality.majorRewrite = true;
            }
            // 若 obs 为 ignored（例如处于拼音中间态或改完后又接着续写长句），保留此前已捕获的有效 editedText，避免误报为 clean
          }
          if (
            canLearn() &&
            locateEditedSegment(anchorBefore, pastedNormalized, currentFull, anchorAfter, session.asrText)
          ) {
            session.dirty = true;
            session.snapshot = snapshotFor(pastedNormalized, currentFull, "idle");
          }
        }

        if ((session.dirty && session.snapshot) || session.quality.pendingEdit || session.quality.pendingRevertClean) {
          if (elapsed >= cfg.maxWindowMs) {
            flushQuality(session, "max_window");
            if (session.dirty && session.snapshot) {
              await settle({ ...session.snapshot, reason: "max_window", signal: session.abortController.signal });
            }
            return;
          }
          if (now() - lastEditAt >= cfg.idleSettleMs) {
            const anchoredNow = stripUiNoiseSuffix(
              extractAnchoredSegment(anchorBefore, lastSeenFull, anchorAfter) ?? "",
            ).trim();
            const pendingIme = Boolean(anchoredNow) && hasPendingImeOrIncompleteEdit(pastedNormalized, anchoredNow);
            if (!pendingIme && (session.quality.pendingEdit || session.quality.pendingRevertClean)) {
              flushQuality(session, "idle");
            }
            if (session.dirty && session.snapshot && !pendingIme) {
              const snap = session.snapshot;
              session.dirty = false;
              session.snapshot = null;
              session.settling = true;
              session.settledSnapText = snap.latestCurrentText;
              try {
                await settle({
                  ...snap,
                  reason: "idle",
                  signal: session.abortController.signal,
                });
              } finally {
                session.settling = false;
              }
              if (session.aborted || !session.polling) return;
            }
            lastEditAt = now();
          }
        } else if (elapsed >= cfg.maxWindowMs || now() - lastEditAt >= cfg.noEditTimeoutMs) {
          flushQuality(session, elapsed >= cfg.maxWindowMs ? "max_window" : "no_edit_timeout");
          return;
        }
      }
    } catch (error) {
      if (!session.aborted) {
        log.warn("edit_tracker_failed", { error: String(error?.message ?? error) });
      }
    } finally {
      if (active === session) active = null;
    }
  }

  return {
    /** 开始跟踪刚刚贴进输入框的文字；如果前一次已经修改过还没结算，先刷入后台结算。 */
    track({ audioId = null, text, asrText = null, targetField = null, learnStyle = false, isPrivate = false }) {
      flush("superseded");
      if (!isEnabled()) return;
      const clean = String(text ?? "").trim();
      if (clean.length < 2 || clean.length > 600) return;

      const session = {
        audioId,
        asrText,
        targetField,
        learnStyle,
        isPrivate: isPrivate === true,
        aborted: false,
        polling: true,
        dirty: false,
        settling: false,
        settledSnapText: null,
        snapshot: null,
        abortController: new AbortController(),
        timer: null,
      };
      active = session;
      void runSession(session, clean);
    },

    flush,
    cancel,

    /** 仅测试用：判断当前是否仍在轮询观察中 */
    isActive: () => active !== null,
  };
}
