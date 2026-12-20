import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { hasImeApostrophePinyin, stripUiNoiseSuffix } from "../vocabulary/learn.mjs";
import { fuzzyPinyin, toPinyinSyllables } from "../vocabulary/phonetics.mjs";
import { replaceFile } from "./vocabulary.mjs";

// 听写识别准确率与错词诊断日志（本机 data/quality-log.jsonl，追加写、按 audioId 去重）：
// 1. 记录每次可观测听写的结果：clean（免改）、edited（手动修改，含一跳原文/二跳成品/手改终稿与逐处归因）、
//    missed（目标应用无法读出输入框基线，如实计数、绝不混入分母虚高准确率）；
// 2. 自动把每处改动归因到具体环节（asr / polish_drop / polish_alter / polish_extra / both / unknown）
//    与易错词类（english_tech / chinese_homophone / number_unit / chinese_term / punctuation）；
// 3. 汇总字词准确率、整句免改率、润色漏词次数、词类分布、高频错词对与结构化诊断结论，供首页展示和后续按 log 调优。

const MAX_PASTED_LENGTH = 600;
const MAX_REWRITE_RATIO = 0.72;
const MAX_STORED_RECORDS = 2000;
const COMPACT_LINE_THRESHOLD = 2500;
const MAX_TEXT_SNIPPET = 1000;

const PUNCT_OR_SPACE = /[\s\p{P}\p{S}]+/gu;
// 小数点、负号/正号、时间冒号、百分号与货币符号在数字上下文中决定数值语义，绝不能按纯标点剥离
const SEMANTIC_NUMERIC_SYMBOL = /(?<=\d)\.(?=\d)|(?<![\w\d.-])[+-](?=\d)|(?<=\d):(?=\d)|(?<=\d)%|[¥$€£](?=\d)/g;
const NUMERIC_SYMBOL_CHAR = /^[.+-:%¥$€£]+$/;
const HAN_CHAR = /^\p{Script=Han}$/u;
const HAS_HAN = /\p{Script=Han}/u;
const HAS_ALPHA = /[A-Za-z]/;
const HAS_DIGIT = /\d/;
const TECH_CHAR = /[A-Za-z0-9._+-]/;
const CJK_BOUNDARY_CHARS = new Set(
  "的了是在和与跟给把被让向对从到去来就都也还又再很太更最不没别要会能可想说看听写做用将同及或但而并却只先刚已正曾那这你我他她它们谁哪什怎吗呢吧啊呀哦嗯请您咱",
);

const normalizeLineEndings = (text) => String(text ?? "").replace(/\r\n?/g, "\n");
function stripIgnored(text) {
  const placeholders = [];
  const guarded = String(text ?? "").replace(SEMANTIC_NUMERIC_SYMBOL, (match) => {
    const token = `\uE000${placeholders.length}\uE001`;
    placeholders.push(match);
    return token;
  });
  return guarded.replace(PUNCT_OR_SPACE, "").replace(/\uE000(\d+)\uE001/g, (_, idx) => placeholders[Number(idx)]);
}
const normForSearch = (text) => stripIgnored(String(text ?? "").normalize("NFKC")).toLowerCase();

function editDistance(a, b) {
  const x = [...a];
  const y = [...b];
  const m = x.length;
  const n = y.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    const curr = new Array(n + 1);
    curr[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = curr;
  }
  return prev[n];
}

/** 基于最长公共子序列计算前后文本的差异区间，返回 { from, to, aStart, aEnd, bStart, bEnd }[]（码点下标） */
function diffSpans(before, after) {
  const a = [...before];
  const b = [...after];
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      ops.push({ equal: true, aIdx: i, bIdx: j });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ equal: false, del: a[i], ins: "", aIdx: i, bIdx: j });
      i += 1;
    } else {
      ops.push({ equal: false, del: "", ins: b[j], aIdx: i, bIdx: j });
      j += 1;
    }
  }
  while (i < m) {
    ops.push({ equal: false, del: a[i], ins: "", aIdx: i, bIdx: j });
    i += 1;
  }
  while (j < n) {
    ops.push({ equal: false, del: "", ins: b[j], aIdx: i, bIdx: j });
    j += 1;
  }

  const spans = [];
  let cur = null;
  for (const op of ops) {
    if (op.equal) {
      if (cur) {
        spans.push(cur);
        cur = null;
      }
      continue;
    }
    if (!cur) {
      cur = {
        from: op.del,
        to: op.ins,
        aStart: op.aIdx,
        aEnd: op.del ? op.aIdx + 1 : op.aIdx,
        bStart: op.bIdx,
        bEnd: op.ins ? op.bIdx + 1 : op.bIdx,
      };
    } else {
      cur.from += op.del;
      cur.to += op.ins;
      if (op.del) cur.aEnd = op.aIdx + 1;
      if (op.ins) cur.bEnd = op.bIdx + 1;
    }
  }
  if (cur) spans.push(cur);
  return spans;
}

