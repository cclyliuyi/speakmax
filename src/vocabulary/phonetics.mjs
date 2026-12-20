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
const CROSS_LINGUAL_EDGE_STOP = new Set([
  ..."的得地了着过是在我有你他它这那把从到和与也都就还很太已个一不没要会能可吗呢吧啊呀哦嗯呃被让将向对为之而或但因所些们里中上下内外如若",
]);
const CROSS_LINGUAL_FUZZY_EDGE_STOP = new Set([..."给做看写说想问找用拿带帮叫听买卖跑走去来"]);
const CROSS_LINGUAL_INNER_STOP = new Set([..."的得地了着过是在把被给从和与也都就有个一不吗呢吧啊呀哦"]);
const HAN_TWO_CHAR_PARTICLE_STOP = new Set([..."的了是在着过"]);
const DRIFT_TAIL_SYLLABLES = new Set(["ni", "nai", "lai", "nei"]);
const COMMON_SHORT_ENGLISH = new Set([
  "the",
  "and",
  "for",
  "are",
  "but",
  "not",
  "you",
  "all",
  "any",
  "can",
  "had",
  "her",
  "was",
  "one",
  "our",
  "out",
  "new",
  "now",
  "old",
  "see",
  "way",
  "who",
  "how",
  "its",
  "let",
  "put",
  "say",
  "she",
  "too",
  "use",
  "run",
  "set",
  "get",
  "bug",
  "app",
  "api",
  "log",
  "doc",
  "fix",
  "add",
  "key",
  "pro",
  "dev",
  "web",
  "big",
  "top",
  "end",
  "try",
  "yes",
  "non",
  "off",
  "per",
  "via",
  "did",
  "has",
  "him",
  "his",
  "may",
  "own",
  "two",
  "few",
  "hot",
  "lot",
  "low",
  "raw",
  "sub",
  "tag",
  "var",
  "yet",
  "son",
  "line",
  "node",
  "note",
  "none",
  "loan",
  "lean",
  "lion",
  "noon",
  "need",
  "good",
  "look",
  "make",
  "time",
  "work",
  "code",
  "file",
  "test",
  "user",
  "text",
  "data",
  "page",
  "mode",
  "view",
  "open",
  "read",
  "load",
  "save",
  "edit",
  "copy",
  "show",
  "hide",
  "help",
  "info",
  "more",
  "most",
  "some",
  "only",
  "also",
  "just",
  "like",
  "then",
  "than",
  "this",
  "that",
  "with",
  "from",
  "have",
  "been",
  "will",
  "your",
  "they",
  "them",
  "what",
  "when",
  "here",
  "into",
  "over",
  "such",
  "very",
  "route",
  "serve",
  "state",
  "style",
  "store",
  "start",
  "stage",
  "stack",
  "scale",
  "scope",
  "share",
  "shell",
  "shift",
  "short",
  "since",
  "small",
  "sound",
  "space",
  "split",
  "table",
  "title",
  "token",
  "total",
  "touch",
  "trace",
  "track",
  "trade",
  "train",
  "value",
  "video",
  "visit",
  "voice",
  "watch",
  "where",
  "which",
  "while",
  "white",
  "whole",
  "world",
  "would",
  "write",
  "wrong",
]);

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
  ["bo", "拨"],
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

const PINYIN_SYLLABLE_SET = new Set(PINYIN_ANCHORS.map(([py]) => py));

/**
 * 判断纯小写 ASCII 串是否为合法普通话无声调音节（复用 PINYIN_ANCHORS 单一真相源）。
 * @param {string} text
 * @returns {boolean}
 */
