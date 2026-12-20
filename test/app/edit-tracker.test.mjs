import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createEditTracker } from "../../src/app/edit-tracker.mjs";

const quiet = { info() {}, warn() {} };

function makeMemoryVocab(initial = []) {
  const list = [...initial];
  const candidates = new Map();
  return {
    terms: () => [...list],
    add(term) {
      list.unshift(term);
      return term;
    },
    learn(raw) {
      const idx = list.findIndex((t) => t.toLowerCase() === raw.toLowerCase());
      if (idx === -1) {
        list.unshift(raw);
        return { term: raw, action: "added" };
      }
      if (idx === 0 && list[0] === raw) return { term: raw, action: "kept" };
      list.splice(idx, 1);
      list.unshift(raw);
      return { term: raw, action: "promoted" };
    },
    stageCandidate(raw, { audioId = null, from = "" } = {}) {
      const key = raw.toLowerCase();
      if (list.some((t) => t.toLowerCase() === key)) return { term: raw, action: "kept", count: 2 };
      const prev = candidates.get(key) ?? { count: 0, audioIds: new Set(), from: "" };
      if (audioId && prev.audioIds.has(audioId)) return { term: raw, action: "staged", count: prev.count };
      const count = prev.count + 1;
      const chosenFrom = from || prev.from;
      if (count >= 2) {
        candidates.delete(key);
        list.unshift(raw);
        return { term: raw, action: "added", count, from: chosenFrom };
      }
      const nextIds = new Set(prev.audioIds);
      if (audioId) nextIds.add(audioId);
      candidates.set(key, { count, audioIds: nextIds, from: chosenFrom });
      return { term: raw, action: "staged", count };
    },
  };
}

const FAST = {
  initialDelayMs: 5,
  pollIntervalMs: 10,
  idleSettleMs: 30,
  noEditTimeoutMs: 60,
  maxWindowMs: 120,
  modelTimeoutMs: 500,
};

