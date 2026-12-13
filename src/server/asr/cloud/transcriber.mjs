import { LocalizedError, msg } from "../../../i18n/index.mjs";
import { fitTerms } from "../../../vocabulary/support.mjs";
import { encodeWav, SPEECH_SAMPLE_RATE } from "../../audio/pcm.mjs";
import { toModelError } from "../../providers/errors.mjs";
import { createMeter } from "../../refine/meter.mjs";
import { joinTexts, planWindows } from "../segment.mjs";
import { cloudModelOf, findCloudTranscriber } from "./vendors.mjs";

// 云端转写器：把一家的适配器包成本地转写链路第一跳要的样子，和本机的转写器（../host.mjs）同一个接口：
//   await transcriber.warmUp()                                   // 验证 key、模型名，也让第一次不慢
//   const { text } = await transcriber.transcribe(samples, { signal, audioId, vocabulary })   // 16 kHz 单声道
// 用户词典在这一层按清单里这个型号的上限挑好（vendors.mjs 的 vocabulary），适配器只管放进请求；
// 不收词表的型号、清单外的型号一个词都不交。
// 每次回了话记一笔账（规矩同 ../../refine/meter.mjs）：云端转写按时长或 token 收钱，和润色那一笔分开记。
// 模型一次吃不下的长录音（清单里写了 maxSeconds）在这一层切开（../segment.mjs，同本机模型），每段一个请求、各记一笔账；
// 全是静音的段不发：误按了热键没说话，不该花一次钱，有的模型拿到静音还会编出字来。
// 出错时抛的都是 ModelError，服务端按同一套规矩告诉用户。

/** 一次最多等多久。实测 23 秒的录音 1.6 秒、55 秒的 1.8 秒，留足余量 */
const DEFAULT_TIMEOUT_MS = 30_000;
/** 云端分段请求的有界并发上限：兼顾长录音提速与厂商限流保护 */
const DEFAULT_MAX_CONCURRENCY = 4;

/** 有界并发映射：至多同时跑 limit 个任务，结果严格按输入顺序返回 */
async function mapBounded(items, limit, worker) {
  const results = new Array(items.length);
  const concurrency = Math.max(1, Math.min(limit, items.length));
  let cursor = 0;
  const runWorker = async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, runWorker));
  return results;
}

/**
 * @param {object} options
 * @param {{ vendor: string, model: string }} options.choice
 * @param {string} options.apiKey
 * @param {{ info: Function, warn: Function, error: Function }} options.log
 * @param {(record: object) => void} [options.onCall]
 * @param {typeof fetch} [options.fetch] 测试时换成假的
 */
export async function createCloudTranscriber({
  choice,
  apiKey,
  log,
  onCall = () => {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxConcurrency = DEFAULT_MAX_CONCURRENCY,
  fetch,
}) {
  const vendor = findCloudTranscriber(choice.vendor);
  if (!vendor) throw new LocalizedError(msg("key.unknownProvider", { id: choice.vendor }));
  const adapter = await vendor.load();
  const client = adapter.createClient({ apiKey, model: choice.model, ...(fetch ? { fetch } : {}) });
  // 清单外的型号不知道上限，整段交；也不知道收不收词表，不交
  const listed = cloudModelOf(vendor, choice.model);
  const maxSeconds = listed?.maxSeconds ?? null;
  const endpoint = { id: vendor.id, name: vendor.name };
  const described = (error) => toModelError(error, { provider: endpoint, apiKey, classify: adapter.classifyError });
  const metered = createMeter({ provider: endpoint, log, onCall });
  const withTimeout = (signal) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  };

  return {
    /** 标记该转写器内部统一负责长录音分段与有界并发，外层 local.mjs 不再串行预切分 */
    handlesSegmentation: true,

    async warmUp() {
      try {
        await metered("check", null, () => client.ping({ signal: AbortSignal.timeout(timeoutMs) }));
      } catch (error) {
        throw described(error);
      }
    },

    /**
     * @param {Float32Array} samples 16 kHz 单声道
     * @param {{ signal?: AbortSignal, audioId?: string, vocabulary?: readonly string[] }} [options] vocabulary：用户词典，按先后
     * @returns {Promise<{ text: string }>} 识别出的原文，去掉首尾空白，别的不动（那是润色的事）
     */
    async transcribe(samples, { signal, audioId = null, vocabulary = [] } = {}) {
      const windows = planWindows(samples, SPEECH_SAMPLE_RATE, maxSeconds);
      if (windows.length === 0) return { text: "" };
      // 切开的每一段都带上同一份
      const terms = fitTerms(vocabulary, listed?.vocabulary);
      // 这一跳送了几个（按这个型号的上限挑掉了几个）：词典"不生效"时先看这里
      if (vocabulary.length > 0) {
        log.info("vocabulary_fitted", {
          audio_id: audioId,
          hop: "transcribe",
          model: choice.model,
          sent: terms.length,
          of: vocabulary.length,
        });
      }
      try {
        // 各段按厂商可承受的有界并发发出，文字严格按原始分段顺序接回
        const replies = await mapBounded(windows, maxConcurrency, ([start, end]) => {
          const wav = encodeWav(samples.subarray(start, end), SPEECH_SAMPLE_RATE);
          return metered("dictation", audioId, () =>
            client.transcribe({ wav, signal: withTimeout(signal), vocabulary: terms }),
          );
        });
        return { text: joinTexts(replies.map((reply) => String(reply.text ?? ""))) };
      } catch (error) {
        throw described(error);
      }
    },
  };
}