export function isMandarinPinyinSyllable(text) {
  return PINYIN_SYLLABLE_SET.has(
    String(text ?? "")
      .trim()
      .toLowerCase(),
  );
}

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
    .replace(/sh/g, crossLingual ? "j" : "s")
    .replace(/ch/g, "j")
    .replace(/th/g, crossLingual ? "s" : "t")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/c/g, "k")
    .replace(/q/g, "k")
    .replace(/x/g, "ks")
    .replace(/v/g, "f");

  if (crossLingual) {
    // 跨语种音译下识别软 g（Gemini → 杰米尼），先将双写 gg 与高频硬 g 词首锁定为 k（保住 Logger/GitHub 召回）
    w = w
      .replace(/gg/g, "k")
      .replace(/^(get|git|give|girl|gear|gift)/, (m) => `k${m.slice(1)}`)
      .replace(/g(?=[eiy])/g, "j");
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

function pinyinInitialCode(syl, index) {
  if (!syl) return "";
  if (syl.startsWith("zh") || syl.startsWith("ch") || syl.startsWith("sh")) return "J";
  const ch = syl[0];
  if (ch === "b" || ch === "p") return "P";
  if (ch === "d" || ch === "t") return "T";
  if (ch === "g" || ch === "k") return "K";
  if (ch === "f") return "F";
  if (ch === "h") return "H";
  if (ch === "l") return "L";
  if (ch === "m") return "M";
  if (ch === "n") return "N";
  if (ch === "r") return "R";
  if (ch === "w") return "W";
  if (ch === "y") return index === 0 ? "A" : "";
  if ("jq".includes(ch)) return "J";
  if ("zcsx".includes(ch)) return "S";
  return index === 0 ? "A" : "";
}

function pinyinSyllableSkeleton(syl, index) {
  if (!syl) return "";
  const initial = pinyinInitialCode(syl, index);
  const rest =
    syl.startsWith("zh") || syl.startsWith("ch") || syl.startsWith("sh")
      ? syl.slice(2)
      : "bpmfdtnlgkhjqxzcsryw".includes(syl[0])
        ? syl.slice(1)
        : syl;
  const nasal = rest.endsWith("ng") || rest.endsWith("n") ? "N" : "";
  return initial + nasal;
}

const digitsOf = (text) => String(text ?? "").replace(/\D/g, "");
const vowelsOf = (word) => word.toLowerCase().replace(/[^aeiou]/g, "");
const normNL = (word) => word.toLowerCase().replace(/l/g, "n");

const isLabialPair = (a, b) => (a === "M" && b === "P") || (a === "P" && b === "M");
const isSonorantPair = (a, b) => (a === "N" && b === "L") || (a === "L" && b === "N");

/**
 * 短英文专有词（3–5 字母且辅音骨架 < 3，如 Neon ↔ Leo/Neo/Leon）的元音锁定 + 仅限 N/L 混淆或 1 字符尾缺匹配。
 * 不允许无关辅音任意替换，避免 site→Vite、demo→Deno、beta→Meta、zoom→Loom、soda→Sora 等误召回。
 */
function matchesShortEnglishTerm(candidate, target) {
  if (!/^[A-Za-z]{3,5}$/.test(candidate) || !/^[A-Za-z]{3,5}$/.test(target)) return false;
  const lowCand = candidate.toLowerCase();
  const lowTarget = target.toLowerCase();
  if (lowCand === lowTarget || COMMON_SHORT_ENGLISH.has(lowCand)) return false;
  const tv = vowelsOf(lowTarget);
  if (tv.length < 2 || vowelsOf(lowCand) !== tv) return false;
  const a = normNL(lowCand);
  const b = normNL(lowTarget);
  if (a === b) return true;
  if (a.length + 1 === b.length && b.startsWith(a)) return true;
  if (b.length + 1 === a.length && a.startsWith(b)) return true;
  return false;
}

/**
 * 3 音节英文专有词（如 Gemini → 键盘来/基本来/金本来/键盘奶）的中文三字音译漂移匹配：
 * 要求首声母严格对位（如软 g 仅认 j 声母，不吃 zh/ch/sh/q/x）、末字严格落入 ni/nai/lai/nei 音节，
 * 且仅容许音节内双唇音（M↔P）与鼻边音（N↔L）漂移，防止界面里/脚本里/设备里/起不来等日常中文词误召回。
 */
function matchesThreeSyllableDrift(syllables, target, targetSkel) {
  if (syllables.length !== 3 || targetSkel.length !== 3) return false;
  const low = target.toLowerCase();
  if (!/^[a-z]{5,}$/.test(low) || !/[iy]$/.test(low)) return false;
  const i0 = pinyinInitialCode(syllables[0], 0);
  const i1 = pinyinInitialCode(syllables[1], 1);
  const i2 = pinyinInitialCode(syllables[2], 2);
  if (i0 !== targetSkel[0]) return false;
  // 软 g/j 词首（如 Gemini）严格要求中文首字是 j 声母，避免设备里/直播里/起不来等 zh/sh/q 声母误触发
  if (targetSkel[0] === "J" && !syllables[0].startsWith("j")) return false;
  if (i1 !== targetSkel[1] && !isLabialPair(i1, targetSkel[1])) return false;
  if (i2 !== targetSkel[2] && !isSonorantPair(i2, targetSkel[2])) return false;
  const firstVowel = low.match(/[aeiou]/)?.[0] ?? "";
  if ((firstVowel === "e" || firstVowel === "i") && !/[ie]/.test(syllables[0])) return false;
  if (!DRIFT_TAIL_SYLLABLES.has(syllables[2])) return false;
  return true;
}

/**
 * 混合中英残片匹配（如 "Gemma 来" → "Gemini"）：
 * 仅针对以 -i/-y 结尾的多音节专有词（避免误吞 build 如→Builder、port 来→Portal 等常见动词/连词结构）；
 * 要求英文前缀至少 4 字母、不是目标词的纯词干前缀、不在词典和常见词中、长度接近且骨架尚未饱和，
 * 后继单汉字严格落入 DRIFT_TAIL_SYLLABLES 并按完整音节骨架比对。
 */
function findMixedLatinHanSpan(transcript, cleanTarget, targetSkel, latinWords, isKnownSpan) {
  const lowTarget = cleanTarget.toLowerCase();
  if (!/^[a-z]{5,}$/.test(lowTarget) || !/[iy]$/.test(lowTarget) || targetSkel.length < 3 || latinWords.length === 0) {
    return null;
  }
  const targetPrefix = lowTarget.slice(0, 3);
  for (const lw of latinWords) {
    const lowW = lw.text.toLowerCase();
    if (lw.text.length < 4 || lw.text.length < cleanTarget.length - 2) continue;
    if (lowTarget.startsWith(lowW)) continue;
    if (isKnownSpan(lw.text) || COMMON_SHORT_ENGLISH.has(lowW)) continue;
    if (!lowW.startsWith(targetPrefix)) continue;
    const prefixSkel = crossLingualSkeleton(lw.text);
    if (prefixSkel.length === 0 || prefixSkel.length >= targetSkel.length) continue;
    const after = transcript.slice(lw.index + lw.text.length);
    const match = after.match(/^([ \t]?)(\p{Script=Han})/u);
    if (!match) continue;
    const hanChar = match[2];
    if (CROSS_LINGUAL_EDGE_STOP.has(hanChar)) continue;
    const syl = hanPinyin(hanChar);
    if (!DRIFT_TAIL_SYLLABLES.has(syl)) continue;
    const tailSkel = pinyinSyllableSkeleton(syl, 1);
    if (!tailSkel) continue;
    const combined = collapseAdjacent(prefixSkel + tailSkel);
    if (combined.length !== targetSkel.length || combined[0] !== targetSkel[0]) continue;
    let fuzzyCount = 0;
    let ok = true;
    for (let k = 1; k < combined.length; k += 1) {
      if (combined[k] === targetSkel[k]) continue;
      if (isSonorantPair(combined[k], targetSkel[k]) || isLabialPair(combined[k], targetSkel[k])) {
        fuzzyCount += 1;
      } else {
        ok = false;
        break;
      }
    }
    if (ok && fuzzyCount <= 1) return `${lw.text}${match[1]}${hanChar}`;
  }
  return null;
}

/**
 * 惰性构建并缓存当前原文的跨语种中文滑窗骨架索引：
 * 将 500–1000 词全词典扫描从 O(|vocab| × |transcript| × window) 降到接近 O(|transcript| + |vocab|)，
 * 直接复用 parseTranscriptStructure 已算出的 run.exact，不再在内层循环重复计算拼音。
 */
function ensureCrossLingualIndex(structure) {
  if (structure.crossLingualIndex) return structure.crossLingualIndex;
  const bySkel = new Map();
  const byFirstLong = new Map();
  const drift3 = [];

  for (const run of structure.hanRuns) {
    const maxLen = Math.min(6, run.chars.length);
    for (let len = 3; len <= maxLen; len += 1) {
      for (let i = 0; i <= run.chars.length - len; i += 1) {
        if (CROSS_LINGUAL_EDGE_STOP.has(run.chars[i]) || CROSS_LINGUAL_EDGE_STOP.has(run.chars[i + len - 1])) {
          continue;
        }
        let hasInnerStop = false;
        for (let k = 1; k < len - 1; k += 1) {
          if (CROSS_LINGUAL_INNER_STOP.has(run.chars[i + k])) {
            hasInnerStop = true;
            break;
          }
        }
        if (hasInnerStop) continue;

        let rawSkel = "";
        for (let k = 0; k < len; k += 1) {
          rawSkel += pinyinSyllableSkeleton(run.exact[i + k], k);
        }
        const skel = collapseAdjacent(rawSkel);
        const slice = run.chars.slice(i, i + len).join("");
        if (skel.length >= 3) {
          let list = bySkel.get(skel);
          if (!list) {
            list = [];
            bySkel.set(skel, list);
          }
          list.push(slice);
          if (
            len >= 4 &&
            skel.length >= 4 &&
            !CROSS_LINGUAL_FUZZY_EDGE_STOP.has(run.chars[i]) &&
            !CROSS_LINGUAL_FUZZY_EDGE_STOP.has(run.chars[i + len - 1])
          ) {
            let firstList = byFirstLong.get(skel[0]);
            if (!firstList) {
              firstList = [];
              byFirstLong.set(skel[0], firstList);
            }
            firstList.push({ slice, skel, len });
          }
        }
        if (len === 3 && DRIFT_TAIL_SYLLABLES.has(run.exact[i + 2])) {
          drift3.push({ slice, syllables: run.exact.slice(i, i + 3) });
        }
      }
    }
  }

  structure.crossLingualIndex = { bySkel, byFirstLong, drift3 };
  return structure.crossLingualIndex;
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

// 2 字中文同音词典召回时的常见高频词保护表：无历史确认纠错且无上下文证据时，
// 绝不把原文里原本通顺的高频中文词（如“设计”“开发”“测试”）改写为同音词典词（如“涉及/射击”）。
const COMMON_HAN_TWO_CHAR = new Set([
  "设计",
  "开发",
  "测试",
  "项目",
  "产品",
  "功能",
  "系统",
  "文件",
  "数据",
  "接口",
  "版本",
  "服务",
  "用户",
  "客户",
  "会议",
  "记录",
  "通知",
  "方案",
  "计划",
  "进度",
  "效果",
  "内容",
  "结果",
  "情况",
  "需求",
  "流程",
  "结构",
  "逻辑",
  "方式",
  "方法",
  "原因",
  "目的",
  "目标",
  "规则",
  "标准",
  "平台",
  "工具",
  "页面",
  "界面",
  "按钮",
  "状态",
  "配置",
  "参数",
  "环境",
  "架构",
  "模块",
  "组件",
  "代码",
  "脚本",
  "模型",
  "引擎",
  "策略",
  "机制",
  "指标",
  "统计",
  "分析",
  "报告",
  "建议",
  "意见",
  "反馈",
  "讨论",
  "确认",
  "处理",
  "优化",
  "修复",
  "改进",
  "提升",
  "调整",
  "更新",
  "发布",
  "上线",
  "部署",
  "监控",
  "排查",
  "定位",
  "解决",
  "验证",
  "回归",
  "覆盖",
  "保护",
  "限制",
  "过滤",
  "排序",
  "匹配",
  "检索",
  "召回",
  "索引",
  "缓存",
  "队列",
  "并发",
  "串行",
  "异步",
  "同步",
  "离线",
  "本地",
  "云端",
  "隐私",
  "安全",
  "权限",
  "账号",
  "密钥",
  "问题",
  "时间",
  "工作",
  "团队",
  "任务",
  "文档",
  "消息",
  "信息",
  "网络",
  "地址",
  "路径",
  "目录",
  "窗口",
  "应用",
  "程序",
  "软件",
  "硬件",
  "内存",
  "磁盘",
]);

/**
 * 在转写原文中查找与给定词条（历史错词或词典词）同音/近音的片段；限定词长 >= 2 以防单字误匹配。
 * 若原文已经原样包含该词，返回 null（无需作为音近错词召回）。
 * @param {string} transcript
 * @param {string} target
 * @param {{ parsed?: ReturnType<typeof parseTranscriptStructure>, allowCrossLingual?: boolean, knownKeys?: Set<string> | null, protectCommonWords?: boolean, contextLower?: string }} [options]
 * @returns {string | null} 命中的原文片段
 */
export function findPhoneticSpanInTranscript(
  transcript,
  target,
  { parsed = null, allowCrossLingual = false, knownKeys = null, protectCommonWords = false, contextLower = "" } = {},
) {
  const cleanTarget = normalizeTerm(target);
  const chars = [...cleanTarget];
  if (chars.length < 2 || !transcript) return null;
  if (transcript.toLowerCase().includes(cleanTarget.toLowerCase())) return null;

  const isKnownSpan = (span) => Boolean(knownKeys?.has(termKey(normalizeTerm(span))));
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
        const hit =
          L === 2
            ? exactMatches === 2 || (charMatches >= 1 && fuzzyMatches === 2)
            : fuzzyMatches === L || (L >= 4 && fuzzyMatches >= L - 1 && exactMatches >= L - 2);
        if (hit) {
          const span = run.chars.slice(i, i + L).join("");
          if (
            L === 2 &&
            !HAN_TWO_CHAR_PARTICLE_STOP.has(chars[0]) &&
            !HAN_TWO_CHAR_PARTICLE_STOP.has(chars[1]) &&
            (HAN_TWO_CHAR_PARTICLE_STOP.has(run.chars[i]) || HAN_TWO_CHAR_PARTICLE_STOP.has(run.chars[i + 1]))
          ) {
            continue;
          }
          if (
            protectCommonWords &&
            L === 2 &&
            COMMON_HAN_TWO_CHAR.has(span) &&
            !contextLower?.includes(cleanTarget.toLowerCase())
          ) {
            continue;
          }
          if (!isKnownSpan(span)) return span;
        }
      }
    }
    return null;
  }

  // 2. 英文/技术词：先匹配原文中的 1–2 个连续英文词（如 githb ↔ get hub ↔ GitHub，Leo/Neo ↔ Neon）
  const targetEnCode = englishPhoneticCode(cleanTarget);
  const targetDigits = digitsOf(cleanTarget);
  if (structure.latinWords.length > 0) {
    if (targetEnCode.length >= 3) {
      for (let i = 0; i < structure.latinWords.length; i += 1) {
        const w1 = structure.latinWords[i].text;
        if (
          w1.length >= 3 &&
          !isKnownSpan(w1) &&
          !COMMON_SHORT_ENGLISH.has(w1.toLowerCase()) &&
          digitsOf(w1) === targetDigits
        ) {
          const c1 = englishPhoneticCode(w1);
          const nearMatch =
            targetEnCode.length >= 4 &&
            c1.length >= 4 &&
            c1[0] === targetEnCode[0] &&
            smallEditDistance(c1, targetEnCode) <= 1;
          if (c1 === targetEnCode || nearMatch) {
            return w1;
          }
        }
        if (i + 1 < structure.latinWords.length) {
          const prev = structure.latinWords[i];
          const next = structure.latinWords[i + 1];
          const between = transcript.slice(prev.index + prev.text.length, next.index);
          if (/^[ \t-]{1,2}$/.test(between) && !(isKnownSpan(w1) && isKnownSpan(next.text))) {
            const pairText = `${w1}${between}${next.text}`;
            if (!isKnownSpan(pairText) && digitsOf(pairText) === targetDigits) {
              const c2 = englishPhoneticCode(pairText);
              if (c2 === targetEnCode) return pairText;
            }
          }
        }
      }
    } else if (/^[A-Za-z]{3,5}$/.test(cleanTarget)) {
      for (const { text: w1 } of structure.latinWords) {
        if (!isKnownSpan(w1) && matchesShortEnglishTerm(w1, cleanTarget)) {
          return w1;
        }
      }
    }
  }

  // 3. 跨语种音译召回（英文专有词 ↔ 原文中的中英混合残片或 3–6 字中文音译，如 Gemma 来 / 键盘来 ↔ Gemini、React ↔ 瑞艾克特）
  if (allowCrossLingual && /^[A-Za-z][A-Za-z0-9._+-]{3,}$/.test(cleanTarget)) {
    const targetSkel = crossLingualSkeleton(cleanTarget);
    if (targetSkel.length >= 3) {
      const mixed = findMixedLatinHanSpan(transcript, cleanTarget, targetSkel, structure.latinWords, isKnownSpan);
      if (mixed && !isKnownSpan(mixed) && digitsOf(mixed) === targetDigits) return mixed;
      // 含明确版本号/数字后缀的英文词（如 React18 / React19）绝不匹配无数字的纯中文音译（如“瑞艾克特”）
      if (targetDigits !== "") return null;

      const { bySkel, byFirstLong, drift3 } = ensureCrossLingualIndex(structure);
      const exactSlices = bySkel.get(targetSkel);
      if (exactSlices) {
        const maxWin = Math.min(6, targetSkel.length + 2);
        for (const slice of exactSlices) {
          if (slice.length <= maxWin && !isKnownSpan(slice)) return slice;
        }
      }
      if (targetSkel.length >= 5) {
        const longCandidates = byFirstLong.get(targetSkel[0]);
        if (longCandidates) {
          const maxWin = Math.min(6, targetSkel.length + 2);
          for (const { slice, skel, len } of longCandidates) {
            if (len <= maxWin && !isKnownSpan(slice) && smallEditDistance(skel, targetSkel) <= 1) {
              return slice;
            }
          }
        }
      }
      if (targetSkel.length === 3 && drift3.length > 0) {
        for (const { slice, syllables } of drift3) {
          if (!isKnownSpan(slice) && matchesThreeSyllableDrift(syllables, cleanTarget, targetSkel)) {
            return slice;
          }
        }
      }
    }
  }

  return null;
}

