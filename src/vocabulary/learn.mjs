import {
  areAcousticallySimilar,
  findDroppedAcousticSpanInAsr,
  fuzzyPinyin,
  isCommonEverydayCjkTerm,
  isMandarinPinyinSyllable,
  toPinyinSyllables,
} from "./phonetics.mjs";
import { normalizeTerm, termKey, termLength } from "./terms.mjs";

// 贴字后自动学习词典的纯逻辑模块：
// 1. 结合一跳原文 / 二跳成品 / 用户手改终稿三方定位改动，排除追加续写、纯粹删字、只改标点空格、UI 失焦脏文本或整句重写；
// 2. 在线预筛后由二跳大模型终审，离线/兜底严格走声学校验 + 分词紧密度切分 + 非对称锚点剥离；
// 3. 确保绝不学进单字汉字、虚词粘连短语、输入法拼音残片、日常高频词或无关语义改写。

const MAX_PASTED_LENGTH = 600;
const MAX_LEARNED_TERMS = 5;
const MAX_LEARNED_LENGTH = 32;
const MAX_CJK_LEARNED_LENGTH = 6;
const MAX_REWRITE_RATIO = 0.6;

/** 中国常见单姓（仅保留真实单姓，剔除曾被误拼进串尾的复姓拆字如“里/第/台/门/生”，复姓由 COMPOUND_SURNAMES 单独匹配） */
const COMMON_SURNAMES = new Set(
  "赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳酆鲍史唐费廉岑薛雷贺倪汤滕殷罗毕郝邬安常乐于时傅皮卞齐康伍余元卜顾孟平黄和穆萧尹姚邵湛汪祁毛禹狄米贝明臧计伏成戴谈宋茅庞熊纪舒屈项祝董梁杜阮蓝闵席季麻强贾路娄危江童颜郭梅盛林刁钟徐邱骆高夏蔡田樊胡凌霍虞万支柯昝管卢莫经房裘缪干解应宗丁宣贲邓郁单杭洪包诸左石崔吉钮龚程嵇邢滑裴陆荣翁荀羊於惠甄曲家封芮羿储靳汲邴糜松井段富巫乌焦巴弓牧隗山谷车侯宓蓬全郗班仰秋仲伊宫宁仇栾暴甘钭厉戎祖武符刘景詹束龙叶幸司韶郜黎蓟薄印宿白怀蒲邰从鄂索咸籍赖卓蔺屠蒙池乔阴郁胥能苍双闻莘党翟谭贡劳逄姬申扶堵冉宰郦雍郤璩桑桂濮牛寿通边扈燕冀郏浦尚农温别庄晏柴瞿阎充慕连茹习宦艾鱼容向古易慎戈廖庾终暨居衡步都耿满弘匡国文寇广禄阙东欧殳沃利蔚越夔隆师巩厍聂晁勾敖融冷訾辛阚那简饶空曾毋沙乜养鞠须丰巢关蒯相查后荆红游竺权逯盖益桓"
    .replace(/\s+/g, "")
    .split(""),
);

const COMPOUND_SURNAMES = new Set([
  "欧阳",
  "太史",
  "端木",
  "上官",
  "司马",
  "东方",
  "独孤",
  "南宫",
  "万俟",
  "闻人",
  "夏侯",
  "诸葛",
  "尉迟",
  "公羊",
  "赫连",
  "澹台",
  "皇甫",
  "宗政",
  "濮阳",
  "公冶",
  "太叔",
  "申屠",
  "公孙",
  "慕容",
  "仲孙",
  "钟离",
  "长孙",
  "宇文",
  "司徒",
  "鲜于",
  "司空",
  "闾丘",
  "子车",
  "亓官",
  "司寇",
  "巫马",
  "公西",
  "颛孙",
  "壤驷",
  "公良",
  "漆雕",
  "乐正",
  "宰父",
  "谷梁",
  "拓跋",
  "夹谷",
  "轩辕",
  "令狐",
  "段干",
  "百里",
  "呼延",
  "东郭",
  "南门",
  "羊舌",
  "微生",
  "左丘",
  "西门",
  "第五",
  "淳于",
  "百里",
]);

/** 中文虚词、代词与高频界限字：切分中文词边界时遇到这些字就停 */
const CJK_BOUNDARY_CHARS = new Set(
  "的了是在和与跟给把被让向对从到去来就都也还又再很太更最不没别要会能可想说看听写做用将同及或但而并却只先刚已正曾那这你我他她它们谁哪什怎吗呢吧啊呀哦嗯请您咱个",
);

/** 中文人名后紧跟的高频双字词前缀（防止“请张伟明天来”把“明”吞进人名） */
const FOLLOWING_TWO_CHAR_PREFIXES = new Set([
  "明天",
  "今天",
  "昨天",
  "上午",
  "下午",
  "晚上",
  "早上",
  "大家",
  "我们",
  "你们",
  "他们",
  "公司",
  "这里",
  "那里",
  "一下",
  "一起",
  "过来",
  "过去",
  "知道",
  "联系",
  "表示",
  "觉得",
  "认为",
  "已经",
  "可以",
  "应该",
  "需要",
  "如果",
  "因为",
  "所以",
  "但是",
  "而且",
  "或者",
  "然后",
  "现在",
]);

