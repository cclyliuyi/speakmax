import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPolishedDictation, textFromModelOutput } from "../../../../src/server/tasks/dictate/output.mjs";
import { NO_SPEECH_MARK, SYSTEM_PROMPT } from "../../../../src/server/tasks/dictate/prompt.mjs";

test("提示词里写的无人声标记，和代码里判断的是同一个", () => {
  assert.ok(SYSTEM_PROMPT.includes(`只输出 ${NO_SPEECH_MARK}，`));
});

test("模型输出无人声标记或什么都没输出时，成品是空字符串", () => {
  assert.equal(textFromModelOutput(NO_SPEECH_MARK), "");
  assert.equal(textFromModelOutput(` ${NO_SPEECH_MARK}\n`), "");
  assert.equal(textFromModelOutput(undefined), "");
  assert.equal(textFromModelOutput("  "), "");
});

test("首尾空白去掉；用户真的说到了这个标记时不误删", () => {
  assert.equal(textFromModelOutput(" 我们后天开会吗？\n"), "我们后天开会吗？");
  assert.equal(textFromModelOutput(`标记是 ${NO_SPEECH_MARK} 这几个字`), `标记是 ${NO_SPEECH_MARK} 这几个字`);
});

test("整段成品最后的那个句号去掉；中间的句号、结尾的问号叹号省略号都留着", () => {
  assert.equal(textFromModelOutput("我们后天开会。"), "我们后天开会");
  assert.equal(textFromModelOutput("先这样。\n\n明天再对一下。\n"), "先这样。\n\n明天再对一下");
  assert.equal(textFromModelOutput("你觉得可以吗？"), "你觉得可以吗？");
  assert.equal(textFromModelOutput("开干吧！"), "开干吧！");
  assert.equal(textFromModelOutput("等等……"), "等等……");
});

test("模型偶尔写出的繁体字换成简体，本来就是简体的字词和英文数字不动", () => {
  assert.equal(textFromModelOutput("降低成本的這個事，後面再說"), "降低成本的这个事，后面再说");
  assert.equal(textFromModelOutput("著名的乾坤大挪移，用 workflow 1.5.0"), "著名的乾坤大挪移，用 workflow 1.5.0");
});

test("模型在成品前面多吐的一个外文词去掉：紧贴着汉字的，或者单独占一行的", () => {
  assert.equal(textFromModelOutput("me我有个疑惑"), "我有个疑惑");
  assert.equal(textFromModelOutput("the.要写一个教程"), "要写一个教程");
  assert.equal(textFromModelOutput("get_prompt\n对，开干！"), "对，开干！");
  assert.equal(textFromModelOutput("any\n\n还有一个事"), "还有一个事");
  assert.equal(textFromModelOutput("особен没问题"), "没问题");
});

test("他真的以英文开头的话不动：英文后面是空格或标点", () => {
  for (const text of ["UI 这块再调一下", "OK，那就这样", "Minecraft 里怎么把 PVP 打开？", "README", "LGTM!"]) {
    assert.equal(textFromModelOutput(text), text);
  }
});

test("中英混说开头的产品名、缩写和独立标题保留", () => {
  for (const text of ["DeepSeek这次正常", "API已经就绪", "GitHub\n把这个仓库提交一下", "thought实验明天发布"]) {
    assert.equal(textFromModelOutput(text, text), text);
  }
  assert.equal(textFromModelOutput("DeepSeek这次正常", "迪普西克这次正常"), "DeepSeek这次正常");
});