/** 统计 needle 在 haystack 中的非重叠出现次数 */
function countOccurrences(haystack, needle) {
  if (!haystack || !needle) return 0;
  let count = 0;
  let pos = haystack.indexOf(needle, 0);
  while (pos !== -1) {
    count += 1;
    pos = haystack.indexOf(needle, pos + needle.length);
  }
  return count;
}

/** 将局部改动向左/右扩展到完整英文/数字词或紧凑中文词（仅当改动本身含英文/数字时才沿 TECH_CHAR 扩展，避免吞掉紧邻英文词） */
function expandSpan(span, aChars, bChars, { forceTech = false } = {}) {
  let { aStart, aEnd, bStart, bEnd } = span;
  const selfHasTech = forceTech || /[A-Za-z0-9]/.test(span.from) || /[A-Za-z0-9]/.test(span.to);

  if (selfHasTech) {
    while (aStart > 0 && TECH_CHAR.test(aChars[aStart - 1])) aStart -= 1;
    while (aEnd < aChars.length && TECH_CHAR.test(aChars[aEnd])) aEnd += 1;
    while (bStart > 0 && TECH_CHAR.test(bChars[bStart - 1])) bStart -= 1;
    while (bEnd < bChars.length && TECH_CHAR.test(bChars[bEnd])) bEnd += 1;
  }

  // 单字中文替换时，若左右紧邻非虚词汉字且前后文本对应位置相同，各扩 1 字还原词上下文（如 电路元→电流元）
  const rawFrom = aChars.slice(aStart, aEnd).join("");
  const rawTo = bChars.slice(bStart, bEnd).join("");
  if (
    rawFrom.length > 0 &&
    rawTo.length > 0 &&
    [...rawFrom].every((c) => HAN_CHAR.test(c)) &&
    [...rawTo].every((c) => HAN_CHAR.test(c)) &&
    [...rawFrom].length <= 2 &&
    [...rawTo].length <= 2
  ) {
    if (
      aStart > 0 &&
      bStart > 0 &&
      aChars[aStart - 1] === bChars[bStart - 1] &&
      HAN_CHAR.test(aChars[aStart - 1]) &&
      !CJK_BOUNDARY_CHARS.has(aChars[aStart - 1])
    ) {
      aStart -= 1;
      bStart -= 1;
    }
    if (
      aEnd < aChars.length &&
      bEnd < bChars.length &&
      aChars[aEnd] === bChars[bEnd] &&
      HAN_CHAR.test(aChars[aEnd]) &&
      !CJK_BOUNDARY_CHARS.has(aChars[aEnd])
    ) {
      aEnd += 1;
      bEnd += 1;
    }
  }

  return {
    from: aChars.slice(aStart, aEnd).join("").trim(),
    to: bChars.slice(bStart, bEnd).join("").trim(),
  };
}

/**
 * 检查一段新增文字是否属于“一跳 asrText 里原本有、二跳整理后被漏掉/截断”的内容：
 * 严格要求该片段或多数核心词元在 asrText 中的出现次数高于 pastedText，避免把文中已有重复词的续写误判为漏词。
 */
function wasDroppedFromAsr(addedText, pastedText, asrText) {
  const normAsr = normForSearch(asrText);
  const normPasted = normForSearch(pastedText);
  const normAdded = normForSearch(addedText);
  if (!normAsr || normAdded.length === 0) return false;
  if (countOccurrences(normAsr, normAdded) > countOccurrences(normPasted, normAdded)) return true;

  const tokens = String(addedText).match(/[A-Za-z0-9._+-]{2,}|\p{Script=Han}{2,}/gu) ?? [];
  if (tokens.length === 0) return false;
  let dropped = 0;
  for (const tok of tokens) {
    const nt = normForSearch(tok);
    if (nt && countOccurrences(normAsr, nt) > countOccurrences(normPasted, nt)) {
      dropped += 1;
    }
  }
  return dropped > 0 && dropped >= Math.ceil(tokens.length * 0.6);
}