const HAN_CHAR = /^\p{Script=Han}$/u;
const PUNCT_OR_SPACE = /[\s\p{P}\p{S}]+/gu;
const TECH_CHAR = /[A-Za-z0-9._+-]/;
const HAS_ALPHA = /[A-Za-z]/;
const ONLY_DIGITS_OR_PUNCT = /^[\d\s\p{P}\p{S}]+$/u;
/** 常见英文缩写白名单，避免误判成中文输入法拼音撇号切分（如 tiao'd、ji'shu'zhan） */
const ENGLISH_CONTRACTION =
  /^(?:i'm|i've|i'll|i'd|you're|you've|you'll|you'd|he's|he'd|he'll|she's|she'd|she'll|it's|it'd|it'll|we're|we've|we'll|we'd|they're|they've|they'll|they'd|that's|that'd|that'll|there's|there'd|there'll|here's|where's|where'd|what's|what'd|who's|who'd|how's|how'd|let's|can't|won't|don't|doesn't|didn't|isn't|aren't|wasn't|weren't|hasn't|haven't|hadn't|wouldn't|couldn't|shouldn't|could've|would've|should've|might've|must've|ain't|o'clock)$/;
/** 常见英文所有格（单撇号 's，词干 >=3 字母且含元音，如 user's / app's / today's），避免误杀正常英文句 */
const ENGLISH_POSSESSIVE = /^[a-z]{3,}'s$/;
const HAS_VOWEL = /[aeiouy]/;
const LOWER_APOSTROPHE_RUN = /(?<![A-Za-z])[a-z]{1,12}(?:'[a-z]{1,12})+(?![A-Za-z])/g;
/** 常见技术缩写/短词白名单：紧贴汉字（如 微信app、接口api、语音asr）时属于正常混排而非拼音残留 */
const COMMON_LOWER_TECH = new Set([
  "app",
  "api",
  "asr",
  "llm",
  "mcp",
  "pdf",
  "git",
  "sql",
  "css",
  "html",
  "json",
  "yaml",
  "yml",
  "xml",
  "url",
  "uri",
  "sdk",
  "cli",
  "gui",
  "ide",
  "gpu",
  "cpu",
  "ram",
  "rom",
  "ssh",
  "ssl",
  "tls",
  "tcp",
  "udp",
  "http",
  "https",
  "grpc",
  "wasm",
  "npm",
  "node",
  "vue",
  "react",
  "go",
  "rust",
  "py",
  "js",
  "ts",
  "mjs",
  "cjs",
  "exe",
  "dmg",
  "zip",
  "tar",
  "png",
  "jpg",
  "svg",
  "mp3",
  "wav",
  "webm",
  "ogg",
  "opus",
  "doc",
  "docx",
  "ppt",
  "pptx",
  "xls",
  "xlsx",
  "csv",
  "md",
  "txt",
  "log",
  "env",
  "ios",
  "mac",
  "win",
  "ui",
  "ux",
  "ai",
  "ml",
  "dl",
  "nlp",
  "rag",
  "tts",
  "vad",
  "rms",
  "vpn",
  "dns",
  "cdn",
  "oss",
  "cos",
  "s3",
  "k8s",
  "ci",
  "cd",
  "pr",
  "mr",
  "qa",
  "e2e",
  "ok",
  "vs",
  "id",
  "ip",
  "web",
  "bug",
  "dev",
  "ops",
  "vite",
  "pnpm",
  "yarn",
  "bun",
  "deno",
  "nuxt",
  "cuda",
  "onnx",
  "lora",
  "uv",
  "hf",
  "ms",
]);
/** 汉字后紧贴纯小写字母串（含 1 字母如 如图s、里面的x，覆盖词尾误跟拼音如 微信appshuo），用于识别未上屏拼音残留 */
const IME_HAN_LOWER_RUN = /\p{Script=Han}([a-z]{1,12})(?![A-Za-z0-9])/gu;
/** 1–2 字符纯小写 ASCII 残片（如 ch、zh、me），排除大写缩写/型号（AI、S1） */
const SHORT_LOWER_ASCII = /^[a-z]{1,2}$/;
/** 常见 2 字母小写技术词与英文高频短词（避免误拦 go/ai/ui/js/ts/py 或 to/a/of） */
const COMMON_LOWER_TECH_SHORT = new Set([
  "go",
  "ai",
  "ui",
  "ux",
  "js",
  "ts",
  "py",
  "pr",
  "mr",
  "ci",
  "cd",
  "vs",
  "db",
  "os",
  "io",
  "ip",
  "id",
  "ml",
  "dl",
  "rf",
  "qa",
  "vr",
  "ar",
  "hr",
  "pm",
  "uv",
  "hf",
  "ms",
]);
const COMMON_SHORT_ENGLISH_WORD = new Set([
  "a",
  "i",
  "to",
  "of",
  "in",
  "on",
  "at",
  "by",
  "or",
  "as",
  "is",
  "it",
  "be",
  "an",
  "so",
  "no",
  "up",
  "do",
  "we",
  "us",
  "my",
  "he",
  "if",
  "ok",
]);
/** 常见聊天软件/网页容器失焦时混入的 UI 时间戳与操作按钮行（严格整行锚定，避免误截正常多行日程/说明） */
const UI_NOISE_SUFFIX_LINE =
  /\n\s*(?:\d{1,2}:\d{2}\s*(?:AM|PM)\s*$|Copy message\s*$|Thinking\s*$|Latest response\s*$|Read aloud\s*$|Regenerate\s*$|\uFFFC)/im;
/** 纯中文自动学习词内禁止出现的口语虚词/语气词/代词（保留可构专业名词或人名的汉字如 对/向/地/为/过/都/所/更/最/和/与/在/被） */
const FORBIDDEN_INNER_CJK_CHARS = new Set("的得了吗呢吧啊呀哦嗯呃把让给跟这那你我他她它谁哪什怎");
/** 仅禁止作为“短语边缘”出现的多余虚词（不拦 全向天线/向量数据库/对象存储/最小二乘/接地/过拟合/华为/成都/被动元件） */
const FORBIDDEN_LEAD_CJK_CHARS = new Set("的得了吗呢吧啊呀哦嗯呃把被让给跟这那在到从往和与或还再也久就都又很太");
const FORBIDDEN_TAIL_CJK_CHARS = new Set("的得了吗呢吧啊呀哦嗯呃把被让给跟这那在到从往和与或还再也久就又很太");
/** 单字分词链合并时的动作动词停用字（避免“先把星店接进来”合并成“星链接”） */
const SINGLE_CHAR_VERB_STOP = new Set("接进来去出到给让看说想问找用拿带帮买卖跑走改删查算拉推放点按");
const FORBIDDEN_CJK_PREFIXES = [
  "所有",
  "一个",
  "一些",
  "这种",
  "那种",
  "这个",
  "那个",
  "当前",
  "刚才",
  "最近",
  "之前",
  "之后",
  "这是",
  "那是",
  "有一",
  "可以",
  "应该",
  "需要",
  "开始",
  "准备",
  "打算",
  "想要",
  "觉得",
  "认为",
  "已经",
  "只是",
  "不是",
  "没有",
  "不要",
  "不能",
  "不会",
  "如果",
  "因为",
  "所以",
  "但是",
  "而且",
  "或者",
  "然后",
  "里面",
  "上面",
  "下面",
  "前面",
  "后面",
  "进行",
  "通过",
  "根据",
  "按照",
  "关于",
  "对于",
  "让别",
];
const FORBIDDEN_CJK_SUFFIXES = [
  "一下",
  "一点",
  "看看",
  "试试",
  "吧",
  "呢",
  "吗",
  "啊",
  "呀",
  "里面",
  "上面",
  "下面",
  "的话",
  "起来",
  "下去",
  "下来",
  "出来",
  "过去",
  "过来",
  "而已",
  "就行",
  "为止",
  "以后",
  "以前",
  "之前",
  "之后",
  "时候",
  "东西",
  "情况",
  "问题",
  "方式",
];
const COMMON_SHORT_LOWER_ENGLISH = new Set([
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
  "get",
  "set",
  "run",
  "use",
  "see",
  "one",
  "two",
  "new",
  "now",
  "old",
  "was",
  "has",
  "had",
  "his",
  "her",
  "its",
  "our",
  "out",
  "put",
  "say",
  "too",
  "try",
  "way",
  "who",
  "yes",
  "yet",
  "how",
  "big",
  "top",
  "end",
  "fix",
  "add",
  "doc",
  "log",
  "dev",
  "web",
  "bad",
  "good",
  "well",
  "very",
  "just",
  "only",
  "also",
  "like",
  "make",
  "take",
  "give",
  "come",
  "look",
  "want",
  "need",
  "know",
  "think",
  "time",
  "work",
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
  "more",
  "most",
  "some",
  "then",
  "than",
  "there",
  "where",
  "which",
  "while",
  "would",
  "could",
  "should",
]);
const PERSONAL_TITLE_SUFFIXES = ["老师", "医生", "博士", "教授", "经理", "主任", "师兄", "师姐"];
const COMPOUND_NOUN_TAILS = new Set([
  "原子",
  "科技",
  "天线",
  "定理",
  "效应",
  "网络",
  "模型",
  "算法",
  "矩阵",
  "参数",
  "芯片",
  "器件",
  "材料",
  "结构",
  "频段",
  "阵列",
  "模块",
  "接口",
  "协议",
  "框架",
  "引擎",
  "系统",
  "平台",
  "工具",
  "中心",
  "学院",
  "大学",
  "研究",
  "元件",
]);
const ORDINAL_PREFIX_PATTERN = /^第[一二三四五六七八九十\d]/u;
const CJK_TAGS_WITH_THREE_WAY = /<\/(一跳转写初稿|二跳成品|识别原文|用户修改后|原文)>/g;

/** 剥离部分网页聊天输入框失焦时由无障碍接口附带的时间戳/按钮脏后缀（含对象占位符 \uFFFC）。 */
export function stripUiNoiseSuffix(text) {
  const normalized = normalizeLineEndings(text);
  const idx = normalized.search(UI_NOISE_SUFFIX_LINE);
  const cut = idx > 0 ? normalized.slice(0, idx) : normalized;
  return cut.replace(/\uFFFC+$/g, "");
}

function isBenignEnglishApostrophe(run) {
  if (ENGLISH_CONTRACTION.test(run)) return true;
  if (ENGLISH_POSSESSIVE.test(run) && HAS_VOWEL.test(run.slice(0, -2))) return true;
  return false;
}

export function hasImeApostrophePinyin(text) {
  const matches = String(text ?? "").match(LOWER_APOSTROPHE_RUN);
  return Boolean(matches?.some((run) => !isBenignEnglishApostrophe(run)));
}

export function isImeComposingTerm(text) {
  const value = String(text ?? "").trim();
  if (!value) return false;
  if (hasImeApostrophePinyin(value)) return true;
  if (SHORT_LOWER_ASCII.test(value) && !COMMON_LOWER_TECH_SHORT.has(value)) return true;
  for (const match of value.matchAll(IME_HAN_LOWER_RUN)) {
    if (!COMMON_LOWER_TECH.has(match[1]) && !COMMON_LOWER_TECH_SHORT.has(match[1])) return true;
  }
  return false;
}

/** 常见英文合法后缀与两字母汉语拼音重叠集，避免误拦如 user/scale 等自然词尾补全 */
const ENGLISH_PINYIN_OVERLAP_TAILS = new Set([
  "er",
  "le",
  "te",
  "de",
  "ne",
  "ge",
  "ce",
  "se",
  "re",
  "me",
  "na",
  "la",
  "ta",
  "ma",
]);

/** 判断是否是在已有拉丁词/字母末尾纯追加未上屏小写拼音（如 微信app→微信appshuo、变量h→变量huo、我用v→我用vi） */
function isTrailingImePinyinAppend(span, chars) {
  if (stripIgnored(span.from) !== "" || !/^[a-z]+$/.test(span.to)) return false;
  const prevIsAscii = span.start > 0 && /[A-Za-z]/.test(chars[span.start - 1]);
  const nextIsAscii = span.end < chars.length && /[A-Za-z]/.test(chars[span.end]);
  if (!prevIsAscii || nextIsAscii) return false;
  let left = span.start;
  while (left > 0 && TECH_CHAR.test(chars[left - 1])) left -= 1;
  const fullToken = chars.slice(left, span.end).join("");
  const lowerToken = fullToken.toLowerCase();
  if (COMMON_LOWER_TECH.has(lowerToken) || COMMON_LOWER_TECH_SHORT.has(lowerToken)) return false;
  if (left > 0 && HAN_CHAR.test(chars[left - 1]) && /^[a-z]+$/.test(fullToken)) return true;
  if (
    span.start - left >= 2 &&
    span.to.length >= 2 &&
    isMandarinPinyinSyllable(span.to) &&
    !ENGLISH_PINYIN_OVERLAP_TAILS.has(span.to)
  ) {
    return true;
  }
  return false;
}

/**
 * 判断改后文本是否仍处于拼音组合态、单字母拼音残留或新增无意义短小写残片等未完成编辑态。
 * 放行常见英文短词（to/a/of）、2 字母技术缩写（go/ai/ts/py/uv/hf/ms）以及白名单技术词补全（如 v→vite），
 * 同时严拦“汉字+英文词尾+小写拼音”追加态（如 微信app→微信appshuo、变量h→变量huo）。
 */
export function hasPendingImeOrIncompleteEdit(pastedText, editedSegment) {
  const pasted = stripUiNoiseSuffix(pastedText).trim();
  const edited = stripUiNoiseSuffix(editedSegment).trim();
  if (!pasted || !edited || pasted === edited) return false;
  const spans = diffSpans(pasted, edited);
  const editedChars = [...edited];
  for (const span of spans) {
    if (!span.to || stripIgnored(span.to) === "") continue;
    if (hasImeApostrophePinyin(span.to)) return true;
    const prevIsAscii = span.start > 0 && /[A-Za-z]/.test(editedChars[span.start - 1]);
    const nextIsAscii = span.end < editedChars.length && /[A-Za-z]/.test(editedChars[span.end]);
    if (isTrailingImePinyinAppend(span, editedChars)) return true;
    const editedFromLatin = /[A-Za-z]/.test(span.from) || nextIsAscii;
    if (!editedFromLatin) {
      let left = span.start;
      while (left > 0 && /[A-Za-z]/.test(editedChars[left - 1])) left -= 1;
      const ctxStart = Math.max(0, left - 2);
      const ctxEnd = Math.min(editedChars.length, span.end + 1);
      const localCtx = editedChars.slice(ctxStart, ctxEnd).join("");
      for (const match of localCtx.matchAll(IME_HAN_LOWER_RUN)) {
        if (!COMMON_LOWER_TECH.has(match[1]) && !COMMON_LOWER_TECH_SHORT.has(match[1])) return true;
      }
    }
    const trimmedTo = span.to.trim();
    if (
      SHORT_LOWER_ASCII.test(trimmedTo) &&
      !COMMON_LOWER_TECH_SHORT.has(trimmedTo) &&
      !COMMON_SHORT_ENGLISH_WORD.has(trimmedTo)
    ) {
      if (!prevIsAscii && !nextIsAscii) return true;
    }
  }
  return false;
}

const stripIgnored = (text) => text.replace(PUNCT_OR_SPACE, "");
const isAllHan = (text) => {
  const chars = [...text];
  return chars.length > 0 && chars.every((c) => HAN_CHAR.test(c));
};

/** 贴在已有英文词前后/中间补漏字母的拼写修正（如 Githb → GitHub），排除词尾追加拼音残留，才允许无删字纯插入 */
function isIntraAsciiSpellingInsertion(span, editedChars) {
  if (!/^[A-Za-z]+$/.test(span.to)) return false;
  if (isTrailingImePinyinAppend(span, editedChars)) return false;
  const prevIsAscii = span.start > 0 && /[A-Za-z]/.test(editedChars[span.start - 1]);
  const nextIsAscii = span.end < editedChars.length && /[A-Za-z]/.test(editedChars[span.end]);
  return prevIsAscii || nextIsAscii;
}

/** 判断某处改动是否属于纯补充插词（识别原文里根本没念过这部分字，非听写误识） */
function isPureInsertionSpan(span, editedChars) {
  if (stripIgnored(span.from) !== "" || stripIgnored(span.to) === "") return false;
  return !isIntraAsciiSpellingInsertion(span, editedChars);
}

function normalizeLineEndings(text) {
  return String(text ?? "").replace(/\r\n?/g, "\n");
}

/** 轻量编辑距离（按码点），用于判断是否整段重写及计算最小修改区间 */
function editDistance(a, b) {
  const x = [...a];
  const y = [...b];
  const m = x.length;
  const n = y.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    const curr = new Array(n + 1);
    curr[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = curr;
  }
  return prev[n];
}

/** 基于最长公共子序列计算前后文本的局部替换块，返回 { from, to, start, end }[]（下标均按码点算） */
function diffSpans(before, after) {
  const a = [...before];
  const b = [...after];
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      ops.push({ equal: true, char: b[j], afterIdx: j });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ equal: false, del: a[i], ins: "", afterIdx: j });
      i += 1;
    } else {
      ops.push({ equal: false, del: "", ins: b[j], afterIdx: j });
      j += 1;
    }
  }
  while (i < m) ops.push({ equal: false, del: a[i++], ins: "", afterIdx: j });
  while (j < n) ops.push({ equal: false, del: "", ins: b[j++], afterIdx: j - 1 });

  const spans = [];
  let cur = null;
  for (const op of ops) {
    if (op.equal) {
      if (cur) {
        spans.push(cur);
        cur = null;
      }
      continue;
    }
    if (!cur) {
      cur = {
        from: op.del,
        to: op.ins,
        start: op.afterIdx,
        end: op.ins ? op.afterIdx + 1 : op.afterIdx,
      };
    } else {
      cur.from += op.del;
      cur.to += op.ins;
      if (op.ins) cur.end = op.afterIdx + 1;
    }
  }
  if (cur) spans.push(cur);
  return spans;
}

