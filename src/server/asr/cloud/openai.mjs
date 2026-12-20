import { msg } from "../../../i18n/index.mjs";
import { encodeWav } from "../../audio/pcm.mjs";
import { quote } from "../../providers/errors.mjs";
import { classifyError as classifyUpload, postAudio, textIn, UploadError } from "./multipart.mjs";
import { costOf } from "./prices/openai.mjs";
import { cloudModelOf, findCloudTranscriber } from "./vendors.mjs";

// OpenAI 的云端转写适配器：gpt-transcribe 的同步接口（/v1/audio/transcriptions）。
//   - POST multipart 交 model、file（wav）和 keywords[] 热词（最多 1000 个）
//   - 回话里带有 usage.seconds，按录音时长记账；没有时按 wav 头算时长兜底
//   - 0.1 秒静音 ping 返回 200 且 text 为 ""，用来验证 key、模型名和网络

const NAME = "OpenAI";
const ENDPOINT = "https://api.openai.com/v1/audio/transcriptions";
const SILENCE = encodeWav(new Float32Array(1_600), 16_000);

/** 热词放到多值字段 keywords[]（实测 574 个词 200 通过且不占输出 token） */
const VOCABULARY = { hotwords: (terms) => ({ "keywords[]": terms }) };

/** wav 有几秒：数据的字节数除以每秒的字节数 */
const secondsOf = (wav) => wav.readUInt32LE(40) / wav.readUInt32LE(28);

/**
 * @param {{ apiKey: string, model: string, fetch?: typeof fetch }} options
 * @returns {{ ping(o: { signal?: AbortSignal }): Promise<{ text: string, usage: object }>,
 *   transcribe(o: { wav: Buffer, signal?: AbortSignal, vocabulary?: readonly string[] }): Promise<{ text: string, usage: object }> }}
 */
export function createClient({ apiKey, model, fetch = globalThis.fetch }) {
  const listed = cloudModelOf(findCloudTranscriber("openai"), model);
  const place = listed?.vocabulary ? VOCABULARY[listed.vocabulary.kind] : null;
  if (listed?.vocabulary && !place) throw new Error(`OpenAI 不会放 ${listed.vocabulary.kind} 这种词表（${model}）`);

  async function transcribe({ wav, signal, vocabulary = [] }) {
    const payload = await postAudio(ENDPOINT, {
      name: NAME,
      apiKey,
      wav,
      fields: { model, ...(place && vocabulary.length > 0 ? place(vocabulary) : {}) },
      signal,
      fetch,
    });
    const seconds = typeof payload?.usage?.seconds === "number" ? payload.usage.seconds : secondsOf(wav);
    return {
      text: textIn(payload, NAME),
      usage: {
        model: payload.model ?? model,
        inputTokens: 0,
        audioTokens: 0,
        cachedTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        costUsd: costOf(model, { seconds }),
      },
    };
  }

  return { ping: ({ signal }) => transcribe({ wav: SILENCE, signal }), transcribe };
}

/** 先认 OpenAI 自己的错误码（额度、地区、找不到模型），其余交给状态码通用分类 */
export function classifyError(error) {
  if (error instanceof UploadError) {
    if (error.code === "insufficient_quota") return { kind: "key", problem: msg("model.noQuota") };
    if (error.code === "unsupported_country_region_territory") {
      return { kind: "unavailable", problem: msg("model.regionBlocked", { provider: NAME, said: quote(error.said) }) };
    }
    if (error.code === "model_not_found") {
      return { kind: "other", problem: msg("model.notFound", { provider: NAME, said: quote(error.said) }) };
    }
  }
  return classifyUpload(error, { name: NAME });
}