/**
 * 按贴字前后锚点从当前输入框提取本次粘贴段对应的当前文本（不做续写或改写比过滤，用于判断是否撤销回原样）。
 */
export function extractAnchoredSegment(beforeText, currentText, afterText = "") {
  const current = normalizeLineEndings(currentText);
  const before = normalizeLineEndings(beforeText);
  const after = normalizeLineEndings(afterText);
  if (current.trim() === "") return null;

  const anchor = before.slice(-40);
  let regionStart = 0;
  if (anchor.length > 0) {
    const pos = current.lastIndexOf(anchor);
    if (pos !== -1) {
      regionStart = pos + anchor.length;
    } else if (anchor.length >= 6) {
      const sub = anchor.slice(-6);
      const subPos = current.lastIndexOf(sub);
      if (subPos !== -1) regionStart = subPos + sub.length;
      else return null;
    } else {
      return null;
    }
  }

  let regionEnd = current.length;
  const tailAnchor = after.slice(0, 40);
  if (tailAnchor.length >= 2) {
    const tailPos = current.indexOf(tailAnchor, regionStart);
    if (tailPos !== -1) regionEnd = tailPos;
  }

  return stripUiNoiseSuffix(current.slice(regionStart, regionEnd)).trim();
}

/**
 * 对当前输入框里锚定段落的修改状态分类：
 * - `{ status: "edited", text }`: 有效修改；
 * - `{ status: "major_rewrite" }`: 改动幅度超过 72% 且非漏词补回（不应被外层误算作免改 clean）；
 * - `{ status: "ignored" }`: 未修改、正常末尾续写或输入法拼音中间态。
 */
export function classifyObservedEdit(beforeText, pastedText, currentText, afterText = "", asrText = null) {
  const pasted = normalizeLineEndings(pastedText).trim();
  if (pasted.length < 2 || pasted.length > MAX_PASTED_LENGTH) return { status: "ignored" };

  const editedSegment = extractAnchoredSegment(beforeText, currentText, afterText);
  if (!editedSegment || editedSegment === pasted) return { status: "ignored" };

  // 去标点/空白后检查是否属于末尾续写（兼容“把句末句号改成逗号再接着往下打字”的常见操作）
  const pastedContent = stripIgnored(pasted);
  const editedContent = stripIgnored(editedSegment);
  if (pastedContent && editedContent.startsWith(pastedContent) && editedContent.length > pastedContent.length) {
    const addedTail = editedSegment.startsWith(pasted)
      ? editedSegment.slice(pasted.length).trim()
      : editedContent.slice(pastedContent.length);
    if (!wasDroppedFromAsr(addedTail, pasted, asrText)) {
      return { status: "ignored" };
    }
  }

  const maxLen = Math.max([...pasted].length, [...editedSegment].length);
  const ratio = editDistance(pasted, editedSegment) / maxLen;
  if (ratio > MAX_REWRITE_RATIO) {
    const added =
      pastedContent && editedContent.startsWith(pastedContent) ? editedContent.slice(pastedContent.length) : "";
    if (!added || !wasDroppedFromAsr(added, pasted, asrText)) return { status: "major_rewrite" };
  }

  const spans = diffSpans(pasted, editedSegment);
  if (spans.some((s) => hasImeApostrophePinyin(s.to))) return { status: "ignored" };
  return { status: "edited", text: editedSegment };
}

/**
 * 从当前输入框文字里定位用户针对本次贴入段落的修改结果（供准确率与错词诊断使用）。
 * 与词典学习不同，这里会保留纯补词（整理漏词）、纯删词与纯标点微调，但仍排除正常的末尾续写新句（含先改句末标点再续写）与拼音组合中间态。
 * @returns {string | null} 编辑后的对应段落文本；无有效编辑、大幅重写或属于续写新句时返回 null
 */
export function locateObservedEdit(beforeText, pastedText, currentText, afterText = "", asrText = null) {
  const classified = classifyObservedEdit(beforeText, pastedText, currentText, afterText, asrText);
  return classified.status === "edited" ? classified.text : null;
}