describe("edit tracker", () => {
  it("calls configured polish LLM in local two-hop mode after local pre-screening passes", async () => {
    let stage = 0;
    const learnedEvents = [];
    const calls = [];
    const vocab = makeMemoryVocab(["OpenAI"]);

    const tracker = createEditTracker({
      readContext: async () => {
        stage += 1;
        if (stage <= 2) return { app: "WeChat.exe", title: "项目群", before: "请章伟明天演示" };
        return { app: "WeChat.exe", title: "项目群", before: "请张伟明天演示" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "local", polish: { vendor: "deepseek", model: "deepseek-flash" } }),
      keyOf: () => ({ apiKey: "sk-test" }),
      vocabulary: vocab,
      onCall: (call) => calls.push(call),
      onLearned: (added) => learnedEvents.push(added),
      log: quiet,
      createChat: async () => ({
        endpoint: { id: "deepseek", name: "DeepSeek" },
        client: {
          async complete() {
            return {
              text: '["张伟"]',
              problem: null,
              usage: {
                model: "deepseek-flash",
                inputTokens: 20,
                audioTokens: 0,
                cachedTokens: 0,
                outputTokens: 4,
                thinkingTokens: 0,
                costUsd: 0,
              },
            };
          },
        },
      }),
      timings: FAST,
    });

    tracker.track({ audioId: "a1", text: "请章伟明天演示" });
    await new Promise((r) => setTimeout(r, 180));

    assert.deepEqual(vocab.terms(), ["张伟", "OpenAI"]);
    assert.deepEqual(learnedEvents, [["张伟"]]);
    assert.equal(calls.length, 1);
    assert.equal(tracker.isActive(), false);
  });

  it("skips LLM calls on pure semantic rewrites and non-acoustic asymmetric edits", async () => {
    let chatCalls = 0;
    const makeChat = async () => {
      chatCalls += 1;
      throw new Error("should not be called");
    };

    for (const [idx, from, to] of [
      [1, "有一个东西要说", "有一个情况要说"],
      [2, "把版本发布吧", "把版本发布到云端"],
    ]) {
      let stage = 0;
      const vocab = makeMemoryVocab();
      const tracker = createEditTracker({
        readContext: async () => {
          stage += 1;
          return stage === 1
            ? { app: "Code.exe", title: "chat", before: from }
            : { app: "Code.exe", title: "chat", before: to };
        },
        isEnabled: () => true,
        currentRoute: () => ({ mode: "local", polish: { vendor: "deepseek", model: "deepseek-flash" } }),
        keyOf: () => ({ apiKey: "sk-test" }),
        vocabulary: vocab,
        createChat: makeChat,
        log: quiet,
        timings: FAST,
      });
      tracker.track({ audioId: `skip-${idx}`, text: from });
      await new Promise((r) => setTimeout(r, 100));
      assert.deepEqual(vocab.terms(), []);
    }
    assert.equal(chatCalls, 0);
  });

  it("retries baseline capture when app lags pasting into UIA and rescues English fixes when LLM returns []", async () => {
    let stage = 0;
    const learnedEvents = [];
    // 把 Carbon 埋在第 25 名之后（超出前 20 保护区），验证能被重新提取并提到第 1 位
    const vocab = makeMemoryVocab([...Array.from({ length: 24 }, (_, i) => `term${i}`), "Carbon"]);

    const tracker = createEditTracker({
      readContext: async () => {
        stage += 1;
        // 第 1 次还没上屏，第 2 次拿到粘贴基线，第 3 次用户把 Claude/Gemini 改成 Carbon/Neon
        if (stage === 1) return { app: "Code.exe", title: "chat", before: "" };
        if (stage === 2) return { app: "Code.exe", title: "chat", before: "谷歌的 Claude 和 Gemini 都不错" };
        return { app: "Code.exe", title: "chat", before: "谷歌的 Carbon 和 Neon 都不错" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "local", polish: { vendor: "deepseek", model: "deepseek-flash" } }),
      keyOf: () => ({ apiKey: "sk-test" }),
      vocabulary: vocab,
      onLearned: (added) => learnedEvents.push(added),
      log: quiet,
      createChat: async () => ({
        endpoint: { id: "deepseek", name: "DeepSeek" },
        client: {
          async complete() {
            // 模拟模型过于保守返回 []
            return {
              text: "[]",
              problem: null,
              usage: {
                model: "deepseek-flash",
                inputTokens: 10,
                audioTokens: 0,
                cachedTokens: 0,
                outputTokens: 2,
                thinkingTokens: 0,
                costUsd: 0,
              },
            };
          },
        },
      }),
      timings: { ...FAST, initialDelaysMs: [5, 15, 25] },
    });

    tracker.track({ audioId: "m1", text: "谷歌的 Claude 和 Gemini 都不错" });
    await new Promise((r) => setTimeout(r, 140));

    assert.deepEqual(vocab.terms().slice(0, 2), ["Carbon", "Neon"]);
    assert.deepEqual(learnedEvents, [["Carbon", "Neon"]]);
  });

  it("settles dirty edits on flush() when user starts a new dictation right after editing", async () => {
    let stage = 0;
    const learnedEvents = [];
    const vocab = makeMemoryVocab();

    const tracker = createEditTracker({
      readContext: async () => {
        stage += 1;
        if (stage === 1) return { app: "notepad.exe", title: "doc", before: "看看 Adobe 和 Claude" };
        return { app: "notepad.exe", title: "doc", before: "看看 Anthropic 和 Carbon" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "private" }),
      keyOf: () => null,
      vocabulary: vocab,
      onLearned: (added) => learnedEvents.push(added),
      log: quiet,
      timings: { ...FAST, idleSettleMs: 1000, maxWindowMs: 2000 },
    });

    tracker.track({ audioId: "f1", text: "看看 Adobe 和 Claude" });
    await new Promise((r) => setTimeout(r, 35));
    // 用户刚改完就立刻按热键说下一句：flush() 应该立刻结算并学进词典
    tracker.flush("new_dictation");
    await new Promise((r) => setTimeout(r, 40));

    assert.deepEqual(vocab.terms(), ["Anthropic", "Carbon"]);
    assert.deepEqual(learnedEvents, [["Anthropic", "Carbon"]]);
  });

  it("settles immediately on chat Enter clear or window switch after user edits text", async () => {
    let stage = 0;
    const learnedEvents = [];
    const vocab = makeMemoryVocab();

    const tracker = createEditTracker({
      readContext: async () => {
        stage += 1;
        if (stage === 1) return { app: "WeChat.exe", title: "团队", before: "找司马意沟通" };
        if (stage === 2) return { app: "WeChat.exe", title: "团队", before: "找司马懿沟通" };
        return { app: "WeChat.exe", title: "团队", before: "" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "private" }),
      keyOf: () => null,
      vocabulary: vocab,
      onLearned: (added) => learnedEvents.push(added),
      log: quiet,
      timings: { ...FAST, idleSettleMs: 500 },
    });

    tracker.track({ audioId: "a2", text: "找司马意沟通" });
    await new Promise((r) => setTimeout(r, 80));

    assert.deepEqual(vocab.terms(), ["司马懿"]);
    assert.deepEqual(learnedEvents, [["司马懿"]]);
  });

  it("does not make network calls in private mode and falls back locally if online model errors", async () => {
    let chatCalled = false;
    let stage = 0;
    const vocabPrivate = makeMemoryVocab();
    const privateTracker = createEditTracker({
      readContext: async () => {
        stage += 1;
        return stage === 1
          ? { app: "notepad.exe", title: "note", before: "测试 Speakmore" }
          : { app: "notepad.exe", title: "note", before: "测试 SpeakMax" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "private" }),
      keyOf: () => ({ apiKey: "sk" }),
      vocabulary: vocabPrivate,
      log: quiet,
      createChat: async () => {
        chatCalled = true;
        throw new Error("should not call");
      },
      timings: FAST,
    });
    privateTracker.track({ audioId: "p1", text: "测试 Speakmore" });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(chatCalled, false);
    assert.deepEqual(vocabPrivate.terms(), ["SpeakMax"]);

    let stage2 = 0;
    const vocabFallback = makeMemoryVocab();
    const fallbackTracker = createEditTracker({
      readContext: async () => {
        stage2 += 1;
        return stage2 === 1
          ? { app: "notepad.exe", title: "note", before: "让章伟看看" }
          : { app: "notepad.exe", title: "note", before: "让张伟看看" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "local", polish: { vendor: "deepseek", model: "deepseek-flash" } }),
      keyOf: () => ({ apiKey: "sk" }),
      vocabulary: vocabFallback,
      log: quiet,
      createChat: async () => {
        throw new Error("network down");
      },
      timings: FAST,
    });
    fallbackTracker.track({ audioId: "f2", text: "让章伟看看" });
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(vocabFallback.terms(), ["张伟"]);
  });

  it("cancels cleanly when aborted explicitly", async () => {
    const vocab = makeMemoryVocab();
    let stage = 0;
    const tracker = createEditTracker({
      readContext: async () => {
        stage += 1;
        return stage === 1
          ? { app: "notepad.exe", title: "note", before: "让章伟看看" }
          : { app: "notepad.exe", title: "note", before: "让张伟看看" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "private" }),
      keyOf: () => null,
      vocabulary: vocab,
      log: quiet,
      timings: FAST,
    });
    tracker.track({ audioId: "c1", text: "让章伟看看" });
    tracker.cancel("quit");
    await new Promise((r) => setTimeout(r, 90));
    assert.deepEqual(vocab.terms(), []);
    assert.equal(tracker.isActive(), false);
  });

  it("records aligned mistake-to-target pairs into corrections store when learning edited terms", async () => {
    let stage = 0;
    const vocab = makeMemoryVocab(["OpenAI"]);
    const recordedPairs = [];
    const corrections = {
      record(from, to, { hop } = {}) {
        recordedPairs.push({ from, to, hop });
        return true;
      },
    };

    const tracker = createEditTracker({
      readContext: async () => {
        stage += 1;
        return stage <= 2
          ? { app: "Code.exe", title: "方案", before: "请章伟看一下 K metal 方案" }
          : { app: "Code.exe", title: "方案", before: "请张伟看一下 Kymeta 方案" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "local", polish: { vendor: "deepseek", model: "deepseek-flash" } }),
      keyOf: () => ({ apiKey: "sk-test" }),
      vocabulary: vocab,
      corrections,
      log: quiet,
      createChat: async () => ({
        endpoint: { id: "deepseek", name: "DeepSeek" },
        client: {
          async complete() {
            return {
              text: '["张伟", "Kymeta"]',
              problem: null,
              usage: {
                model: "deepseek-flash",
                inputTokens: 20,
                audioTokens: 0,
                cachedTokens: 0,
                outputTokens: 6,
                thinkingTokens: 0,
                costUsd: 0,
              },
            };
          },
        },
      }),
      timings: FAST,
    });

    tracker.track({ audioId: "corr-1", text: "请章伟看一下 K metal 方案", asrText: "请章伟看一下 Kymeta 方案" });
    await new Promise((r) => setTimeout(r, 120));

    assert.deepEqual(vocab.terms(), ["张伟", "Kymeta", "OpenAI"]);
    assert.deepEqual(recordedPairs, [
      { from: "章伟", to: "张伟", hop: "asr" },
      { from: "K metal", to: "Kymeta", hop: "polish" },
    ]);
  });

  it("records correction pair and notifies via onLearned even when fixed word is already in top-20 vocabulary", async () => {
    let stage = 0;
    const vocab = makeMemoryVocab(["华镁钛", "OpenAI"]);
    const recordedPairs = [];
    const learnedEvents = [];
    const tracker = createEditTracker({
      readContext: async () => {
        stage += 1;
        return stage <= 2
          ? { app: "Code.exe", title: "测试", before: "今天测试一下画梅太的天线" }
          : { app: "Code.exe", title: "测试", before: "今天测试一下华镁钛的天线" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "local", polish: { vendor: "deepseek", model: "deepseek-flash" } }),
      keyOf: () => ({ apiKey: "sk-test" }),
      vocabulary: vocab,
      corrections: {
        record(from, to) {
          recordedPairs.push({ from, to });
          return true;
        },
      },
      onLearned: (terms, pairs) => learnedEvents.push({ terms, pairs }),
      log: quiet,
      createChat: async () => ({
        endpoint: { id: "deepseek", name: "DeepSeek" },
        client: {
          async complete() {
            return {
              text: '["华镁钛"]',
              problem: null,
              usage: {
                model: "deepseek-flash",
                inputTokens: 12,
                audioTokens: 0,
                cachedTokens: 0,
                outputTokens: 4,
                thinkingTokens: 0,
                costUsd: 0,
              },
            };
          },
        },
      }),
      timings: FAST,
    });

    tracker.track({ audioId: "top20-fix", text: "今天测试一下画梅太的天线" });
    await new Promise((r) => setTimeout(r, 120));

    assert.deepEqual(vocab.terms(), ["华镁钛", "OpenAI"]);
    assert.deepEqual(recordedPairs, [{ from: "画梅太", to: "华镁钛" }]);
    assert.deepEqual(learnedEvents, [{ terms: [], pairs: [{ from: "画梅太", to: "华镁钛" }] }]);
  });

  it("falls back to fuzzy head/tail anchor if user starts editing before baseline capture completes", async () => {
    const vocab = makeMemoryVocab();
    const learnedEvents = [];
    const recordedPairs = [];
    const tracker = createEditTracker({
      readContext: async () => ({
        app: "Code.exe",
        title: "对话",
        before: "刚才已经跟前面这一大段里的张伟沟通过进度安排了",
      }),
      isEnabled: () => true,
      currentRoute: () => ({ mode: "private" }),
      keyOf: () => null,
      vocabulary: vocab,
      corrections: {
        record(from, to) {
          recordedPairs.push({ from, to });
          return true;
        },
      },
      onLearned: (terms, pairs) => learnedEvents.push({ terms, pairs }),
      log: quiet,
      timings: FAST,
    });

    tracker.track({ audioId: "fast-edit", text: "刚才已经跟前面这一大段里的章伟沟通过进度安排了" });
    await new Promise((r) => setTimeout(r, 120));

    assert.deepEqual(vocab.terms(), ["张伟"]);
    assert.deepEqual(recordedPairs, [{ from: "章伟", to: "张伟" }]);
    assert.deepEqual(learnedEvents, [{ terms: ["张伟"], pairs: [{ from: "章伟", to: "张伟" }] }]);
  });

  it("survives mid-sentence backspace + IME pause and stages Chinese homophone until 2nd distinct hit", async () => {
    const vocab = makeMemoryVocab(["OpenAI"]);
    const recordedPairs = [];
    const learnedEvents = [];
    const makeTracker = (getCtx) =>
      createEditTracker({
        readContext: getCtx,
        isEnabled: () => true,
        currentRoute: () => ({ mode: "local", polish: { vendor: "deepseek", model: "deepseek-flash" } }),
        keyOf: () => ({ apiKey: "sk-test" }),
        vocabulary: vocab,
        corrections: {
          record(from, to) {
            recordedPairs.push({ from, to });
            return true;
          },
        },
        onLearned: (terms, pairs) => learnedEvents.push({ terms, pairs }),
        log: quiet,
        createChat: async () => ({
          endpoint: { id: "deepseek", name: "DeepSeek" },
          client: {
            async complete() {
              return {
                text: "[]",
                problem: null,
                usage: {
                  model: "deepseek-flash",
                  inputTokens: 12,
                  audioTokens: 0,
                  cachedTokens: 0,
                  outputTokens: 2,
                  thinkingTokens: 0,
                  costUsd: 0,
                },
              };
            },
          },
        }),
        timings: { ...FAST, noEditTimeoutMs: 250, maxWindowMs: 400 },
      });

    // 第 1 句（含退格停顿）：只进观察池暂存，不进正式词典也不写 corrections
    let stage1 = 0;
    const t1 = makeTracker(async () => {
      stage1 += 1;
      if (stage1 <= 1) return { app: "Code.exe", title: "输入框", before: "我们今天讨论次时代游戏技术" };
      if (stage1 <= 6) return { app: "Code.exe", title: "输入框", before: "我们今天讨论游戏技术" };
      return { app: "Code.exe", title: "输入框", before: "我们今天讨论次世代游戏技术" };
    });
    t1.track({ audioId: "mid-del-1", text: "我们今天讨论次时代游戏技术" });
    await new Promise((r) => setTimeout(r, 150));
    assert.deepEqual(vocab.terms(), ["OpenAI"]);
    assert.deepEqual(recordedPairs, []);
    assert.deepEqual(learnedEvents, []);

    // 第 2 句（不同 audioId）：累计命中 2 次自动转正并写入纠错映射
    let stage2 = 0;
    const t2 = makeTracker(async () => {
      stage2 += 1;
      if (stage2 <= 1) return { app: "Code.exe", title: "输入框", before: "这个次时代方案不错" };
      return { app: "Code.exe", title: "输入框", before: "这个次世代方案不错" };
    });
    t2.track({ audioId: "mid-del-2", text: "这个次时代方案不错" });
    await new Promise((r) => setTimeout(r, 150));
    assert.deepEqual(vocab.terms(), ["次世代", "OpenAI"]);
    assert.deepEqual(recordedPairs, [{ from: "次时代", to: "次世代" }]);
    assert.deepEqual(learnedEvents, [{ terms: ["次世代"], pairs: [{ from: "次时代", to: "次世代" }] }]);
  });

  it("keeps watching after first idle settle to catch subsequent direct edits within the window", async () => {
    let stage = 0;
    const vocab = makeMemoryVocab();
    const recordedPairs = [];
    const tracker = createEditTracker({
      readContext: async () => {
        stage += 1;
        if (stage === 1) return { app: "Code.exe", title: "对话", before: "请章伟看看 BigMax 方案" };
        // 先改完第一处“张伟”，停顿超过 idleSettleMs 结算第一轮，随后再改“SpeakMax”
        if (stage <= 6) return { app: "Code.exe", title: "对话", before: "请张伟看看 BigMax 方案" };
        return { app: "Code.exe", title: "对话", before: "请张伟看看 SpeakMax 方案" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "private" }),
      keyOf: () => null,
      vocabulary: vocab,
      corrections: {
        record(from, to) {
          recordedPairs.push({ from, to });
          return true;
        },
      },
      log: quiet,
      timings: { ...FAST, noEditTimeoutMs: 200, maxWindowMs: 300 },
    });

    tracker.track({ audioId: "multi-edit", text: "请章伟看看 BigMax 方案" });
    await new Promise((r) => setTimeout(r, 160));

    assert.deepEqual(vocab.terms(), ["SpeakMax", "张伟"]);
    assert.deepEqual(recordedPairs, [
      { from: "章伟", to: "张伟" },
      { from: "BigMax", to: "SpeakMax" },
    ]);
  });

  it("captures short-sentence head-and-tail-edited fuzzy baseline via middle anchor fallback", async () => {
    const vocab = makeMemoryVocab();
    const recordedPairs = [];
    const tracker = createEditTracker({
      readContext: async () => ({
        app: "Code.exe",
        title: "短句",
        // 首部“Speakmore->SpeakMax”与尾部“章伟->张伟”同时在基线窗口内被快速改动，首尾锚点都失效，靠中段锚点命中
        before: "SpeakMax 与大家讨论平台方案需要张伟确认呀",
      }),
      isEnabled: () => true,
      currentRoute: () => ({ mode: "private" }),
      keyOf: () => null,
      vocabulary: vocab,
      corrections: {
        record(from, to) {
          recordedPairs.push({ from, to });
          return true;
        },
      },
      log: quiet,
      timings: FAST,
    });

    tracker.track({ audioId: "short-fuzzy", text: "Speakmore 与大家讨论平台方案需要章伟确认呀" });
    await new Promise((r) => setTimeout(r, 90));

    assert.ok(vocab.terms().includes("SpeakMax"));
    assert.ok(vocab.terms().includes("张伟"));
    assert.ok(recordedPairs.some((p) => p.from === "章伟" && p.to === "张伟"));
  });

  it("keeps pasted baseline immutable during IME pause, recovers Case 1 from asrText, and locks corrections to acoustic matches", async () => {
    // 1. 拼音停顿后补齐成 16 字短语：绝不污染词典
    let imeStage = 0;
    const imeVocab = makeMemoryVocab();
    const imeTracker = createEditTracker({
      readContext: async () => {
        imeStage += 1;
        if (imeStage === 1) return { app: "Code.exe", title: "chat", before: "看看这段内容" };
        if (imeStage <= 5) return { app: "Code.exe", title: "chat", before: "看看 gan 内容" };
        return { app: "Code.exe", title: "chat", before: "看看刚才已发表的洞见里面的文章里面的内容" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "private" }),
      keyOf: () => null,
      vocabulary: imeVocab,
      log: quiet,
      timings: { ...FAST, noEditTimeoutMs: 250, maxWindowMs: 350 },
    });
    imeTracker.track({ audioId: "ime-drift", text: "看看这段内容" });
    await new Promise((r) => setTimeout(r, 150));
    assert.deepEqual(imeVocab.terms(), []);

    // 2. 情况 1 三方救回：一跳听歪 → 二跳删掉 → 用户补回
    let c1Stage = 0;
    const c1Vocab = makeMemoryVocab();
    const c1Pairs = [];
    let seenPrompt = "";
    const c1Tracker = createEditTracker({
      readContext: async () => {
        c1Stage += 1;
        return c1Stage === 1
          ? { app: "Code.exe", title: "chat", before: "里面也要谈到发明时间" }
          : { app: "Code.exe", title: "chat", before: "里面也要谈到诺特定理的发明时间" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "local", polish: { vendor: "deepseek", model: "deepseek-flash" } }),
      keyOf: () => ({ apiKey: "sk-test" }),
      vocabulary: c1Vocab,
      corrections: {
        record(from, to, { hop } = {}) {
          c1Pairs.push({ from, to, hop });
          return true;
        },
      },
      createChat: async () => ({
        endpoint: { id: "deepseek", name: "DeepSeek" },
        client: {
          async complete({ user }) {
            seenPrompt = user;
            return {
              text: '["诺特定理"]',
              problem: null,
              usage: {
                model: "deepseek-flash",
                inputTokens: 20,
                audioTokens: 0,
                cachedTokens: 0,
                outputTokens: 4,
                thinkingTokens: 0,
                costUsd: 0,
              },
            };
          },
        },
      }),
      log: quiet,
      timings: FAST,
    });
    c1Tracker.track({
      audioId: "case1-asr",
      text: "里面也要谈到发明时间",
      asrText: "里面也要谈到洛特定理的发明时间",
    });
    await new Promise((r) => setTimeout(r, 120));
    assert.match(seenPrompt, /<一跳转写初稿>/);
    assert.deepEqual(c1Vocab.terms(), ["诺特定理"]);
    assert.deepEqual(c1Pairs, [{ from: "洛特定理", to: "诺特定理", hop: "asr" }]);

    // 3. 声学安全锁：Terrance Tao → 王虹 可入词库，但绝不写入非同音纠错映射
    let lockStage = 0;
    const lockVocab = makeMemoryVocab();
    const lockPairs = [];
    const lockTracker = createEditTracker({
      readContext: async () => {
        lockStage += 1;
        return lockStage === 1
          ? { app: "Code.exe", title: "chat", before: "刚才在论文综述里提到 Terrance Tao 的工作" }
          : { app: "Code.exe", title: "chat", before: "刚才在论文综述里提到王虹的工作" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "private" }),
      keyOf: () => null,
      vocabulary: lockVocab,
      corrections: {
        record(from, to) {
          lockPairs.push({ from, to });
          return true;
        },
      },
      log: quiet,
      timings: FAST,
    });
    lockTracker.track({ audioId: "lock-pair", text: "刚才在论文综述里提到 Terrance Tao 的工作" });
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(lockVocab.terms(), ["王虹"]);
    assert.deepEqual(lockPairs, []);

    // 4. 排在 20 名之后的已有中文词（哪怕属 staged 档）：再次改对时 1 次即提权回第 1 位
    let promoStage = 0;
    const promoVocab = makeMemoryVocab([...Array.from({ length: 24 }, (_, i) => `old${i}`), "次世代"]);
    const promoEvents = [];
    const promoTracker = createEditTracker({
      readContext: async () => {
        promoStage += 1;
        return promoStage === 1
          ? { app: "Code.exe", title: "chat", before: "我们讨论次时代架构" }
          : { app: "Code.exe", title: "chat", before: "我们讨论次世代架构" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "private" }),
      keyOf: () => null,
      vocabulary: promoVocab,
      onLearned: (terms) => promoEvents.push(terms),
      log: quiet,
      timings: FAST,
    });
    promoTracker.track({ audioId: "promo-old-cjk", text: "我们讨论次时代架构" });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(promoVocab.terms()[0], "次世代");
    assert.deepEqual(promoEvents, [["次世代"]]);
  });

  it("does not launch duplicate LLM call when flush() fires while idle settle is already in flight", async () => {
    let stage = 0;
    let chatCalls = 0;
    let resolveChat;
    const vocab = makeMemoryVocab();
    const tracker = createEditTracker({
      readContext: async () => {
        stage += 1;
        return stage === 1
          ? { app: "Code.exe", title: "chat", before: "请章伟看一下方案" }
          : { app: "Code.exe", title: "chat", before: "请张伟看一下方案" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "local", polish: { vendor: "deepseek", model: "deepseek-flash" } }),
      keyOf: () => ({ apiKey: "sk-test" }),
      vocabulary: vocab,
      createChat: async () => ({
        endpoint: { id: "deepseek", name: "DeepSeek" },
        client: {
          complete() {
            chatCalls += 1;
            return new Promise((resolve) => {
              resolveChat = resolve;
            });
          },
        },
      }),
      log: quiet,
      timings: { ...FAST, idleSettleMs: 20, maxWindowMs: 500 },
    });

    tracker.track({ audioId: "race-1", text: "请章伟看一下方案" });
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(chatCalls, 1);
    tracker.flush("superseded");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(chatCalls, 1);
    resolveChat({
      text: '["张伟"]',
      problem: null,
      usage: {
        model: "deepseek-flash",
        inputTokens: 10,
        audioTokens: 0,
        cachedTokens: 0,
        outputTokens: 2,
        thinkingTokens: 0,
        costUsd: 0,
      },
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(vocab.terms(), ["张伟"]);
  });

  it("reports clean, polish-dropped pure insertion, multi-step final diff, and baseline_missed via onObserved", async () => {
    // 1. 免改句（用户未修改直接切窗 / 回车发送）
    const observed = [];
    let stage = 0;
    const cleanTracker = createEditTracker({
      readContext: async () => {
        stage += 1;
        if (stage <= 2) return { app: "Code.exe", title: "对话", before: "今天测试一下准确率统计" };
        return { app: "Chrome.exe", title: "网页", before: "" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "local" }),
      keyOf: () => null,
      vocabulary: makeMemoryVocab(),
      onObserved: (evt) => observed.push(evt),
      log: quiet,
      timings: FAST,
    });
    cleanTracker.track({ audioId: "obs-clean", text: "今天测试一下准确率统计", asrText: "今天测试一下准确率统计" });
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(observed.length, 1);
    assert.equal(observed[0].audioId, "obs-clean");
    assert.equal(observed[0].status, "clean");

    // 2. 二跳把词润没了，用户纯补词（词典学习不触发，但质量诊断必须捕获）
    const dropObserved = [];
    let dropStage = 0;
    const dropTracker = createEditTracker({
      readContext: async () => {
        dropStage += 1;
        if (dropStage === 1) return { app: "Code.exe", title: "对话", before: "帮我检查一下配置" };
        return { app: "Code.exe", title: "对话", before: "帮我检查一下 Gemini 配置" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "local" }),
      keyOf: () => null,
      vocabulary: makeMemoryVocab(),
      onObserved: (evt) => dropObserved.push(evt),
      log: quiet,
      timings: FAST,
    });
    dropTracker.track({
      audioId: "obs-drop",
      text: "帮我检查一下配置",
      asrText: "帮我检查一下 Gemini 配置",
    });
    await new Promise((r) => setTimeout(r, 90));
    assert.ok(dropObserved.some((e) => e.audioId === "obs-drop" && e.status === "edited"));
    const lastDrop = dropObserved.at(-1);
    assert.equal(lastDrop.pastedText, "帮我检查一下配置");
    assert.equal(lastDrop.editedText, "帮我检查一下 Gemini 配置");

    // 3. 同一句分两步修改，onObserved 始终以最初 pastedText 为基线对比最终稿
    const multiObserved = [];
    let multiStage = 0;
    const multiTracker = createEditTracker({
      readContext: async () => {
        multiStage += 1;
        if (multiStage === 1) return { app: "Code.exe", title: "对话", before: "请章伟看看次时代方案" };
        if (multiStage <= 6) return { app: "Code.exe", title: "对话", before: "请张伟看看次时代方案" };
        return { app: "Code.exe", title: "对话", before: "请张伟看看次世代方案" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "private" }),
      keyOf: () => null,
      vocabulary: makeMemoryVocab(),
      onObserved: (evt) => multiObserved.push(evt),
      log: quiet,
      timings: { ...FAST, noEditTimeoutMs: 200, maxWindowMs: 300 },
    });
    multiTracker.track({ audioId: "obs-multi", text: "请章伟看看次时代方案" });
    await new Promise((r) => setTimeout(r, 160));
    const finalMulti = multiObserved.filter((e) => e.status === "edited").at(-1);
    assert.equal(finalMulti.pastedText, "请章伟看看次时代方案");
    assert.equal(finalMulti.editedText, "请张伟看看次世代方案");

    // 4. 无法读到目标输入框基线时上报 missed
    const missedObserved = [];
    const missedTracker = createEditTracker({
      readContext: async () => ({ app: "Weixin.exe", title: "微信", before: "" }),
      isEnabled: () => true,
      currentRoute: () => ({ mode: "local" }),
      keyOf: () => null,
      vocabulary: makeMemoryVocab(),
      onObserved: (evt) => missedObserved.push(evt),
      log: quiet,
      timings: FAST,
    });
    missedTracker.track({ audioId: "obs-miss", text: "微信里读不到输入框" });
    await new Promise((r) => setTimeout(r, 90));
    assert.deepEqual(
      missedObserved.map((e) => ({ audioId: e.audioId, status: e.status })),
      [{ audioId: "obs-miss", status: "missed" }],
    );

    // 5. 改完错词后未等 idle 就继续续写长句并回车发送：保留已捕获的 edited，不误报 clean
    const contObserved = [];
    let contStage = 0;
    const contTracker = createEditTracker({
      readContext: async () => {
        contStage += 1;
        if (contStage === 1) return { app: "Code.exe", title: "对话", before: "用 Leo 写" };
        if (contStage === 2) return { app: "Code.exe", title: "对话", before: "用 Neon 写" };
        if (contStage === 3)
          return {
            app: "Code.exe",
            title: "对话",
            before: "用 Neon 写，顺便把后面一整段新需求也加上去测试一下超长续写",
          };
        return { app: "Code.exe", title: "对话", before: "" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "local" }),
      keyOf: () => null,
      vocabulary: makeMemoryVocab(),
      onObserved: (evt) => contObserved.push(evt),
      log: quiet,
      timings: FAST,
    });
    contTracker.track({ audioId: "obs-cont", text: "用 Leo 写", asrText: "用 Leo 写" });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(contObserved.at(-1)?.status, "edited");
    assert.equal(contObserved.at(-1)?.editedText, "用 Neon 写");

    // 6. idle 结算 edited 后用户 Ctrl+Z 撤销回原样再切窗：应覆盖上报 clean
    const revertObserved = [];
    let revStage = 0;
    const revTracker = createEditTracker({
      readContext: async () => {
        revStage += 1;
        if (revStage === 1) return { app: "Code.exe", title: "对话", before: "用 Leo 写" };
        if (revStage <= 5) return { app: "Code.exe", title: "对话", before: "用 Neon 写" };
        if (revStage <= 7) return { app: "Code.exe", title: "对话", before: "用 Leo 写" };
        return { app: "Chrome.exe", title: "网页", before: "" };
      },
      isEnabled: () => true,
      currentRoute: () => ({ mode: "local" }),
      keyOf: () => null,
      vocabulary: makeMemoryVocab(),
      onObserved: (evt) => revertObserved.push(evt),
      log: quiet,
      timings: { ...FAST, noEditTimeoutMs: 250, maxWindowMs: 350 },
    });
    revTracker.track({ audioId: "obs-rev", text: "用 Leo 写", asrText: "用 Leo 写" });
    await new Promise((r) => setTimeout(r, 180));
    assert.equal(revertObserved[0]?.status, "edited");
    assert.equal(revertObserved.at(-1)?.status, "clean");
  });
});
