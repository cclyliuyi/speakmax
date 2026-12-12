import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { LocalizedError, msg } from "../i18n/index.mjs";
import { hasImeApostrophePinyin } from "../vocabulary/learn.mjs";
import { findPhoneticSpanInTranscript, parseTranscriptStructure } from "../vocabulary/phonetics.mjs";
import { normalizeTerm, termKey, termLength } from "../vocabulary/terms.mjs";
import { replaceFile } from "./vocabulary.mjs";

// 用户历史“听错 → 改对”映射表（只存在本机 corrections.json）：
// 相比单向词典，第二跳大模型如果再次见到“Adobe / K metal / 卡本”，可以确定地对照历史映射修正成
// “Anthropic / Kymeta / Carbon”，大幅降低小模型第一跳听错后的信息丢失。

export const MAX_CORRECTIONS = 200;
const MIN_PAIR_TERM_LEN = 2;
const MAX_PAIR_TERM_LEN = 32;
const ONLY_DIGITS_OR_PUNCT = /^[\d\s\p{P}\p{S}]+$/u;
const CLOSING_TAG = /<\/(易错映射|上下文|原文|识别结果)>/g;

const validPairTerm = (raw) => {
  const term = normalizeTerm(raw);
  const len = termLength(term);
  if (len < MIN_PAIR_TERM_LEN || len > MAX_PAIR_TERM_LEN) return null;
  if (ONLY_DIGITS_OR_PUNCT.test(term)) return null;
  // 只在易错映射读写层拦截确定无疑的拼音撇号中间态，避免误删“语音asr → 语音 ASR”这类合法映射
  if (hasImeApostrophePinyin(term)) return null;
  return term;
};

/**
 * 打开本机的易错映射文件（corrections.json）。
 * 结构：{ "pairs": [{ "from": "Adobe", "to": "Anthropic", "count": 2, "updatedAt": "..." }] }
 * @param {string} file
 */
export function openCorrections(file) {
  let cached = null;

  function read({ fresh = false } = {}) {
    if (!existsSync(file)) {
      cached = null;
      return [];
    }
    const { mtimeMs, size } = statSync(file);
    const version = `${mtimeMs}:${size}`;
    if (!fresh && cached?.version === version) return cached.pairs;

    let raw;
    try {
      raw = readFileSync(file, "utf8");
    } catch (error) {
      throw new LocalizedError(msg("vocabulary.unreadable", { file, reason: error?.code ?? error?.message }), {
        cause: error,
      });
    }
    let parsed;
    try {
      parsed = JSON.parse(raw.startsWith("\uFEFF") ? raw.slice(1) : raw);
    } catch (error) {
      throw new LocalizedError(msg("vocabulary.malformed", { file }), { cause: error });
    }
    if (!Array.isArray(parsed?.pairs)) {
      throw new LocalizedError(msg("vocabulary.malformed", { file }));
    }

    const seen = new Set();
    const pairs = [];
    for (const item of parsed.pairs) {
      const from = validPairTerm(item?.from);
      const to = validPairTerm(item?.to);
      if (!from || !to || termKey(from) === termKey(to)) continue;
      const key = termKey(from);
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push(
        Object.freeze({
          from,
          to,
          count: Number.isInteger(item?.count) && item.count > 0 ? item.count : 1,
          updatedAt: typeof item?.updatedAt === "string" ? item.updatedAt : "",
          ...(["asr", "polish"].includes(item?.hop) ? { hop: item.hop } : {}),
        }),
      );
      if (pairs.length >= MAX_CORRECTIONS) break;
    }
    cached = { version, pairs: Object.freeze(pairs) };
    return cached.pairs;
  }

  function write(pairs) {
    const temporary = `${file}.${process.pid}.tmp`;
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(temporary, `${JSON.stringify({ pairs }, null, 2)}\n`, { mode: 0o600 });
      replaceFile(temporary, file);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw new LocalizedError(msg("vocabulary.unwritable", { file, reason: error?.code ?? error?.message }), {
        cause: error,
      });
    }
    const { mtimeMs, size } = statSync(file);
    cached = { version: `${mtimeMs}:${size}`, pairs: Object.freeze([...pairs]) };
  }

  return {
    list: () => read(),

    /** 记录或更新一条“听错 → 改对”映射，最近出现的排到最前面。 */
    record(fromRaw, toRaw, { now = () => new Date().toISOString(), hop } = {}) {
      const from = validPairTerm(fromRaw);
      const to = validPairTerm(toRaw);
      if (!from || !to || termKey(from) === termKey(to)) return null;

      const pairs = [...read({ fresh: true })];
      const key = termKey(from);
      const at = pairs.findIndex((p) => termKey(p.from) === key);
      const previous = pairs[at];
      const chosenHop = hop ?? (previous?.to === to ? previous.hop : undefined);
      const updated = Object.freeze({
        from,
        to,
        count: (previous?.count ?? 0) + 1,
        updatedAt: now(),
        ...(["asr", "polish"].includes(chosenHop) ? { hop: chosenHop } : {}),
      });
      const next = [updated, ...pairs.filter((_, i) => i !== at)].slice(0, MAX_CORRECTIONS);
      write(next);
      return updated;
    },

    remove(fromRaw) {
      const clean = normalizeTerm(fromRaw);
      if (!clean) return false;
      const pairs = read({ fresh: true });
      const key = termKey(clean);
      const kept = pairs.filter((p) => termKey(p.from) !== key);
      if (kept.length === pairs.length) return false;
      write(kept);
      return true;
    },
  };
}

