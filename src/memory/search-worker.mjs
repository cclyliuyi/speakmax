import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parentPort } from "node:worker_threads";
import { findPhoneticSpanInTranscript, parseTranscriptStructure } from "../vocabulary/phonetics.mjs";
import { normalizeTerm, termKey } from "../vocabulary/terms.mjs";
import { extractTerms, LOCAL_EMBED_MODEL } from "./embedder.mjs";

// 在独立 Worker 线程流式扫描 memory_chunks（stmt.iterate），避免大向量库把全量 BLOB 一次加载到 Electron 主线程导致界面/鼠标卡顿。

/**
 * 流式扫描候选分片并按来源去重返回 Top N 命中。
 * 既可在 worker_threads 中执行，也可在 `:memory:` 库场景下由主线程直接流式调用。
 */
export function scanAndScoreChunks({
  db,
  cleaned,
  model,
  isLocal,
  queryVec,
  minScore,
  excludeId = null,
  cutoffMs = null,
  dismissedIds = [],
  limit = 3,
  maxScan = 100000,
}) {
  const dim = queryVec.length;
  if (dim === 0) return { scanned: 0, hits: [] };

  let normQ = 0;
  for (let i = 0; i < dim; i++) {
    const x = queryVec[i];
    normQ += x * x;
  }
  if (normQ === 0) return { scanned: 0, hits: [] };
  const normQSqrt = Math.sqrt(normQ);

  const dismissed = dismissedIds instanceof Set ? dismissedIds : new Set(dismissedIds);
  const qTerms = isLocal ? new Set(extractTerms(cleaned)) : null;

  const stmt = isLocal
    ? db.prepare(
        `SELECT id, source, source_id AS sourceId, content, created_at AS createdAt, vec
         FROM memory_chunks
         WHERE model = ? AND dim = ?
         LIMIT ?`,
      )
    : db.prepare(
        `SELECT id, source, source_id AS sourceId, created_at AS createdAt, vec
         FROM memory_chunks
         WHERE model = ? AND dim = ?
         LIMIT ?`,
      );

  const selectChunkById = db.prepare(
    `SELECT id, source, source_id AS sourceId, folder, title, heading, content, created_at AS createdAt
     FROM memory_chunks
     WHERE id = ?`,
  );

  // 复用一块对齐缓冲区，避免循环内对未 4 字节对齐 BLOB 反复分配内存
  const expectedBytes = dim * 4;
  const scratchBytes = new Uint8Array(expectedBytes);
  const scratchF32 = new Float32Array(scratchBytes.buffer);

  const bestBySource = new Map();
  let scanned = 0;
  const targetModel = isLocal ? LOCAL_EMBED_MODEL : model;

  for (const row of stmt.iterate(targetModel, dim, maxScan)) {
    scanned++;
    if (dismissed.has(row.id)) continue;
    if (excludeId && row.source === "dictation" && row.sourceId === excludeId) continue;
    if (cutoffMs != null && row.source === "dictation" && Date.parse(row.createdAt) > cutoffMs) continue;

    const bytes = row.vec;
    if (!bytes || bytes.byteLength !== expectedBytes) continue;
    let docVec;
    if (bytes.byteOffset % 4 === 0) {
      docVec = new Float32Array(bytes.buffer, bytes.byteOffset, dim);
    } else {
      scratchBytes.set(bytes);
      docVec = scratchF32;
    }

    let dot = 0;
    let normDoc = 0;
    for (let i = 0; i < dim; i++) {
      const y = docVec[i];
      dot += queryVec[i] * y;
      normDoc += y * y;
    }
    const cos = normDoc === 0 ? 0 : dot / (normQSqrt * Math.sqrt(normDoc));

    let score = cos;
    if (isLocal) {
      if (qTerms.size === 0) {
        score = 0;
      } else {
        const dTerms = new Set(extractTerms(row.content));
        if (dTerms.size === 0) {
          score = 0;
        } else {
          let shared = 0;
          for (const term of qTerms) {
            if (dTerms.has(term)) shared++;
          }
          if (shared < 2) {
            score = cos * 0.35;
          } else {
            const overlap = shared / Math.min(qTerms.size, dTerms.size);
            score = 0.5 * Math.max(0, cos) + 0.5 * overlap;
          }
        }
      }
    }

    if (score < minScore) continue;

    const sourceKey = `${row.source}:${row.sourceId}`;
    const prev = bestBySource.get(sourceKey);
    if (!prev || score > prev.score || (score === prev.score && row.createdAt > prev.createdAt)) {
      bestBySource.set(sourceKey, {
        id: row.id,
        createdAt: row.createdAt,
        score,
      });
    }
  }

  const winners = [...bestBySource.values()]
    .sort((a, b) => b.score - a.score || (b.createdAt > a.createdAt ? 1 : b.createdAt < a.createdAt ? -1 : 0))
    .slice(0, limit);

  const hits = [];
  for (const winner of winners) {
    const detail = selectChunkById.get(winner.id);
    if (!detail) continue;
    hits.push({
      id: detail.id,
      source: detail.source,
      sourceId: detail.sourceId,
      folder: detail.folder ?? null,
      title: detail.title ?? "",
      heading: detail.heading ?? null,
      content: detail.content ?? "",
      createdAt: detail.createdAt,
      score: Number(winner.score.toFixed(4)),
    });
  }

  return { scanned, hits };
}

