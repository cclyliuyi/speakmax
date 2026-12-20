// OpenAI 云端转写的价目表。gpt-transcribe 按音频时长计费（约 $0.0045 / 分钟）。
// 记账统一记美元；价目改动时更新此处常量。

/** 每秒美元（约 $0.0045 / 分钟，折合 $0.27 / 小时） */
export const PRICES = Object.freeze({ "gpt-transcribe": { second: 0.0045 / 60 } });

/**
 * 一次花了多少美元；价目里没有的型号是 null
 * @param {string} model
 * @param {{ seconds: number }} usage
 */
export function costOf(model, { seconds }) {
  const price = PRICES[model];
  return price ? seconds * price.second : null;
}

/**
 * 模型广场上标的价：转一小时音频多少钱（美元）。
 * @param {string} model
 * @returns {{ currency: "USD", perHour: number, approx: boolean } | null}
 */
export function listPrice(model) {
  const price = PRICES[model];
  return price ? { currency: "USD", perHour: Math.round(price.second * 3600 * 100) / 100, approx: true } : null;
}
