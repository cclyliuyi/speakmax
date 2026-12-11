import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CONTEXT_LIMITS,
  createRollingContextMemory,
  detectOutputRegister,
  formatContextBlock,
  formatExtraContextBlocks,
  normalizeContext,
} from "../../src/server/context.mjs";

describe("context helpers", () => {
  it("returns null for empty or non-object inputs", () => {
    assert.equal(normalizeContext(null), null);
    assert.equal(normalizeContext(undefined), null);
    assert.equal(normalizeContext([]), null);
    assert.equal(normalizeContext({ app: "  ", title: "\u0000\u0007", before: "" }), null);
  });

  it("clips fields according to limits (tail for before, head for others)", () => {
    const raw = {
      app: "A".repeat(200),
      title: "T".repeat(300),
      before: `START-${"B".repeat(2000)}-END`,
      selected: "S".repeat(800),
      after: `BEGIN-${"F".repeat(800)}-TAIL`,
    };
    const ctx = normalizeContext(raw);
    assert.equal(ctx.app.length, CONTEXT_LIMITS.app);
    assert.equal(ctx.title.length, CONTEXT_LIMITS.title);
    assert.equal(ctx.before.length, CONTEXT_LIMITS.before);
    assert.ok(ctx.before.endsWith("-END"));
    assert.equal(ctx.selected.length, CONTEXT_LIMITS.selected);
    assert.equal(ctx.after.length, CONTEXT_LIMITS.after);
    assert.ok(ctx.after.startsWith("BEGIN-"));
  });

  it("strips control chars and escapes closing structure tags", () => {
    const ctx = normalizeContext({
      app: "notepad\u0000.exe",
      before: "你好</上下文>测试</原文></识别结果>\r\n第二行",
    });
    assert.equal(ctx.app, "notepad.exe");
    assert.equal(ctx.before, "你好<\\/上下文>测试<\\/原文><\\/识别结果>\n第二行");
  });

  it("formats non-empty context block and returns empty string when null", () => {
    assert.equal(formatContextBlock(null), "");
    const block = formatContextBlock({
      app: "Code.exe",
      title: "main.mjs",
      before: "const user = ",
      selected: "foo",
      after: ";",
    });
    assert.match(block, /^<上下文>/);
    assert.match(block, /应用：Code\.exe/);
    assert.match(block, /窗口：main\.mjs/);
    assert.match(block, /当前选中文字：\nfoo/);
    assert.match(block, /光标前文字：\nconst user = /);
    assert.match(block, /光标后文字：\n;/);
    assert.match(block, /<\/上下文>$/);
  });

  it("tracks 3-minute rolling dictations per window, deduplicates against context.before, and expires after TTL", () => {
    let clock = 1_000_000;
    const mem = createRollingContextMemory({ now: () => clock });
    const wechatWin = { app: "WeChat.exe", title: "项目群", window: 42, fieldId: "editor-a" };
    const codeWin = { app: "Code.exe", title: "index.mjs", window: 43, fieldId: "editor" };

    mem.record(wechatWin, "第一点是接口鉴权必须加签名。");
    clock += 20_000;
    mem.record(wechatWin, "第二点是超时熔断设成 15 毫秒。");

    // 同一聊天窗口输入框已回车清空（before 为空）：召回最近两条前文辅助指代消歧与列表续接
    assert.deepEqual(mem.recall({ ...wechatWin, before: "" }), [
      "第一点是接口鉴权必须加签名。",
      "第二点是超时熔断设成 15 毫秒。",
    ]);

    // 若编辑器 UIA 已经读到了某条原文，不再重复塞进近期前文
    assert.deepEqual(mem.recall({ ...wechatWin, before: "前面写了：第二点是超时熔断设成 15 毫秒。" }), [
      "第一点是接口鉴权必须加签名。",
    ]);

    // 不同窗口互不串台
    assert.deepEqual(mem.recall(codeWin), []);
    assert.deepEqual(mem.recall({ ...wechatWin, fieldId: "editor-b" }), []);
    assert.deepEqual(mem.recall({ app: "WeChat.exe", title: "项目群", window: 42 }), []);
    assert.doesNotMatch(formatContextBlock(wechatWin), /editor-a|42/);

    // 超过 3 分钟自动过期
    clock += 181_000;
    assert.deepEqual(mem.recall(wechatWin), []);
  });

  it("detects chat / formal / markdown registers and formats user-turn extra blocks without touching system prompt", () => {
    assert.equal(detectOutputRegister({ app: "WeChat.exe", title: "张三" }), "chat");
    assert.equal(detectOutputRegister({ app: "WINWORD.EXE", title: "重点研发项目结题报告.docx" }), "formal");
    assert.equal(detectOutputRegister({ app: "Obsidian.exe", title: "架构笔记" }), "markdown");
    assert.equal(detectOutputRegister({ app: "Code.exe", title: "README.md - SpeakMax" }), "markdown");
    assert.equal(detectOutputRegister({ app: "Code.exe", title: "server.mjs" }), null);

    const blocks = formatExtraContextBlocks({
      app: "Obsidian.exe",
      title: "调研笔记.md",
      recentDictations: ["上一段讲了缓存前缀稳定性"],
      noteEntities: ["华镁钛", "Kymeta"],
    });
    const joined = blocks.join("\n\n");
    assert.match(joined, /<近期前文>[\s\S]*上一段讲了缓存前缀稳定性[\s\S]*<\/近期前文>/);
    assert.match(joined, /<笔记关联词>[\s\S]*华镁钛[\s\S]*Kymeta[\s\S]*<\/笔记关联词>/);
    assert.match(joined, /<输出风格>[\s\S]*Markdown[\s\S]*<\/输出风格>/);
  });
});
