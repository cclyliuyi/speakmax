import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  areAcousticallySimilar,
  crossLingualSkeleton,
  englishPhoneticCode,
  findDroppedAcousticSpanInAsr,
  findPhoneticVocabularyHints,
  fuzzyPinyin,
  isCommonEverydayCjkTerm,
  isMandarinPinyinSyllable,
  toPinyinSyllables,
} from "../../src/vocabulary/phonetics.mjs";

describe("phonetic skeleton and fuzzy homophone recall", () => {
  it("maps Chinese characters to toneless Pinyin syllables and normalizes retroflex/nasal confusions", () => {
    assert.deepEqual(toPinyinSyllables("安索匹克"), ["an", "suo", "pi", "ke"]);
    assert.deepEqual(toPinyinSyllables("安索皮克"), ["an", "suo", "pi", "ke"]);
    assert.deepEqual(toPinyinSyllables("章伟"), toPinyinSyllables("张伟"));
    assert.deepEqual(toPinyinSyllables("华镁钛"), toPinyinSyllables("画梅太"));
    assert.equal(fuzzyPinyin("zhang"), fuzzyPinyin("zang"));
    assert.equal(fuzzyPinyin("cheng"), fuzzyPinyin("cen"));
    assert.equal(fuzzyPinyin("shi"), fuzzyPinyin("si"));
  });

  it("aligns English misspellings and Chinese-to-English transliterations via phonetic skeletons", () => {
    assert.equal(englishPhoneticCode("GitHub"), englishPhoneticCode("get hub"));
    assert.equal(englishPhoneticCode("Claude"), englishPhoneticCode("Klod"));
    assert.equal(crossLingualSkeleton("React"), crossLingualSkeleton("瑞艾克特"));
    assert.equal(crossLingualSkeleton("Claude"), crossLingualSkeleton("克劳德"));
    assert.equal(crossLingualSkeleton("Carbon"), crossLingualSkeleton("卡本"));
  });

  it("recalls phonetic dictionary candidates from transcript without matching single characters or exact hits", () => {
    const vocabulary = ["华镁钛", "次世代", "Anthropic", "React", "张"];
    const hints = findPhoneticVocabularyHints("我们用瑞艾克特开发画梅太的安索皮克次时代面板", vocabulary);
    const targets = hints.map((h) => h.term);
    assert.ok(targets.includes("华镁钛"));
    assert.ok(targets.includes("次世代"));
    assert.ok(targets.includes("React"));
    assert.ok(targets.includes("Anthropic"));
    assert.ok(!targets.includes("张"));

    // 原文已经写对的词不再重复作为音近纠错提示
    const cleanHints = findPhoneticVocabularyHints("我们用 React 开发华镁钛面板", vocabulary);
    assert.equal(cleanHints.length, 0);
  });

  it("recalls short English N/L confusions, mixed Latin+Han fragments, and soft-g Gemini transliterations", () => {
    const vocab = ["Neon", "Gemini"];
    assert.deepEqual(findPhoneticVocabularyHints("什么 Gemini 呀，什么 Leo 呢", vocab), [
      { span: "Leo", term: "Neon" },
    ]);
    assert.deepEqual(findPhoneticVocabularyHints("人家肯定知道你是用 Neo 写的", vocab), [
      { span: "Neo", term: "Neon" },
    ]);
    assert.deepEqual(findPhoneticVocabularyHints("后来我又让 Gemma 来改回来了", vocab), [
      { span: "Gemma 来", term: "Gemini" },
    ]);
    for (const bad of ["用键盘来", "用基本来", "用金本来", "让键盘奶改一下", "用杰米尼写"]) {
      const hints = findPhoneticVocabularyHints(bad, vocab);
      assert.equal(
        hints.some((h) => h.term === "Gemini"),
        true,
        `expected Gemini hint for: ${bad}, got ${JSON.stringify(hints)}`,
      );
    }
    // 保持对 x 声母、双写 gg 与硬 g 词首的既有召回
    assert.deepEqual(findPhoneticVocabularyHints("我用迪普西克跑了一下", ["DeepSeek"]), [
      { span: "迪普西克", term: "DeepSeek" },
    ]);
    assert.deepEqual(findPhoneticVocabularyHints("接入西里康弗洛接口", ["SiliconFlow"]), [
      { span: "西里康弗洛", term: "SiliconFlow" },
    ]);
    assert.deepEqual(findPhoneticVocabularyHints("看下 loger 输出", ["Logger"]), [{ span: "loger", term: "Logger" }]);
    assert.deepEqual(findPhoneticVocabularyHints("用 got hub 提个 PR", ["GitHub"]), [
      { span: "got hub", term: "GitHub" },
    ]);
    assert.deepEqual(findPhoneticVocabularyHints("代码推到给特哈布上了", ["GitHub"]), [
      { span: "给特哈布", term: "GitHub" },
    ]);
  });

  it("avoids false positives on common Chinese/English phrases and already-valid dictionary terms", () => {
    const vocab = [
      "Neon",
      "Gemini",
      "Gemma",
      "GPT",
      "GPT-4o",
      "KaTeX",
      "Codex",
      "LaTeX",
      "Python",
      "WebSocket",
      "TypeScript",
      "Markdown",
      "GitHub",
      "Docker",
      "Linear",
      "Router",
      "Server",
      "Sonnet",
      "DeepSynth",
      "Tokenizer",
      "SenseVoice",
      "ESLint",
      "Vite",
      "Deno",
      "Meta",
      "Loom",
      "Sora",
      "Builder",
      "Parser",
      "Linter",
      "Checker",
      "Polisher",
      "Portal",
      "Signal",
      "Global",
      "Formal",
      "Panel",
      "Kubernetes",
    ];
    const benignSamples = [
      "对了，你的 GPT 是怎么买的？",
      "里面的公式一定要用 KaTeX 渲染出来",
      "帮我把这个压缩的源代码合并到现在这个仓库的主分支里面去",
      "不是你改了一个版本吗，最新的怎么了，这本来也没问题",
      "这个是北京时间什么时候啊，四张图和的公式都看完了",
      "this is a new line for one node now",
      // 高频日常中文词不得误召回 Gemini 或 Kubernetes
      "界面里这个按钮太小了，脚本里有个 bug 需要修一下",
      "设备里存着测试数据，芯片里集成了很多模块，直播里刚刚讲了这件事",
      "今天早上差点起不来，这个门太窄了车进不来，这段话我实在写不来",
      "你基本理解我的意思了，键盘里进灰了",
      "给团队做个技术分享",
      // 混合中英残片不得误吞已知词或常见英文词干后的汉字（如 <英文> 如果 / 来）
      "Gemma 来了，先看 doc 然后再改，把 line 润色了一下",
      "把 route 绕过去就行，这个 serve 容易超时，用 son 等一下",
      "这个 dock 如果连不上就重启，跑完 build 如果通过就发布，parse 如果失败就返回空",
      "跑一下 lint 如果有报错就修，做完 check 如果没问题就合，polish 如果超时就回退",
      "用 port 来转发流量，用 sign 来签名校验，用 glob 来匹配文件，用 form 来提交，用 pane 来做分屏",
      // 非相邻英文词不得跨中文硬拼
      "把这段 code 改一下，变量 X 删掉",
      "我先 get 一下数据，再去 hub 上看",
      "这个 web 页面用 socket 连接，把 type 改掉然后跑 script",
      "我用 mark 标了一下，然后往 down 滚",
      // 短英文词不得跨无关辅音替换
      "check the site and demo for beta zoom room soda sofa",
    ];
    for (const sample of benignSamples) {
      const hints = findPhoneticVocabularyHints(sample, vocab, { limit: 6 });
      assert.deepEqual(hints, [], `unexpected false positive on "${sample}": ${JSON.stringify(hints)}`);
    }
  });

  it("suppresses ambiguous multi-candidate hotword conflicts, digitless version matches, and common 2-char Chinese words", () => {
    // 审计复现用例：React18/React19 不应匹配无数字的“瑞艾克特”；常见词“设计”不应被改写成“涉及/射击”
    assert.deepEqual(
      findPhoneticVocabularyHints("我们使用瑞艾克特开发，先把设计稿发过来", ["React18", "React19", "涉及", "射击"]),
      [],
    );
    // 即使词典只有单个同音词“射击”，日常高频词“设计”也不应无上下文证据就硬改
    assert.deepEqual(findPhoneticVocabularyHints("先把设计稿发过来", ["射击"]), []);
    // 同一发音对应两个不同候选（如两位同音人名）且无上下文证据时，全部抑制保留原文
    assert.deepEqual(findPhoneticVocabularyHints("刚才找章伟确认了一下", ["张伟", "张维"]), []);
    // 若上下文中明确提到其中一位，则消歧仅保留有上下文证据的候选
    assert.deepEqual(
      findPhoneticVocabularyHints("刚才找章伟确认了一下", ["张伟", "张维"], {
        contextText: "下午与张伟同步接口方案",
      }),
      [{ span: "章伟", term: "张伟" }],
    );
  });

  it("verifies acoustic similarity across CJK homophones/near-sounds, English spellings, and transliterations", () => {
    const positives = [
      ["第二条", "第二跳"],
      ["对张", "对账"],
      ["次时代", "次世代"],
      ["语意", "语义"],
      ["潍坊科技", "纬方科技"],
      ["锂的保原子", "里德堡原子"],
      ["自适应弱词", "自适应热词"],
      ["弱词", "热词"],
      ["电路元", "电流元"],
      ["快化", "快环"],
      ["新店", "星链"],
      ["完美", "完备"],
      ["闪烁", "散射"],
      ["提炼解耦", "级联解耦"],
      ["细胞", "吸波体"],
      ["get hub", "GitHub"],
      ["Githb", "GitHub"],
      ["typelease", "typeless"],
      ["EchoDie", "EchoDyne"],
      ["BigMax", "SpeakMax"],
      ["COM64", "QAM64"],
      ["K metal", "Kymeta"],
      ["Leo", "Neon"],
      ["Agent.md", "Agents.md"],
      ["奈构", "LIGO"],
      ["瑞艾克特", "React"],
      ["卡本", "Carbon"],
      ["安索皮克", "Anthropic"],
    ];
    for (const [from, to] of positives) {
      assert.equal(areAcousticallySimilar(from, to), true, `expected similar: "${from}" ↔ "${to}"`);
    }

    const negatives = [
      ["有一个东西", "有一个情况"],
      ["是电流分布", "在天线结构上显示"],
      ["写得", "润得"],
      ["检查了", "继续"],
      ["批量", "让别的AI"],
      ["吧", "到云端"],
      ["让 ChatGPT 去看看", "处理"],
      ["Terrance Tao", "王虹"],
      ["Whisper", "Transcribe"],
      ["Banana", "Blender"],
      ["Figma", "Fable"],
      // 对抗性审查回归用例：严禁仅靠同声母或 4 字词单字异音误放行
      ["设计", "收集"],
      ["代码", "大米"],
      ["开发", "客户"],
      ["北京", "本机"],
      ["东西", "大学"],
      ["检查", "教程"],
      ["修改", "效果"],
      ["测试", "参数"],
      ["发布", "分辨"],
      ["王虹", "汪浩"],
      ["张伟", "周武"],
      ["星链", "心理"],
      ["人工智能", "人工智障"],
      ["深度学习", "深度学渣"],
      ["开头", "code"],
      ["星链", "星链系"],
      ["写得", "写得好"],
      ["测试", "测试版"],
      ["做饭", "则范"],
      ["工作", "公则"],
      ["苹果", "评估"],
    ];
    for (const [from, to] of negatives) {
      assert.equal(areAcousticallySimilar(from, to), false, `expected dissimilar: "${from}" ↔ "${to}"`);
    }
    assert.equal(areAcousticallySimilar("闪烁", "散射"), true);
    assert.equal(isMandarinPinyinSyllable("shuo"), true);
    assert.equal(isMandarinPinyinSyllable("vite"), false);
  });

  it("finds dropped acoustic spans in first-hop asrText when second-hop polish dropped a misheard term", () => {
    assert.equal(
      findDroppedAcousticSpanInAsr("里面也要谈到洛特定理的发明时间", "里面也要谈到发明时间", "诺特定理"),
      "洛特定理",
    );
    // 一跳已经识别对了（纯二跳漏词 polish_drop），不归因到一跳听错
    assert.equal(findDroppedAcousticSpanInAsr("帮我检查一下 Gemini 配置", "帮我检查一下配置", "Gemini"), null);
    // 一跳与二跳对应位置都没多出残片（用户事后补词）
    assert.equal(findDroppedAcousticSpanInAsr("有问题的话先搁置", "有问题的话先搁置", "严重"), null);
  });

  it("identifies common everyday Chinese words and chapter counters while preserving domain terms", () => {
    for (const common of [
      "处理",
      "继续",
      "生成",
      "审查",
      "情况",
      "页面",
      "部署",
      "研究",
      "升级",
      "删除",
      "完美",
      "老是",
      "一个",
      "第九章",
      "每章",
      "那几章",
    ]) {
      assert.equal(isCommonEverydayCjkTerm(common), true, `expected common word: ${common}`);
    }
    for (const domain of ["吸波体", "电流元", "第二跳", "级联解耦", "里德堡原子", "张伟"]) {
      assert.equal(isCommonEverydayCjkTerm(domain), false, `expected domain term: ${domain}`);
    }
  });
});
