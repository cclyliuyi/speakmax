import { budgetLength, fitTerms, PROMPT_VOCABULARY } from "./support.mjs";
import { normalizeTerm, termKey } from "./terms.mjs";

// 动态上下文热词排序：只在第一跳（尤其是热词上限只有 120–1200 字的本机 ASR 模型）使用，
// 按用户当前窗口、光标前后文字与自适应领域亲和画像，从个人词典里挑出当下最可能说到的词排进热词窗口；
// 第二跳整理大模型继续使用只追加（stable）词表顺序，确保提示词前缀完全稳定以命中 prompt cache。

const LATIN_TOKENS = /[A-Za-z0-9][A-Za-z0-9._+-]{1,}/g;
const HAN_CHAR = /^\p{Script=Han}$/u;
const APP_EXT = /\.(exe|app|bin|bat|cmd|sh)$/i;
const TITLE_NOISE_TOKENS = new Set(["exe", "app", "doc", "docx", "pdf", "txt", "md", "xlsx", "pptx", "html"]);

const TECH_CONTEXT_HINTS =
  /(code|vscode|antigravity|windsurf|cursor|github|gitlab|terminal|claude|gemini|deepseek|openai|anthropic|python|node|electron|typescript|llm|agent|api|prompt|大模型|智能体|代码|仓库|模型)/i;
const RF_CONTEXT_HINTS =
  /(天线|射频|微波|电磁|超表面|相控阵|雷达|波束|极化|驻电|驻波|馈电|仿真|hfss|cst|matlab|feko|ads|metasurface|rf|mmwave|s11|s21)/i;

const HAS_ALPHA = /[A-Za-z]/;

/**
 * 从当前进程名与窗口标题提取去噪的领域特征词元，用于跨行业自适应领域热词画像学习与匹配。
 * @param {{ app?: string, title?: string } | null | undefined} context
 * @returns {string[]}
 */
export function extractWindowTokens(context) {
  if (!context || typeof context !== "object") return [];
  const tokens = new Set();

  if (typeof context.app === "string" && context.app.trim()) {
    const base = context.app.trim().split(/[\\/]/).pop()?.replace(APP_EXT, "").trim().toLowerCase();
    if (base && base.length >= 2) tokens.add(`app:${base}`);
  }

  if (typeof context.title === "string" && context.title.trim()) {
    const lowerTitle = context.title.toLowerCase();
    for (const raw of lowerTitle.match(LATIN_TOKENS) ?? []) {
      const clean = raw.replace(/^[._+-]+|[._+-]+$/g, "");
      if (clean.length >= 2 && !/^\d+$/.test(clean) && !TITLE_NOISE_TOKENS.has(clean)) {
        tokens.add(clean);
      }
    }
    const chars = [...lowerTitle];
    for (let i = 0; i < chars.length - 1; i += 1) {
      if (HAN_CHAR.test(chars[i]) && HAN_CHAR.test(chars[i + 1])) {
        tokens.add(chars[i] + chars[i + 1]);
      }
    }
  }

  return [...tokens].slice(0, 32);
}

function extractContextSignals(context) {
  const joined = [context?.app, context?.title, context?.before, context?.selected, context?.after]
    .filter((v) => typeof v === "string" && v.length > 0)
    .join("\n");
  const lower = joined.toLowerCase();
  const asciiTokens = new Set((lower.match(LATIN_TOKENS) ?? []).filter((tok) => tok.length >= 2));

  const cjkBigrams = new Set();
  const chars = [...lower];
  for (let i = 0; i < chars.length - 1; i += 1) {
    if (HAN_CHAR.test(chars[i]) && HAN_CHAR.test(chars[i + 1])) {
      cjkBigrams.add(chars[i] + chars[i + 1]);
    }
  }

  return {
    lower,
    asciiTokens,
    cjkBigrams,
    windowTokens: extractWindowTokens(context),
    isTechContext: TECH_CONTEXT_HINTS.test(joined),
    isRfContext: RF_CONTEXT_HINTS.test(joined),
  };
}

function scoreAffinity(term, normalizedKey, windowTokens, affinity) {
  if (!affinity || windowTokens.length === 0) return 0;
  const profile = affinity[normalizedKey] ?? affinity[term];
  if (!profile || typeof profile !== "object") return 0;

  let appScore = 0;
  let titleScore = 0;
  for (const token of windowTokens) {
    const count = Number(profile[token] ?? 0);
    if (!Number.isFinite(count) || count <= 0) continue;
    if (token.startsWith("app:")) {
      appScore = Math.max(appScore, Math.min(45, Math.round(22 * Math.log2(count + 1))));
    } else {
      titleScore += Math.min(35, 18 * Math.min(2, count));
    }
  }
  return appScore + Math.min(65, titleScore);
}

function scoreTerm(term, signals, targetKeys, affinity) {
  let score = 0;
  const lowerTerm = term.toLowerCase();
  const normalizedKey = termKey(normalizeTerm(term));

  // 1. 当前窗口或光标周围原文直接出现该词
  if (signals.lower && lowerTerm.length >= 2 && signals.lower.includes(lowerTerm)) {
    score += 100;
  }

  // 2. 词内英文单词或中文双字切片与上下文重叠
  if (signals.lower) {
    let overlap = 0;
    const latin = lowerTerm.match(LATIN_TOKENS) ?? [];
    for (const token of latin) {
      if (signals.asciiTokens.has(token)) overlap += 30;
    }
    const chars = [...lowerTerm];
    for (let i = 0; i < chars.length - 1; i += 1) {
      if (HAN_CHAR.test(chars[i]) && HAN_CHAR.test(chars[i + 1])) {
        if (signals.cjkBigrams.has(chars[i] + chars[i + 1])) overlap += 30;
      }
    }
    score += Math.min(90, overlap);
  }

  // 3. 自适应领域热词画像（任意行业的应用/窗口专属词亲和度）+ 冷启动启发式加权
  score += scoreAffinity(term, normalizedKey, signals.windowTokens, affinity);
  if (signals.isTechContext && HAS_ALPHA.test(term)) {
    score += 15;
  }
  if (signals.isRfContext && RF_CONTEXT_HINTS.test(term)) {
    score += 20;
  }

  // 4. 历史易错映射的目标词（用户曾经手动改对过的高频易错词）
  if (targetKeys.has(normalizedKey)) {
    score += 40;
  }

  return score;
}

