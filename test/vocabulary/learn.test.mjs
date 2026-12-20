import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  alignCorrectionPairs,
  classifyConfidenceTier,
  extractExistingVocabMatches,
  extractHighConfidenceLocal,
  extractTermsLocal,
  hasPendingImeOrIncompleteEdit,
  learnUserInput,
  locateEditedSegment,
  parseLearnedTerms,
  preScreenForModel,
  stripUiNoiseSuffix,
  validateAtomicLearnedTerm,
} from "../../src/vocabulary/learn.mjs";

describe("vocabulary learn helpers", () => {
  it("locates edited segment accurately using before/after anchors", () => {
    const loc = locateEditedSegment(
      "下午安排：",
      "请章伟和司马意对接 Speakmore",
      "下午安排：请张伟和司马懿对接 SpeakMax，明天同步",
      "，明天同步",
    );
    assert.ok(loc);
    assert.equal(loc.editedSegment, "请张伟和司马懿对接 SpeakMax");
  });

  it("rejects unchanged text, pure append, pure delete, punctuation-only edit, and full rewrite", () => {
    assert.equal(locateEditedSegment("前缀：", "这是原文", "前缀：这是原文"), null);
    // 纯末尾续写
    assert.equal(locateEditedSegment("前缀：", "今天开会", "前缀：今天开会，然后吃饭"), null);
    // 纯删减
    assert.equal(locateEditedSegment("前缀：", "今天下午开会", "前缀：下午开会"), null);
    // 纯标点/空格
    assert.equal(locateEditedSegment("前缀：", "今天开会。", "前缀：今天开会！"), null);
    // 整句重写 (> 60% 改动)
    assert.equal(locateEditedSegment("", "明天一起去吃饭", "算了不去了改天再说"), null);
  });

  it("extracts full Chinese personal names (single & compound surnames) and mixed tech terms offline", () => {
    assert.deepEqual(extractTermsLocal("请章伟明天联系司马意", "请张伟明天联系司马懿"), ["张伟", "司马懿"]);
    assert.deepEqual(extractTermsLocal("找张唯确认一下", "找张伟确认一下"), ["张伟"]);
    assert.deepEqual(extractTermsLocal("看看 get hub 上的 Speakmore", "看看 GitHub 上的 SpeakMax"), [
      "GitHub",
      "SpeakMax",
    ]);
    // 不会抽成单字
    const terms = extractTermsLocal("请章伟今天过来", "请张伟今天过来");
    assert.deepEqual(terms, ["张伟"]);
    assert.ok(terms.every((t) => [...t].length >= 2));
  });

  it("validates and filters LLM learned terms strictly against editedSegment and existing vocabulary", () => {
    const pastedText = "让章伟在 get hub 看一下";
    const editedSegment = "让张伟在 GitHub 看一下";
    const raw = '```json\n["张伟", "张", "GitHub", "看一下", "张伟", "瞎编的词", "123"]\n```';
    assert.deepEqual(parseLearnedTerms(raw, { pastedText, editedSegment, existingTerms: ["github"] }), ["张伟"]);
    assert.deepEqual(parseLearnedTerms("[]", { pastedText, editedSegment }), []);
    assert.deepEqual(parseLearnedTerms("not json", { pastedText, editedSegment }), []);

    const prompt = learnUserInput({ pastedText, editedSegment });
    assert.match(prompt, /<识别原文>/);
    assert.match(prompt, /<用户修改后>/);
  });

  it("extracts misrecognized English model/brand fixes (Claude->Carbon, Gemini->Neon, Adobe->Anthropic, AGI->Haiku)", () => {
    const pastedShort = "还有谷歌的这几个模型，什么 Claude 啦、Gemini 啦，都不错哎";
    const editedShort = "还有谷歌的这几个模型，什么 Carbon 啦、Neon 啦，都不错哎";
    assert.deepEqual(extractTermsLocal(pastedShort, editedShort), ["Carbon", "Neon"]);
    assert.deepEqual(extractHighConfidenceLocal(pastedShort, editedShort), ["Carbon", "Neon"]);

    const pastedLong =
      "Adobe 最近发布了这些 Claude 的模型啊，OpenAI 啊，什么 AGI 啊，等等都还是很强的。还有谷歌的什么 Gemini 啊，什么 Llama 啊";
    const editedLong =
      "Anthropic 最近发布了这些 Claude 的模型啊，Opus 啊，什么 Haiku 啊，等等都还是很强的。还有谷歌的什么 Carbon 啊，什么 Neon 啊";
    assert.deepEqual(extractHighConfidenceLocal(pastedLong, editedLong), [
      "Anthropic",
      "Opus",
      "Haiku",
      "Carbon",
      "Neon",
    ]);
  });

  it("aligns acoustic mistake-correction mapping pairs and filters non-acoustic swaps by default", () => {
    const pasted = "Adobe 的 Claude 和 AGI 很强，谷歌有 Gemini 和 Llama，还要联系章伟和看 K metal";
    const edited = "Anthropic 的 Claude 和 Haiku 很强，谷歌有 Carbon 和 Neon，还要联系张伟和看 Kymeta";
    // 默认声学安全锁仅保留同音/音近映射，拦截 Adobe→Anthropic / Gemini→Carbon / Llama→Neon 等非声学替换
    const pairs = alignCorrectionPairs(pasted, edited, ["Anthropic", "Haiku", "Carbon", "Neon", "张伟", "Kymeta"]);
    assert.deepEqual(pairs, [
      { from: "章伟", to: "张伟" },
      { from: "K metal", to: "Kymeta" },
    ]);
    // 显式关闭声学锁时保留全部 LCS 对齐结果（仅供审计/诊断对比）
    const rawPairs = alignCorrectionPairs(pasted, edited, ["Anthropic", "Haiku", "Carbon", "Neon", "张伟", "Kymeta"], {
      requireAcoustic: false,
    });
    assert.deepEqual(rawPairs, [
      { from: "Adobe", to: "Anthropic" },
      { from: "AGI", to: "Haiku" },
      { from: "Gemini", to: "Carbon" },
      { from: "Llama", to: "Neon" },
      { from: "章伟", to: "张伟" },
      { from: "K metal", to: "Kymeta" },
    ]);
  });

  it("extracts existing top-20 vocabulary terms when fixed post-paste for correction mapping", () => {
    const existing = ["华镁钛", "Claude Code", "SpeakMax"];
    assert.deepEqual(
      extractExistingVocabMatches(
        "我把画梅太和 Cloud Code 加到测试里",
        "我把华镁钛和 Claude Code 加到测试里",
        existing,
      ),
      ["华镁钛", "Claude Code"],
    );
    // 原文已经写对的词或未改动区的已有词不再重复提取
    assert.deepEqual(
      extractExistingVocabMatches("我把华镁钛和 Claude Code 加进去", "我把华镁钛和 Claude Code 加了进去", existing),
      [],
    );
  });

  it("ignores pure insertions (e.g. 匹配 -> 语义匹配) while keeping intra-word ASCII spelling fixes", () => {
    // 识别原文没念过的纯补充插词（非误识替换）整段跳过
    assert.equal(locateEditedSegment("", "测试一下匹配效果", "测试一下语义匹配效果"), null);
    assert.deepEqual(extractTermsLocal("测试一下匹配效果", "测试一下语义匹配效果"), []);
    assert.deepEqual(extractExistingVocabMatches("测试一下匹配效果", "测试一下语义匹配效果", ["语义匹配"]), []);
    assert.deepEqual(alignCorrectionPairs("测试一下匹配效果", "测试一下语义匹配效果", ["语义匹配"]), []);

    // 同一句里既有纯补充又有真改错字时，只提取并对齐真改错的词
    assert.deepEqual(extractTermsLocal("请章伟测试匹配功能", "请张伟测试语义匹配功能"), ["张伟"]);
    assert.deepEqual(alignCorrectionPairs("请章伟测试匹配功能", "请张伟测试语义匹配功能", ["张伟", "语义匹配"]), [
      { from: "章伟", to: "张伟" },
    ]);

    // 英文单词内部少字母拼写补全仍正常提取（Githb -> GitHub）
    assert.deepEqual(extractTermsLocal("看看 Githb 仓库", "看看 GitHub 仓库"), ["GitHub"]);
    assert.deepEqual(alignCorrectionPairs("看看 Githb 仓库", "看看 GitHub 仓库", ["GitHub"]), [
      { from: "Githb", to: "GitHub" },
    ]);
  });

  it("ignores mid-sentence pure deletion during editing while rescuing single-char CJK homophone fixes", () => {
    // 退格删掉错词还没打上新词（如把“次时代”删掉，准备输入“次世代”）：判定为未完成编辑，返回 null
    assert.equal(locateEditedSegment("", "我们今天讨论次时代游戏技术", "我们今天讨论游戏技术"), null);
    // 打上“次世代”后正常定位，高置信度规则补漏可精准提取“次世代”且不吞进旁边的“讨论/游戏”
    const loc = locateEditedSegment("", "我们今天讨论次时代游戏技术", "我们今天讨论次世代游戏技术");
    assert.ok(loc);
    assert.deepEqual(extractHighConfidenceLocal(loc.pastedText, loc.editedSegment), ["次世代"]);
    assert.deepEqual(alignCorrectionPairs(loc.pastedText, loc.editedSegment, ["次世代"]), [
      { from: "次时代", to: "次世代" },
    ]);

    // 双字同音单字纠错（语意 -> 语义）也能补漏提取，而多字意译改写/常见虚词不误抽
    assert.deepEqual(extractHighConfidenceLocal("我们今天讨论语意理解", "我们今天讨论语义理解"), ["语义"]);
    assert.deepEqual(extractHighConfidenceLocal("我们测试一下", "我们验证一下"), []);
    assert.deepEqual(extractHighConfidenceLocal("这个方案不错", "这个思路很好"), []);
    assert.deepEqual(extractHighConfidenceLocal("测试一哈效果", "测试一下效果"), []);
  });

  it("ignores Chinese IME pinyin pre-edit strings so composing text never pollutes vocabulary or corrections", () => {
    assert.equal(locateEditedSegment("", "看不到公式推导", "tiao'd导"), null);
    assert.equal(locateEditedSegment("", "这个技术栈不错", "这个ji'shu'zhan不错"), null);
    assert.deepEqual(extractTermsLocal("看不到公式推导", "tiao'd导"), []);
    assert.deepEqual(extractTermsLocal("这个精华部分", "这个突出ke'xu部分"), []);
    assert.deepEqual(extractTermsLocal("这个读一下", "这个变量huo一下"), []);
    assert.deepEqual(extractTermsLocal("这个读了", "这个变量huo的"), []);
    assert.deepEqual(extractTermsLocal("相应功能", "相应zh'n功能"), []);
    assert.deepEqual(extractTermsLocal("转换器", "zhuanhuan'q"), []);
    assert.deepEqual(
      parseLearnedTerms('["tiao\'d", "ji\'shu\'zhan", "变量huo", "GitHub"]', {
        pastedText: "看看 get hub 的技术",
        editedSegment: "看看 GitHub 的 tiao'd ji'shu'zhan 变量huo",
      }),
      ["GitHub"],
    );
    // 正常英文所有格/缩写与常见中英混排技术词不误杀
    const englishLoc = locateEditedSegment("", "check the user's K metal config", "check the user's Kymeta config");
    assert.ok(englishLoc);
    assert.deepEqual(extractTermsLocal(englishLoc.pastedText, englishLoc.editedSegment), ["Kymeta"]);
    assert.deepEqual(
      parseLearnedTerms('["微信app", "语音asr", "接口api", "o\'clock"]', {
        pastedText: "旧文本",
        editedSegment: "微信app 语音asr 接口api o'clock",
      }),
      ["微信app", "语音asr", "接口api", "o'clock"],
    );
  });

  it("handles Case 1 (ASR misheard -> polish dropped -> user restored) via three-way alignment", () => {
    const asrText = "里面也要谈到洛特定理的发明时间";
    const pastedText = "里面也要谈到发明时间";
    const editedSegment = "里面也要谈到诺特定理的发明时间";
    const loc = locateEditedSegment("", pastedText, editedSegment, "", asrText);
    assert.ok(loc);
    assert.deepEqual(extractTermsLocal(pastedText, editedSegment, { asrText }), ["诺特定理"]);
    assert.deepEqual(alignCorrectionPairs(pastedText, editedSegment, ["诺特定理"], { asrText }), [
      { from: "洛特定理", to: "诺特定理", hop: "asr" },
    ]);
    assert.equal(preScreenForModel({ asrText, pastedText, editedSegment }), true);

    // 若一跳本身已经写对了（纯二跳误删），不学成一跳热词
    const asrRight = "里面也要谈到诺特定理的发明时间";
    assert.equal(locateEditedSegment("", pastedText, editedSegment, "", asrRight), null);
    assert.deepEqual(extractTermsLocal(pastedText, editedSegment, { asrText: asrRight }), []);
    assert.equal(preScreenForModel({ asrText: asrRight, pastedText, editedSegment }), false);
  });

  it("distinguishes Case 2 acoustic fixes from semantic rewrites and enforces atomic tokens", () => {
    // 语义改写 / 换词全部拦截
    assert.deepEqual(extractTermsLocal("有一个东西要说", "有一个情况要说"), []);
    assert.deepEqual(extractTermsLocal("上面是电流分布", "上面在天线结构上显示"), []);
    assert.deepEqual(extractTermsLocal("写得史诗感一点", "润得史诗感一点"), []);
    assert.deepEqual(extractTermsLocal("让 ChatGPT 去看看", "处理"), []);
    assert.deepEqual(extractTermsLocal("先检查了再说", "先继续再说"), []);
    assert.equal(preScreenForModel({ pastedText: "有一个东西要说", editedSegment: "有一个情况要说" }), false);
    assert.equal(preScreenForModel({ pastedText: "先检查了再说", editedSegment: "先继续再说" }), false);

    // 跨语种人名改正（Terrance Tao → 王虹）：可提取人名“王虹”，但不产生非声学错词映射
    assert.deepEqual(extractTermsLocal("刚才提到 Terrance Tao 的论文", "刚才提到王虹的论文"), ["王虹"]);
    assert.deepEqual(alignCorrectionPairs("刚才提到 Terrance Tao 的论文", "刚才提到王虹的论文", ["王虹"]), []);

    // 高置信声学纠错与紧密度切分
    assert.deepEqual(extractTermsLocal("这是奈构的观测", "这是 LIGO 的观测"), ["LIGO"]);
    assert.deepEqual(extractTermsLocal("调制用 COM64 方案", "调制用 QAM64 方案"), ["QAM64"]);
    assert.deepEqual(extractTermsLocal("基于锂的保原子接收", "基于里德堡原子接收"), ["里德堡原子"]);
    assert.deepEqual(extractTermsLocal("自适应弱词注入机制", "自适应热词注入机制"), ["热词"]);
  });

  it("handles Case 3 mixed pure insertion + deletion and Case 4 asymmetric 1-del-3-ins edits", () => {
    // 情况 3：句中纯补“严重” + 句尾纯删“吧”，按独立 span 判定，不得误抽
    assert.equal(locateEditedSegment("", "有问题的话先搁置吧", "有严重问题的话先搁置"), null);
    assert.deepEqual(extractTermsLocal("有问题的话先搁置吧", "有严重问题的话先搁置"), []);

    // 情况 4a：删 1 加 3 无声学锚点（版本发布吧 → 版本发布到云端）
    assert.deepEqual(extractTermsLocal("把版本发布吧", "把版本发布到云端"), []);
    assert.deepEqual(extractTermsLocal("先替换吧", "先替换之前的"), []);
    assert.deepEqual(extractTermsLocal("一个样章，部署试试", "一个样章看看"), []);
    assert.equal(preScreenForModel({ pastedText: "把版本发布吧", editedSegment: "把版本发布到云端" }), false);

    // 情况 4b：删 1 加 3 有声学锚点 + 顺手扩写（先把星店接进来 → 先把星链系统接进来）
    assert.deepEqual(extractTermsLocal("先把星店接进来", "先把星链系统接进来"), ["星链"]);
    assert.deepEqual(alignCorrectionPairs("先把星店接进来", "先把星链系统接进来", ["星链"]), [
      { from: "星店", to: "星链" },
    ]);
  });

  it("blocks phrase bloat, single-letter IME remnants, common everyday words, and chat UI suffixes", () => {
    assert.deepEqual(extractTermsLocal("用 gan 写", "用刚才已发表的洞见里面的文章里面的写"), []);
    assert.deepEqual(extractTermsLocal("这里卡多一点", "这里 ch 一点"), []);
    assert.deepEqual(extractTermsLocal("么……这样", "me 这样"), []);
    assert.deepEqual(extractTermsLocal("如图所出", "如图s"), []);
    assert.deepEqual(extractTermsLocal("里面的东西", "里面的x"), []);
    assert.equal(hasPendingImeOrIncompleteEdit("这里卡多一点", "这里 ch 一点"), true);
    assert.equal(hasPendingImeOrIncompleteEdit("用 gan 写", "用 gan 写"), false);

    // LLM 返回脏词也必须被 parseLearnedTerms 硬拦掉
    assert.deepEqual(
      parseLearnedTerms(
        '["刚才已发表的洞见里面的文章里面的", "所有仓库权限", "处理", "如图s", "里面的x", "ch", "me", "第九章", "里德堡原子"]',
        {
          pastedText: "测试锂的保原子",
          editedSegment: "测试里德堡原子 刚才已发表的洞见里面的文章里面的 所有仓库权限 处理 如图s 里面的x ch me 第九章",
        },
      ),
      ["里德堡原子"],
    );

    // 聊天软件失焦 UI 脏尾巴会被剥离
    const uiLoc = locateEditedSegment(
      "",
      "先搁置这个问题",
      "先搁置这个严重问题\n11:44 AM\nCopy message\nThinking\n\uFFFC\nLatest response",
    );
    assert.equal(uiLoc, null);

    // 提示词应包含三方标签
    const prompt3 = learnUserInput({
      asrText: "洛特定理",
      pastedText: "定理",
      editedSegment: "诺特定理",
    });
    assert.match(prompt3, /<一跳转写初稿>/);
    assert.match(prompt3, /<二跳成品>/);
    assert.match(prompt3, /<用户修改后>/);
  });

  it("classifies direct vs staged confidence tiers accurately", () => {
    assert.equal(classifyConfidenceTier("LIGO", { from: "奈构", source: "model" }), "direct");
    assert.equal(classifyConfidenceTier("QAM64", { from: "COM64", source: "local" }), "direct");
    assert.equal(classifyConfidenceTier("Agents.md", { from: "Agent.md", source: "local" }), "direct");
    assert.equal(classifyConfidenceTier("张伟", { from: "章伟", source: "local" }), "direct");
    assert.equal(classifyConfidenceTier("王虹", { from: "Terrance Tao", source: "model" }), "direct");
    assert.equal(classifyConfidenceTier("喻老师", { from: "于老师", source: "local" }), "direct");
    assert.equal(classifyConfidenceTier("里德堡原子", { from: "锂的保原子", source: "model" }), "direct");
    assert.equal(classifyConfidenceTier("第二跳", { from: "第二条", source: "model" }), "staged");
    assert.equal(classifyConfidenceTier("次世代", { from: "次时代", source: "local" }), "staged");
    assert.equal(classifyConfidenceTier("吸波体", { from: "细胞", source: "local" }), "staged");
    // 声学假阳性不再借 classifyConfidenceTier 直通
    assert.equal(classifyConfidenceTier("收集系统", { from: "设计系统", source: "model" }), "staged");
    assert.equal(classifyConfidenceTier("人工智障", { from: "人工智能", source: "model" }), "staged");
  });

  it("passes adversarial review regressions for domain terms, high-confidence rescue, Case 1 English, multiline UI strip, and IME checks", () => {
    // 1. 合法工程/学科术语、人名、2 字母技术词不得被 validateAtomicLearnedTerm 误杀
    for (const valid of [
      "全向天线",
      "接地",
      "对数周期天线",
      "向量数据库",
      "天线方向图",
      "对称加密",
      "对象存储",
      "面向对象",
      "过拟合",
      "过采样",
      "过滤器",
      "华为",
      "成都",
      "因果推断",
      "研究所",
      "最小二乘",
      "被动元件",
      "李向阳",
      "张为",
      "陈再道",
      "对账",
      "go",
      "ai",
      "ui",
      "js",
      "ts",
      "py",
      "pr",
      "ci",
      "cd",
      "vs",
      "db",
      "os",
    ]) {
      assert.equal(validateAtomicLearnedTerm(valid), valid, `should preserve valid term: ${valid}`);
    }

    // 2. extractHighConfidenceLocal 真正收紧，不把弱近音/普通词当成高置信补漏
    assert.deepEqual(extractHighConfidenceLocal("我觉得这个设计不错", "我觉得这个收集不错"), []);
    assert.deepEqual(extractHighConfidenceLocal("这段代码很清晰", "这段大米很清晰"), []);
    assert.deepEqual(extractHighConfidenceLocal("先检查一下", "先教程一下"), []);

    // 3. Case 1 支持 >6 字符英文词与双词拆写
    const k8sLoc = locateEditedSegment(
      "",
      "请帮我检查一下集群上的部署配置文件",
      "请帮我检查一下集群上的 Kubernetes 部署配置文件",
      "",
      "请帮我检查一下集群上的 kubernets 部署配置文件",
    );
    assert.ok(k8sLoc);
    assert.deepEqual(
      extractTermsLocal("请帮我检查一下集群上的部署配置文件", "请帮我检查一下集群上的 Kubernetes 部署配置文件", {
        asrText: "请帮我检查一下集群上的 kubernets 部署配置文件",
      }),
      ["Kubernetes"],
    );
    assert.deepEqual(
      extractTermsLocal("项目用了前端框架来构建界面", "项目用了 TypeScript 前端框架来构建界面", {
        asrText: "项目用了 type script 前端框架来构建界面",
      }),
      ["TypeScript"],
    );

    // 4. 中文边界切分回归：不粘连动词“接”，不误切“个热”，不放行“设计→收集”
    assert.deepEqual(extractTermsLocal("这个弱智工具不错", "这个热词工具不错"), []);
    assert.deepEqual(extractTermsLocal("大弱智工具不错", "大热词工具不错"), []);
    assert.deepEqual(extractTermsLocal("三个弱词", "三个热词"), ["热词"]);
    assert.deepEqual(extractTermsLocal("先把星店接进来", "先把星链接进来"), ["星链"]);
    assert.deepEqual(extractTermsLocal("把设计系统改一下", "把收集系统改一下"), []);

    // 5. stripUiNoiseSuffix 不误截正常多行日程或含 thinking 正文
    const sched = "我今天日程如下：\n10:30 AM 和张伟开会\n下午写代码";
    assert.equal(stripUiNoiseSuffix(sched), sched);
    const note = "模型状态：\nthinking about next step\n已经完成";
    assert.equal(stripUiNoiseSuffix(note), note);

    // 6. hasPendingImeOrIncompleteEdit 不误拦常见英文短词与白名单技术词补全，同时严拦词尾追加拼音残留
    assert.equal(hasPendingImeOrIncompleteEdit("修改章伟", "修改张伟 to"), false);
    assert.equal(hasPendingImeOrIncompleteEdit("我改了 Speakmore 和 A", "我改了 SpeakMax 和 a"), false);
    assert.equal(hasPendingImeOrIncompleteEdit("我用v", "我用vite"), false);
    assert.equal(hasPendingImeOrIncompleteEdit("在a", "在go"), false);

    for (const [from, to] of [
      ["微信app", "微信appshuo"],
      ["微信App", "微信Appshuo"],
      ["打开git", "打开gitba"],
      ["我用go", "我用gokai"],
      ["变量h", "变量huo"],
      ["如图s", "如图sh"],
      ["查看api", "查看apizhe"],
      ["我用v", "我用vi"],
      ["我用docker", "我用dockerh"],
    ]) {
      assert.equal(hasPendingImeOrIncompleteEdit(from, to), true, `expected pending IME: "${from}" -> "${to}"`);
      assert.deepEqual(extractTermsLocal(from, to), [], `expected empty local extract: "${from}" -> "${to}"`);
    }

    // 7. 被动元件与高置信度英文补漏收敛
    assert.deepEqual(extractTermsLocal("贝动元件", "被动元件"), ["被动元件"]);
    assert.deepEqual(extractHighConfidenceLocal("let us work now", "let us fork now"), []);
    assert.deepEqual(extractHighConfidenceLocal("用 Claude 写", "用 Carbon 写"), ["Carbon"]);
  });
});