const ENTITY_SPLIT = /[\s/_|、，,：:；;（）()【】[\]—-]+|(?:与|和|及|以及)/;
const BOLD_RE = /\*\*([^*\n]{2,22})\*\*/g;
const CODE_RE = /`([^`\n]{2,24})`/g;
const CAP_LATIN_RE = /\b[A-Z][A-Za-z0-9._+-]{1,23}\b/g;

function collectChunkEntities(title, heading, content) {
  const candidates = new Set();
  const addPiece = (raw) => {
    const clean = normalizeTerm(raw)
      .replace(/^#+\s*|^\d+[.)、\s]+/g, "")
      .trim();
    const len = [...clean].length;
    if (len >= 2 && len <= 22 && !/^\d+$/.test(clean)) candidates.add(clean);
  };

  if (title) {
    const base =
      String(title)
        .split(/[\\/]/)
        .pop()
        ?.replace(/\.(md|markdown|mdx)$/i, "") ?? "";
    addPiece(base);
    for (const part of base.split(ENTITY_SPLIT)) addPiece(part);
  }
  if (heading) {
    addPiece(heading);
    for (const part of String(heading).split(ENTITY_SPLIT)) addPiece(part);
  }
  const snippet = String(content ?? "").slice(0, 600);
  for (const m of snippet.matchAll(BOLD_RE)) addPiece(m[1]);
  for (const m of snippet.matchAll(CODE_RE)) addPiece(m[1]);
  for (const m of snippet.matchAll(CAP_LATIN_RE)) addPiece(m[0]);

  return [...candidates];
}

/**
 * 为本地笔记专有实体构建倒排索引：一次扫描最多 maxChunks 个分片，提取去重实体列表与词元→实体倒排表。
 * 在 Worker 内存中按 (dbFile, mtime, size) 缓存，避免每次停录都重开 SQLite 并重跑上千次正则与分词。
 */
export function buildNoteEntityIndex(db, maxChunks = 1200) {
  const stmt = db.prepare(
    `SELECT title, heading, content
     FROM memory_chunks
     WHERE source = 'markdown'
     ORDER BY created_at DESC
     LIMIT ?`,
  );

  const entities = [];
  const entityIdByKey = new Map();
  // term -> Map<entityIdx, maxChunkWeight>（按该实体所在块汇总词元重合度）
  const chunkRows = [];
  const termToChunks = new Map();
  let scanned = 0;

  for (const row of stmt.iterate(maxChunks)) {
    const chunkIdx = scanned++;
    const headerSummary = `${row.title ?? ""}\n${row.heading ?? ""}\n${String(row.content ?? "").slice(0, 260)}`;
    const chunkTerms = new Set(extractTerms(headerSummary));
    const rawEntities = collectChunkEntities(row.title, row.heading, row.content);
    const entityIds = [];
    for (const surface of rawEntities) {
      const key = termKey(surface);
      if (!key) continue;
      let id = entityIdByKey.get(key);
      if (id === undefined) {
        id = entities.length;
        entityIdByKey.set(key, id);
        entities.push({ key, surface, lower: surface.toLowerCase() });
      }
      entityIds.push(id);
    }
    if (entityIds.length === 0) continue;
    chunkRows.push(entityIds);
    const storedChunkIdx = chunkRows.length - 1;
    for (const term of chunkTerms) {
      let list = termToChunks.get(term);
      if (!list) {
        list = [];
        termToChunks.set(term, list);
      }
      list.push(storedChunkIdx);
    }
  }

  return { entities, chunkRows, termToChunks, scanned };
}

/** 使用预建索引在亚毫秒~数毫秒内完成语境重合 + 同音实体召回 */
export function queryNoteEntityIndex(index, cleaned, limit = 5) {
  const text = String(cleaned ?? "").trim();
  if (!text || !index || index.entities.length === 0) return { entities: [], scanned: index?.scanned ?? 0 };

  const qTerms = new Set(extractTerms(text));
  const lowerText = text.toLowerCase();
  const parsedTranscript = parseTranscriptStructure(text);

  // 1. 通过倒排表快速算出每个块的语境词重合次数，仅遍历命中的块
  const chunkShared = new Map();
  for (const term of qTerms) {
    const list = index.termToChunks.get(term);
    if (!list) continue;
    for (const cIdx of list) {
      chunkShared.set(cIdx, (chunkShared.get(cIdx) ?? 0) + 1);
    }
  }

  const maxSharedByEntity = new Map();
  for (const [cIdx, shared] of chunkShared) {
    for (const eIdx of index.chunkRows[cIdx]) {
      const prev = maxSharedByEntity.get(eIdx) ?? 0;
      if (shared > prev) maxSharedByEntity.set(eIdx, shared);
    }
  }

  // 2. 对去重后的唯一实体表做同音匹配（实体唯一化后显著少于逐块重复扫描）
  const scores = new Map();
  for (let eIdx = 0; eIdx < index.entities.length; eIdx += 1) {
    const entity = index.entities[eIdx];
    const shared = maxSharedByEntity.get(eIdx) ?? 0;
    const phoneticHit = Boolean(
      findPhoneticSpanInTranscript(text, entity.surface, { parsed: parsedTranscript, allowCrossLingual: true }),
    );
    if (!phoneticHit && shared < 1) continue;
    const alreadyExact = lowerText.includes(entity.lower);
    let gain = 0;
    if (phoneticHit) gain += 120;
    if (shared >= 1) gain += Math.min(75, shared * 22) * (alreadyExact ? 0.25 : 1);
    if (gain > 0) scores.set(eIdx, gain);
  }

  const picked = [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || index.entities[a[0]].key.length - index.entities[b[0]].key.length)
    .slice(0, Math.max(1, Math.min(5, limit)))
    .map(([eIdx]) => index.entities[eIdx].surface);

  return { entities: picked, scanned: index.scanned };
}

/**
 * 事中毫秒级专有实体召回：扫描本地笔记标题、小节标题与加粗/代码专名，结合语境重合与拼音同音匹配返回 Top-5 实体。
 */
export function scanNoteEntities({ db, cleaned, limit = 5, maxChunks = 1200 }) {
  const index = buildNoteEntityIndex(db, maxChunks);
  return queryNoteEntityIndex(index, cleaned, limit);
}

/** 读取数据库文件及 WAL 的修改时间与大小作为缓存指纹，库有写入时自动失效重建 */
function dbFileVersion(dbFile) {
  try {
    const main = statSync(dbFile);
    let wal = "";
    try {
      const w = statSync(`${dbFile}-wal`);
      wal = `|${w.mtimeMs}:${w.size}`;
    } catch {
      // 无 WAL 文件
    }
    return `${main.mtimeMs}:${main.size}${wal}`;
  } catch {
    return null;
  }
}

let cachedEntityIndex = null;

function ensureCachedEntityIndex(dbFile, maxChunks = 1200) {
  const version = dbFileVersion(dbFile);
  if (
    cachedEntityIndex &&
    cachedEntityIndex.dbFile === dbFile &&
    cachedEntityIndex.version === version &&
    version !== null
  ) {
    return cachedEntityIndex.index;
  }
  let db = null;
  try {
    db = new DatabaseSync(dbFile, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 2000");
    const index = buildNoteEntityIndex(db, maxChunks);
    cachedEntityIndex = { dbFile, version: dbFileVersion(dbFile) ?? version, index };
    return index;
  } finally {
    try {
      db?.close();
    } catch {
      // 忽略关闭异常
    }
  }
}

if (parentPort) {
  parentPort.on("message", (msg) => {
    const { id, kind = "chunks", dbFile, ...params } = msg ?? {};
    if (kind === "warm_entities") {
      try {
        ensureCachedEntityIndex(dbFile, params.maxChunks);
        if (id) parentPort.postMessage({ id, ok: true, result: { warmed: true } });
      } catch (error) {
        if (id) parentPort.postMessage({ id, ok: false, error: String(error?.message ?? error) });
      }
      return;
    }
    if (kind === "entities") {
      try {
        const index = ensureCachedEntityIndex(dbFile, params.maxChunks);
        const result = queryNoteEntityIndex(index, params.cleaned, params.limit);
        parentPort.postMessage({ id, ok: true, result });
      } catch (error) {
        parentPort.postMessage({ id, ok: false, error: String(error?.message ?? error) });
      }
      return;
    }
    let db = null;
    try {
      // 每次检索完即关闭只读连接，避免在 Windows 上长期占用文件句柄
      db = new DatabaseSync(dbFile, { readOnly: true });
      db.exec("PRAGMA busy_timeout = 2000");
      const result = scanAndScoreChunks({ db, ...params });
      parentPort.postMessage({ id, ok: true, result });
    } catch (error) {
      parentPort.postMessage({ id, ok: false, error: String(error?.message ?? error) });
    } finally {
      try {
        db?.close();
      } catch {
        // 忽略关闭异常
      }
    }
  });
}