/**
 * 从转写原文中扫描与个人词典同音/音近（但字面未精确命中）的候选专有词。
 * 限定词长 >= 2，自动避开原文中已是合法词典词或日常高频 2 字词的片段，并按命中片段归组消歧：
 * 当同一原文片段对应多个候选词且上下文无法唯一确定时，全部抑制保留原文。
 * @param {string} transcript
 * @param {readonly string[]} vocabulary
 * @param {{ limit?: number, contextText?: string }} [options]
 * @returns {{ span: string, term: string }[]}
 */
export function findPhoneticVocabularyHints(transcript, vocabulary, { limit = 10, contextText = "" } = {}) {
  if (!transcript || !Array.isArray(vocabulary) || vocabulary.length === 0) return [];
  const rawTranscript = String(transcript);
  const parsed = parseTranscriptStructure(rawTranscript);
  if (parsed.hanRuns.length === 0 && parsed.latinWords.length === 0) return [];

  const lower = rawTranscript.toLowerCase();
  const contextLower = String(contextText ?? "").toLowerCase();
  const knownKeys = new Set();
  for (const raw of vocabulary) {
    const key = termKey(normalizeTerm(raw));
    if (key) knownKeys.add(key);
  }
  const seenKeys = new Set();
  const bySpan = new Map();

  for (const raw of vocabulary) {
    const term = normalizeTerm(raw);
    if ([...term].length < 2) continue;
    const key = termKey(term);
    if (seenKeys.has(key)) continue;
    if (lower.includes(term.toLowerCase())) continue;

    const span = findPhoneticSpanInTranscript(rawTranscript, term, {
      parsed,
      allowCrossLingual: true,
      knownKeys,
      protectCommonWords: true,
      contextLower,
    });
    if (span) {
      seenKeys.add(key);
      const spanKey = termKey(normalizeTerm(span));
      let group = bySpan.get(spanKey);
      if (!group) {
        group = [];
        bySpan.set(spanKey, group);
      }
      group.push({ span, term });
    }
  }

  const results = [];
  for (const group of bySpan.values()) {
    if (group.length === 1) {
      results.push(group[0]);
    } else if (contextLower) {
      const supported = group.filter((item) => contextLower.includes(item.term.toLowerCase()));
      if (supported.length === 1) results.push(supported[0]);
    }
    if (results.length >= limit) break;
  }
  return results;
}

