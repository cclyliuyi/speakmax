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
 * 事中毫秒级专有实体召回：扫描本地笔记标题、小节标题与加粗/代码专名，结合语境重合与拼音同音匹配返回 Top-5 实体。
 */
export function scanNoteEntities({ db, cleaned, limit = 5, maxChunks = 1200 }) {
  const text = String(cleaned ?? "").trim();
  if (!text) return { entities: [], scanned: 0 };

  const qTerms = new Set(extractTerms(text));
  const lowerText = text.toLowerCase();
  const parsedTranscript = parseTranscriptStructure(text);
  const stmt = db.prepare(
    `SELECT title, heading, content
     FROM memory_chunks
     WHERE source = 'markdown'
     ORDER BY created_at DESC
     LIMIT ?`,
  );

  const scores = new Map();
  const surfaceOf = new Map();
  const phoneticChecked = new Map();
  let scanned = 0;

  for (const row of stmt.iterate(maxChunks)) {
    scanned += 1;
    const headerSummary = `${row.title ?? ""}\n${row.heading ?? ""}\n${String(row.content ?? "").slice(0, 260)}`;
    let shared = 0;
    if (qTerms.size > 0) {
      for (const dt of extractTerms(headerSummary)) {
        if (qTerms.has(dt)) shared += 1;
      }
    }

    const entities = collectChunkEntities(row.title, row.heading, row.content);
    for (const entity of entities) {
      const key = termKey(entity);
      if (!key) continue;
      if (!surfaceOf.has(key)) surfaceOf.set(key, entity);

      let phoneticHit = phoneticChecked.get(key);
      if (phoneticHit === undefined) {
        phoneticHit = Boolean(
          findPhoneticSpanInTranscript(text, entity, { parsed: parsedTranscript, allowCrossLingual: true }),
        );
        phoneticChecked.set(key, phoneticHit);
      }

      if (!phoneticHit && shared < 1) continue;
      const alreadyExact = lowerText.includes(entity.toLowerCase());
      let gain = 0;
      if (phoneticHit) gain += 120;
      if (shared >= 1) gain += Math.min(75, shared * 22) * (alreadyExact ? 0.25 : 1);
      if (gain <= 0) continue;

      const prev = scores.get(key) ?? 0;
      if (gain > prev) scores.set(key, gain);
    }
  }

  const entities = [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)
    .slice(0, Math.max(1, Math.min(5, limit)))
    .map(([key]) => surfaceOf.get(key));

  return { entities, scanned };
}

if (parentPort) {
  parentPort.on("message", (msg) => {
    const { id, kind = "chunks", dbFile, ...params } = msg ?? {};
    let db = null;
    try {
      // 每次检索完即关闭只读连接，避免在 Windows 上长期占用文件句柄
      db = new DatabaseSync(dbFile, { readOnly: true });
      db.exec("PRAGMA busy_timeout = 2000");
      const result = kind === "entities" ? scanNoteEntities({ db, ...params }) : scanAndScoreChunks({ db, ...params });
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