/**
 * 检查一段编辑区域是否属于情况 1（一跳听歪 → 二跳整理删掉 → 用户补回），并返回被丢弃的原错词。
 */
function findAsrRecoveryForSpan(pasted, edited, asrText, span) {
  if (!asrText) return null;
  const editedChars = [...edited];
  if (!isPureInsertionSpan(span, editedChars)) return null;
  const candidates = [];
  const rawIns = stripIgnored(span.to);
  const rawHasHan = [...rawIns].some((c) => HAN_CHAR.test(c));
  const rawLimit = rawHasHan ? MAX_CJK_LEARNED_LENGTH : MAX_LEARNED_LENGTH;
  const trimmedIns = rawIns.replace(/^[的得地了着过是在]+|[的得地了着过是在]+$/gu, "");
  for (const item of [rawIns, trimmedIns]) {
    if (item && termLength(item) >= 2 && termLength(item) <= rawLimit) candidates.push(item);
  }
  if (HAN_SEGMENTER) {
    const tokens = tokenizeEdited(edited);
    for (let i = 0; i < tokens.length; i += 1) {
      if (tokens[i].end <= span.start || tokens[i].start >= span.end) continue;
      const single = tokens[i].text.trim();
      const sMax = [...single].some((c) => HAN_CHAR.test(c)) ? MAX_CJK_LEARNED_LENGTH : MAX_LEARNED_LENGTH;
      if (termLength(single) >= 2 && termLength(single) <= sMax) candidates.push(single);
      if (i + 1 < tokens.length && tokens[i + 1].start >= span.start - 1 && tokens[i + 1].start < span.end + 1) {
        const pair = (tokens[i].text + tokens[i + 1].text).trim();
        const pMax = [...pair].some((c) => HAN_CHAR.test(c)) ? MAX_CJK_LEARNED_LENGTH : MAX_LEARNED_LENGTH;
        if (termLength(pair) >= 2 && termLength(pair) <= pMax) candidates.push(pair);
      }
    }
  }
  // 优先匹配最贴近插入本身、且通过原子校验的词
  let best = null;
  for (const cand of candidates) {
    const clean = validateAtomicLearnedTerm(cand, pasted);
    if (!clean) continue;
    const droppedFrom = findDroppedAcousticSpanInAsr(asrText, pasted, clean);
    if (!droppedFrom) continue;
    const score =
      [...stripIgnored(clean)].length * 10 -
      Math.abs([...stripIgnored(clean)].length - [...stripIgnored(droppedFrom)].length);
    if (!best || score > best.score) best = { term: clean, from: droppedFrom, score };
  }
  return best;
}

/**
 * 根据贴字前文本锚点与粘贴文本，定位用户手动编辑后的对应片段。
 * 遇到无改动、纯粹追加续写、纯粹删减、只改标点空格或整句大幅重写时返回 null。
 * 传入 asrText 时可放行情况 1（一跳听歪、二跳整理删掉、用户补回）。
 * @param {string} beforeText 粘贴前在粘贴段之前的文字（取尾端作锚点）
 * @param {string} pastedText 本次粘贴进输入框的原文字
 * @param {string} currentText 编辑稳定后输入框里的文字（通常为光标前+选区+光标后）
 * @param {string} [afterText] 粘贴后紧跟在粘贴段之后的锚点文字
 * @param {string | null} [asrText] 一跳转写初稿，用于识别二跳漏掉的一跳错词
 */
