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
const SPOKEN_REPAIR =
  /不对|不是|改成|应该是|换成|说错|写成|撤回|算了|\b(actually|correction|rather|instead|sorry|i mean|make it)\b/iu;
const PROTECTED_LITERAL = /(?<![\w.])(?:v\d+(?:\.\d+){1,3}|(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)(?!\w|\.\d)/giu;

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

/** 只校验已经写成明确格式的信息。口述中有改口时，让模型按最终意图重新选择值。 */
export function checkPolishedDictation(text, transcript) {
  if (!text.trim()) return ONLY_FILLERS.test(transcript) ? null : "empty_output";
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