function isChineseHomophoneEdit(fromText, toText) {
  const f = stripIgnored(fromText);
  const t = stripIgnored(toText);
  if (!f || !t || HAS_ALPHA.test(f) || HAS_ALPHA.test(t) || HAS_DIGIT.test(f) || HAS_DIGIT.test(t)) return false;
  if (!HAS_HAN.test(f) || !HAS_HAN.test(t)) return false;
  const sf = toPinyinSyllables(f);
  const st = toPinyinSyllables(t);
  if (sf.length === 0 || sf.length !== st.length) return false;
  let close = 0;
  let exactOrFuzzy = 0;
  for (let i = 0; i < sf.length; i += 1) {
    const ff = fuzzyPinyin(sf[i]);
    const ft = fuzzyPinyin(st[i]);
    if (ff === ft) {
      exactOrFuzzy += 1;
      close += 1;
    } else if (ff[0] && ff[0] === ft[0]) {
      // 同声母近音（如 lu/liu、hua/huan）
      close += 1;
    } else if ((ff.startsWith("l") && ft.startsWith("n")) || (ff.startsWith("n") && ft.startsWith("l"))) {
      close += 1;
    }
  }
  return close === sf.length && (exactOrFuzzy > 0 || sf.length >= 2);
}

function classifyCategory(fromText, toText, kind) {
  if (kind === "punctuation") return "punctuation";
  const combined = `${fromText} ${toText}`;
  if (HAS_DIGIT.test(combined) && !HAS_ALPHA.test(fromText) && !HAS_ALPHA.test(toText)) {
    return "number_unit";
  }
  if (HAS_DIGIT.test(combined) && /^[\d.%+-]+$/.test(stripIgnored(toText) || stripIgnored(fromText))) {
    return "number_unit";
  }
  if (HAS_ALPHA.test(combined)) return "english_tech";
  if (kind === "replace" && isChineseHomophoneEdit(fromText, toText)) return "chinese_homophone";
  return "chinese_term";
}

function attributeHop({ kind, from, to, pastedText, asrText }) {
  const normAsr = normForSearch(asrText);
  if (!normAsr) return "unknown";
  const normFrom = normForSearch(from);
  const normTo = normForSearch(to);

  if (kind === "restore") {
    // 仅当新增内容确实存在于一跳 asrText 中时，才能确定归因为二跳整理漏词；
    // 否则无法仅凭文本区分“ASR 漏词”还是“用户事后主动补充新词”，归入 unknown 避免虚增一跳错词。
    return wasDroppedFromAsr(to, pastedText, asrText) ? "polish_drop" : "unknown";
  }
  if (kind === "delete") {
    return normFrom && !normAsr.includes(normFrom) ? "polish_extra" : "asr";
  }
  if (kind === "replace") {
    const hasWrong = Boolean(normFrom && normAsr.includes(normFrom));
    const hasRight = Boolean(normTo && normAsr.includes(normTo));
    if (hasRight && !hasWrong) return "polish_alter";
    if (hasWrong && !hasRight) return "asr";
    if (!hasWrong && !hasRight) return "both";
    return "unknown";
  }
  return "unknown";
}

/**
 * 分析单次听写的修改明细、字词准确率、环节归因与词类分类。
 * @param {{ pastedText: string, editedText: string, asrText?: string | null }} input
 */