export function locateEditedSegment(beforeText, pastedText, currentText, afterText = "", asrText = null) {
  const pasted = normalizeLineEndings(pastedText).trim();
  const current = normalizeLineEndings(currentText);
  const before = normalizeLineEndings(beforeText);
  const after = normalizeLineEndings(afterText);

  if (pasted.length < 2 || pasted.length > MAX_PASTED_LENGTH || current.trim() === "") return null;

  const anchor = before.slice(-40);
  let regionStart = 0;
  if (anchor.length > 0) {
    const pos = current.lastIndexOf(anchor);
    if (pos !== -1) {
      regionStart = pos + anchor.length;
    } else if (anchor.length >= 6) {
      const sub = anchor.slice(-6);
      const subPos = current.lastIndexOf(sub);
      if (subPos !== -1) regionStart = subPos + sub.length;
      else return null;
    } else {
      return null;
    }
  }

  let regionEnd = current.length;
  const tailAnchor = after.slice(0, 40);
  if (tailAnchor.length >= 2) {
    const tailPos = current.indexOf(tailAnchor, regionStart);
    if (tailPos !== -1) regionEnd = tailPos;
  }

  const editedSegment = stripUiNoiseSuffix(current.slice(regionStart, regionEnd)).trim();
  if (editedSegment === "" || editedSegment === pasted) return null;
  // 纯粹在末尾接着往下打下一句话：并没有改前面贴出来的识别结果
  if (editedSegment.startsWith(pasted)) return null;
  // 纯粹删掉一部分字（没有新写任何纠正内容）：可能是口误多说了几个字，不当成新词
  if (pasted.includes(editedSegment)) return null;
  // 只改了标点、大小写、空白：按中文和英文区别对待，全标点空白变动不算新词
  if (stripIgnored(editedSegment) === stripIgnored(pasted)) return null;

  const maxLen = Math.max([...pasted].length, [...editedSegment].length);
  const ratio = editDistance(pasted, editedSegment) / maxLen;
  if (ratio > MAX_REWRITE_RATIO) return null;

  const spans = diffSpans(pasted, editedSegment);
  const meaningful = spans.some((s) => stripIgnored(s.to) !== "" || stripIgnored(s.from) !== "");
  if (!meaningful) return null;
  // 只检查本次新增/改写片段是否处于输入法拼音组合态，不误伤原文里原本就有的英文撇号
  if (spans.some((s) => hasImeApostrophePinyin(s.to))) return null;

  // 按每个独立 diff span 分别判定：杜绝“句中纯插入 + 句尾纯删除”被全局布尔误拼成替换
  const editedChars = [...editedSegment];
  const hasValidSpan = spans.some(
    (s) =>
      (stripIgnored(s.from) !== "" && stripIgnored(s.to) !== "") ||
      (stripIgnored(s.to) !== "" && isIntraAsciiSpellingInsertion(s, editedChars)) ||
      Boolean(findAsrRecoveryForSpan(pasted, editedSegment, asrText, s)),
  );
  if (!hasValidSpan) return null;

  return {
    pastedText: pasted,
    editedSegment,
    replacements: spans,
  };
}

/**
 * Token 紧密度契约校验器：确保自动入库的词条是 1–2 个紧密词元的专名/术语，
 * 拦截长短语粘连、虚词混入、输入法残片及日常高频普通词。
 * @param {string} raw
 * @param {string} [pastedText] 若传入则在严格模式下要求不能原样已在识别文本中
 * @returns {string | null}
 */
export function validateAtomicLearnedTerm(raw, pastedText = "") {
  const term = normalizeTerm(raw);
  if (!term) return null;
  const len = termLength(term);
  if (len < 2 || len > MAX_LEARNED_LENGTH) return null;
  if (term.includes("\uFFFC")) return null;
  if (ONLY_DIGITS_OR_PUNCT.test(term)) return null;
  if (isImeComposingTerm(term)) return null;
  if (pastedText?.includes(term)) return null;

  const chars = [...term];
  const hasHan = chars.some((c) => HAN_CHAR.test(c));
  const hasAlpha = HAS_ALPHA.test(term);

  if (hasHan && !hasAlpha) {
    if (len > MAX_CJK_LEARNED_LENGTH) return null;
    if (chars.some((c) => FORBIDDEN_INNER_CJK_CHARS.has(c))) return null;
    if (
      FORBIDDEN_LEAD_CJK_CHARS.has(chars[0]) &&
      !isChinesePersonalName(term) &&
      !term.startsWith("对") &&
      !term.startsWith("被动")
    ) {
      return null;
    }
    if (FORBIDDEN_TAIL_CJK_CHARS.has(chars[chars.length - 1])) return null;
    if (FORBIDDEN_CJK_PREFIXES.some((p) => term.startsWith(p))) return null;
    if (FORBIDDEN_CJK_SUFFIXES.some((s) => term.endsWith(s))) return null;
    if (isCommonEverydayCjkTerm(term)) return null;
    return term;
  }

  if (hasHan && hasAlpha) {
    // 含中英混排（如 微信app、语音asr、Ka 频段）：同样拦截虚词与过长短语
    if (chars.filter((c) => HAN_CHAR.test(c)).length > 4) return null;
    if (chars.some((c) => FORBIDDEN_INNER_CJK_CHARS.has(c))) return null;
    if (FORBIDDEN_CJK_PREFIXES.some((p) => term.startsWith(p))) return null;
    if (FORBIDDEN_CJK_SUFFIXES.some((s) => term.endsWith(s))) return null;
    if (term.split(/\s+/).length > 2) return null;
    return term;
  }

  // 纯英文 / 数字技术词
  const words = term.split(/\s+/);
  if (words.length > 2) return null;
  if (term === term.toLowerCase() && COMMON_SHORT_LOWER_ENGLISH.has(term)) return null;
  return term;
}

function validCandidateTerm(raw, pastedText) {
  if (!raw) return null;
  return validateAtomicLearnedTerm(raw, pastedText);
}

const HAN_SEGMENTER =
  typeof Intl?.Segmenter === "function" ? new Intl.Segmenter("zh-CN", { granularity: "word" }) : null;

function tokenizeEdited(edited) {
  if (!HAN_SEGMENTER) return [];
  const tokens = [];
  let cpIdx = 0;
  for (const seg of HAN_SEGMENTER.segment(edited)) {
    const chars = [...seg.segment];
    tokens.push({ text: seg.segment, chars, start: cpIdx, end: cpIdx + chars.length });
    cpIdx += chars.length;
  }
  return tokens;
}

function isCapitalizedLatinName(text) {
  const words = normalizeTerm(text).split(/\s+/).filter(Boolean);
  return words.length >= 1 && words.length <= 3 && words.every((w) => /^[A-Z][a-z]+$/.test(w));
}

function isChinesePersonalName(term) {
  const clean = normalizeTerm(term);
  const chars = [...clean];
  if (chars.length < 2 || chars.length > 4 || !chars.every((c) => HAN_CHAR.test(c))) return false;
  if (PERSONAL_TITLE_SUFFIXES.some((suf) => clean.endsWith(suf) && chars.length >= 3 && chars.length <= 4)) {
    return true;
  }
  if (chars.length >= 3 && chars.length <= 4 && COMPOUND_SURNAMES.has(chars[0] + chars[1])) {
    return !chars.slice(2).some((c) => CJK_BOUNDARY_CHARS.has(c) || FORBIDDEN_INNER_CJK_CHARS.has(c));
  }
  if (chars.length >= 2 && chars.length <= 3 && COMMON_SURNAMES.has(chars[0])) {
    if (isCommonEverydayCjkTerm(clean) || ORDINAL_PREFIX_PATTERN.test(clean)) return false;
    return !chars.slice(1).some((c) => CJK_BOUNDARY_CHARS.has(c) || FORBIDDEN_INNER_CJK_CHARS.has(c));
  }
  return false;
}

/**
 * 分级晋升策略（方案 2A）：
 * - direct（1 次直通）：英文/含字母数字技术专名、完整中文人名/称谓、或大模型确认且声学吻合的 3–6 字专名/学科术语；
 * - staged（2 次转正）：普通纯中文 2–4 字同音词及序号类术语。
 * @param {string} term
 * @param {{ from?: string, source?: string }} [meta]
 * @returns {"direct" | "staged"}
 */
export function classifyConfidenceTier(term, { from = "", source = "local" } = {}) {
  const clean = normalizeTerm(term);
  if (!clean) return "staged";
  if (/[A-Za-z0-9]/.test(clean)) return "direct";
  if (isChinesePersonalName(clean)) return "direct";
  const len = termLength(clean);
  if (
    source === "model" &&
    isAllHan(clean) &&
    len >= 3 &&
    len <= MAX_CJK_LEARNED_LENGTH &&
    !ORDINAL_PREFIX_PATTERN.test(clean) &&
    (!from || areAcousticallySimilar(from, clean))
  ) {
    return "direct";
  }
  return "staged";
}

