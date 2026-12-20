// OpenAI 润色模型的价目表。标准价（美元每百万 token），输入分未命中缓存和命中缓存，思考算在输出里。

const PER_MILLION = 1_000_000;

export const PRICES = Object.freeze({
  "gpt-6.1-terra": { input: 1, cached: 0.05, output: 5 },
});

/** 响应里带日期的快照名去掉日期后按型号查价 */
const SNAPSHOT = /-\d{4}-\d{2}-\d{2}$/;

const priceOf = (model) => PRICES[model] ?? PRICES[model.replace(SNAPSHOT, "")];

/**
 * 模型广场上标的价：输入（未命中缓存）和输出，美元每百万 token。价目表里没有是 null
 * @param {string} model
 * @returns {{ currency: "USD", input: number, output: number } | null}
 */
export function listPrice(model) {
  const price = priceOf(model);
  return price ? { currency: "USD", input: price.input, output: price.output } : null;
}

/**
 * 一次调用花了多少美元。价目表里没有这个型号时是 null。
 * @param {string} model
 * @param {{ input: number, cached: number, output: number }} tokens input 是没命中缓存的那部分
 */
export function costOf(model, tokens) {
  const price = priceOf(model);
  if (!price) return null;
  return (tokens.input * price.input + tokens.cached * price.cached + tokens.output * price.output) / PER_MILLION;
}