export function analyzeEdit({ pastedText, editedText, asrText = null }) {
  const pasted = normalizeLineEndings(pastedText).trim();
  const edited = normalizeLineEndings(editedText).trim();
  const pastedContent = stripIgnored(pasted);
  const editedContent = stripIgnored(edited);

  if (pastedContent === editedContent) {
    return {
      pastedLen: [...pastedContent].length,
      editedLen: [...editedContent].length,
      editDist: 0,
      charAccuracy: 1,
      punctuationOnly: true,
      changes: [{ kind: "punctuation", hop: "unknown", category: "punctuation", from: "", to: "" }],
    };
  }

  const aChars = [...pasted];
  const bChars = [...edited];
  const rawSpans = diffSpans(pasted, edited);
  const changes = [];
  const seenKey = new Set();

  for (const span of rawSpans) {
    const rawFromContent = stripIgnored(span.from);
    const rawToContent = stripIgnored(span.to);
    const isNumericSymbolEdit =
      !rawFromContent &&
      !rawToContent &&
      ((NUMERIC_SYMBOL_CHAR.test(span.from.trim()) &&
        ((span.aStart > 0 && /\d/.test(aChars[span.aStart - 1])) ||
          (span.aEnd < aChars.length && /\d/.test(aChars[span.aEnd])))) ||
        (NUMERIC_SYMBOL_CHAR.test(span.to.trim()) &&
          ((span.bStart > 0 && /\d/.test(bChars[span.bStart - 1])) ||
            (span.bEnd < bChars.length && /\d/.test(bChars[span.bEnd])))));
    if (!rawFromContent && !rawToContent && !isNumericSymbolEdit) continue;

    let kind;
    let from;
    let to;
    if (isNumericSymbolEdit) {
      kind = "replace";
      ({ from, to } = expandSpan(span, aChars, bChars, { forceTech: true }));
    } else if (rawFromContent && rawToContent) {
      kind = "replace";
      ({ from, to } = expandSpan(span, aChars, bChars));
    } else if (rawToContent) {
      // 仅当新增字符本身是英文/数字且贴着已有英文/数字词补漏（如 Neo→Neon、Githb→GitHub）时，才归为 replace
      const touchesTech =
        /^[A-Za-z0-9._+-]+$/.test(rawToContent) &&
        ((span.bStart > 0 && TECH_CHAR.test(bChars[span.bStart - 1])) ||
          (span.bEnd < bChars.length && TECH_CHAR.test(bChars[span.bEnd])));
      if (touchesTech) {
        kind = "replace";
        ({ from, to } = expandSpan(span, aChars, bChars));
      } else {
        kind = "restore";
        from = "";
        to = span.to.trim();
      }
    } else {
      const touchesTech =
        /^[A-Za-z0-9._+-]+$/.test(rawFromContent) &&
        ((span.aStart > 0 && TECH_CHAR.test(aChars[span.aStart - 1])) ||
          (span.aEnd < aChars.length && TECH_CHAR.test(aChars[span.aEnd])));
      if (touchesTech) {
        kind = "replace";
        ({ from, to } = expandSpan(span, aChars, bChars));
      } else {
        kind = "delete";
        from = span.from.trim();
        to = "";
      }
    }

    const dedupe = `${kind}:${from}→${to}`;
    if (seenKey.has(dedupe)) continue;
    seenKey.add(dedupe);

    const hop = attributeHop({ kind, from, to, pastedText: pasted, asrText });
    const category = classifyCategory(from, to, kind);
    changes.push({
      kind,
      hop,
      category,
      from: from.slice(0, 48),
      to: to.slice(0, 48),
    });
  }

  const dist = editDistance(pastedContent, editedContent);
  const baseLen = Math.max(1, [...pastedContent].length, [...editedContent].length);
  const charAccuracy = Math.max(0, Math.round((1 - dist / baseLen) * 1000) / 1000);

  return {
    pastedLen: [...pastedContent].length,
    editedLen: [...editedContent].length,
    editDist: dist,
    charAccuracy,
    punctuationOnly: false,
    changes,
  };
}

function localDayStart(date, daysBack = 0) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysBack).getTime();
}