/** 利用中文分词边界抽取包含修改点的 2–4 字同音纠错词（如“次[时→世]代→次世代”、“自适应[弱→热]词注入→热词”） */
function extractSingleCharHomophoneTerm(edited, span, tokens) {
  const fromChars = [...span.from];
  const toChars = [...span.to];
  if (fromChars.length !== 1 || toChars.length !== 1) return null;
  if (!HAN_CHAR.test(fromChars[0]) || !HAN_CHAR.test(toChars[0])) return null;
  if (
    (CJK_BOUNDARY_CHARS.has(fromChars[0]) || CJK_BOUNDARY_CHARS.has(toChars[0])) &&
    !(toChars[0] === "被" && edited.slice(span.start, span.start + 2) === "被动")
  ) {
    return null;
  }
  if (!areAcousticallySimilar(fromChars[0], toChars[0])) return null;

  const list = tokens.length > 0 ? tokens : tokenizeEdited(edited);
  if (list.length === 0) return null;
  const hitIdx = list.findIndex((t) => t.start <= span.start && t.end >= span.end);
  if (hitIdx === -1) return null;

  const hit = list[hitIdx];
  let candidate = null;
  if (hit.chars.length >= 2 && hit.chars.length <= 4 && hit.chars.every((c) => HAN_CHAR.test(c))) {
    candidate = hit.text;
    if (
      hitIdx + 1 < list.length &&
      COMPOUND_NOUN_TAILS.has(list[hitIdx + 1].text) &&
      [...candidate].length + list[hitIdx + 1].chars.length <= 4
    ) {
      candidate += list[hitIdx + 1].text;
    }
  } else if (hit.chars.length === 1 && HAN_CHAR.test(hit.text) && !CJK_BOUNDARY_CHARS.has(hit.text)) {
    // 部分双字/三字新词在 ICU 中会拆成连续单字（如“语”“义”），仅合并紧邻的非虚词单字
    let l = hitIdx;
    let r = hitIdx + 1;
    while (
      l > 0 &&
      list[l - 1].chars.length === 1 &&
      HAN_CHAR.test(list[l - 1].text) &&
      !CJK_BOUNDARY_CHARS.has(list[l - 1].text) &&
      !SINGLE_CHAR_VERB_STOP.has(list[l - 1].text) &&
      r - (l - 1) <= 4
    ) {
      l -= 1;
    }
    while (
      r < list.length &&
      list[r].chars.length === 1 &&
      HAN_CHAR.test(list[r].text) &&
      !CJK_BOUNDARY_CHARS.has(list[r].text) &&
      !SINGLE_CHAR_VERB_STOP.has(list[r].text) &&
      r + 1 - l <= 4
    ) {
      r += 1;
    }
    const merged = list
      .slice(l, r)
      .map((t) => t.text)
      .join("");
    if ([...merged].length >= 2) candidate = merged;
  }

  if (!candidate) return null;
  const candChars = [...candidate];
  if (candChars.length < 2 || candChars.length > 4) return null;
  if (FOLLOWING_TWO_CHAR_PREFIXES.has(candidate) || candChars.every((c) => CJK_BOUNDARY_CHARS.has(c))) return null;
  return candidate;
}

/**
 * 情况 4b / 多字中文音节锚点剥离：围绕替换区间做局部声学对齐，
 * 从“先把星[店→链系统]接进来”中只抠出与“星店”音近的 2 字词“星链”，
 * 从“[锂的保→里德堡]原子”中补齐紧邻的学科复合名词尾“原子”得到“里德堡原子”。
 */
function extractAcousticAnchoredCjkTerm(chars, span, pasted) {
  const fromClean = stripIgnored(span.from);
  const toClean = stripIgnored(span.to);
  if (!fromClean || !toClean) return null;
  const fromLen = [...fromClean].length;
  const minLeft = Math.max(0, span.start - 2);
  const maxRight = Math.min(chars.length, span.end + 2);
  const pChars = [...pasted];

  // 在 pasted 中粗略定位 span.from 的位置（优先取精确匹配附近）
  const beforeAnchor = chars.slice(Math.max(0, span.start - 2), span.start).join("");
  const afterAnchor = chars.slice(span.end, Math.min(chars.length, span.end + 2)).join("");
  let pPos = -1;
  if (beforeAnchor && pasted.includes(beforeAnchor + span.from)) {
    pPos = [...pasted.slice(0, pasted.indexOf(beforeAnchor + span.from) + beforeAnchor.length)].length;
  } else if (afterAnchor && pasted.includes(span.from + afterAnchor)) {
    pPos = [...pasted.slice(0, pasted.indexOf(span.from + afterAnchor))].length;
  } else if (pasted.includes(span.from)) {
    pPos = [...pasted.slice(0, pasted.indexOf(span.from))].length;
  }
  if (pPos === -1) return null;

  // 1. 若 span.from 与 span.to 本身直接声学相似，且紧邻右侧是学科复合名词尾（如 原子/定理/天线），适度合并
  if (isAllHan(fromClean) && isAllHan(toClean) && areAcousticallySimilar(fromClean, toClean)) {
    let cand = toClean;
    const tailTwo = chars.slice(span.end, span.end + 2).join("");
    if (COMPOUND_NOUN_TAILS.has(tailTwo) && termLength(cand) + 2 <= MAX_CJK_LEARNED_LENGTH) {
      cand += tailTwo;
    } else if (termLength(cand) === 1 && span.start > 0 && HAN_CHAR.test(chars[span.start - 1])) {
      cand = chars[span.start - 1] + cand;
    }
    if (validateAtomicLearnedTerm(cand, pasted)) return cand;
  }

  // 2. 非对称替换（如 删 1 字“店”加 3 字“链系统”）：尝试用相同左/右邻字组成 2–4 字局部音节窗口比对
  const candidates = [];
  const minReplacedEnd = Math.min(span.end, span.start + fromLen);
  for (let l = minLeft; l <= span.start; l += 1) {
    if (
      !HAN_CHAR.test(chars[l]) ||
      (l < span.start && CJK_BOUNDARY_CHARS.has(chars[l])) ||
      FORBIDDEN_LEAD_CJK_CHARS.has(chars[l])
    ) {
      continue;
    }
    for (let r = Math.min(maxRight, l + MAX_CJK_LEARNED_LENGTH); r >= Math.max(l + 2, minReplacedEnd); r -= 1) {
      if (r - 1 >= span.end && SINGLE_CHAR_VERB_STOP.has(chars[r - 1])) continue;
      const subLen = r - l;
      if (subLen > MAX_CJK_LEARNED_LENGTH || subLen > fromLen + 2) continue;
      if (!chars.slice(l, r).every((c) => HAN_CHAR.test(c))) continue;
      const cand = chars.slice(l, r).join("");
      const leftPad = span.start - l;
      const pLeft = pPos - leftPad;
      const pRight = pLeft + subLen;
      if (pLeft < 0 || pRight > pChars.length) continue;
      const pSlice = pChars.slice(pLeft, pRight).join("");
      if (!pSlice || !isAllHan(pSlice)) continue;
      if (!validateAtomicLearnedTerm(cand, pasted)) continue;
      if (areAcousticallySimilar(pSlice, cand)) {
        candidates.push({ cand, len: subLen, exactStart: l === span.start ? 2 : l === span.start - 1 ? 1 : 0 });
      }
    }
  }
  if (candidates.length === 0) return null;
  // 优先选紧邻改动起点对齐且更紧凑的原子词（如 “热词” 优于 “个热”，“星链” 优于 “星链系”）
  candidates.sort((a, b) => b.exactStart - a.exactStart || a.len - b.len);
  return candidates[0].cand;
}

