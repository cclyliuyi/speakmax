import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { LocalizedError, msg } from "../i18n/index.mjs";
import { extractWindowTokens } from "../vocabulary/rank.mjs";
import {
  decodeImport,
  MAX_IMPORT_BYTES,
  MAX_TERM_LENGTH,
  MAX_TERMS,
  normalizeTerm,
  parseTermList,
  termKey,
  termProblem,
} from "../vocabulary/terms.mjs";

// 用户的词典：只存在本机数据目录的 vocabulary.json 里，不上传到任何地方。每次听写时读出来：
//   - terms()       按活跃/先后顺序（新加、提权的在最前），供词典界面展示和第一跳受限热词窗口挑选；
//   - stableTerms() 按创建时间只追加（append-only）顺序，供第二跳大模型系统提示词使用，避免提权/插队打碎 Prompt Cache；
//   - affinity()    词条与「应用/窗口标题词元」的自适应领域亲和频次，供第一跳跨行业动态热词召回。
//
// 仅做普通 add 时，stable 恰好等于 terms 的逆序、affinity 为空，落盘结构保持纯 { "terms": [...] } 零冗余兼容；
// 发生旧词提权、批量导入或记录了领域亲和度时，才在同一个 JSON 里持久化可选的 stable / affinity 字段。

const BUSY = new Set(["EPERM", "EACCES", "EBUSY"]);
const RETRY_WAITS = [10, 20, 40, 80, 160, 250];
const MAX_AFFINITY_TOKENS_PER_TERM = 16;
const MAX_AFFINITY_COUNT = 999;

export function replaceFile(from, to, { rename = renameSync, platform = process.platform, waits = RETRY_WAITS } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      rename(from, to);
      return;
    } catch (error) {
      if (platform !== "win32" || attempt >= waits.length || !BUSY.has(error?.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waits[attempt]);
    }
  }
}

const fileReason = (error) =>
  ["ENOENT", "EACCES", "EPERM", "EISDIR"].includes(error?.code)
    ? msg(`vocabulary.fileErrors.${error.code}`)
    : (error?.code ?? String(error?.message ?? error));

function sameStrings(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function reconcileStable(terms, rawStable) {
  const byKey = new Map();
  for (const term of terms) byKey.set(termKey(term), term);

  const seed = Array.isArray(rawStable) ? rawStable : [...terms].reverse();
  const seen = new Set();
  const stable = [];
  for (const item of seed) {
    if (typeof item !== "string") continue;
    const key = termKey(normalizeTerm(item));
    const canonical = byKey.get(key);
    if (!canonical || seen.has(key)) continue;
    seen.add(key);
    stable.push(canonical);
  }
  // 外部手改 vocabulary.json 新增的词按旧→新（terms 逆序）补到尾部，保证已有前缀不动
  for (let i = terms.length - 1; i >= 0; i -= 1) {
    const term = terms[i];
    const key = termKey(term);
    if (!seen.has(key)) {
      seen.add(key);
      stable.push(term);
    }
  }
  return stable;
}

function reconcileAffinity(terms, rawAffinity) {
  if (!rawAffinity || typeof rawAffinity !== "object" || Array.isArray(rawAffinity)) return {};
  const validKeys = new Set(terms.map(termKey));
  const clean = {};
  for (const [rawTerm, profile] of Object.entries(rawAffinity)) {
    if (!profile || typeof profile !== "object" || Array.isArray(profile)) continue;
    const key = termKey(normalizeTerm(rawTerm));
    if (!key || !validKeys.has(key)) continue;
    const entries = Object.entries(profile)
      .filter(([tok, cnt]) => typeof tok === "string" && tok.length >= 2 && Number.isFinite(cnt) && cnt > 0)
      .map(([tok, cnt]) => [tok, Math.min(MAX_AFFINITY_COUNT, Math.floor(cnt))])
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_AFFINITY_TOKENS_PER_TERM);
    if (entries.length > 0) {
      clean[key] = Object.freeze(Object.fromEntries(entries));
    }
  }
  return clean;
}

/**
 * @param {string} file 词典文件（storage/paths.mjs 的 vocabularyFile）
 */
