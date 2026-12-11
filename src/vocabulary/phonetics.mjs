import { normalizeTerm, termKey } from "./terms.mjs";

// 纯本地零外部依赖的中英音素骨架与同音/近音模糊召回引擎：
// 1. 中文：借内置 ICU Pinyin Collator 对 406 个单音节声调首字锚点做二分查找，将任意汉字映射为无声调拼音，
//    并支持平翘舌（z/zh、c/ch、s/sh）与前后鼻音（in/ing、en/eng、an/ang）模糊归并；
// 2. 英文与跨语种音译：提取清浊合并辅音骨架（Double Metaphone 简化变体），对齐英文拼写误识（GitHub / get hub / githb）
//    及中英音译专有词（瑞艾克特 ↔ React、克劳德 ↔ Claude、卡本 ↔ Carbon、安索皮克 ↔ Anthropic）。

const PINYIN_COLLATOR = new Intl.Collator("zh-CN-u-co-pinyin");
const HAN_CHAR = /^\p{Script=Han}$/u;
const HAN_RUN = /\p{Script=Han}{2,}/gu;
const LATIN_WORD = /[A-Za-z][A-Za-z0-9._+-]*/g;

/**
 * 经 ICU zh-CN-u-co-pinyin 严格单调性校验的 406 个普通话音节边界首字表。
 * 二分查找最后一个 <= 目标汉字的锚点即得其无声调拼音。
 */
