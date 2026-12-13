import { msg } from "../../i18n/index.mjs";
import {
  compareResonance,
  createEmbedder,
  DEFAULT_MEMORY_THRESHOLD,
  focusExcerpt,
  formatRelativeAge,
  openMemoryStore,
  parseVoiceSearchCommand,
  summarizeCapsule,
} from "../../memory/index.mjs";

// 跨时间语义共振的应用层编排：连接 memory.db、悬浮条原地细胶囊与不抢焦点记忆卡片。
// 不直接碰 Electron 窗口与文件系统对话框，方便独立单测。

/** 默认每天早晚各扫描一次新增笔记（本地时间 09:00 与 21:00） */
export const DEFAULT_AUTO_SYNC_HOURS = Object.freeze([9, 21]);

/**
 * 计算给定时间所属的最近一次定时扫描窗口标识（`YYYY-MM-DD#HH`），用于确保每个早/晚窗口最多自动扫描一次。
 * @param {Date} date
 * @param {readonly number[]} [hours]
 * @returns {string | null}
 */
export function autoSyncSlotKey(date, hours = DEFAULT_AUTO_SYNC_HOURS) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  const validHours = [...new Set((hours ?? []).filter((h) => Number.isInteger(h) && h >= 0 && h <= 23))].sort(
    (a, b) => a - b,
  );
  if (validHours.length === 0) return null;

  const hour = date.getHours();
  let slotHour = null;
  for (const h of validHours) {
    if (h <= hour) slotHour = h;
  }

  let slotDate = date;
  if (slotHour === null) {
    slotDate = new Date(date.getFullYear(), date.getMonth(), date.getDate() - 1);
    slotHour = validHours.at(-1);
  }

  const year = String(slotDate.getFullYear()).padStart(4, "0");
  const month = String(slotDate.getMonth() + 1).padStart(2, "0");
  const day = String(slotDate.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}#${String(slotHour).padStart(2, "0")}`;
}

/**
 * @param {object} options
 * @param {string} options.dbFile memory.db 路径
 * @param {() => boolean} options.isEnabled 是否开启跨时间语义共振
 * @param {() => string[]} options.folders 已授权只读扫描的笔记文件夹列表
 * @param {() => Array<{ id: string, text: string, createdAt: string }>} options.readHistory 读取已有语音历史
 * @param {(payload: object | null) => void} options.pushCapsule 向悬浮条推送或收起细胶囊
 * @param {{ isOpen: boolean, show: Function, update: Function, hide: Function }} options.card 记忆卡片窗口
 * @param {(text: string) => Promise<{ ok: boolean }>} options.paste 贴字到当前光标处
 * @param {(text: string) => void} options.copy 复制到剪贴板
 * @param {(req: { system: string, user: string, signal?: AbortSignal }) => Promise<string | null>} [options.complete]
 * @param {{ info?: Function, warn?: Function, error?: Function }} [options.log]
 */