function summarizeBucket(records) {
  let tracked = 0;
  let missed = 0;
  let clean = 0;
  let edited = 0;
  let punctuationOnlyCount = 0;
  let totalChars = 0;
  let totalEditDist = 0;
  let totalChanges = 0;

  const byHop = {
    asr: 0,
    polish_drop: 0,
    polish_alter: 0,
    polish_extra: 0,
    both: 0,
    unknown: 0,
  };
  const categoryCounts = new Map();
  const mistakeMap = new Map();
  const recentEdits = [];

  for (const rec of records) {
    if (rec.status === "missed") {
      missed += 1;
      continue;
    }
    tracked += 1;
    const pastedLen = Math.max(0, Number(rec.pastedLen) || 0);
    const editedLen = Math.max(0, Number(rec.editedLen) || 0);
    totalChars += Math.max(pastedLen, editedLen);

    if (rec.status === "clean") {
      clean += 1;
      continue;
    }

    if (rec.punctuationOnly) {
      punctuationOnlyCount += 1;
      clean += 1;
      categoryCounts.set("punctuation", (categoryCounts.get("punctuation") ?? 0) + 1);
      continue;
    }

    edited += 1;
    totalEditDist += Math.max(0, Number(rec.editDist) || 0);
    const changes = Array.isArray(rec.changes) ? rec.changes : [];
    if (changes.length > 0) {
      recentEdits.push({
        audioId: rec.audioId,
        ts: rec.ts,
        app: rec.app ?? null,
        changes: changes.slice(0, 4),
      });
    }
    for (const ch of changes) {
      if (ch.kind === "punctuation") {
        categoryCounts.set("punctuation", (categoryCounts.get("punctuation") ?? 0) + 1);
        continue;
      }
      totalChanges += 1;
      const hop = Object.hasOwn(byHop, ch.hop) ? ch.hop : "unknown";
      byHop[hop] += 1;
      const cat = ch.category || "chinese_term";
      categoryCounts.set(cat, (categoryCounts.get(cat) ?? 0) + 1);

      const key = `${ch.kind}|${(ch.from ?? "").toLowerCase()}|${(ch.to ?? "").toLowerCase()}`;
      const existing = mistakeMap.get(key);
      if (existing) {
        existing.count += 1;
        if (rec.ts > existing.lastTs) existing.lastTs = rec.ts;
      } else {
        mistakeMap.set(key, {
          kind: ch.kind,
          hop,
          category: cat,
          from: ch.from ?? "",
          to: ch.to ?? "",
          count: 1,
          lastTs: rec.ts ?? "",
        });
      }
    }
  }

  const exactRate = tracked > 0 ? Math.round((clean / tracked) * 1000) / 1000 : null;
  const charAccuracy =
    tracked > 0 && totalChars > 0 ? Math.max(0, Math.round((1 - totalEditDist / totalChars) * 1000) / 1000) : null;
  const editRate =
    tracked > 0 && totalChars > 0 ? Math.min(1, Math.round((totalEditDist / totalChars) * 1000) / 1000) : null;
  const coverageRate = tracked + missed > 0 ? Math.round((tracked / (tracked + missed)) * 1000) / 1000 : null;

  const totalCategoryEvents = [...categoryCounts.values()].reduce((sum, count) => sum + count, 0);

  const byCategory = [...categoryCounts.entries()]
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([id, count]) => ({
      id,
      count,
      share: Math.round((count / Math.max(1, totalCategoryEvents)) * 1000) / 1000,
    }));

  const topMistakes = [...mistakeMap.values()]
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : b.lastTs.localeCompare(a.lastTs)))
    .slice(0, 6)
    .map(({ lastTs: _ignore, ...item }) => item);

  const polishIssues = byHop.polish_drop + byHop.polish_alter + byHop.polish_extra;
  const topContentCategory = byCategory.find((c) => c.id !== "punctuation") ?? null;
  const hopEntries = [
    ["asr", byHop.asr],
    ["polish_drop", byHop.polish_drop],
    ["polish_alter", byHop.polish_alter],
    ["polish_extra", byHop.polish_extra],
    ["both", byHop.both],
  ]
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1]);
  const topHopEntry = hopEntries[0] ?? null;

  let diagnosisState = "empty";
  if (tracked > 0 && totalChanges === 0) {
    diagnosisState = punctuationOnlyCount > 0 ? "punct_only" : "perfect";
  } else if (tracked > 0 && tracked < 5) {
    diagnosisState = "low_sample";
  } else if (tracked >= 5) {
    diagnosisState = topHopEntry ? "analyzed" : "analyzed_single_hop";
  }

  return {
    tracked,
    missed,
    clean,
    edited,
    punctuationOnlyCount,
    exactRate,
    charAccuracy,
    editRate,
    coverageRate,
    totalChanges,
    polishIssues,
    byHop,
    byCategory,
    topMistakes,
    recentEdits: recentEdits.sort((a, b) => String(b.ts).localeCompare(String(a.ts))).slice(0, 5),
    diagnosis: {
      state: diagnosisState,
      tracked,
      punctuationOnlyCount,
      totalChanges,
      topCategory: topContentCategory?.id ?? null,
      topCategoryShare: topContentCategory?.share ?? 0,
      topHop: topHopEntry?.[0] ?? null,
      topHopShare: topHopEntry ? Math.round((topHopEntry[1] / Math.max(1, totalChanges)) * 1000) / 1000 : 0,
      polishDropCount: byHop.polish_drop,
      polishAlterCount: byHop.polish_alter,
      polishExtraCount: byHop.polish_extra,
      asrCount: byHop.asr,
    },
  };
}

