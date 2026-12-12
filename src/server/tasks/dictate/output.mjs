import { Converter } from "opencc-js/t2cn";
import { NO_SPEECH_MARK } from "./prompt.mjs";

// 模型的原始输出 → 要贴出去的文字。两条链路的最后一步都是它：不管成品是听录音写的（原生），
// 还是拿转写出的原文润色的（本地转写），收尾的规矩一样。
// 下面几样都是模型偶尔写坏的地方，提示词里说了也压不住，所以在代码里兜底。
// 数字来自 scripts/dev/eval-prompt.mjs：同一批 60 条真实录音跑了 12 遍，共 720 条成品。

const toSimplified = Converter({ from: "t", to: "cn" });
/**
 * 成品前面多出来的一个外文词（720 条里 14 条，像 "me""thought""get_prompt""особен"）。
 * 它们要么紧贴着后面的汉字，要么单独占一行；他真以英文开头时后面是空格或标点（原版 2853 条成品里只有 1 条例外）。
 */
const LEAKED_PREFIX = /^(me|the|thought|get_prompt|any|особен)(?:\.?(?=\p{Script=Han})|[ \t]*\n\s*)/u;
const ONLY_FILLERS = /^[嗯呃啊哦噢唔唉额诶\s\p{P}]*$/u;
const FILLER_WORDS = /嗯|呃|啊|哦|噢|唔|唉|额|诶|那个|这个|就是说?|然后呢?|对吧|呢|嘛|呀|啦|哈/gu;
// 汉字与单个阿拉伯数字各记 1 单元（避免“一三八零零”转成“13800”时被当成 1 个词而误判截断）；英文单词按 2 单元计
const SUBSTANTIVE_UNITS = /\p{Script=Han}|[0-9]|[A-Za-z]+/gu;
/** 原文有效内容至少达到这么多单元才触发防截断兜底，避免短口语误报 */
const MIN_TRUNCATION_CHECK_UNITS = 16;
/** 无明确推翻/改口意图时，若润色后有效内容骤降至原文 48% 以下，判定为模型截断并回退原稿 */
const MIN_RETENTION_RATIO = 0.48;
/** 专门用于防截断放行的明确改口/推翻信号：排除日常高频的“是不是”“应该是”，免得把截断兜底架空 */
const TRUNCATION_REPAIR =
  /不对|说错了?|讲错了?|写错了?|撤回|重来|重新说|改成|换成|前面(?:那个|说的)?(?:不算|先不做|不用|删掉|去掉)|算了[，,、 ]*(?:不要|别|不做了|换|改)|(?<!是)不是[，,、 ]|\b(?:actually|correction|scratch that|never ?mind|i mean|instead|rather)\b/iu;
const SPOKEN_REPAIR =
  /不对|不是|改成|应该是|换成|说错|写成|撤回|算了|\b(actually|correction|rather|instead|sorry|i mean|make it)\b/iu;
const PROTECTED_LITERAL = /(?<![\w.])(?:v\d+(?:\.\d+){1,3}|(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)(?!\w|\.\d)/giu;

function substantiveUnitCount(value) {
  const stripped = String(value ?? "")
    .normalize("NFKC")
    .replace(FILLER_WORDS, "");
  let total = 0;
  for (const token of stripped.match(SUBSTANTIVE_UNITS) ?? []) {
    total += /^[A-Za-z]+$/.test(token) ? 2 : 1;
  }
  return total;
}

/**
 * 没有人声（标记）或没有输出时是空字符串。
 * - 繁转简：提示词里写了"一律写简体字"，模型仍会在一长段话中间冒出"這個"，同一条录音 6 遍里出现 5 遍。
 * - 去掉最后的句号：原版近两个月的成品里，以陈述句收尾的有八成多不带句号，中间各段的句号都在。
 */
export function textFromModelOutput(output, transcript = "", { period } = {}) {
  const text = (output ?? "").trim();
  if (text === NO_SPEECH_MARK) return "";
  const original = transcript.normalize("NFKC").toLowerCase();
  const cleaned = text.replace(LEAKED_PREFIX, (matched, word) => (original.includes(word) ? matched : ""));
  const simplified = toSimplified(cleaned);
  if (period === "keep") return simplified;
  // 英文三点省略号与 URL/版本号中的点必须原样保留。
  return simplified.replace(period === "drop" ? /(?:。|(?<!\.)\.)$/u : /。$/u, "");
}

/** 校验整理成品：拦下无故判空、大幅截断，以及篡改明确版本号/时间；口述中有改口时允许模型按最终意图删改。 */
export function checkPolishedDictation(text, transcript) {
  if (!text.trim()) return ONLY_FILLERS.test(transcript) ? null : "empty_output";
  if (!TRUNCATION_REPAIR.test(transcript)) {
    const spokenUnits = substantiveUnitCount(transcript);
    if (spokenUnits >= MIN_TRUNCATION_CHECK_UNITS && substantiveUnitCount(text) < spokenUnits * MIN_RETENTION_RATIO) {
      return "truncated_output";
    }
  }
  if (SPOKEN_REPAIR.test(transcript)) return null;
  const literals = (value) =>
    (value.normalize("NFKC").toLowerCase().match(PROTECTED_LITERAL) ?? []).map((literal) =>
      literal.replace(/^0(?=\d:)/, ""),
    );
  const spoken = literals(transcript);
  if (spoken.length === 0) return null;
  const written = new Set(literals(text));
  return spoken.some((literal) => !written.has(literal)) ? "literal_changed" : null;
}