export function openVocabulary(file) {
  let cached = null;

  /** @param {{ fresh?: boolean }} [options] */
  function readState({ fresh = false } = {}) {
    if (!existsSync(file)) {
      cached = null;
      return { terms: [], stable: [], affinity: {} };
    }
    const { mtimeMs, size } = statSync(file);
    const version = `${mtimeMs}:${size}`;
    if (!fresh && cached?.version === version) return cached;
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      throw new LocalizedError(msg("vocabulary.unreadable", { file, reason: fileReason(error) }), { cause: error });
    }
    let stored;
    try {
      stored = JSON.parse(text.startsWith("\uFEFF") ? text.slice(1) : text);
    } catch (error) {
      throw new LocalizedError(msg("vocabulary.malformed", { file }), { cause: error });
    }
    if (!Array.isArray(stored?.terms) || stored.terms.some((term) => typeof term !== "string")) {
      throw new LocalizedError(msg("vocabulary.malformed", { file }));
    }
    const seen = new Set();
    const terms = [];
    for (const raw of stored.terms) {
      const term = normalizeTerm(raw);
      if (term === "" || seen.has(termKey(term))) continue;
      seen.add(termKey(term));
      terms.push(term);
    }
    const stable = reconcileStable(terms, stored.stable);
    const affinity = reconcileAffinity(terms, stored.affinity);
    cached = {
      version,
      terms: Object.freeze(terms),
      stable: Object.freeze(stable),
      affinity: Object.freeze(affinity),
    };
    return cached;
  }

  function writeState(terms, rawStable, rawAffinity = {}) {
    const stable = reconcileStable(terms, rawStable);
    const affinity = reconcileAffinity(terms, rawAffinity);
    const defaultStable = [...terms].reverse();
    const payload = {
      terms,
      ...(sameStrings(stable, defaultStable) ? {} : { stable }),
      ...(Object.keys(affinity).length === 0 ? {} : { affinity }),
    };
    const temporary = `${file}.${process.pid}.tmp`;
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
      replaceFile(temporary, file);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw new LocalizedError(msg("vocabulary.unwritable", { file, reason: fileReason(error) }), { cause: error });
    }
    const { mtimeMs, size } = statSync(file);
    cached = {
      version: `${mtimeMs}:${size}`,
      terms: Object.freeze([...terms]),
      stable: Object.freeze(stable),
      affinity: Object.freeze(affinity),
    };
  }

  function checked(raw) {
    const term = normalizeTerm(raw);
    const problem = termProblem(term);
    if (problem) throw new LocalizedError(msg(`vocabulary.problems.${problem}`, { max: MAX_TERM_LENGTH }));
    return term;
  }

  const indexOf = (terms, term) => terms.findIndex((existing) => termKey(existing) === termKey(term));
  const roomOf = (terms) => Math.max(0, MAX_TERMS - terms.length);

  return {
    /** 词典里的词，按活跃先后（新词与提权词在最前）。文件坏了抛 LocalizedError，不当成空词典 */
    terms: () => readState().terms,

    /** 按创建时间只追加（append-only）的稳定词表视图，供第二跳系统提示词保 Prompt Cache 使用 */
    stableTerms: () => readState().stable,

    /** 词条 → 窗口/应用词元的领域亲和画像（只读快照） */
    affinity: () => readState().affinity,

    /** 加一个词：活跃视图放最前，稳定视图只追加到末尾。@returns 规整后的写法 */
    add(raw) {
      const { terms, stable, affinity } = readState({ fresh: true });
      const term = checked(raw);
      const existing = indexOf(terms, term);
      if (existing !== -1) throw new LocalizedError(msg("vocabulary.duplicate", { term: terms[existing] }));
      if (roomOf(terms) === 0) throw new LocalizedError(msg("vocabulary.full", { max: MAX_TERMS }));
      writeState([term, ...terms], [...stable, term], affinity);
      return term;
    },

    /**
     * 自动学习一个词条：不在词典里就加到活跃最前、稳定末尾；已经在后面（或大小写不同）就只提到活跃最前，
     * 绝不挪动它在 stable 里的序号（只同步大小写写法），从而 100% 保护二跳大模型系统提示词前缀缓存。
     * @returns {{ term: string, action: "added" | "promoted" | "kept" }}
     */
    learn(raw) {
      const { terms, stable, affinity } = readState({ fresh: true });
      const term = checked(raw);
      const existing = indexOf(terms, term);
      if (existing === -1) {
        if (roomOf(terms) === 0) throw new LocalizedError(msg("vocabulary.full", { max: MAX_TERMS }));
        writeState([term, ...terms], [...stable, term], affinity);
        return { term, action: "added" };
      }
      if (existing === 0 && terms[0] === term) return { term, action: "kept" };
      const key = termKey(term);
      const nextStable = stable.map((item) => (termKey(item) === key ? term : item));
      writeState([term, ...terms.filter((_, i) => i !== existing)], nextStable, affinity);
      return { term, action: "promoted" };
    },

    /** 改一个词，两份视图原位替换。只改大小写也算改。@returns 规整后的写法 */
    update(previous, raw) {
      const { terms, stable, affinity } = readState({ fresh: true });
      const at = indexOf(terms, previous);
      if (at === -1) throw new LocalizedError(msg("vocabulary.notFound", { term: previous }));
      const term = checked(raw);
      const clash = indexOf(terms, term);
      if (clash !== -1 && clash !== at) throw new LocalizedError(msg("vocabulary.duplicate", { term: terms[clash] }));
      const prevKey = termKey(terms[at]);
      const nextTerms = terms.map((existing, i) => (i === at ? term : existing));
      const nextStable = stable.map((existing) => (termKey(existing) === prevKey ? term : existing));
      const nextAffinity = { ...affinity };
      const newKey = termKey(term);
      if (prevKey !== newKey && nextAffinity[prevKey]) {
        nextAffinity[newKey] = nextAffinity[prevKey];
        delete nextAffinity[prevKey];
      }
      writeState(nextTerms, nextStable, nextAffinity);
      return term;
    },

    /**
     * 删掉这几个词（大小写不论），同步清理稳定序列与亲和画像
     * @returns {{ removed: number, missing: string[] }}
     */
    remove(list) {
      const { terms, stable, affinity } = readState({ fresh: true });
      const present = new Set(terms.map(termKey));
      const missing = list.filter((term) => !present.has(termKey(normalizeTerm(term))));
      const gone = new Set(list.map((term) => termKey(normalizeTerm(term))));
      const kept = terms.filter((term) => !gone.has(termKey(term)));
      if (kept.length !== terms.length) {
        const keptStable = stable.filter((term) => !gone.has(termKey(term)));
        writeState(kept, keptStable, affinity);
      }
      return { removed: terms.length - kept.length, missing };
    },

    /**
     * 记录词典中词条在当前应用/窗口中的真实命中，自动构建跨行业领域热词画像。
     * 仅对已在词典中的词生效；无有效窗口特征或无命中时不写盘。
     * @param {readonly string[]} usedTerms
     * @param {{ app?: string, title?: string } | null | undefined} context
     * @returns {number} 更新了多少个词条的亲和画像
     */
    recordAffinity(usedTerms, context) {
      if (!Array.isArray(usedTerms) || usedTerms.length === 0) return 0;
      const tokens = extractWindowTokens(context);
      if (tokens.length === 0) return 0;

      const { terms, stable, affinity } = readState({ fresh: true });
      if (terms.length === 0) return 0;
      const validKeys = new Set(terms.map(termKey));
      const nextAffinity = { ...affinity };
      let updated = 0;

      for (const raw of usedTerms) {
        const key = termKey(normalizeTerm(raw));
        if (!key || !validKeys.has(key)) continue;
        const current = { ...(nextAffinity[key] ?? {}) };
        for (const token of tokens) {
          current[token] = Math.min(MAX_AFFINITY_COUNT, (current[token] ?? 0) + 1);
        }
        nextAffinity[key] = current;
        updated += 1;
      }

      if (updated > 0) writeState(terms, stable, nextAffinity);
      return updated;
    },

    preview(text) {
      const { terms } = readState();
      const parsed = parseTermList(text);
      const fresh = parsed.terms.filter((term) => indexOf(terms, term) === -1);
      return {
        terms: fresh,
        existing: parsed.terms.length - fresh.length,
        duplicates: parsed.duplicates,
        invalid: parsed.invalid,
        room: roomOf(terms),
      };
    },

    importTerms(list) {
      const { terms, stable, affinity } = readState({ fresh: true });
      const seen = new Set(terms.map(termKey));
      const fresh = [];
      for (const raw of list) {
        const term = checked(raw);
        if (seen.has(termKey(term))) continue;
        seen.add(termKey(term));
        fresh.push(term);
      }
      if (fresh.length > roomOf(terms)) {
        throw new LocalizedError(
          msg("vocabulary.tooMany", { max: MAX_TERMS, room: roomOf(terms), count: fresh.length }),
        );
      }
      if (fresh.length > 0) writeState([...fresh, ...terms], [...stable, ...fresh], affinity);
      return fresh.length;
    },
  };
}

export async function readImportFile(path) {
  const chunks = [];
  let total = 0;
  try {
    for await (const chunk of createReadStream(path, { highWaterMark: 64 * 1024 })) {
      total += chunk.length;
      if (total > MAX_IMPORT_BYTES) {
        throw new LocalizedError(msg("vocabulary.fileTooLarge", { max: MAX_IMPORT_BYTES / 1024 / 1024 }));
      }
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof LocalizedError) throw error;
    throw new LocalizedError(msg("vocabulary.importUnreadable", { file: path, reason: fileReason(error) }), {
      cause: error,
    });
  }
  const text = decodeImport(Buffer.concat(chunks));
  if (text === null) throw new LocalizedError(msg("vocabulary.notText", { file: path }));
  return text;
}