test("checkPolishedDictation：拦截无改口意图的大幅截断，放行正常去口头禅与明确改口", () => {
  // 真实故障复现：26 字原文被二跳截成 7 字
  assert.equal(
    checkPolishedDictation("将这篇文章给我", "将这篇文章给我。发表在小程序上，就用那个洞见工作流。"),
    "truncated_output",
  );
  // 长段被截掉后半段
  assert.equal(
    checkPolishedDictation(
      "这个方案我看了整体上是可以的",
      "这个方案我看了整体上是可以的，但是我有两个担心，第一个是性能问题每次请求查三次库，第二个是回滚问题上线出事没法回滚。",
    ),
    "truncated_output",
  );
  // 正常润色（去口头禅、转数字、略精简）放行
  assert.equal(
    checkPolishedDictation(
      "将这篇文章给我发表到小程序上，就用那个洞见的工作流",
      "嗯那个将这篇文章给我发表在小程序上，就是用那个洞见工作流。",
    ),
    null,
  );
  // 明确改口允许删掉前面被否定的内容
  assert.equal(
    checkPolishedDictation(
      "配色不用改，只把按钮改大",
      "这个页面的配色我觉得太暗了你换成浅色的，不对，配色不用改，只把按钮改大。",
    ),
    null,
  );
  // 日常含“是不是”“应该是”的普通句子仍受防截断保护，不被误当改口放行
  assert.equal(
    checkPolishedDictation(
      "帮我查一下",
      "上周那个报表里的数据好像不太对，转化率那一列比后台看到的高了五个点，你帮我查一下是不是口径不一样。",
    ),
    "truncated_output",
  );
  assert.equal(
    checkPolishedDictation(
      "我觉得缓存有问题",
      "我看了一下昨天的报错日志，我觉得这个问题应该是缓存过期之后并发击穿导致的，我们得加上单飞锁。",
    ),
    "truncated_output",
  );
  // 口述中文数字/百分比/金额转成阿拉伯数字不应被误判为截断
  assert.equal(
    checkPolishedDictation(
      "我的手机号是 13800138000，订单号是 20260089123",
      "我的手机号是一三八零零一三八零零零，订单号是二零二六零零八九一二三",
    ),
    null,
  );
  assert.equal(
    checkPolishedDictation(
      "把预算从 35.5% 调到 40.25%，共计 35680 元",
      "把预算从百分之三十五点五调到百分之四十点二五，共计三万五千六百八十元",
    ),
    null,
  );
  // 英文长句被截断同样拦截
  assert.equal(
    checkPolishedDictation(
      "Please send this",
      "Please send this deployment checklist to the backend team before we start the release tonight.",
    ),
    "truncated_output",
  );
  // 短句不误判
  assert.equal(checkPolishedDictation("好的", "嗯那个好的呀"), null);
});

test("checkPolishedDictation：防止普通口语绕过保护，覆盖无前缀版本号、数字/符号/金额、否定极性与长句尾部截断", () => {
  // “是不是”包含“不是”，不是改口，不能放行被篡改的时间与版本号
  assert.equal(
    checkPolishedDictation("是不是明天 10:30 发布 v1.1.2", "是不是明天 09:30 发布 v1.1.1"),
    "literal_changed",
  );
  // 无 v 前缀的版本号同样受保护
  assert.equal(checkPolishedDictation("请安装版本 1.1.2", "请安装版本 1.1.1"), "literal_changed");
  assert.equal(checkPolishedDictation("请安装版本 1.1.1", "请安装版本 1.1.1"), null);
  // 普通指令里的“改成”不是口头改口，不能放行大幅截断
  assert.equal(
    checkPolishedDictation(
      "请把背景颜色改成深色",
      "请把背景颜色改成深色，同时保留通知开关和保存按钮，并在发布前提交测试结果",
    ),
    "truncated_output",
  );
  // 金额、小数、百分比、负数与重复数字次数受保护
  assert.equal(checkPolishedDictation("一共付 1.5 元", "一共付 15 元"), "literal_changed");
  assert.equal(checkPolishedDictation("温度是 5 度", "温度是 -5 度"), "literal_changed");
  assert.equal(checkPolishedDictation("占比 12.5%", "占比 15.5%"), "literal_changed");
  assert.equal(
    checkPolishedDictation("09:30 开会讨论方案", "09:30 和 09:30 两场会议都要准时参加"),
    "literal_changed",
  );
  // 明确改口时，被撤回的旧值允许删掉，但改口后的最终值仍受保护
  assert.equal(checkPolishedDictation("明天 19:30 发布", "明天 18:30 发布，不对，改成 19:30"), null);
  assert.equal(checkPolishedDictation("明天 20:30 发布", "明天 18:30 发布，不对，改成 19:30"), "literal_changed");
  // 否定词极性反转拦截，同义否定词放行
  assert.equal(
    checkPolishedDictation("请删除今天上午的所有会议记录", "请不要删除今天上午的所有会议记录"),
    "polarity_changed",
  );
  assert.equal(
    checkPolishedDictation("别删除今天上午的所有会议记录", "请不要删除今天上午的所有会议记录"),
    null,
  );
  // 长语音末尾完整缺失拦截（即使整体留存率超过 48%）
  assert.equal(
    checkPolishedDictation(
      "今天上午我们先同步一下后端接口的改动情况，数据库索引已经建好了，测试环境也部署完毕",
      "今天上午我们先同步一下后端接口的改动情况，数据库索引已经建好了，测试环境也部署完毕，另外明天下午三点记得把回滚预案和压测报告发给客户确认",
    ),
    "truncated_output",
  );
});