const PINYIN_ANCHORS = Object.freeze([
  ["a", "吖"],
  ["ai", "哀"],
  ["an", "安"],
  ["ang", "肮"],
  ["ao", "凹"],
  ["ba", "八"],
  ["bai", "掰"],
  ["ban", "扳"],
  ["bang", "邦"],
  ["bao", "苞"],
  ["bei", "杯"],
  ["ben", "奔"],
  ["beng", "崩"],
  ["bi", "逼"],
  ["bian", "边"],
  ["biao", "标"],
  ["bie", "憋"],
  ["bin", "宾"],
  ["bing", "兵"],
  ["bo", "玻"],
  ["bu", "逋"],
  ["ca", "擦"],
  ["cai", "猜"],
  ["can", "餐"],
  ["cang", "仓"],
  ["cao", "操"],
  ["ce", "侧"],
  ["cen", "岑"],
  ["ceng", "噌"],
  ["cha", "叉"],
  ["chai", "拆"],
  ["chan", "觇"],
  ["chang", "昌"],
  ["chao", "抄"],
  ["che", "车"],
  ["chen", "郴"],
  ["cheng", "称"],
  ["chi", "吃"],
  ["chong", "充"],
  ["chou", "抽"],
  ["chu", "出"],
  ["chua", "歘"],
  ["chuai", "揣"],
  ["chuan", "川"],
  ["chuang", "疮"],
  ["chui", "吹"],
  ["chun", "春"],
  ["chuo", "戳"],
  ["ci", "疵"],
  ["cong", "匆"],
  ["cou", "凑"],
  ["cu", "粗"],
  ["cuan", "蹿"],
  ["cui", "崔"],
  ["cun", "村"],
  ["cuo", "搓"],
  ["da", "搭"],
  ["dai", "呆"],
  ["dan", "丹"],
  ["dang", "当"],
  ["dao", "刀"],
  ["dei", "嘚"],
  ["de", "德"],
  ["den", "扥"],
  ["deng", "灯"],
  ["di", "低"],
  ["dia", "嗲"],
  ["dian", "颠"],
  ["diao", "刁"],
  ["die", "爹"],
  ["ding", "丁"],
  ["diu", "丢"],
  ["dong", "东"],
  ["dou", "兜"],
  ["du", "督"],
  ["duan", "端"],
  ["dui", "堆"],
  ["dun", "吨"],
  ["duo", "多"],
  ["e", "婀"],
  ["ei", "诶"],
  ["en", "恩"],
  ["eng", "鞥"],
  ["er", "儿"],
  ["fa", "发"],
  ["fan", "帆"],
  ["fang", "芳"],
  ["fei", "飞"],
  ["fen", "分"],
  ["feng", "丰"],
  ["fo", "坲"],
  ["fou", "否"],
  ["fu", "夫"],
  ["ga", "旮"],
  ["gai", "该"],
  ["gan", "甘"],
  ["gang", "冈"],
  ["gao", "高"],
  ["ge", "哥"],
  ["gei", "给"],
  ["gen", "根"],
  ["geng", "更"],
  ["gong", "工"],
  ["gou", "沟"],
  ["gu", "估"],
  ["gua", "瓜"],
  ["guai", "乖"],
  ["guan", "关"],
  ["guang", "光"],
  ["gui", "归"],
  ["gun", "衮"],
  ["guo", "锅"],
  ["ha", "哈"],
  ["hai", "嗨"],
  ["han", "酣"],
  ["hang", "夯"],
  ["hao", "蒿"],
  ["he", "呵"],
  ["hei", "黑"],
  ["hen", "痕"],
  ["heng", "亨"],
  ["hong", "轰"],
  ["hou", "齁"],
  ["hu", "乎"],
  ["hua", "花"],
  ["huai", "怀"],
  ["huan", "欢"],
  ["huang", "荒"],
  ["hui", "灰"],
  ["hun", "昏"],
  ["huo", "劐"],
  ["ji", "讥"],
  ["jia", "加"],
  ["jian", "尖"],
  ["jiang", "江"],
  ["jiao", "交"],
  ["jie", "阶"],
  ["jin", "巾"],
  ["jing", "睛"],
  ["jiong", "扃"],
  ["jiu", "纠"],
  ["ju", "居"],
  ["juan", "捐"],
  ["jue", "撅"],
  ["jun", "军"],
  ["ka", "咖"],
  ["kai", "开"],
  ["kan", "刊"],
  ["kang", "康"],
  ["kao", "尻"],
  ["ke", "苛"],
  ["kei", "剋"],
  ["ken", "肯"],
  ["keng", "坑"],
  ["kong", "空"],
  ["kou", "抠"],
  ["ku", "枯"],
  ["kua", "夸"],
  ["kuai", "蒯"],
  ["kuan", "宽"],
  ["kuang", "匡"],
  ["kui", "亏"],
  ["kun", "昆"],
  ["kuo", "扩"],
  ["la", "垃"],
  ["lai", "来"],
  ["lan", "兰"],
  ["lang", "啷"],
  ["lao", "捞"],
  ["le", "勒"],
  ["lei", "擂"],
  ["leng", "棱"],
  ["li", "哩"],
  ["lia", "俩"],
  ["lian", "奁"],
  ["liang", "良"],
  ["liao", "撩"],
  ["lie", "咧"],
  ["lin", "拎"],
  ["ling", "伶"],
  ["liu", "溜"],
  ["long", "隆"],
  ["lou", "搂"],
  ["lu", "噜"],
  ["lv", "驴"],
  ["luan", "孪"],
  ["lve", "掠"],
  ["lun", "抡"],
  ["luo", "啰"],
  ["ma", "妈"],
  ["mai", "埋"],
  ["man", "颟"],
  ["mang", "忙"],
  ["mao", "猫"],
  ["me", "么"],
  ["mei", "枚"],
  ["men", "闷"],
  ["meng", "蒙"],
  ["mi", "咪"],
  ["mian", "眠"],
  ["miao", "喵"],
  ["mie", "咩"],
  ["min", "民"],
  ["ming", "明"],
  ["miu", "谬"],
  ["mo", "摸"],
  ["mou", "哞"],
  ["mu", "毪"],
  ["na", "拿"],
  ["nai", "乃"],
  ["nan", "囡"],
  ["nang", "囔"],
  ["nao", "孬"],
  ["ne", "呢"],
  ["nei", "馁"],
  ["nen", "嫩"],
  ["neng", "能"],
  ["ni", "妮"],
  ["nian", "拈"],
  ["niang", "娘"],
  ["niao", "鸟"],
  ["nie", "捏"],
  ["nin", "您"],
  ["ning", "柠"],
  ["niu", "妞"],
  ["nong", "农"],
  ["nou", "耨"],
  ["nu", "奴"],
  ["nv", "女"],
  ["nuan", "暖"],
  ["nve", "虐"],
  ["nuo", "挪"],
  ["o", "喔"],
  ["ou", "讴"],
  ["pa", "趴"],
  ["pai", "拍"],
  ["pan", "潘"],
  ["pang", "滂"],
  ["pao", "抛"],
  ["pei", "胚"],
  ["pen", "喷"],
  ["peng", "烹"],
  ["pi", "批"],
  ["pian", "篇"],
  ["piao", "飘"],
  ["pie", "氕"],
  ["pin", "拼"],
  ["ping", "乒"],
  ["po", "坡"],
  ["pou", "剖"],
  ["pu", "扑"],
  ["qi", "七"],
  ["qia", "掐"],
  ["qian", "千"],
  ["qiang", "枪"],
  ["qiao", "悄"],
  ["qie", "切"],
  ["qin", "亲"],
  ["qing", "青"],
  ["qiong", "穹"],
  ["qiu", "丘"],
  ["qu", "区"],
  ["quan", "圈"],
  ["que", "缺"],
  ["qun", "逡"],
  ["ran", "然"],
  ["rang", "嚷"],
  ["rao", "娆"],
  ["re", "惹"],
  ["ren", "人"],
  ["reng", "扔"],
  ["ri", "日"],
  ["rong", "戎"],
  ["rou", "柔"],
  ["ru", "如"],
  ["ruan", "朊"],
  ["rui", "枘"],
  ["run", "橍"],
  ["ruo", "若"],
  ["sa", "仨"],
  ["sai", "腮"],
  ["san", "三"],
  ["sang", "丧"],
  ["sao", "搔"],
  ["se", "瑟"],
  ["sen", "森"],
  ["seng", "僧"],
  ["sha", "莎"],
  ["shai", "筛"],
  ["shan", "山"],
  ["shang", "伤"],
  ["shao", "烧"],
  ["she", "奢"],
  ["shen", "申"],
  ["sheng", "升"],
  ["shi", "尸"],
  ["shou", "收"],
  ["shu", "书"],
  ["shua", "刷"],
  ["shuai", "摔"],
  ["shuan", "闩"],
  ["shuang", "双"],
  ["shui", "水"],
  ["shun", "吮"],
  ["shuo", "说"],
  ["si", "司"],
  ["song", "松"],
  ["sou", "搜"],
  ["su", "苏"],
  ["suan", "酸"],
  ["sui", "虽"],
  ["sun", "孙"],
  ["suo", "唆"],
  ["ta", "他"],
  ["tai", "胎"],
  ["tan", "坍"],
  ["tang", "汤"],
  ["tao", "涛"],
  ["te", "忑"],
  ["teng", "腾"],
  ["ti", "剔"],
  ["tian", "天"],
  ["tiao", "挑"],
  ["tie", "贴"],
  ["ting", "厅"],
  ["tong", "通"],
  ["tou", "偷"],
  ["tu", "凸"],
  ["tuan", "湍"],
  ["tui", "推"],
  ["tun", "吞"],
  ["tuo", "托"],
  ["wa", "挖"],
  ["wai", "歪"],
  ["wan", "弯"],
  ["wang", "汪"],
  ["wei", "危"],
  ["wen", "温"],
  ["weng", "翁"],
  ["wo", "挝"],
  ["wu", "乌"],
  ["xi", "夕"],
  ["xia", "虾"],
  ["xian", "仙"],
  ["xiang", "乡"],
  ["xiao", "消"],
  ["xie", "些"],
  ["xin", "心"],
  ["xing", "星"],
  ["xiong", "凶"],
  ["xiu", "休"],
  ["xu", "虚"],
  ["xuan", "轩"],
  ["xue", "削"],
  ["xun", "勋"],
  ["ya", "丫"],
  ["yan", "恹"],
  ["yang", "央"],
  ["yao", "夭"],
  ["ye", "耶"],
  ["yi", "一"],
  ["yin", "因"],
  ["ying", "应"],
  ["yo", "唷"],
  ["yong", "拥"],
  ["you", "优"],
  ["yu", "淤"],
  ["yuan", "冤"],
  ["yue", "曰"],
  ["yun", "晕"],
  ["za", "匝"],
  ["zai", "灾"],
  ["zan", "簪"],
  ["zang", "赃"],
  ["zao", "遭"],
  ["ze", "则"],
  ["zei", "贼"],
  ["zen", "怎"],
  ["zeng", "增"],
  ["zha", "扎"],
  ["zhai", "斋"],
  ["zhan", "沾"],
  ["zhang", "张"],
  ["zhao", "招"],
  ["zhe", "蜇"],
  ["zhen", "贞"],
  ["zheng", "争"],
  ["zhi", "之"],
  ["zhong", "中"],
  ["zhou", "州"],
  ["zhu", "朱"],
  ["zhua", "抓"],
  ["zhuai", "拽"],
  ["zhuan", "专"],
  ["zhuang", "妆"],
  ["zhui", "椎"],
  ["zhun", "谆"],
  ["zhuo", "卓"],
  ["zi", "孜"],
  ["zong", "宗"],
  ["zou", "邹"],
  ["zu", "租"],
  ["zuan", "钻"],
  ["zui", "嘴"],
  ["zun", "尊"],
  ["zuo", "作"],
]);