/**
 * 打开本机听写质量诊断日志（data/quality-log.jsonl）。
 * @param {string} file
 */
export function openQualityLog(file) {
  let cached = null;

  function loadAll() {
    if (!existsSync(file)) {
      cached = null;
      return { byId: new Map(), rawLines: 0 };
    }
    const { mtimeMs, size } = statSync(file);
    const version = `${mtimeMs}:${size}`;
    if (cached?.version === version) return cached.data;

    const raw = readFileSync(file, "utf8");
    const lines = raw.split(/\r?\n/).filter(Boolean);
    const byId = new Map();
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        if (!parsed || typeof parsed !== "object" || typeof parsed.audioId !== "string") continue;
        // 同一 audioId 多次写入时后者覆盖前者（保持最新顺序到尾部）
        byId.delete(parsed.audioId);
        byId.set(parsed.audioId, parsed);
      } catch {
        // 单行损坏或截断不影响其余历史统计
      }
    }
    const data = { byId, rawLines: lines.length };
    cached = { version, data };
    return data;
  }

  function compact(byId) {
    const entries = [...byId.values()].slice(-MAX_STORED_RECORDS);
    const temp = `${file}.${process.pid}.tmp`;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    try {
      const content = entries.map((item) => JSON.stringify(item)).join("\n");
      writeFileSync(temp, content ? `${content}\n` : "", { mode: 0o600 });
      replaceFile(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
    cached = null;
  }

  return {
    file,

    /**
     * 记下一条观察结果：clean / edited / missed。同一 audioId 后写覆盖前写。
     * @param {{ audioId: string, status: "clean" | "edited" | "missed", pastedText?: string, editedText?: string, asrText?: string | null, app?: string | null, route?: string | null, reason?: string | null, ts?: string }} input
     */
    record(input) {
      if (!input?.audioId) return null;
      const ts = input.ts ?? new Date().toISOString();
      const base = {
        audioId: String(input.audioId),
        ts,
        status: input.status,
        app: input.app ?? null,
        route: input.route ?? null,
        ...(input.reason ? { reason: input.reason } : {}),
      };

      let entry;
      if (input.status === "missed") {
        entry = base;
      } else if (input.status === "clean") {
        const pastedContent = stripIgnored(input.pastedText ?? "");
        const asrContent = stripIgnored(input.asrText ?? "");
        entry = {
          ...base,
          pastedLen: [...pastedContent].length,
          asrLen: [...asrContent].length,
        };
      } else if (input.status === "edited") {
        const analysis = analyzeEdit({
          pastedText: input.pastedText ?? "",
          editedText: input.editedText ?? "",
          asrText: input.asrText ?? null,
        });
        const keepSnippets = input.storeSnippets !== false;
        entry = {
          ...base,
          ...analysis,
          ...(keepSnippets
            ? {
                pastedText: String(input.pastedText ?? "").slice(0, MAX_TEXT_SNIPPET),
                editedText: String(input.editedText ?? "").slice(0, MAX_TEXT_SNIPPET),
                ...(typeof input.asrText === "string" && input.asrText.length > 0
                  ? { asrText: input.asrText.slice(0, MAX_TEXT_SNIPPET) }
                  : {}),
              }
            : {}),
        };
      } else {
        return null;
      }

      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
      cached = null;

      const { byId, rawLines } = loadAll();
      if (rawLines > COMPACT_LINE_THRESHOLD) compact(byId);
      return entry;
    },

    /** 汇总今天 / 近 7 天 / 全部三个周期的准确率与错词分析报告 */
    report({ now = new Date() } = {}) {
      const { byId } = loadAll();
      const all = [...byId.values()];
      const todayStart = localDayStart(now, 0);
      const weekStart = localDayStart(now, 6);

      const todayList = [];
      const weekList = [];
      for (const rec of all) {
        const t = Date.parse(rec.ts);
        if (!Number.isFinite(t)) continue;
        if (t >= todayStart) todayList.push(rec);
        if (t >= weekStart) weekList.push(rec);
      }

      return {
        logPath: file,
        periods: {
          today: summarizeBucket(todayList),
          week: summarizeBucket(weekList),
          total: summarizeBucket(all),
        },
      };
    },

    clear() {
      rmSync(file, { force: true });
      cached = null;
    },
  };
}