const EXTRA_COMMON_EVERYDAY_CJK = new Set([
  "继续",
  "生成",
  "审查",
  "部署",
  "研究",
  "升级",
  "删除",
  "完美",
  "老是",
  "一个",
  "一些",
  "所有",
  "当前",
  "刚才",
  "最近",
  "之前",
  "之后",
  "里面",
  "上面",
  "下面",
  "一下",
  "一点",
  "试试",
  "看看",
  "东西",
  "应该",
  "需要",
  "可以",
  "可能",
  "因为",
  "所以",
  "但是",
  "而且",
  "或者",
  "然后",
  "现在",
  "今天",
  "明天",
  "昨天",
  "大家",
  "我们",
  "你们",
  "他们",
  "自己",
  "怎么",
  "什么",
  "已经",
  "还是",
  "只是",
  "不是",
  "没有",
  "如果",
  "这样",
  "那样",
  "这里",
  "那里",
  "开始",
  "结束",
  "完成",
  "执行",
  "运行",
  "打开",
  "关闭",
  "修改",
  "改动",
  "更改",
  "替换",
  "保留",
  "增加",
  "添加",
  "减少",
  "移除",
  "检查",
  "比较",
  "支持",
  "实现",
  "提供",
  "使用",
  "利用",
  "进行",
  "通过",
  "根据",
  "按照",
  "关于",
  "对于",
  "由于",
  "因此",
  "虽然",
  "比如",
  "例如",
  "以及",
  "包括",
  "主要",
  "重要",
  "核心",
  "基础",
  "基本",
  "常见",
  "普通",
  "简单",
  "复杂",
  "明显",
  "直接",
  "重新",
  "自动",
  "手动",
  "默认",
  "最新",
  "原来",
  "其他",
  "另外",
  "还有",
  "同时",
  "出来",
  "过来",
  "过去",
  "起来",
  "下去",
  "下来",
  "时候",
  "地方",
  "部分",
  "方面",
  "内容",
  "意思",
  "感觉",
  "觉得",
  "认为",
  "知道",
  "明白",
  "清楚",
  "准确",
  "正常",
  "合理",
  "稳定",
  "完整",
  "干净",
  "不错",
  "很好",
  "一般",
  "特别",
  "非常",
  "完全",
  "其实",
  "确实",
  "好像",
  "大概",
  "必须",
]);