/** 超出最后一个汉语拼音桶（zuo）之后的罕见和制汉字上界 */
const PINYIN_UPPER_EXCL = "瓧";
const pinyinCache = new Map();

/**
 * 获取单个汉字的无声调拼音；非汉字或无拼音罕用字返回空字符串。
 * @param {string} ch
 * @returns {string}
 */
export function hanPinyin(ch) {
  if (!ch || !HAN_CHAR.test(ch)) return "";
  const hit = pinyinCache.get(ch);
  if (hit !== undefined) return hit;

  if (PINYIN_COLLATOR.compare(ch, PINYIN_ANCHORS[0][1]) < 0 || PINYIN_COLLATOR.compare(ch, PINYIN_UPPER_EXCL) >= 0) {
    pinyinCache.set(ch, "");
    return "";
  }

  let lo = 0;
  let hi = PINYIN_ANCHORS.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (PINYIN_COLLATOR.compare(PINYIN_ANCHORS[mid][1], ch) <= 0) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const py = PINYIN_ANCHORS[ans][0];
  if (pinyinCache.size < 8192) pinyinCache.set(ch, py);
  return py;
}

/**
 * 将中文字符串转为逐字无声调拼音数组（仅保留汉字音节）。
 * @param {string} text
 * @returns {string[]}
 */