/** 从历史映射里挑出在本次识别文本中字面出现或同音/近音命中的映射（限定词长 >= 2，避免无端乱改） */
export function matchCorrectionsForTranscript(transcript, pairs, { limit = 15 } = {}) {
  if (!transcript || !Array.isArray(pairs) || pairs.length === 0) return [];
  const text = String(transcript);
  const lower = text.toLowerCase();
  const exactMatched = [];
  const fuzzyCandidates = [];

  for (const pair of pairs) {
    if (!pair?.from || !pair?.to) continue;
    if (
      lower.includes(String(pair.from).toLowerCase()) ||
      (pair.hop === "polish" && lower.includes(String(pair.to).toLowerCase()))
    ) {
      exactMatched.push(pair);
      if (exactMatched.length >= limit) return exactMatched;
    } else {
      fuzzyCandidates.push(pair);
    }
  }

  const matched = [...exactMatched];
  if (fuzzyCandidates.length === 0) return matched;
  const parsed = parseTranscriptStructure(text);
  for (const pair of fuzzyCandidates) {
    if (matched.length >= limit) break;
    const span = findPhoneticSpanInTranscript(text, pair.from, { parsed, allowCrossLingual: false });
    if (span) {
      matched.push({ ...pair, matchedSpan: span });
    }
  }
  return matched;
}

/**
 * 把命中的历史改错映射拼成仅放进用户消息的参考块（绝不改动 system prompt，保住提示词缓存）。
 * 提供 transcript 时同时召回字面命中与同音/音近变体映射；直出模式下没有转写文本时取最近高频映射。
 */
export function formatCorrectionsBlock(pairs, { transcript = null, limit = 15 } = {}) {
  if (!Array.isArray(pairs) || pairs.length === 0) return "";
  const picked =
    transcript !== null ? matchCorrectionsForTranscript(transcript, pairs, { limit }) : pairs.slice(0, limit);
  if (picked.length === 0) return "";
  const lines = ["<易错映射>"];
  for (const pair of picked) {
    const from = String(pair.from).replace(CLOSING_TAG, "<\\/$1>");
    const to = String(pair.to).replace(CLOSING_TAG, "<\\/$1>");
    const span = pair.matchedSpan ? String(pair.matchedSpan).replace(CLOSING_TAG, "<\\/$1>") : null;
    if (pair.hop === "polish" && transcript?.toLowerCase().includes(String(pair.to).toLowerCase())) {
      lines.push(`- 原文已有 ${to} 时保留该写法，避免润色成 ${from}`);
    } else if (span && span.toLowerCase() !== from.toLowerCase()) {
      lines.push(`- ${span}（同音历史错词：${from}） → ${to}`);
    } else {
      lines.push(`- ${from} → ${to}`);
    }
  }
  lines.push("</易错映射>");
  return lines.join("\n");
}