const CHAPTER_COUNTER_PATTERN =
  /^(?:第[一二三四五六七八九十百千万两\d]+[章节页条款步项次轮组个]|(?:(?:每|这|那|哪|各)[一二两几\d]?|几)[章节页条款步项次轮组个])$/u;

/**
 * 判断纯中文词是否属于日常高频通用词或章节序号（ASR 本身已认识，自动入窄窗反而易产生同音吸词）。
 * @param {string} term
 * @returns {boolean}
 */
export function isCommonEverydayCjkTerm(term) {
  const clean = normalizeTerm(term);
  if (!clean) return false;
  const chars = [...clean];
  if (!chars.every((ch) => HAN_CHAR.test(ch))) return false;
  if (CHAPTER_COUNTER_PATTERN.test(clean)) return true;
  if (COMMON_HAN_TWO_CHAR.has(clean) || EXTRA_COMMON_EVERYDAY_CJK.has(clean)) return true;
  return false;
}

const STRIP_NON_CONTENT = /[\s\p{P}\p{S}]+/gu;
const STRIP_CONTENT = (text) => normalizeTerm(text).replace(STRIP_NON_CONTENT, "");

function splitInitialFinal(syllable) {
  if (!syllable) return ["", ""];
  for (const dig of ["zh", "ch", "sh"]) {
    if (syllable.startsWith(dig)) return [dig, syllable.slice(2)];
  }
  if ("bpmfdtnlgkhjqxzcsryw".includes(syllable[0])) {
    return [syllable[0], syllable.slice(1)];
  }
  return ["", syllable];
}

const NON_TRUNCATION_MODIFIER_SUFFIX = new Set("的得地了着过好吧啊呀吗呢系类版中型端页化性感者器法");

const RETROFLEX_INITIALS = new Set(["zh", "ch", "sh", "r"]);
const LABIAL_INITIALS = new Set(["b", "p", "m", "f"]);

