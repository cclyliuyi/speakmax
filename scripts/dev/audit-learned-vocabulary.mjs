#!/usr/bin/env node
// 审计本机 vocabulary.json 与 corrections.json 中的历史自动学习脏数据：
// - 默认只读 dry-run，输出待清理的污染映射、明确脏词/残片/长短语及拟回填 auto 标签的有效词；
// - 仅当显式传入 --apply 时，先为两个文件创建 .bak.<timestamp> 备份，再原子写回。

import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolvePaths } from "../../src/storage/paths.mjs";
import { replaceFile } from "../../src/storage/vocabulary.mjs";
import { isImeComposingTerm, validateAtomicLearnedTerm } from "../../src/vocabulary/learn.mjs";
import { areAcousticallySimilar, isCommonEverydayCjkTerm } from "../../src/vocabulary/phonetics.mjs";
import { normalizeTerm, termKey } from "../../src/vocabulary/terms.mjs";

const apply = process.argv.includes("--apply");
const paths = resolvePaths();

function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  const raw = readFileSync(file, "utf8");
  return JSON.parse(raw.startsWith("\uFEFF") ? raw.slice(1) : raw);
}

function writeJsonAtomic(file, data) {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    replaceFile(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

const vocabDoc = readJson(paths.vocabularyFile, { terms: [] });
const corrDoc = readJson(paths.correctionsFile, { pairs: [] });

const terms = Array.isArray(vocabDoc.terms) ? vocabDoc.terms : [];
const stable = Array.isArray(vocabDoc.stable) ? vocabDoc.stable : null;
const existingAuto = Array.isArray(vocabDoc.auto) ? vocabDoc.auto : [];
const pairs = Array.isArray(corrDoc.pairs) ? corrDoc.pairs : [];

// 1. 审计 corrections.json：拦截非声学替换、拼音残片与违反原子紧密度契约的映射
const keptPairs = [];
const removedPairs = [];
const badPairTargets = new Set();
const goodPairTargets = new Set();

for (const pair of pairs) {
  const from = normalizeTerm(pair?.from);
  const to = normalizeTerm(pair?.to);
  const reasons = [];
  if (!from || !to) {
    reasons.push("空词");
  } else {
    if (!areAcousticallySimilar(from, to)) reasons.push("非同音/近音");
    if (isImeComposingTerm(from) || isImeComposingTerm(to)) reasons.push("疑似拼音残片");
    if (!validateAtomicLearnedTerm(to)) reasons.push("目标词非紧密原子词");
  }

  if (reasons.length > 0) {
    removedPairs.push({ from, to, count: pair?.count ?? 1, reasons });
    if (to) badPairTargets.add(termKey(to));
  } else {
    keptPairs.push(pair);
    goodPairTargets.add(termKey(to));
  }
}

// 2. 审计 vocabulary.json：仅剔除明确自动学习污染词（残片、超长口语短语、源于污染映射的日常词或短语），
//    绝不误删用户手动导入的正规学科名词、地名或专业词汇（如 彼得堡、被动元件、系统权限、高清视频、阿里云端、弹出窗口、开始菜单）。
const hasHan = (text) => /\p{Script=Han}/u.test(text);
const CLEAR_SPOKEN_PHRASE =
  /[的了吗呢啊呀哦嗯呃]|^(?:所有|一个|一些|这种|那种|这个|那个|当前|刚才|最近|这是|那是|有一|可以|应该|需要|让别|都快|也研究|保持原意|弹出如图|在天线结构上显示|版本发布到云端|额度自己在减|两个女人|替换之前的|润得|我当前|帮我|镜头语言)/u;
const isProtectedMultiWordBrand = (term) => {
  if (hasHan(term)) return false;
  const words = term.split(/\s+/).filter(Boolean);
  return words.length <= 4 && words.every((w) => /^(?:[A-Za-z][A-Za-z0-9._+-]*|\d+[A-Za-z]*)$/.test(w));
};

const keptTerms = [];
const removedTerms = [];
const autoKeys = new Set(existingAuto.map((t) => termKey(normalizeTerm(t))));

for (const rawTerm of terms) {
  const term = normalizeTerm(rawTerm);
  const key = termKey(term);
  const reasons = [];

  if (isImeComposingTerm(term)) {
    reasons.push("输入法残片/短小写字母");
  } else if (term.includes("\uFFFC")) {
    reasons.push("含对象占位符");
  } else if (hasHan(term)) {
    const hanLen = [...term].filter((c) => /\p{Script=Han}/u.test(c)).length;
    if (hanLen > 8) {
      reasons.push("超长短语（>8 字）");
    } else if (CLEAR_SPOKEN_PHRASE.test(term)) {
      reasons.push("明确口语短语/虚词粘连");
    } else if (badPairTargets.has(key)) {
      if (isCommonEverydayCjkTerm(term)) {
        reasons.push("来自污染映射的日常高频词");
      } else if (!validateAtomicLearnedTerm(term)) {
        reasons.push("来自污染映射的非紧密短语");
      }
    }
  } else if (!isProtectedMultiWordBrand(term) && !validateAtomicLearnedTerm(term)) {
    reasons.push("异常英文短语");
  }

  if (reasons.length > 0) {
    removedTerms.push({ term, reasons });
  } else {
    keptTerms.push(rawTerm);
    if (goodPairTargets.has(key)) autoKeys.add(key);
  }
}

const keptKeys = new Set(keptTerms.map((t) => termKey(normalizeTerm(t))));
const nextAuto = keptTerms.filter((t) => autoKeys.has(termKey(normalizeTerm(t))));
const nextStable = stable ? stable.filter((t) => keptKeys.has(termKey(normalizeTerm(t)))) : null;
const nextAffinity =
  vocabDoc.affinity && typeof vocabDoc.affinity === "object"
    ? Object.fromEntries(Object.entries(vocabDoc.affinity).filter(([k]) => keptKeys.has(termKey(normalizeTerm(k)))))
    : null;
const nextCandidates = Array.isArray(vocabDoc.candidates)
  ? vocabDoc.candidates.filter((c) => {
      const normalized = normalizeTerm(c?.term);
      return Boolean(normalized) && !keptKeys.has(termKey(normalized));
    })
  : null;

console.log(`=== SpeakMax 词典与纠错映射审计（${apply ? "APPLY 写入模式" : "只读 DRY-RUN"}）===`);
console.log(`目录: ${paths.home}`);
console.log(`corrections.json: 共 ${pairs.length} 条 → 保留 ${keptPairs.length} 条，拟清理 ${removedPairs.length} 条`);
console.log(
  `vocabulary.json : 共 ${terms.length} 词 → 保留 ${keptTerms.length} 词，拟清理 ${removedTerms.length} 词，拟标自动 ${nextAuto.length} 词`,
);

console.log("\n--- 保留的有效声学映射 ---");
for (const p of keptPairs) console.log(`  [保留] ${p.from} → ${p.to}`);

console.log("\n--- 拟清理的污染纠错映射 ---");
for (const p of removedPairs) console.log(`  [删] ${p.from} → ${p.to}  (${p.reasons.join("、")})`);

console.log("\n--- 拟清理的词典脏词 ---");
for (const t of removedTerms) console.log(`  [删] ${t.term}  (${t.reasons.join("、")})`);

if (apply) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  if (existsSync(paths.vocabularyFile)) {
    copyFileSync(paths.vocabularyFile, `${paths.vocabularyFile}.bak.${stamp}`);
    const nextVocab = { ...vocabDoc, terms: keptTerms };
    if (nextStable) nextVocab.stable = nextStable;
    else delete nextVocab.stable;
    if (nextAuto.length > 0) nextVocab.auto = nextAuto;
    else delete nextVocab.auto;
    if (nextCandidates && nextCandidates.length > 0) nextVocab.candidates = nextCandidates;
    else delete nextVocab.candidates;
    if (nextAffinity && Object.keys(nextAffinity).length > 0) nextVocab.affinity = nextAffinity;
    else delete nextVocab.affinity;
    writeJsonAtomic(paths.vocabularyFile, nextVocab);
  }
  if (existsSync(paths.correctionsFile)) {
    copyFileSync(paths.correctionsFile, `${paths.correctionsFile}.bak.${stamp}`);
    writeJsonAtomic(paths.correctionsFile, { ...corrDoc, pairs: keptPairs });
  }
  console.log(`\n已完成备份（.bak.${stamp}）并原子写回。`);
} else {
  console.log("\n当前为只读预览，未修改任何文件。确认后可执行：node scripts/dev/audit-learned-vocabulary.mjs --apply");
}
