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
/** 长语音尾部缺失检查门槛（实质单元数） */
const MIN_TAIL_CHECK_UNITS = 36;
/**
 * 明确口头改口/推翻信号：
 * - 排除日常高频的“是不是”“应该是”以及普通指令里的“把 X 改成 Y”，防止把防截断和数字保护架空；
 * - 复合短语（如“不对，改成”）放在前面，以便按最后一次改口位置切分出“最终保留意图”继续校验。
 */
const GENUINE_REPAIR =
  /(?:不对|不是|算了|前面|刚才|刚刚|还是|不如|应该)[，,、 ]*(?:改成|换成|改为)|不对|说错了?|讲错了?|写错了?|撤回|重来|重新说|前面(?:那个|说的)?(?:不算|先不做|不用|删掉|去掉)|算了[，,、 ]*(?:不要|别|不做了|换|改)|(?<!是)不是[，,、 ]|\b(?:actually|correction|scratch that|never ?mind|i mean|wait no)\b/giu;
const PROTECTED_LITERAL =
  /(?<![\w.])(?:v\d+(?:\.\d+){1,3}|\d+\.\d+\.\d+(?:\.\d+)?|(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?|\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?|\d{1,2}\s*月\s*\d{1,2}\s*[日号]|(?<![\w\d.-])-\d+(?:\.\d+)?|\d+(?:\.\d+)?%|(?:[¥$€£]\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:元|块钱?|美元|欧元|港币|日元))|\d+\.\d+)(?!\w|\.\d)/giu;
const BENIGN_NEGATION_IDIOMS =
  /是不是|要不要|能不能|可不可以|行不行|对不对|好不好|不用谢|不要紧|没关系|没问题|不客气|不好意思|不管|不论|不仅|不但|不只|不过|不然|否则|不得不|不能不/gu;
const EXPLICIT_PROHIBITION =
  /(?:请不要|千万不要|千万别|绝对不要|绝对不能|一定不要|一定不能|不要|别把|别删|别关|别发|禁止|切勿|严禁|不可|不能)/u;
const ANY_NEGATION =
  /[不别没无非勿禁免]|停止|取消|拒绝|禁止|严禁|\b(?:not|no|never|don't|do not|cannot|can't|avoid|stop)\b/iu;
const NEGATIVE_NUMBER = /(?<![\w\d.-])-\d+(?:\.\d+)?/g;
const SPOKEN_MINUS = /负|零下|\b(?:minus|negative)\b/iu;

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

function lastRepairEnd(transcript) {
  let end = -1;
  for (const match of String(transcript ?? "").matchAll(GENUINE_REPAIR)) {
    end = match.index + match[0].length;
  }
  return end;
}

function extractProtectedLiterals(value) {
  const normalized = String(value ?? "")
    .normalize("NFKC")
    .toLowerCase();
  return (normalized.match(PROTECTED_LITERAL) ?? []).map((raw) =>
    raw
      .replace(/\s+/g, "")
      .replace(/^0(?=\d:)/, "")
      .replace(/号$/, "日"),
  );
}

function countMap(items) {
  const counts = new Map();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return counts;
}

function extractContentTokens(value) {
  return (
    String(value ?? "")
      .normalize("NFKC")
      .toLowerCase()
      .replace(FILLER_WORDS, "")
      .match(/\p{Script=Han}|[a-z0-9]+/gu) ?? []
  );
}

function hasDroppedTail(text, transcript) {
  const spokenTokens = extractContentTokens(transcript);
  if (spokenTokens.length < MIN_TAIL_CHECK_UNITS) return false;
  const tail = spokenTokens.slice(-12);
  const writtenNorm = String(text ?? "")
    .normalize("NFKC")
    .toLowerCase();
  let matched = 0;
  for (const token of tail) {
    if (writtenNorm.includes(token)) matched += 1;
  }
  return matched / tail.length < 0.25;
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

/** 校验整理成品：拦下无故判空、大幅/尾部截断、否定极性反转，以及篡改时间/版本号/数字金额；明确改口时仅放行被撤回部分。 */
export function checkPolishedDictation(text, transcript) {
  if (!text.trim()) return ONLY_FILLERS.test(transcript) ? null : "empty_output";

  const repairEnd = lastRepairEnd(transcript);
  const hasRepair = repairEnd !== -1;

  if (!hasRepair) {
    const spokenUnits = substantiveUnitCount(transcript);
    if (spokenUnits >= MIN_TRUNCATION_CHECK_UNITS && substantiveUnitCount(text) < spokenUnits * MIN_RETENTION_RATIO) {
      return "truncated_output";
    }
    if (hasDroppedTail(text, transcript)) {
      return "truncated_output";
    }
    const cleanedTranscript = String(transcript ?? "").replace(BENIGN_NEGATION_IDIOMS, "");
    if (EXPLICIT_PROHIBITION.test(cleanedTranscript) && !ANY_NEGATION.test(text)) {
      return "polarity_changed";
    }
  } else {
    // 即使有改口，改口之后的最终意图段若足够长也不能被大幅截断
    const finalIntent = String(transcript ?? "").slice(repairEnd);
    const intentUnits = substantiveUnitCount(finalIntent);
    if (intentUnits >= MIN_TRUNCATION_CHECK_UNITS && substantiveUnitCount(text) < intentUnits * MIN_RETENTION_RATIO) {
      return "truncated_output";
    }
  }

  // 有改口时只校验改口之后的最终片段里的关键字面量，无改口时校验整段；并按出现次数核对
  const literalScope = hasRepair ? String(transcript ?? "").slice(repairEnd) : String(transcript ?? "");
  const spoken = extractProtectedLiterals(literalScope);
  const written = extractProtectedLiterals(text);
  if (spoken.length > 0) {
    const spokenCounts = countMap(spoken);
    const writtenCounts = countMap(written);
    for (const [literal, count] of spokenCounts) {
      if ((writtenCounts.get(literal) ?? 0) < count) return "literal_changed";
    }
  }
  if (!hasRepair && !SPOKEN_MINUS.test(transcript)) {
    const spokenNegs = new Set(
      String(transcript ?? "")
        .normalize("NFKC")
        .match(NEGATIVE_NUMBER) ?? [],
    );
    const writtenNegs =
      String(text ?? "")
        .normalize("NFKC")
        .match(NEGATIVE_NUMBER) ?? [];
    if (writtenNegs.some((neg) => !spokenNegs.has(neg))) return "literal_changed";
  }
  return null;
}