function areSyllablesClose(rawA, rawB) {
  if (!rawA || !rawB) return false;
  const [rawIa, rawRa] = splitInitialFinal(String(rawA).toLowerCase());
  const [rawIb, rawRb] = splitInitialFinal(String(rawB).toLowerCase());
  const fa = fuzzyPinyin(rawA);
  const fb = fuzzyPinyin(rawB);
  if (fa === fb) return true;
  const [ia, ra] = splitInitialFinal(fa);
  const [ib, rb] = splitInitialFinal(fb);
  // 常见声母混淆：l/n、f/h、双唇音 b/p/m、平翘舌已在 fuzzyPinyin 归并
  const sameOrConfusedInitial =
    ia === ib ||
    (ia === "l" && ib === "n") ||
    (ia === "n" && ib === "l") ||
    (ia === "f" && ib === "h") ||
    (ia === "h" && ib === "f") ||
    ((ia === "b" || ia === "p" || ia === "m") && (ib === "b" || ib === "p" || ib === "m"));
  if (sameOrConfusedInitial) {
    if (ra === rb) return true;
    // 限定卷舌音组 e/uo 与唇音组 o/uo 互混（兼容 弱/热、烁/射），避免跨全声母放行 做/则、工/则
    if (
      RETROFLEX_INITIALS.has(rawIa) &&
      RETROFLEX_INITIALS.has(rawIb) &&
      (rawRa === "e" || rawRa === "uo") &&
      (rawRb === "e" || rawRb === "uo")
    ) {
      return true;
    }
    if (
      LABIAL_INITIALS.has(rawIa) &&
      LABIAL_INITIALS.has(rawIb) &&
      (rawRa === "o" || rawRa === "uo") &&
      (rawRb === "o" || rawRb === "uo")
    ) {
      return true;
    }
    // 严格韵母近似：长度差 <= 1 且编辑距离 <= 1，且至少共享一个元音核（拦截 dai/da + ma/mi、bei/ben 等异韵母误配）
    if (ra && rb && Math.abs(ra.length - rb.length) <= 1 && smallEditDistance(ra, rb) <= 1) {
      const va = ra.replace(/[^aeiou]/g, "");
      const vb = rb.replace(/[^aeiou]/g, "");
      if (va && vb && [...va].some((v) => vb.includes(v))) {
        // 避免短单韵母与双韵母如 a/ai、u/o、uo/u 仅靠声母相同就放行（如 苹果 ↔ 评估）
        const shortDiffVowel =
          (ra === "a" && rb === "ai") ||
          (ra === "ai" && rb === "a") ||
          (ra === "u" && rb === "o") ||
          (ra === "o" && rb === "u") ||
          (ra === "uo" && rb === "u") ||
          (ra === "u" && rb === "uo");
        if (!shortDiffVowel) return true;
      }
    }
  }
  // 韵母完全一致且声母同部位（如 dian/lian、mei/bei）
  if (ra && ra === rb && ra.length >= 2) {
    const alveolar = new Set(["d", "t", "n", "l"]);
    const labial = new Set(["b", "p", "m", "f"]);
    if ((alveolar.has(ia) && alveolar.has(ib)) || (labial.has(ia) && labial.has(ib))) return true;
  }
  return false;
}

function areSkeletonsCrossLingualClose(s1, s2, { enPart = "" } = {}) {
  if (!s1 || !s2) return false;
  // 2 音节跨语种骨架极易撞上常见小写英文词（如 开头 ↔ code 均为 KT），仅放行大写缩写/专名（如 奈构 ↔ LIGO）
  if (s1.length === 2 && s2.length === 2 && /^[a-z]+$/.test(enPart)) return false;
  if (s1 === s2) return true;
  if (s1.length === s2.length && s1.length >= 2) {
    let diff = 0;
    for (let i = 0; i < s1.length; i += 1) {
      if (s1[i] === s2[i]) continue;
      if (isSonorantPair(s1[i], s2[i]) || isLabialPair(s1[i], s2[i])) {
        diff += 1;
      } else {
        return false;
      }
    }
    return diff <= 1 || (s1.length >= 4 && diff <= 2);
  }
  if (Math.min(s1.length, s2.length) >= 3 && s1[0] === s2[0] && smallEditDistance(s1, s2) <= 1) {
    return true;
  }
  if (Math.min(s1.length, s2.length) >= 5 && smallEditDistance(s1, s2) <= 1) {
    return true;
  }
  return false;
}

function charEditDistance(a, b) {
  const x = [...a];
  const y = [...b];
  const m = x.length;
  const n = y.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    const curr = [i];
    for (let j = 1; j <= n; j += 1) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = curr;
  }
  return prev[n];
}

function isHanAcousticPair(fromClean, toClean) {
  const a = toPinyinSyllables(fromClean);
  const b = toPinyinSyllables(toClean);
  if (a.length === 0 || b.length === 0) return false;
  if (a.length === b.length) {
    // 先剥离两头字面完全相同的汉字前缀/后缀，防止“有一个东西 ↔ 有一个情况”因共享前缀虚高相似度
    const ca = [...fromClean];
    const cb = [...toClean];
    let p = 0;
    while (p < ca.length && ca[p] === cb[p]) p += 1;
    let s = 0;
    while (s < ca.length - p && s < cb.length - p && ca[ca.length - 1 - s] === cb[cb.length - 1 - s]) s += 1;
    const coreA = a.slice(p, a.length - s);
    const coreB = b.slice(p, b.length - s);
    if (coreA.length === 0 || coreB.length === 0) return true;

    const fullFuzzyHits = a.filter((syl, idx) => fuzzyPinyin(syl) === fuzzyPinyin(b[idx])).length;
    if (fullFuzzyHits === a.length) return true;
    // 2 字词必须至少有 1 个音节严格/模糊同音，拦截 北京↔本机（两个音节同时发生不同元音漂移）
    if (a.length === 2 && fullFuzzyHits < 1) return false;
    // 4 字及以上复合词：仅当另有至少 1 处异字同音改错且改动核本身不是常见日常词（如 提炼解耦 ↔ 级联解耦，非 设计系统 ↔ 收集系统），才容忍 1 处异音误识
    const charChangedSameSound = ca.filter(
      (ch, idx) => ch !== cb[idx] && fuzzyPinyin(a[idx]) === fuzzyPinyin(b[idx]),
    ).length;
    const coreFromText = ca.slice(p, ca.length - s).join("");
    const coreToText = cb.slice(p, cb.length - s).join("");
    if (
      a.length >= 4 &&
      fullFuzzyHits >= a.length - 1 &&
      charChangedSameSound >= 1 &&
      !isCommonEverydayCjkTerm(coreFromText) &&
      !isCommonEverydayCjkTerm(coreToText)
    ) {
      return true;
    }

    const coreClose = coreA.filter((syl, idx) => areSyllablesClose(syl, coreB[idx])).length;
    if (coreClose === coreA.length) return true;
    if (coreA.length >= 3 && coreClose >= coreA.length - 1) {
      const strongHits = coreA.filter((syl, idx) => fuzzyPinyin(syl) === fuzzyPinyin(coreB[idx])).length;
      if (strongHits >= Math.ceil(coreA.length * 0.6)) return true;
    }
    return false;
  }

  // 长度差 1：兼容吞尾音（细胞 ↔ 吸波体）或轻声虚词多字（锂的保原子 ↔ 里德堡原子），排除追加修饰后缀（星链 ↔ 星链系、写得 ↔ 写得好）
  const shorter = a.length < b.length ? a : b;
  const longer = a.length < b.length ? b : a;
  if (longer.length - shorter.length === 1 && shorter.length >= 2) {
    const longChars = [...(a.length < b.length ? toClean : fromClean)];
    // 去虚词后等长比对
    const strippedLong = [];
    for (let i = 0; i < longChars.length; i += 1) {
      if (!"的得地了着过".includes(longChars[i])) strippedLong.push(longer[i]);
    }
    if (strippedLong.length === shorter.length) {
      const hits = shorter.filter((syl, i) => areSyllablesClose(syl, strippedLong[i])).length;
      if (hits === shorter.length) return true;
    }
    // 吞尾音：多出的末字不得是常见后缀修饰字（系/版/好/的/吧等）
    const extraTail = longChars[longChars.length - 1];
    if (!NON_TRUNCATION_MODIFIER_SUFFIX.has(extraTail)) {
      const prefixHits = shorter.filter((syl, i) => areSyllablesClose(syl, longer[i])).length;
      if (prefixHits === shorter.length) return true;
    }
  }
  return false;
}