function splitPinnedWithBudget(terms, { pinnedTop, budgetChars, maxPinnedChars, pinnedBudgetRatio }) {
  const maxCount = Math.max(0, Math.min(pinnedTop, terms.length));
  const charCap =
    maxPinnedChars ??
    (Number.isFinite(budgetChars) && budgetChars > 0
      ? Math.max(16, Math.floor(budgetChars * pinnedBudgetRatio))
      : Number.POSITIVE_INFINITY);

  if (!Number.isFinite(charCap)) {
    return { pinned: terms.slice(0, maxCount), tail: terms.slice(maxCount) };
  }

  const hardMax = Number.isFinite(budgetChars) && budgetChars > 0 ? budgetChars : Number.POSITIVE_INFINITY;
  const pinned = [];
  let chars = 0;
  let index = 0;
  while (index < terms.length && pinned.length < maxCount) {
    const term = terms[index];
    const added = budgetLength(term) + (pinned.length > 0 ? 1 : 0);
    if (chars + added > charCap && !(pinned.length === 0 && added <= hardMax && added <= charCap * 2)) {
      break;
    }
    pinned.push(term);
    chars += added;
    index += 1;
  }
  return { pinned, tail: terms.slice(index) };
}

/**
 * 结合当前光标上下文、自适应领域亲和画像与易错映射目标词对词典动态重排（仅用于第一跳本机/云端 ASR 选词）。
 * 置顶区受条数上限（默认 20）与热词总字符预算占比（默认 25%）双重约束，防止长词组挤占动态上下文空间。
 * @param {readonly string[]} terms 个人词典全集（按活跃度排序）
 * @param {object | null | undefined} context 当前聚焦窗口/光标上下文
 * @param {{
 *   pinnedTop?: number,
 *   budgetChars?: number | null,
 *   maxPinnedChars?: number | null,
 *   pinnedBudgetRatio?: number,
 *   correctionTargets?: readonly string[],
 *   affinity?: Record<string, Record<string, number>> | null,
 * }} [options]
 * @returns {string[]}
 */
export function rankVocabularyForContext(
  terms,
  context = null,
  {
    pinnedTop = 20,
    budgetChars = null,
    maxPinnedChars = null,
    pinnedBudgetRatio = 0.25,
    correctionTargets = [],
    affinity = null,
  } = {},
) {
  if (!Array.isArray(terms) || terms.length === 0) return [];
  const hasContext =
    context &&
    typeof context === "object" &&
    Boolean(context.app || context.title || context.before || context.selected || context.after);
  const hasAffinity = Boolean(affinity && typeof affinity === "object" && Object.keys(affinity).length > 0);
  if (!hasContext && correctionTargets.length === 0 && !hasAffinity) return [...terms];

  const { pinned, tail } = splitPinnedWithBudget(terms, {
    pinnedTop,
    budgetChars,
    maxPinnedChars,
    pinnedBudgetRatio,
  });
  if (tail.length <= 1) return [...pinned, ...tail];

  const signals = extractContextSignals(context ?? {});
  const targetKeys = new Set(correctionTargets.map((t) => termKey(normalizeTerm(t))).filter(Boolean));

  const ranked = tail
    .map((term, index) => ({ term, index, score: scoreTerm(term, signals, targetKeys, affinity) }))
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index))
    .map(({ term }) => term);

  return [...pinned, ...ranked];
}

/**
 * 为第二跳大模型生成稳定保缓存的提示词词表：
 * - 词典未超上限时严格按只追加（stableTerms）顺序输出，保证提权旧词与尾部加新词都不打碎 Prompt Cache 前缀；
 * - 词典超出 600 词/6000 字上限时，先按活跃词典挑出本轮入选集，再按 stableTerms 相对创建顺序排列。
 * @param {readonly string[]} activeTerms
 * @param {readonly string[] | null | undefined} [stableTerms]
 * @param {ReturnType<import("./support.mjs").vocabularySupport>} [support]
 * @returns {string[]}
 */
export function orderTermsForPrompt(activeTerms = [], stableTerms = null, support = PROMPT_VOCABULARY) {
  if (!stableTerms || stableTerms.length === 0) return fitTerms(activeTerms, support);
  if (!activeTerms || activeTerms.length === 0) return fitTerms(stableTerms, support);

  const pickedActive = fitTerms(activeTerms, support);
  if (pickedActive.length === activeTerms.length && stableTerms.length === activeTerms.length) {
    return fitTerms(stableTerms, support);
  }
  const allowedKeys = new Set(pickedActive.map((t) => termKey(normalizeTerm(t))));
  const ordered = stableTerms.filter((t) => allowedKeys.has(termKey(normalizeTerm(t))));
  return fitTerms(ordered.length > 0 ? ordered : pickedActive, support);
}