export function toPinyinSyllables(text) {
  const out = [];
  for (const ch of String(text ?? "")) {
    const py = hanPinyin(ch);
    if (py) out.push(py);
  }
  return out;
}

/**
 * 模糊音归一化：合并平翘舌（zh/z、ch/c、sh/s）与前后鼻音（ing/in、eng/en、ang/an）。
 * @param {string} syllable
 * @returns {string}
 */
export function fuzzyPinyin(syllable) {
  if (!syllable) return "";
  return syllable
    .replace(/^(zh|ch|sh)/, (m) => m[0])
    .replace(/ing$/, "in")
    .replace(/eng$/, "en")
    .replace(/ang$/, "an");
}

function collapseAdjacent(str) {
  let out = "";
  for (let i = 0; i < str.length; i += 1) {
    if (i === 0 || str[i] !== str[i - 1]) out += str[i];
  }
  return out;
}

function encodeEnglishWord(word, { crossLingual = false } = {}) {
  let w = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!w) return "";

  w = w
    .replace(/^(kn|gn|pn)/, "n")
    .replace(/^wr/, "r")
    .replace(/^wh/, "w")
    .replace(/mb$/, "m")
    .replace(/ph/g, "f")
    .replace(/ck/g, "k")
    .replace(/qu/g, "kw")
    .replace(/dg/g, "j")
    .replace(/(tion|sion)/g, "sn")
    .replace(/sh/g, "s")
    .replace(/ch/g, "j")
    .replace(/th/g, crossLingual ? "s" : "t")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/c/g, "k")
    .replace(/q/g, "k")
    .replace(/x/g, "ks")
    .replace(/v/g, "f");

  if (crossLingual) {
    // 音译中元音后紧跟辅音前的卷舌 r 通常不单独成音节（如 Carbon → 卡本）
    w = w.replace(/([aeiouy])r(?=[^aeiouy])/g, "$1");
  }

  let code = "";
  for (let i = 0; i < w.length; i += 1) {
    const ch = w[i];
    if ("aeiouy".includes(ch)) {
      if (i === 0 && crossLingual) code += "A";
      continue;
    }
    if (ch === "h") {
      // 仅在跨语种词首且后接元音时保留 H（如 Haiku ↔ 海酷），英文拼写骨架忽略弱辅音 h 以对齐 GitHub / get hub / githb
      if (crossLingual && i === 0 && "aeiouy".includes(w[1] ?? "")) code += "H";
      continue;
    }
    if (ch === "b" || ch === "p") code += "P";
    else if (ch === "d" || ch === "t") code += "T";
    else if (ch === "g" || ch === "k") code += "K";
    else if (ch === "f") code += "F";
    else if (ch === "s" || ch === "z") code += "S";
    else if (ch === "j") code += "J";
    else if (ch === "l") code += "L";
    else if (ch === "m") code += "M";
    else if (ch === "n") code += "N";
    else if (ch === "r") code += "R";
    else if (ch === "w") code += "W";
  }
  return collapseAdjacent(code);
}