/**
 * 核验两个词片段在声学/拼写上是否相似（覆盖中文同音与常见近音、吞尾字、英文拼写误差及中英音译）。
 * 用于回改提词的声学门控及写入 corrections.json 前的安全锁，拦截纯语义改写。
 * @param {string} fromText
 * @param {string} toText
 * @returns {boolean}
 */
export function areAcousticallySimilar(fromText, toText) {
  const fromClean = STRIP_CONTENT(fromText);
  const toClean = STRIP_CONTENT(toText);
  if (!fromClean || !toClean) return false;
  const fromLow = fromClean.toLowerCase();
  const toLow = toClean.toLowerCase();
  if (fromLow === toLow) return true;

  const fromHasHan = [...fromClean].some((ch) => HAN_CHAR.test(ch));
  const toHasHan = [...toClean].some((ch) => HAN_CHAR.test(ch));
  const fromHasAlpha = /[A-Za-z]/.test(fromClean);
  const toHasAlpha = /[A-Za-z]/.test(toClean);

  // 1. 纯中文 ↔ 纯中文
  if (fromHasHan && toHasHan && !fromHasAlpha && !toHasAlpha) {
    return isHanAcousticPair(fromClean, toClean);
  }

  // 2. 纯英文/数字技术词 ↔ 纯英文/数字技术词
  if (fromHasAlpha && toHasAlpha && !fromHasHan && !toHasHan) {
    if (digitsOf(fromClean) !== digitsOf(toClean)) return false;
    const rawFrom = normalizeTerm(fromText).toLowerCase();
    const rawTo = normalizeTerm(toText).toLowerCase();
    const dist = charEditDistance(rawFrom, rawTo);
    const maxLen = Math.max(rawFrom.length, rawTo.length);
    if (dist <= 1 && maxLen >= 4) return true;
    if (maxLen >= 7 && dist <= 2 && rawFrom[0] === rawTo[0]) return true;
    if (matchesShortEnglishTerm(fromClean, toClean)) return true;

    const cFrom = englishPhoneticCode(fromText);
    const cTo = englishPhoneticCode(toText);
    if (cFrom && cTo) {
      if (cFrom === cTo && (Math.min(cFrom.length, cTo.length) >= 2 || dist <= 2)) return true;
      if (
        Math.min(cFrom.length, cTo.length) >= 3 &&
        cFrom[0] === cTo[0] &&
        smallEditDistance(cFrom, cTo) <= 1 &&
        Math.abs(fromClean.length - toClean.length) <= 2
      ) {
        return true;
      }
      // 兼容单首辅音缺失或清浊近似（如 BigMax ↔ SpeakMax：PKMKS vs SPKMKS）
      if (
        Math.min(cFrom.length, cTo.length) >= 4 &&
        smallEditDistance(cFrom, cTo) <= 1 &&
        (cFrom.endsWith(cTo.slice(1)) || cTo.endsWith(cFrom.slice(1)))
      ) {
        return true;
      }
    }
    return false;
  }

  // 3. 跨语种音译（中文 ↔ 英文，含混排残片如 奈构 ↔ LIGO、瑞艾克特 ↔ React）
  if ((fromHasHan && toHasAlpha) || (fromHasAlpha && toHasHan)) {
    const skFrom = crossLingualSkeleton(fromText);
    const skTo = crossLingualSkeleton(toText);
    const enPart = fromHasAlpha && !fromHasHan ? fromClean : toHasAlpha && !toHasHan ? toClean : "";
    if (areSkeletonsCrossLingualClose(skFrom, skTo, { enPart })) return true;
    // 兼顾 3 音节漂移（如 键盘来 ↔ Gemini）
    if (fromHasHan && !fromHasAlpha && toHasAlpha && !toHasHan) {
      const syls = toPinyinSyllables(fromClean);
      if (matchesThreeSyllableDrift(syls, toClean, skTo)) return true;
    } else if (toHasHan && !toHasAlpha && fromHasAlpha && !fromHasHan) {
      const syls = toPinyinSyllables(toClean);
      if (matchesThreeSyllableDrift(syls, fromClean, skFrom)) return true;
    }
    return false;
  }

  return false;
}

function countSubstr(haystack, needle) {
  if (!haystack || !needle) return 0;
  let count = 0;
  let idx = haystack.indexOf(needle, 0);
  while (idx !== -1) {
    count += 1;
    idx = haystack.indexOf(needle, idx + needle.length);
  }
  return count;
}

