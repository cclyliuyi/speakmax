import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { actionOf } from "../hotkeys/actions.mjs";
import { msg } from "../i18n/index.mjs";
import { findLanguage } from "../languages.mjs";

// 一次听写结束后主进程要做的事：存录音、记历史、把文字贴出去。
// 和原版一样，录音存在 Recordings/<audio_id> 下，失败的也存（docs/08-local-data.md）。

/** audio_id 会拼进文件名，只接受页面用 crypto.randomUUID() 生成的那种格式 */
const AUDIO_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function checkRecording({ audioId, durationSeconds, audio }) {
  if (typeof audioId !== "string" || !AUDIO_ID.test(audioId)) throw new TypeError("audioId 不是 UUID");
  if (!Number.isFinite(durationSeconds) || durationSeconds < 0) throw new TypeError("durationSeconds 不是有效的时长");
  if (!(audio instanceof ArrayBuffer) && !ArrayBuffer.isView(audio)) throw new TypeError("audio 不是二进制数据");
}

/**
 * 这一次是哪个功能、翻译的原文和目标语言（存进历史）。页面不写功能的是语音输入；
 * 功能要是录音会话的动作（语音输入、语音翻译），语言要是语言表里的
 */
function featureOf({ kind = "dictate", sourceText = null, outputLanguage = null }) {
  if (actionOf(kind)?.handler !== "session") throw new TypeError(`kind 不是说话的功能：${JSON.stringify(kind)}`);
  if (sourceText !== null && typeof sourceText !== "string") throw new TypeError("sourceText 不是文字");
  if (outputLanguage !== null && findLanguage(outputLanguage)?.id !== outputLanguage) {
    throw new TypeError(`outputLanguage 不是能译成的语言：${JSON.stringify(outputLanguage)}`);
  }
  return { kind, sourceText, outputLanguage };
}

/**
 * @param {object} deps
 * @param {string} deps.recordingsDir
 * @param {{ add: Function }} deps.history
 * @param {(text: string) => Promise<{ ok: boolean }>} deps.paste
 * @param {(text: string) => void} deps.writeClipboard
 * @param {{ warn: Function, error: Function }} deps.log
 */
export function createDelivery({ recordingsDir, history, paste, writeClipboard, log, now = () => new Date() }) {
  const record = (payload, fields) => {
    checkRecording(payload);
    const feature = featureOf(payload);
    mkdirSync(recordingsDir, { recursive: true });
    // 历史里只记文件名，不记完整路径：家目录整个搬了家也对得上
    const audioFile = `${payload.audioId}.webm`;
    const { audio } = payload;
    // 视图可能只是底层缓冲区的一段，只写它自己那一段
    const bytes = ArrayBuffer.isView(audio)
      ? new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength)
      : new Uint8Array(audio);
    writeFileSync(join(recordingsDir, audioFile), bytes);
    history.add({
      id: payload.audioId,
      ...feature,
      duration: payload.durationSeconds,
      audioFile,
      ...(typeof payload.mode === "string" ? { mode: payload.mode } : {}),
      createdAt: now().toISOString(),
      ...fields,
    });
  };

  const safeRecord = (payload, fields) => {
    try {
      record(payload, fields);
    } catch (error) {
      log.error("delivery_record_failed", { audio_id: payload.audioId, error: String(error?.message ?? error) });
    }
  };

  return {
    /**
     * 成品回来了：先校验参数、立即贴字上屏（消除磁盘写 WebM 与 SQLite I/O 对贴字的同步阻塞），随后落盘记历史。
     * 贴不进去时把文字放进剪贴板，用户不会丢字；落盘异常单独记错误日志，不毁掉已贴出的结果。
     * @returns {Promise<{ notice: object | null }>}
     */
    async completed(payload) {
      if (typeof payload.text !== "string") throw new TypeError("text 不是字符串");
      checkRecording(payload);
      featureOf(payload);
      if (payload.text === "") {
        safeRecord(payload, { status: "completed", refinedText: "", error: null });
        return { notice: msg("delivery.silent"), pasted: false };
      }
      let notice = null;
      let pasted = false;
      const pasteStarted = performance.now();
      try {
        const targetWindow =
          Number.isSafeInteger(payload.targetWindow) && payload.targetWindow > 0 ? payload.targetWindow : undefined;
        const result = await paste(payload.text, { targetWindow });
        pasted = result.ok === true;
        if (!result.ok) {
          log.warn("paste_not_permitted", { audio_id: payload.audioId, reason: result.reason });
          if (result.reason === "not_trusted") notice = msg("delivery.noAccessibility");
          else if (result.reason === "elevated") notice = msg("delivery.elevated");
          else if (result.reason === "target_changed") {
            writeClipboard(payload.text);
            notice = msg("delivery.targetChanged");
          } else {
            if (result.reason === "clipboard") writeClipboard(payload.text);
            notice = msg("delivery.pasteFailed");
          }
        }
      } catch (error) {
        log.error("paste_failed", { audio_id: payload.audioId, error: String(error?.message ?? error) });
        writeClipboard(payload.text);
        notice = msg("delivery.pasteFailed");
      }
      const stopToAckMs = Date.now() - payload.stoppedAt;
      log.info?.("dictation_paste", {
        audio_id: payload.audioId,
        paste_ack_ms: Math.round(performance.now() - pasteStarted),
        ...(Number.isFinite(stopToAckMs) && stopToAckMs >= 0 ? { stop_to_paste_ack_ms: stopToAckMs } : {}),
        ...(Number.isFinite(payload.captureStopMs) && payload.captureStopMs >= 0
          ? { capture_stop_ms: payload.captureStopMs }
          : {}),
        ...(Number.isFinite(payload.resultWaitMs) && payload.resultWaitMs >= 0
          ? { result_wait_ms: payload.resultWaitMs }
          : {}),
        pasted,
        fallback: payload.fallback === true,
      });
      safeRecord(payload, { status: "completed", refinedText: payload.text, error: null });
      return { notice: notice ?? (payload.fallback === true ? msg("delivery.asrFallback") : null), pasted };
    },

    /** 这次听写失败了：录音和原因记进历史 */
    failed(payload) {
      if (typeof payload.error !== "string") throw new TypeError("error 不是字符串");
      record(payload, { status: "failed", refinedText: "", error: payload.error });
    },
  };
}