/**
 * 提取英文词组（含驼峰与空格拆分）的音似辅音骨架，用于召回 get hub → GitHub、Klod → Claude 等拼写偏误。
 * @param {string} text
 * @returns {string}
 */
export function englishPhoneticCode(text) {
  const splitCamel = String(text ?? "").replace(/([a-z])([A-Z])/g, "$1 $2");
  const words = splitCamel.match(/[A-Za-z]+/g) ?? [];
  if (words.length === 0) return "";
  return collapseAdjacent(words.map((w) => encodeEnglishWord(w, { crossLingual: false })).join(""));
}

function pinyinSyllableSkeleton(syl, index) {
  if (!syl) return "";
  let s = syl;
  let initial = "";
  if (s.startsWith("zh") || s.startsWith("ch") || s.startsWith("sh")) {
    initial = "S";
    s = s.slice(2);
  } else if ("bpmfdtnlgkhjqxzcsryw".includes(s[0])) {
    const ch = s[0];
    s = s.slice(1);
    if (ch === "b" || ch === "p") initial = "P";
    else if (ch === "d" || ch === "t") initial = "T";
    else if (ch === "g" || ch === "k") initial = "K";
    else if (ch === "f") initial = "F";
    else if (ch === "h") initial = "H";
    else if (ch === "l") initial = "L";
    else if (ch === "m") initial = "M";
    else if (ch === "n") initial = "N";
    else if (ch === "r") initial = "R";
    else if (ch === "w") initial = "W";
    else if (ch === "y") initial = index === 0 ? "A" : "";
    else if ("zcsxjq".includes(ch)) initial = "S";
  } else if (index === 0) {
    initial = "A";
  }
  const nasal = s.endsWith("ng") || s.endsWith("n") ? "N" : "";
  return initial + nasal;
}

