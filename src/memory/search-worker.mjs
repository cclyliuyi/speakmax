import { DatabaseSync } from "node:sqlite";
import { parentPort } from "node:worker_threads";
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

if (parentPort) {
  parentPort.on("message", (msg) => {
    const { id, dbFile, ...params } = msg ?? {};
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