function extractDroppedChunksFromAsr(asrText, pastedText) {
  const a = [...String(asrText ?? "")];
  const b = [...String(pastedText ?? "")];
  const m = a.length;
  const n = b.length;
  if (m === 0 || m > 600 || n > 600) return [];
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const chunks = [];
  let i = 0;
  let j = 0;
  let cur = "";
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      if (cur) {
        chunks.push(cur);
        cur = "";
      }
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      cur += a[i];
      i += 1;
    } else {
      if (cur) {
        chunks.push(cur);
        cur = "";
      }
      j += 1;
    }
  }
  while (i < m) cur += a[i++];
  if (cur) chunks.push(cur);
  return chunks.map((c) => c.trim()).filter((c) => STRIP_CONTENT(c).length >= 2);
}

/**
 * 情况 1 反查：当二跳润色删掉了一跳听歪的词、用户手改补回 targetTerm 时，
 * 在一跳 asrText 中定位“被二跳丢弃且与 targetTerm 声学相似”的原错词片段。
 * 若 asrText 本身已包含 targetTerm（纯二跳误删）或无多出声学残片（事后补词），返回 null。
 * @param {string | null | undefined} asrText
 * @param {string} pastedText
 * @param {string} targetTerm
 * @returns {string | null}
 */
export function findDroppedAcousticSpanInAsr(asrText, pastedText, targetTerm) {
  const asr = normalizeTerm(asrText ?? "");
  const pasted = normalizeTerm(pastedText ?? "");
  const target = normalizeTerm(targetTerm ?? "");
  if (!asr || !target || STRIP_CONTENT(target).length < 2) return null;

  const targetLow = normalizeTerm(target).toLowerCase();
  const asrExactLow = asr.toLowerCase();
  const pastedExactLow = pasted.toLowerCase();
  // 一跳本身已经原样（含空格边界）识别对了且出现次数高于二跳 → 属纯二跳漏词，非一跳听错（保留空格以区分 type script 与 TypeScript）
  if (countSubstr(asrExactLow, targetLow) > countSubstr(pastedExactLow, targetLow)) return null;
  const asrLow = STRIP_CONTENT(asr).toLowerCase();
  const pastedLow = STRIP_CONTENT(pasted).toLowerCase();

  const droppedChunks = extractDroppedChunksFromAsr(asr, pasted);
  const targetLen = [...STRIP_CONTENT(target)].length;
  const targetIsHan = [...STRIP_CONTENT(target)].every((ch) => HAN_CHAR.test(ch));

  for (const chunk of droppedChunks) {
    const cleanChunk = normalizeTerm(chunk);
    if (!cleanChunk) continue;
    // 优先截取最紧凑且不含首尾虚词的同长滑窗（避免“洛特定理的”吞入助词“的”）
    if (targetIsHan) {
      for (const run of cleanChunk.matchAll(HAN_RUN)) {
        const chars = [...run[0]];
        for (const winLen of [targetLen, targetLen - 1, targetLen + 1]) {
          if (winLen < 2 || winLen > chars.length) continue;
          for (let i = 0; i <= chars.length - winLen; i += 1) {
            const slice = chars.slice(i, i + winLen).join("");
            if (CROSS_LINGUAL_EDGE_STOP.has(chars[i]) || CROSS_LINGUAL_EDGE_STOP.has(chars[i + winLen - 1])) {
              if (![...target].includes(chars[i]) && ![...target].includes(chars[i + winLen - 1])) continue;
            }
            if (areAcousticallySimilar(slice, target)) {
              const sk = slice.toLowerCase();
              if (countSubstr(asrLow, sk) > countSubstr(pastedLow, sk)) return slice;
            }
          }
        }
      }
    } else {
      const latinMatches = [...cleanChunk.matchAll(LATIN_WORD)];
      for (let i = 0; i < latinMatches.length; i += 1) {
        const w1 = latinMatches[i][0];
        if (areAcousticallySimilar(w1, target)) {
          const wk = STRIP_CONTENT(w1).toLowerCase();
          if (countSubstr(asrLow, wk) > countSubstr(pastedLow, wk)) return w1;
        }
        // 支持一跳拆开的英文双词（如 type script → TypeScript）
        if (i + 1 < latinMatches.length) {
          const m1 = latinMatches[i];
          const m2 = latinMatches[i + 1];
          const between = cleanChunk.slice(m1.index + m1[0].length, m2.index);
          if (/^[ \t-]{1,2}$/.test(between)) {
            const pairText = `${m1[0]}${between}${m2[0]}`;
            if (areAcousticallySimilar(pairText, target)) {
              const pk = STRIP_CONTENT(pairText).toLowerCase();
              if (countSubstr(asrLow, pk) > countSubstr(pastedLow, pk)) return pairText;
            }
          }
        }
      }
      // 跨语种音译：英文目标词对应一跳 dropped chunk 里的 2–6 字中文音译滑窗（如 克劳德 → Claude）
      for (const run of cleanChunk.matchAll(HAN_RUN)) {
        const chars = [...run[0]];
        const maxWin = Math.min(6, chars.length);
        for (let winLen = 2; winLen <= maxWin; winLen += 1) {
          for (let i = 0; i <= chars.length - winLen; i += 1) {
            if (CROSS_LINGUAL_EDGE_STOP.has(chars[i]) || CROSS_LINGUAL_EDGE_STOP.has(chars[i + winLen - 1])) continue;
            const slice = chars.slice(i, i + winLen).join("");
            if (areAcousticallySimilar(slice, target)) {
              const sk = slice.toLowerCase();
              if (countSubstr(asrLow, sk) > countSubstr(pastedLow, sk)) return slice;
            }
          }
        }
      }
    }
    const trimmedChunk = cleanChunk.replace(/^[的得地了着过是在]+|[的得地了着过是在]+$/gu, "").trim();
    if (trimmedChunk && areAcousticallySimilar(trimmedChunk, target)) {
      const ck = STRIP_CONTENT(trimmedChunk).toLowerCase();
      if (countSubstr(asrLow, ck) > countSubstr(pastedLow, ck)) return trimmedChunk;
    }
  }
  return null;
}