/**
 * 提取跨语种音译骨架：将英文词或中文音译串映射到同一套清浊/鼻音辅音空间，
 * 使 React ↔ 瑞艾克特（RKT）、Claude ↔ 克劳德（KLT）、Carbon ↔ 卡本（KPN）可直接对齐。
 * @param {string} text
 * @returns {string}
 */
export function crossLingualSkeleton(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return "";
  const syllables = toPinyinSyllables(raw);
  if (syllables.length > 0 && !/[A-Za-z]/.test(raw)) {
    return collapseAdjacent(syllables.map((s, i) => pinyinSyllableSkeleton(s, i)).join(""));
  }
  const splitCamel = raw.replace(/([a-z])([A-Z])/g, "$1 $2");
  const words = splitCamel.match(/[A-Za-z]+/g) ?? [];
  return collapseAdjacent(words.map((w) => encodeEnglishWord(w, { crossLingual: true })).join(""));
}

function smallEditDistance(a, b) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 1) return 2;
  const m = a.length;
  const n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    const curr = [i];
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = curr;
  }
  return prev[n];
}

export function parseTranscriptStructure(transcript) {
  const hanRuns = [];
  for (const m of transcript.matchAll(HAN_RUN)) {
    const chars = [...m[0]];
    const exact = chars.map(hanPinyin);
    const fuzzy = exact.map(fuzzyPinyin);
    hanRuns.push({ text: m[0], chars, exact, fuzzy });
  }

  const latinWords = [];
  for (const m of transcript.matchAll(LATIN_WORD)) {
    latinWords.push({ text: m[0], index: m.index });
  }
  return { hanRuns, latinWords };
}

/**
 * 在转写原文中查找与给定词条（历史错词或词典词）同音/近音的片段；限定词长 >= 2 以防单字误匹配。
 * 若原文已经原样包含该词，返回 null（无需作为音近错词召回）。
 * @param {string} transcript
 * @param {string} target
 * @param {{ parsed?: ReturnType<typeof parseTranscriptStructure>, allowCrossLingual?: boolean }} [options]
 * @returns {string | null} 命中的原文片段
 */