export function createMemoryController({
  dbFile,
  isEnabled,
  isPrivateMode = () => false,
  folders,
  readHistory,
  pushCapsule,
  card,
  paste,
  copy,
  complete = null,
  openFile = null,
  getEmbedder = null,
  getThresholdLevel = () => DEFAULT_MEMORY_THRESHOLD,
  onProgress = null,
  autoSync = false,
  autoSyncHours = DEFAULT_AUTO_SYNC_HOURS,
  autoSyncCheckIntervalMs = 60 * 1000,
  now = () => new Date(),
  log = {},
}) {
  const store = openMemoryStore(dbFile);
  const defaultEmbedder = createEmbedder({ log });
  const embedderFor = ({ localOnly = false } = {}) => {
    if (localOnly || isPrivateMode()) return defaultEmbedder;
    return typeof getEmbedder === "function" ? getEmbedder() : defaultEmbedder;
  };
  const currentEmbedder = () => embedderFor();

  let active = null;
  let compareAbort = null;
  let closed = false;

  let syncRun = null;
  let syncAbort = null;
  let queuedSync = null;
  let lastNotifyAt = 0;
  let syncStatus = {
    running: false,
    phase: "idle",
    model: null,
    isLocal: true,
    error: null,
    totalFiles: 0,
    processedFiles: 0,
    updatedFiles: 0,
    indexedChunks: 0,
    lastCompleted: null,
  };

  function emitProgress(force = false) {
    const now = Date.now();
    if (!force && now - lastNotifyAt < 350) return;
    lastNotifyAt = now;
    onProgress?.({ ...syncStatus });
  }

  const viewOf = (session) => {
    if (!session || session.hits.length === 0) return null;
    const hit = session.hits[session.index] ?? session.hits[0];
    const compare = session.comparisons.get(hit.id) ?? null;
    return {
      id: session.id,
      index: session.index,
      hits: session.hits.map((item) => {
        const focused = focusExcerpt(item.content, session.currentText);
        return {
          ...item,
          excerpt: focused.text,
          highlights: focused.highlights,
          fullPath: item.source === "markdown" ? item.sourceId : null,
          ageLabel: item.source === "markdown" ? item.title : formatRelativeAge(item.createdAt),
        };
      }),
      compare,
    };
  };

  let scheduleTimer = null;
  let lastScheduledSlot = null;

  function stopAutoSync() {
    clearInterval(scheduleTimer);
    scheduleTimer = null;
  }

  function close(reason = "close") {
    compareAbort?.abort();
    compareAbort = null;
    if (card.isOpen) card.hide();
    if (active) {
      log.info?.("memory_card_closed", { reason });
      active = null;
    }
  }

  const controller = {
    get open() {
      return card.isOpen;
    },

    async runSync({ includeHistory = true } = {}) {
      if (closed) return { scannedFiles: 0, updatedFiles: 0, indexedChunks: 0 };
      const embedder = currentEmbedder();
      const abort = new AbortController();
      syncAbort = abort;
      syncStatus = {
        running: true,
        phase: "scanning",
        model: embedder.model,
        isLocal: Boolean(embedder.isLocal),
        error: null,
        totalFiles: 0,
        processedFiles: 0,
        updatedFiles: 0,
        indexedChunks: 0,
        lastCompleted: syncStatus.lastCompleted,
      };
      emitProgress(true);
      try {
        if (includeHistory) {
          const rawHistory = readHistory();
          const eligibleHistory = embedder.isLocal
            ? rawHistory
            : rawHistory.filter((entry) => entry?.mode !== "private");
          const histRes = await store.syncHistory(eligibleHistory, { embedder, signal: abort.signal });
          if (histRes?.aborted || abort.signal.aborted) {
            if (!queuedSync) {
              syncStatus = { ...syncStatus, running: false, phase: "idle", error: null };
              emitProgress(true);
            }
            return { scannedFiles: 0, updatedFiles: 0, indexedChunks: 0, aborted: true };
          }
        }
        const result = await store.syncFolders(folders(), {
          embedder,
          signal: abort.signal,
          onProgress: (progress) => {
            if (abort.signal.aborted) return;
            syncStatus = { ...syncStatus, running: true, ...progress };
            emitProgress(false);
          },
        });
        if (result?.aborted || abort.signal.aborted) {
          if (!queuedSync) {
            syncStatus = { ...syncStatus, running: false, phase: "idle", error: null };
            emitProgress(true);
          }
          return {
            scannedFiles: result.scannedFiles,
            updatedFiles: result.updatedFiles,
            indexedChunks: result.indexedChunks,
            aborted: true,
          };
        }
        const completed = { ...result, model: embedder.model, isLocal: Boolean(embedder.isLocal) };
        lastScheduledSlot = autoSyncSlotKey(now(), autoSyncHours);
        syncStatus = {
          running: false,
          phase: "idle",
          model: embedder.model,
          isLocal: Boolean(embedder.isLocal),
          error: null,
          totalFiles: result.scannedFiles,
          processedFiles: result.scannedFiles,
          updatedFiles: result.updatedFiles,
          indexedChunks: result.indexedChunks,
          lastCompleted: completed,
        };
        emitProgress(true);
        return completed;
      } catch (error) {
        if (abort.signal.aborted || error?.name === "AbortError") {
          if (!queuedSync) {
            syncStatus = { ...syncStatus, running: false, phase: "idle", error: null };
            emitProgress(true);
          }
          return { scannedFiles: 0, updatedFiles: 0, indexedChunks: 0, aborted: true };
        }
        const reason = String(error?.message ?? error);
        log.warn?.("memory_sync_failed", { model: embedder.model, error: reason });
        syncStatus = {
          ...syncStatus,
          running: false,
          phase: "error",
          model: embedder.model,
          isLocal: Boolean(embedder.isLocal),
          error: reason,
        };
        emitProgress(true);
        return { scannedFiles: 0, updatedFiles: 0, indexedChunks: 0, error: reason };
      } finally {
        if (syncAbort === abort) syncAbort = null;
      }
    },

    /** 后台全量增量同步历史语音与授权笔记文件夹 */
    async syncAll({ restart = false } = {}) {
      return this.scheduleSync({ includeHistory: true, restart });
    },

    /** 重新扫描已授权的笔记文件夹 */
    async rescanFolders({ restart = false } = {}) {
      return this.scheduleSync({ includeHistory: false, restart });
    },

    /**
     * 后台单飞排队执行同步：已有任务在跑时合并下一次请求；restart=true 时立刻中止旧任务并用最新配置重跑。
     */
    scheduleSync({ includeHistory = true, restart = false } = {}) {
      if (closed) return Promise.resolve({ scannedFiles: 0, updatedFiles: 0, indexedChunks: 0 });
      if (syncRun) {
        queuedSync = { includeHistory: Boolean(queuedSync?.includeHistory || includeHistory) };
        if (restart) syncAbort?.abort();
        return syncRun;
      }
      syncRun = (async () => {
        let next = { includeHistory };
        let lastResult = { scannedFiles: 0, updatedFiles: 0, indexedChunks: 0 };
        while (next && !closed) {
          queuedSync = null;
          lastResult = await this.runSync(next);
          next = queuedSync;
        }
        return lastResult;
      })().finally(() => {
        syncRun = null;
      });
      return syncRun;
    },

    /** 中止当前与排队中的后台同步 */
    cancelSync() {
      queuedSync = null;
      syncAbort?.abort();
      if (!syncRun) {
        syncStatus = { ...syncStatus, running: false, phase: "idle", error: null };
        emitProgress(true);
      }
    },

    syncState() {
      return { ...syncStatus };
    },

    /** 开口说话时预先唤醒只读检索 Worker */
    warmEntityRecall() {
      if (closed || !isEnabled()) return;
      store.warmWorker();
    },

    /**
     * 事中检索本地笔记 Top-5 专有实体供第二跳大模型消歧（25ms 硬超时熔断，绝不拖慢上屏，同时记录命中与超时）。
     */
    async recallEntitiesForDictation(text, { timeoutMs = 25 } = {}) {
      if (closed || !isEnabled() || !text || text.trim() === "") return [];
      try {
        const res = await store.recallEntities({ text, limit: 5, timeoutMs });
        if (res.timedOut) {
          log.info?.("memory_entity_recall_timeout", { latency_ms: res.latencyMs });
        } else if (res.entities.length > 0) {
          log.info?.("memory_entity_recall_hit", { count: res.entities.length, latency_ms: res.latencyMs });
        }
        return res.entities;
      } catch {
        return [];
      }
    },

    /**
     * 一次听写上屏之后异步跑：先写入本次索引，再检索是否命中跨时间共振。
     */
    async onDelivered({ audioId, kind, text, durationSeconds, mode = null }) {
      if (closed || kind !== "dictate" || !text || text.trim() === "") return;
      if (!isEnabled()) return;
      try {
        const localOnly = mode === "private" || isPrivateMode();
        const embedder = embedderFor({ localOnly });
        await store.indexDictation({
          id: audioId,
          text,
          createdAt: new Date().toISOString(),
          embedder,
        });
        const hits = await store.search({
          text,
          duration: durationSeconds ?? 0,
          excludeId: audioId,
          thresholdLevel: getThresholdLevel(),
          embedder,
        });
        if (hits.length === 0 || closed || !isEnabled()) return;
        close("replaced");
        active = {
          id: audioId,
          currentText: text,
          hits,
          index: 0,
          comparisons: new Map(),
          isPrivate: localOnly,
        };
        pushCapsule({
          id: active.id,
          summary: summarizeCapsule(hits[0]),
        });
        log.info?.("memory_resonance_hit", { audio_id: audioId, hits: hits.length, top_score: hits[0].score });
      } catch (error) {
        log.warn?.("memory_resonance_failed", { error: String(error?.message ?? error) });
      }
    },

    /**
     * 方案 A：识别到“去笔记里找”口令后直接按语义查 Top 5 笔记并弹出卡片，不贴文字到当前输入框。
     */
    async onVoiceCommand({ audioId, text, mode = null }) {
      if (closed || !isEnabled()) return { handled: false };
      const intent = parseVoiceSearchCommand(text);
      if (!intent) return { handled: false };

      try {
        const localOnly = mode === "private" || isPrivateMode();
        const res = await store.testSearch({
          text: intent.query,
          embedder: embedderFor({ localOnly }),
          limit: 5,
          thresholdLevel: getThresholdLevel(),
        });
        if (!res.ok) {
          return { handled: true, hits: 0, notice: msg("memory.voiceSearch.failed", { reason: res.error }) };
        }
        if (res.scanned === 0 || res.hits.length === 0) {
          return { handled: true, hits: 0, notice: msg("memory.voiceSearch.empty") };
        }
        close("voice_search");
        active = {
          id: audioId ?? `voice-${Date.now()}`,
          currentText: intent.query,
          hits: res.hits,
          index: 0,
          comparisons: new Map(),
          isPrivate: localOnly,
        };
        pushCapsule(null);
        card.show(viewOf(active));
        log.info?.("memory_voice_search_hit", {
          audio_id: active.id,
          hits: res.hits.length,
          top_score: res.hits[0].score,
        });
        return {
          handled: true,
          hits: res.hits.length,
          notice: msg("memory.voiceSearch.found", { count: res.hits.length }),
        };
      } catch (error) {
        const reason = String(error?.message ?? error);
        log.warn?.("memory_voice_search_failed", { error: reason });
        return { handled: true, hits: 0, notice: msg("memory.voiceSearch.failed", { reason }) };
      }
    },

    /** 悬浮条原地细胶囊上的点击 */
    onBarAction({ action, id }) {
      if (action !== "open" || !active || active.id !== id) return;
      const view = viewOf(active);
      if (view) card.show(view);
    },

    /** 记忆卡片里的按钮动作 */
    async onCardAction(action) {
      if (!active) return;
      const current = active;
      const hit = current.hits[current.index] ?? current.hits[0];
      if (!hit) return;

      if (action === "close") {
        close("button");
        return;
      }
      if (action === "prev" || action === "next") {
        const delta = action === "prev" ? -1 : 1;
        current.index = (current.index + delta + current.hits.length) % current.hits.length;
        card.update(viewOf(current));
        return;
      }
      if (action === "copy") {
        copy(hit.content);
        return;
      }
      if (action === "openNote") {
        if (hit.source === "markdown" && hit.sourceId && typeof openFile === "function") {
          Promise.resolve(openFile(hit.sourceId)).catch((error) =>
            log.warn?.("memory_open_note_failed", { error: String(error?.message ?? error) }),
          );
          close("open_note");
        }
        return;
      }
      if (action === "append") {
        const result = await paste(`\n${hit.content}`).catch(() => ({ ok: false }));
        if (!result?.ok) copy(hit.content);
        return;
      }
      if (action === "dismiss") {
        store.dismiss(current.currentText, hit.id);
        current.hits = current.hits.filter((item) => item.id !== hit.id);
        if (current.hits.length === 0) {
          close("dismissed");
          return;
        }
        current.index = Math.min(current.index, current.hits.length - 1);
        card.update(viewOf(current));
        return;
      }
      if (action === "compare") {
        const existing = current.comparisons.get(hit.id);
        if (existing && existing.status !== "loading") return;
        compareAbort?.abort();
        compareAbort = new AbortController();
        current.comparisons.set(hit.id, { status: "loading", mode: "local", text: "" });
        card.update(viewOf(current));

        const allowCloudCompare = !current.isPrivate && !isPrivateMode() && typeof complete === "function";
        const result = await compareResonance({
          currentText: current.currentText,
          hit,
          complete: allowCloudCompare ? complete : null,
          signal: compareAbort.signal,
        });
        if (active !== current || compareAbort.signal.aborted) return;
        current.comparisons.set(hit.id, { status: "done", ...result });
        card.update(viewOf(current));
      }
    },

    onOutside() {
      close("outside");
    },

    close,

    stats() {
      return store.stats();
    },

    async testSearch(text) {
      try {
        const res = await store.testSearch({
          text,
          embedder: currentEmbedder(),
          limit: 3,
          thresholdLevel: getThresholdLevel(),
        });
        if (!res.ok) return res;
        return {
          ...res,
          hits: res.hits.map((item) => ({
            ...item,
            ageLabel: item.source === "markdown" ? item.title : formatRelativeAge(item.createdAt),
          })),
        };
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) };
      }
    },

    clear() {
      this.cancelSync();
      close("cleared");
      store.clear();
    },

    /** 同步或停止每日早晚各一次的定时增量扫描 */
    refreshAutoSync() {
      const initialSlot = autoSyncSlotKey(now(), autoSyncHours);
      if (!autoSync || closed || !isEnabled() || initialSlot === null || autoSyncCheckIntervalMs <= 0) {
        stopAutoSync();
        return;
      }
      if (lastScheduledSlot === null) {
        lastScheduledSlot = initialSlot;
      }
      if (!scheduleTimer) {
        scheduleTimer = setInterval(() => {
          if (closed || !isEnabled() || folders().length === 0) return;
          const currentSlot = autoSyncSlotKey(now(), autoSyncHours);
          if (!currentSlot || currentSlot === lastScheduledSlot) return;
          if (syncStatus.running) return;
          lastScheduledSlot = currentSlot;
          log.info?.("memory_scheduled_sync", { slot: currentSlot });
          controller
            .scheduleSync({ includeHistory: false })
            .catch((error) => log.warn?.("memory_auto_poll_failed", { error: String(error?.message ?? error) }));
        }, autoSyncCheckIntervalMs);
        scheduleTimer.unref?.();
      }
    },

    dispose() {
      if (closed) return;
      closed = true;
      stopAutoSync();
      controller.cancelSync();
      close("quit");
      store.close();
    },
  };

  if (autoSync && isEnabled()) controller.refreshAutoSync();
  return controller;
}