/** 围绕一个中文改动区间按姓氏、称谓、分词与声学锚点抽取紧密原子词；绝不再盲扩 8 字 */
function expandCjkTerm(chars, span, { edited = "", pasted = "", tokens = [] } = {}) {
  if (span.to === "" || !isAllHan(span.to)) return null;
  const start = span.start;
  const end = span.end;
  const fromClean = stripIgnored(span.from);
  const latinPersonFix = isCapitalizedLatinName(span.from);
  const sameOrCloseSound = latinPersonFix || areAcousticallySimilar(fromClean, span.to);

  // 0. 姓氏 + 称谓（如 于老师 → 喻老师）
  const afterTwo = chars.slice(end, end + 2).join("");
  if (PERSONAL_TITLE_SUFFIXES.includes(afterTwo) && start >= 0 && span.to.length <= 2) {
    const titled = chars.slice(start, end + 2).join("");
    if (isChinesePersonalName(titled) && (latinPersonFix || areAcousticallySimilar(span.from + afterTwo, titled))) {
      return titled;
    }
  }

  // 0.5 声学吻合的多字学科专名 + 右侧紧邻复合名词尾（如 锂的保+原子 → 里德堡原子）
  if (
    !latinPersonFix &&
    span.to.length >= 2 &&
    fromClean.length >= 2 &&
    COMPOUND_NOUN_TAILS.has(afterTwo) &&
    areAcousticallySimilar(fromClean, span.to)
  ) {
    const compound = span.to + afterTwo;
    if (validateAtomicLearnedTerm(compound, pasted)) return compound;
  }

  // 1. 复姓 + 1–2 字名（既覆盖“司马意→司马懿”，也覆盖“欧羊修→欧阳修”）
  for (const offset of [-2, -1, 0]) {
    const s = start + offset;
    if (s < 0 || s + 2 > chars.length) continue;
    const two = chars[s] + chars[s + 1];
    if (!COMPOUND_SURNAMES.has(two)) continue;
    let e = Math.max(end, s + 3);
    if (
      e < chars.length &&
      HAN_CHAR.test(chars[e]) &&
      !CJK_BOUNDARY_CHARS.has(chars[e]) &&
      !FOLLOWING_TWO_CHAR_PREFIXES.has(chars[e] + (chars[e + 1] ?? "")) &&
      end > s + 3
    ) {
      e = end;
    }
    if (s <= start && e >= end && e - s >= 3 && e - s <= 4) {
      const name = chars.slice(s, e).join("");
      if (isChinesePersonalName(name) && sameOrCloseSound) return name;
    }
  }

  // 2. 单姓 + 1–2 字名（仅当声学相似或跨语种英文名修正时触发，杜绝“有一个东西→有一个情况”被当成姓“有”）
  for (const offset of [-2, -1, 0]) {
    const s = start + offset;
    if (s < 0 || s >= chars.length) continue;
    if (!COMMON_SURNAMES.has(chars[s])) continue;
    const afterStart = s + 1;
    if (afterStart >= chars.length || !HAN_CHAR.test(chars[afterStart])) continue;
    if (CJK_BOUNDARY_CHARS.has(chars[afterStart])) continue;
    if (end - s > 4) continue;
    let e = Math.max(end, s + 2);
    if (
      e < chars.length &&
      e - s === 2 &&
      end <= s + 2 &&
      offset === -1 &&
      !CJK_BOUNDARY_CHARS.has(chars[e]) &&
      !FOLLOWING_TWO_CHAR_PREFIXES.has(chars[e] + (chars[e + 1] ?? "")) &&
      HAN_CHAR.test(chars[e]) &&
      HAN_CHAR.test(chars[s + 1]) &&
      (e + 1 >= chars.length || !HAN_CHAR.test(chars[e + 1]) || CJK_BOUNDARY_CHARS.has(chars[e + 1]))
    ) {
      e += 1;
    }
    if (s <= start && e >= end && e - s >= 2 && e - s <= 3) {
      const name = chars.slice(s, e).join("");
      if (isChinesePersonalName(name) && sameOrCloseSound) {
        // 避免“次[时→世]代”误撞姓氏表；单字人名“找张[唯→伟]”仍优先认出“张伟”
        if (offset === -1 && !latinPersonFix && fromClean.length === 1 && span.to.length === 1) {
          const prevChar = s > 0 ? chars[s - 1] : "";
          const leadIsVerb = "找请让跟和与把被给向对帮叫问看听".includes(prevChar);
          const nextIsBoundary = e >= chars.length || !HAN_CHAR.test(chars[e]) || CJK_BOUNDARY_CHARS.has(chars[e]);
          if (!leadIsVerb && !nextIsBoundary) continue;
        } else if (offset === -2 && !latinPersonFix && fromClean.length === 1 && span.to.length === 1) {
          continue;
        }
        return name;
      }
    }
  }

  // 3. 单字同音/近音替换（如 次时代→次世代、语意→语义、自适应弱词注入→热词），借分词边界精确切出 2–4 字词
  const homophoneTerm = edited ? extractSingleCharHomophoneTerm(edited, span, tokens) : null;
  if (homophoneTerm && validateAtomicLearnedTerm(homophoneTerm, pasted)) return homophoneTerm;

  // 4. 多字或非对称替换：按局部音节锚点剥离修饰/扩写词元，无声学证据直接丢弃
  if (edited && pasted) {
    return extractAcousticAnchoredCjkTerm(chars, span, pasted);
  }
  return null;
}

function collectLocalTerms(pastedText, editedSegment, { onlyHighConfidence = false, asrText = null } = {}) {
  const pasted = normalizeLineEndings(pastedText).trim();
  const edited = stripUiNoiseSuffix(editedSegment).trim();
  if (!pasted || !edited || pasted === edited) return [];

  const spans = diffSpans(pasted, edited);
  const chars = [...edited];
  const tokens = tokenizeEdited(edited);
  const found = [];
  const seen = new Set();

  const pushTerm = (candidate) => {
    const clean = validCandidateTerm(candidate, pasted);
    if (!clean || !edited.includes(clean)) return;
    const key = termKey(clean);
    if (seen.has(key)) return;
    seen.add(key);
    found.push(clean);
  };

  for (const span of spans) {
    if (!span.to || stripIgnored(span.to) === "") continue;
    // 改动片段本身带着输入法撇号拼音（如 tiao'd）直接跳过
    if (hasImeApostrophePinyin(span.to)) continue;

    // 情况 1：纯插入，但一跳 asrText 里存在被二跳丢弃且声学相似的原错词
    if (isPureInsertionSpan(span, chars)) {
      const recovered = findAsrRecoveryForSpan(pasted, edited, asrText, span);
      if (recovered) pushTerm(recovered.term);
      if (found.length >= MAX_LEARNED_TERMS) break;
      continue;
    }

    // 跳过无对应被删字源的纯插入
    if (stripIgnored(span.from) === "" && !isIntraAsciiSpellingInsertion(span, chars)) continue;

    // 1. 优先检查中文人名/称谓替换（如 Terrance Tao → 王虹）
    if (isAllHan(span.to) && isCapitalizedLatinName(span.from)) {
      const nameTerm = expandCjkTerm(chars, span, { edited, pasted, tokens });
      if (nameTerm) {
        pushTerm(nameTerm);
        if (found.length >= MAX_LEARNED_TERMS) break;
        continue;
      }
    }

    // 2. 先扩宽英文/数字/技术词完整 token 再校验 IME 状态，防止 LCS 切出“us/y”局部碎片误被短小写拦截
    const touchesTech =
      [...span.to].some((c) => TECH_CHAR.test(c)) ||
      (span.start > 0 && TECH_CHAR.test(chars[span.start - 1])) ||
      (span.end < chars.length && TECH_CHAR.test(chars[span.end]));

    if (touchesTech) {
      let left = span.start;
      let right = span.end;
      while (left > 0 && TECH_CHAR.test(chars[left - 1])) left -= 1;
      while (right < chars.length && TECH_CHAR.test(chars[right])) right += 1;
      const token = chars.slice(left, right).join("");
      if (HAS_ALPHA.test(token)) {
        if (isImeComposingTerm(token)) continue;
        if (isTrailingImePinyinAppend(span, chars)) continue;
        if (
          left > 0 &&
          HAN_CHAR.test(chars[left - 1]) &&
          /^[a-z]+$/.test(token) &&
          !COMMON_LOWER_TECH.has(token) &&
          !COMMON_LOWER_TECH_SHORT.has(token)
        ) {
          continue;
        }
        const cleanFrom = stripIgnored(span.from);
        const allowTech = onlyHighConfidence
          ? /[A-Z0-9._+-]/.test(token) ||
            COMMON_LOWER_TECH.has(token.toLowerCase()) ||
            COMMON_LOWER_TECH_SHORT.has(token.toLowerCase())
          : areAcousticallySimilar(cleanFrom, token) ||
            /[A-Z0-9]/.test(token) ||
            isIntraAsciiSpellingInsertion(span, chars);
        if (allowTech) pushTerm(token);
        if (found.length >= MAX_LEARNED_TERMS) break;
        continue;
      }
    }

    // 非技术词改动再检查汉字+小写拼音残留（如 突出ke'xu、变量huo、如图s、里面的x）
    if (isImeComposingTerm(span.to)) continue;
    const editedFromLatin = /[A-Za-z]/.test(span.from);
    if (!editedFromLatin) {
      const ctxStart = Math.max(0, span.start - 2);
      const ctxEnd = Math.min(chars.length, span.end + 1);
      const localCtx = chars.slice(ctxStart, ctxEnd).join("");
      let localIme = false;
      for (const m of localCtx.matchAll(IME_HAN_LOWER_RUN)) {
        if (!COMMON_LOWER_TECH.has(m[1]) && !COMMON_LOWER_TECH_SHORT.has(m[1])) {
          localIme = true;
          break;
        }
      }
      if (localIme) continue;
    }

    if ([...span.to].some((c) => HAN_CHAR.test(c))) {
      const term = expandCjkTerm(chars, span, { edited, pasted, tokens });
      if (term) {
        if (onlyHighConfidence) {
          // 大模型明确返回 [] 后的高置信补漏：只放行完整中文人名或“拼音完全一致”的单字/全词同音纠错，绝不重新捞回模糊猜测词
          const exactHomophone = (() => {
            const fc = stripIgnored(span.from);
            if (!isAllHan(fc) || !isAllHan(span.to) || fc.length !== span.to.length) return false;
            const sf = toPinyinSyllables(fc).map(fuzzyPinyin);
            const st = toPinyinSyllables(span.to).map(fuzzyPinyin);
            return sf.length > 0 && sf.length === st.length && sf.every((s, idx) => s === st[idx]);
          })();
          if (!isChinesePersonalName(term) && !exactHomophone) continue;
        }
        pushTerm(term);
      }
    }

    if (found.length >= MAX_LEARNED_TERMS) break;
  }

  return found;
}