export function findPhoneticSpanInTranscript(transcript, target, { parsed = null, allowCrossLingual = false } = {}) {
  const cleanTarget = normalizeTerm(target);
  const chars = [...cleanTarget];
  if (chars.length < 2 || !transcript) return null;
  if (transcript.toLowerCase().includes(cleanTarget.toLowerCase())) return null;

  const structure = parsed ?? parseTranscriptStructure(transcript);
  const isPureHan = chars.every((ch) => HAN_CHAR.test(ch));

  // 1. 纯中文词（>= 2 字）：在原文连续中文片段上做等长拼音滑窗比对
  if (isPureHan) {
    const targetExact = chars.map(hanPinyin);
    if (targetExact.some((py) => !py)) return null;
    const targetFuzzy = targetExact.map(fuzzyPinyin);
    const L = chars.length;

    for (const run of structure.hanRuns) {
      if (run.chars.length < L) continue;
      for (let i = 0; i <= run.chars.length - L; i += 1) {
        let exactMatches = 0;
        let fuzzyMatches = 0;
        let charMatches = 0;
        for (let k = 0; k < L; k += 1) {
          if (run.chars[i + k] === chars[k]) charMatches += 1;
          if (run.exact[i + k] === targetExact[k]) exactMatches += 1;
          if (run.fuzzy[i + k] === targetFuzzy[k]) fuzzyMatches += 1;
        }
        // 2 字词严格要求：两字无声调拼音完全一致，或其中一字相同且另一字模糊音一致
        if (L === 2) {
          if (exactMatches === 2 || (charMatches >= 1 && fuzzyMatches === 2)) {
            return run.chars.slice(i, i + L).join("");
          }
        } else if (fuzzyMatches === L || (L >= 4 && fuzzyMatches >= L - 1 && exactMatches >= L - 2)) {
          return run.chars.slice(i, i + L).join("");
        }
      }
    }
    return null;
  }

  // 2. 英文/技术词：先匹配原文中的 1–2 个连续英文词（如 githb ↔ get hub ↔ GitHub）
  const targetEnCode = englishPhoneticCode(cleanTarget);
  if (targetEnCode.length >= 3 && structure.latinWords.length > 0) {
    for (let i = 0; i < structure.latinWords.length; i += 1) {
      const w1 = structure.latinWords[i].text;
      if (w1.length >= 3) {
        const c1 = englishPhoneticCode(w1);
        if (
          c1 === targetEnCode ||
          (targetEnCode.length >= 4 && c1.length >= 4 && smallEditDistance(c1, targetEnCode) <= 1)
        ) {
          return w1;
        }
      }
      if (i + 1 < structure.latinWords.length) {
        const pairText = `${w1} ${structure.latinWords[i + 1].text}`;
        const c2 = englishPhoneticCode(pairText);
        if (c2 === targetEnCode) return pairText;
      }
    }
  }

  // 3. 跨语种音译召回（英文专有词 ↔ 原文中的 3–6 字中文音译，如 React ↔ 瑞艾克特、Anthropic ↔ 安索皮克）
  if (allowCrossLingual && /^[A-Za-z][A-Za-z0-9._+-]{3,}$/.test(cleanTarget)) {
    const targetSkel = crossLingualSkeleton(cleanTarget);
    if (targetSkel.length >= 3) {
      const minWin = Math.max(2, Math.min(3, targetSkel.length));
      const maxWin = Math.min(6, targetSkel.length + 2);
      for (const run of structure.hanRuns) {
        for (let len = minWin; len <= Math.min(maxWin, run.chars.length); len += 1) {
          for (let i = 0; i <= run.chars.length - len; i += 1) {
            const slice = run.chars.slice(i, i + len).join("");
            const skel = crossLingualSkeleton(slice);
            if (skel.length < 3) continue;
            if (
              skel === targetSkel ||
              (targetSkel.length >= 5 && skel.length >= 4 && smallEditDistance(skel, targetSkel) <= 1)
            ) {
              return slice;
            }
          }
        }
      }
    }
  }

  return null;
}

/**
 * 从转写原文中扫描与个人词典同音/音近（但字面未精确命中）的候选专有词。
 * 限定词长 >= 2，供短句快贴安全护栏及超长词典动态召回使用。
 * @param {string} transcript
 * @param {readonly string[]} vocabulary
 * @param {{ limit?: number }} [options]
 * @returns {{ span: string, term: string }[]}
 */
export function findPhoneticVocabularyHints(transcript, vocabulary, { limit = 10 } = {}) {
  if (!transcript || !Array.isArray(vocabulary) || vocabulary.length === 0) return [];
  const parsed = parseTranscriptStructure(String(transcript));
  if (parsed.hanRuns.length === 0 && parsed.latinWords.length === 0) return [];

  const lower = String(transcript).toLowerCase();
  const results = [];
  const seenKeys = new Set();

  for (const raw of vocabulary) {
    const term = normalizeTerm(raw);
    if ([...term].length < 2) continue;
    const key = termKey(term);
    if (seenKeys.has(key)) continue;
    if (lower.includes(term.toLowerCase())) continue;

    const span = findPhoneticSpanInTranscript(transcript, term, { parsed, allowCrossLingual: true });
    if (span) {
      seenKeys.add(key);
      results.push({ span, term });
      if (results.length >= limit) break;
    }
  }
  return results;
}