/**
 * 纯本地启发式抽取（用于离线隐私模式，以及在线模型失败/超时时的兜底）。
 * @param {string} pastedText
 * @param {string} editedSegment
 * @param {{ asrText?: string | null }} [options]
 * @returns {string[]}
 */
export const extractTermsLocal = (pastedText, editedSegment, options = {}) =>
  collectLocalTerms(pastedText, editedSegment, options);

/**
 * 高置信度本地兜底抽取：提取明确被改过的英文/数字技术词、完整中文姓名、同音词及情况 1 救回词。
 * 当在线模型过于保守返回 [] 时用来补漏。
 */
export const extractHighConfidenceLocal = (pastedText, editedSegment, options = {}) =>
  collectLocalTerms(pastedText, editedSegment, { ...options, onlyHighConfidence: true });

/**
 * 本地零成本预筛：决定本次编辑是否值得调用二跳大模型做终审。
 * 拦截纯补词（非情况 1）、纯删字、纯标点、输入法中间态以及完全无声学关联且无专名特征的普通中文改写。
 */
export function preScreenForModel({ asrText = null, pastedText, editedSegment }) {
  const pasted = normalizeLineEndings(pastedText).trim();
  const edited = stripUiNoiseSuffix(editedSegment).trim();
  if (!pasted || !edited || pasted === edited) return false;
  if (hasPendingImeOrIncompleteEdit(pasted, edited)) return false;

  const spans = diffSpans(pasted, edited);
  const chars = [...edited];
  for (const span of spans) {
    if (stripIgnored(span.to) === "") continue;
    if (isPureInsertionSpan(span, chars)) {
      if (findAsrRecoveryForSpan(pasted, edited, asrText, span)) return true;
      continue;
    }
    if (isIntraAsciiSpellingInsertion(span, chars)) return true;
    // 含英文/数字改动且不是单双小写字母残片 → 值得交大模型终审
    if (/[A-Za-z0-9]/.test(span.to) || /[A-Za-z0-9]/.test(span.from)) return true;
    const fromClean = stripIgnored(span.from);
    const toClean = stripIgnored(span.to);
    if (!fromClean || !toClean) continue;
    if (areAcousticallySimilar(fromClean, toClean)) return true;
    // 扩宽 1 字边界再验一次声学相似（覆盖“星[店→链系统]”这类非对称替换）
    if (extractAcousticAnchoredCjkTerm(chars, span, pasted)) return true;
  }
  return false;
}

export const LEARN_SYSTEM_PROMPT = `你是语音输入法词典学习助手。你将收到用户的 <一跳转写初稿>（可选）、<二跳成品> 和 <用户修改后>。请严格判断用户修改是否源于“语音识别误识（同音、近音、中英音译、拼写偏误）”或“一跳听歪后被二跳删掉、用户补回”，并仅提取值得放进个人词典的**最小紧密原子词条**。

必须严格遵守以下规则：
1. 【粒度铁律】只允许提取 1 个原子词元或 2 个语法紧耦合的专名/术语词元（纯中文一般 2–4 字，复合专业名词最多 6 字，英文最多 2 词），如“热词”“星链”“里德堡原子”“第二跳”“LIGO”“QAM64”“Agents.md”。严禁把动词、形容词、助词、代词、数量词或上下文一起粘连成长短语（禁止“自适应热词注入”“所有仓库权限”“版本发布到云端”“刚才已发表的洞见里面的文章里面的”）。
2. 【情况 1】若提供了 <一跳转写初稿> 且二跳成品漏掉了某个词，只有当一跳转写初稿里存在对应被删掉的**同音/近音错词**（如 洛特定理 → 诺特定理）时才提取改后词条；若一跳转写初稿本就写对（纯二跳误删）或根本没念过（事后补词），不提取。
3. 【情况 2】只有当改后词与被替换的原文读音相近/同音/音译/拼写偏误，或属于明确的人名/品牌/产品名/框架名/术语改错（如 奈构→LIGO、COM64→QAM64、锂的保原子→里德堡原子、Terrance Tao→王虹、章伟→张伟）时才提取。
4. 【情况 3】纯补充/漏说后手动插入的普通词或漏词（如 有问题→有严重问题、匹配→语义匹配），严禁提取。
5. 【情况 4】删一字加多字的非对称修改：若有同音锚点（如 先把星店接进来→先把星链系统接进来），只剥离并提取最小纠错词“星链”；若无同音锚点（如 版本发布吧→版本发布到云端、替换吧→替换之前的），严禁提取。
6. 【严禁提取】普通高频日常词（如 处理、继续、生成、审查、情况、页面、完美、一个、第九章）、纯语义换词（有一个东西→有一个情况、写得→润得、检查了→继续）、标点调整、输入法拼音残片（ch、me、zh、如图s、里面的x）。
7. 只输出一个 JSON 字符串数组（如 ["里德堡原子", "LIGO", "张伟"]），没有符合条件的词条时返回 []，不要任何解释。`;

export function learnUserInput({ asrText = null, pastedText, editedSegment }) {
  const safePasted = normalizeLineEndings(pastedText).replace(CJK_TAGS_WITH_THREE_WAY, "<\\/$1>");
  const safeEdited = stripUiNoiseSuffix(editedSegment).replace(CJK_TAGS_WITH_THREE_WAY, "<\\/$1>");
  const safeAsr = asrText ? normalizeLineEndings(asrText).replace(CJK_TAGS_WITH_THREE_WAY, "<\\/$1>").trim() : "";
  const includeAsr = safeAsr && safeAsr !== safePasted.trim();
  if (includeAsr) {
    return `<一跳转写初稿>\n${safeAsr}\n</一跳转写初稿>\n<二跳成品>\n${safePasted}\n</二跳成品>\n<用户修改后>\n${safeEdited}\n</用户修改后>\n\n按规则输出 JSON 字符串数组：`;
  }
  return `<识别原文>\n${safePasted}\n</识别原文>\n<用户修改后>\n${safeEdited}\n</用户修改后>\n\n按规则输出 JSON 字符串数组：`;
}

/**
 * 解析并严格校验大模型返回的新词：必须原样出现在改后片段、不在原文中、不是单字汉字、不与已有词典重复。
 * @param {string} rawOutput
 * @param {{ pastedText: string, editedSegment: string, existingTerms?: readonly string[] }} context
 * @returns {string[]}
 */
export function parseLearnedTerms(rawOutput, { pastedText, editedSegment, existingTerms = [] }) {
  const text = String(rawOutput ?? "").trim();
  if (!text) return [];
  const unfenced = text
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```$/i, "")
    .trim();
  const start = unfenced.indexOf("[");
  const end = unfenced.lastIndexOf("]");
  if (start === -1 || end <= start) return [];

  let parsed;
  try {
    parsed = JSON.parse(unfenced.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const pasted = normalizeLineEndings(pastedText);
  const edited = normalizeLineEndings(editedSegment);
  const existingKeys = new Set(existingTerms.map((t) => termKey(normalizeTerm(t))));
  const results = [];
  const seen = new Set();

  for (const item of parsed) {
    if (typeof item !== "string") continue;
    const clean = validCandidateTerm(item, pasted);
    if (!clean || !edited.includes(clean)) continue;
    const key = termKey(clean);
    if (existingKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    results.push(clean);
    if (results.length >= MAX_LEARNED_TERMS) break;
  }

  return results;
}

/**
 * 在用户词典已有词条（含受保护的前 20 位热词）中，找出这次修改明确纠正命中的词，
 * 让“词典里本来就有、但这次又识别错并被用户改对”的词同样生成错词映射对并提示用户。
 * @param {string} pastedText
 * @param {string} editedSegment
 * @param {readonly string[]} existingTerms
 * @returns {string[]}
 */
export function extractExistingVocabMatches(pastedText, editedSegment, existingTerms = []) {
  const pasted = normalizeLineEndings(pastedText).trim();
  const edited = normalizeLineEndings(editedSegment).trim();
  if (!pasted || !edited || pasted === edited || !Array.isArray(existingTerms) || existingTerms.length === 0) {
    return [];
  }

  const editedChars = [...edited];
  const changedSpans = diffSpans(pasted, edited).filter(
    (s) => stripIgnored(s.to) !== "" && !isPureInsertionSpan(s, editedChars),
  );
  if (changedSpans.length === 0) return [];

  const pastedKey = termKey(pasted);
  const matched = [];
  const seen = new Set();

  // UTF-16 下标转成码点下标，与 diffSpans 返回区间口径一致
  const codepointOffset = (utf16Index) => [...edited.slice(0, utf16Index)].length;

  const overlapsDiff = (utf16Pos, canonical) => {
    const start = codepointOffset(utf16Pos);
    const end = start + [...canonical].length;
    return changedSpans.some((s) => s.end > start && s.start < end);
  };

  for (const raw of existingTerms) {
    const term = normalizeTerm(raw);
    if (!term) continue;
    const len = termLength(term);
    if (len < 2 || len > MAX_LEARNED_LENGTH || ONLY_DIGITS_OR_PUNCT.test(term)) continue;

    const key = termKey(term);
    if (seen.has(key)) continue;
    // 识别原文里已经原样写对了（不区分大小写/全半角）就不算此次改出来的词
    if (pastedKey.includes(key)) continue;

    const hasTech = [...term].some((c) => TECH_CHAR.test(c));
    let hit = false;
    if (hasTech) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(?<![A-Za-z0-9._+-])${escaped}(?![A-Za-z0-9._+-])`, "gi");
      for (const m of edited.matchAll(re)) {
        if (overlapsDiff(m.index, m[0])) {
          hit = true;
          break;
        }
      }
    } else {
      let fromIdx = 0;
      while (fromIdx < edited.length) {
        const pos = edited.indexOf(term, fromIdx);
        if (pos === -1) break;
        if (overlapsDiff(pos, term)) {
          hit = true;
          break;
        }
        fromIdx = pos + term.length;
      }
    }

    if (!hit) continue;
    seen.add(key);
    matched.push(term);
    if (matched.length >= MAX_LEARNED_TERMS) break;
  }

  return matched;
}

/**
 * 把学到的“改后正确词”反向对齐回“识别原文里的误识别片段”（或情况 1 的一跳原文），生成 { from, to, hop? } 易错映射对。
 * 默认开启声学安全锁（requireAcoustic: true），拦截 Terrance Tao→王虹 等非同音语义替换。
 * @param {string} pastedText 识别出来的二跳原文
 * @param {string} editedSegment 用户改对后的对应片段
 * @param {readonly string[]} learnedTerms 本次学到的正确词列表
 * @param {{ asrText?: string | null, requireAcoustic?: boolean }} [options]
 * @returns {{ from: string, to: string, hop?: "asr" | "polish" }[]}
 */
export function alignCorrectionPairs(
  pastedText,
  editedSegment,
  learnedTerms,
  { asrText = null, requireAcoustic = true } = {},
) {
  const pasted = normalizeLineEndings(pastedText).trim();
  const edited = stripUiNoiseSuffix(editedSegment).trim();
  if (!pasted || !edited || !Array.isArray(learnedTerms) || learnedTerms.length === 0) return [];

  const a = [...pasted];
  const b = [...edited];
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  // 把 edited 下标对齐到 pasted 下标区间：b[j] 落在替换区间时，取前后最近相等字符夹出的 pasted 区间
  const spans = [];
  let i = 0;
  let j = 0;
  let cur = null;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      if (cur) {
        spans.push(cur);
        cur = null;
      }
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      cur ??= { aStart: i, aEnd: i, bStart: j, bEnd: j };
      i += 1;
      cur.aEnd = i;
    } else {
      cur ??= { aStart: i, aEnd: i, bStart: j, bEnd: j };
      j += 1;
      cur.bEnd = j;
    }
  }
  if (i < m || j < n) {
    cur ??= { aStart: i, aEnd: i, bStart: j, bEnd: j };
    cur.aEnd = m;
    cur.bEnd = n;
    spans.push(cur);
  } else if (cur) {
    spans.push(cur);
  }

  // 对英文/技术词，只向两侧延展连续技术字符；中间可保留已跨过的单个空格拆词（如 "K metal" → "Kymeta"）
  const expandTechEdges = (start, end) => {
    let left = start;
    let right = end;
    while (left > 0 && TECH_CHAR.test(a[left - 1])) left -= 1;
    while (right < m && TECH_CHAR.test(a[right])) right += 1;
    return normalizeTerm(a.slice(left, right).join(""));
  };

  // 纯中文且对齐窗口不足 2 字时，才按标点/边界字延展，避免把"联系章伟"整体吞入
  const expandHanEdges = (start, end, targetLen) => {
    let left = start;
    let right = end;
    const cap = Math.max(2, Math.min(6, targetLen + 1));
    while (left > 0 && HAN_CHAR.test(a[left - 1]) && !CJK_BOUNDARY_CHARS.has(a[left - 1]) && right - left < cap) {
      left -= 1;
    }
    while (right < m && HAN_CHAR.test(a[right]) && !CJK_BOUNDARY_CHARS.has(a[right]) && right - left < cap) {
      right += 1;
    }
    return normalizeTerm(a.slice(left, right).join(""));
  };

  const pairs = [];
  const seenFrom = new Set();

  for (const rawTo of learnedTerms) {
    const to = validCandidateTerm(rawTo, pasted);
    if (!to) continue;
    const toChars = [...to];
    const bPos = edited.indexOf(to);
    if (bPos === -1) continue;
    // 转成码点下标
    const bStartIdx = [...edited.slice(0, bPos)].length;
    const bEndIdx = bStartIdx + toChars.length;

    const overlapping = spans.filter((s) => s.bEnd > bStartIdx && s.bStart < bEndIdx);
    if (overlapping.length === 0) continue;
    const hasTech = toChars.some((ch) => TECH_CHAR.test(ch));
    // 若改动全都是无替换来源的纯插入：优先反查一跳 asrText（情况 1）；找不到则不生成映射对
    const hasReplacedSource = overlapping.some(
      (s) =>
        s.aEnd > s.aStart ||
        (hasTech &&
          isIntraAsciiSpellingInsertion(
            { from: "", to: b.slice(s.bStart, s.bEnd).join(""), start: s.bStart, end: s.bEnd },
            b,
          )),
    );
    if (!hasReplacedSource) {
      if (asrText) {
        const droppedFrom = findDroppedAcousticSpanInAsr(asrText, pasted, to);
        if (droppedFrom && termKey(droppedFrom) !== termKey(to)) {
          const dk = termKey(droppedFrom);
          if (!seenFrom.has(dk)) {
            seenFrom.add(dk);
            pairs.push({ from: droppedFrom, to, hop: "asr" });
          }
        }
      }
      continue;
    }

    const first = overlapping[0];
    const last = overlapping[overlapping.length - 1];
    // 将候选词两端未被改写、直接沿用原文的相等前/后缀一并夹回源跨度（如 "章伟" → "张伟"）
    const prefixMatch = first.bStart > bStartIdx ? first.bStart - bStartIdx : 0;
    const suffixMatch = last.bEnd < bEndIdx ? bEndIdx - last.bEnd : 0;
    const aStart = Math.max(0, first.aStart - prefixMatch);
    const aEnd = Math.min(m, last.aEnd + suffixMatch);

    let from = hasTech ? expandTechEdges(aStart, aEnd) : normalizeTerm(a.slice(aStart, aEnd).join(""));

    if (!from || termLength(from) < 2) {
      from = hasTech ? expandTechEdges(aStart, aEnd) : expandHanEdges(aStart, aEnd, toChars.length);
    }

    // 非对称替换（如 “星店” → “星链系统” 中已剥离出 “星链”）：把源区间夹回与目标同长（并跳过纯追加尾巴）
    if (!hasTech && from && toChars.length >= 2 && [...from].length > toChars.length && aStart > 0) {
      const trimmedFrom = normalizeTerm(a.slice(aStart, Math.min(m, aStart + toChars.length)).join(""));
      if (trimmedFrom && pasted.includes(trimmedFrom) && areAcousticallySimilar(trimmedFrom, to)) {
        from = trimmedFrom;
      }
    }

    if (!from) continue;
    const fromLen = termLength(from);
    if (fromLen < 2 || fromLen > MAX_LEARNED_LENGTH) continue;
    if (ONLY_DIGITS_OR_PUNCT.test(from)) continue;
    if (isAllHan(from) && fromLen < 2) continue;
    if (!pasted.includes(from)) continue;
    if (termKey(from) === termKey(to)) continue;
    if (requireAcoustic && !areAcousticallySimilar(from, to)) continue;
    const key = termKey(from);
    if (seenFrom.has(key)) continue;
    seenFrom.add(key);
    pairs.push({ from, to });
  }

  return pairs;
}
