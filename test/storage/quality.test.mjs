import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { analyzeEdit, classifyObservedEdit, locateObservedEdit, openQualityLog } from "../../src/storage/quality.mjs";

const dirs = [];
function tempFile(name = "quality-log.jsonl") {
  const dir = mkdtempSync(join(tmpdir(), "speakmax-quality-"));
  dirs.push(dir);
  return join(dir, name);
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop(), { recursive: true, force: true });
});

describe("quality tracking and error categorization", () => {
  it("locates substitutions, polish-dropped insertions (mid & tail), deletions, and punctuation tweaks while ignoring real continuation", () => {
    // 句中替换
    assert.equal(locateObservedEdit("前言：", "用 Leo 写的", "前言：用 Neon 写的", "", "用 Leo 写的"), "用 Neon 写的");

    // 句中纯补词（二跳把词润没了）
    assert.equal(
      locateObservedEdit("", "帮我检查一下配置", "帮我检查一下 Gemini 配置", "", "帮我检查一下 Gemini 配置"),
      "帮我检查一下 Gemini 配置",
    );

    // 句尾补回被润色截断的内容（asrText 里原本有）
    assert.equal(
      locateObservedEdit(
        "",
        "这个方案整体不错",
        "这个方案整体不错，但是要注意回滚",
        "",
        "这个方案整体不错但是要注意回滚",
      ),
      "这个方案整体不错，但是要注意回滚",
    );

    // 纯粹在末尾续写新句子（asrText 里根本没有）：不计为改错
    assert.equal(
      locateObservedEdit(
        "",
        "这个方案整体不错",
        "这个方案整体不错，顺便帮我再查一下昨天的邮件",
        "",
        "这个方案整体不错",
      ),
      null,
    );

    // 改末尾句号为逗号再续写新句：仍应识别为续写而非 ASR 漏词
    assert.equal(
      locateObservedEdit("", "这个方案整体不错。", "这个方案整体不错，顺便看下日志", "", "这个方案整体不错"),
      null,
    );

    // 续写里重复了原文已有词（方案），不得误判为整理漏词
    assert.equal(
      locateObservedEdit("", "这个方案整体不错", "这个方案整体不错，方案，再改改", "", "这个方案整体不错"),
      null,
    );

    // 句中纯删掉多余字
    assert.equal(locateObservedEdit("", "呃这个方案不错", "这个方案不错", "", "呃这个方案不错"), "这个方案不错");

    // 纯标点微调
    assert.equal(locateObservedEdit("", "好的收到", "好的，收到。", "", "好的收到"), "好的，收到。");

    // 拼音中间态不结算
    assert.equal(locateObservedEdit("", "用 Leo 写的", "用 ni'ao 写的", "", "用 Leo 写的"), null);

    // 聊天软件失焦时读到的 UI 时间戳/按钮脏后缀（含对象占位符 \uFFFC）会被剥离，避免污染字词准确率
    assert.equal(
      locateObservedEdit(
        "",
        "有问题的话可以先搁置",
        "有严重问题的话可以先搁置\n11:44 AM\nCopy message\nThinking\n\uFFFC\nLatest response",
        "",
        "有问题的话可以先搁置",
      ),
      "有严重问题的话可以先搁置",
    );
  });

  it("attributes edits to asr, polish_drop, polish_alter, polish_extra, and both, and classifies word categories", () => {
    // 1. 一跳英文词误识
    const asrEn = analyzeEdit({
      asrText: "什么 Gemini 呀，什么 Leo 呢",
      pastedText: "什么 Gemini 呀，什么 Leo 呢",
      editedText: "什么 Gemini 呀，什么 Neon 呢",
    });
    assert.equal(asrEn.punctuationOnly, false);
    assert.equal(asrEn.changes.length, 1);
    assert.equal(asrEn.changes[0].kind, "replace");
    assert.equal(asrEn.changes[0].hop, "asr");
    assert.equal(asrEn.changes[0].category, "english_tech");
    assert.equal(asrEn.changes[0].from, "Leo");
    assert.equal(asrEn.changes[0].to, "Neon");

    // 2. 二跳润色漏词（polish_drop）——含无空格中英混排紧邻英文词补回中文
    const drop = analyzeEdit({
      asrText: "帮我检查一下 Gemini 里的配置",
      pastedText: "帮我检查一下配置",
      editedText: "帮我检查一下 Gemini 里的配置",
    });
    assert.equal(drop.changes.length, 1);
    assert.equal(drop.changes[0].kind, "restore");
    assert.equal(drop.changes[0].hop, "polish_drop");
    assert.equal(drop.changes[0].category, "english_tech");
    assert.match(drop.changes[0].to, /Gemini/);

    const tightDrop = analyzeEdit({
      asrText: "帮我检查Gemini里的配置",
      pastedText: "帮我检查Gemini配置",
      editedText: "帮我检查Gemini里的配置",
    });
    assert.equal(tightDrop.changes[0].kind, "restore");
    assert.equal(tightDrop.changes[0].hop, "polish_drop");
    assert.equal(tightDrop.changes[0].to, "里的");

    // 重复词补充（asrText 与 pastedText 频次相同）不得误判为 polish_drop，也无法仅靠文本归因给一跳 ASR
    const dupInsert = analyzeEdit({
      asrText: "今天开会讨论方案",
      pastedText: "今天开会讨论方案",
      editedText: "今天开会今天讨论方案",
    });
    assert.equal(dupInsert.changes[0].hop, "unknown");

    // 3. 二跳润色改错（asr 原本是对的，二跳改坏了）
    const alter = analyzeEdit({
      asrText: "人家肯定知道你是用 Neon 写的",
      pastedText: "人家肯定知道你是用 AI 写的",
      editedText: "人家肯定知道你是用 Neon 写的",
    });
    assert.equal(alter.changes.length, 1);
    assert.equal(alter.changes[0].hop, "polish_alter");
    assert.equal(alter.changes[0].from, "AI");
    assert.equal(alter.changes[0].to, "Neon");

    // 4. 双跳叠加（一跳听成 Leo，二跳瞎改成 AI，用户改成 Neon）
    const both = analyzeEdit({
      asrText: "人家肯定知道你是用 Leo 写的",
      pastedText: "人家肯定知道你是用 AI 写的",
      editedText: "人家肯定知道你是用 Neon 写的",
    });
    assert.equal(both.changes[0].hop, "both");

    // 5. 中文同音/近音词分类
    const homophone = analyzeEdit({
      asrText: "这个电路元的参数要调一下",
      pastedText: "这个电路元的参数要调一下",
      editedText: "这个电流元的参数要调一下",
    });
    assert.equal(homophone.changes[0].category, "chinese_homophone");
    assert.equal(homophone.changes[0].hop, "asr");

    // 6. 数字/版本号分类
    const num = analyzeEdit({
      asrText: "我用 GPT 6.3 改了一下",
      pastedText: "我用 GPT 6.3 改了一下",
      editedText: "我用 GPT 5.3 改了一下",
    });
    assert.equal(num.changes[0].category, "number_unit");

    // 7. 二跳多加字（用户删掉）
    const extra = analyzeEdit({
      asrText: "明天下午开会",
      pastedText: "好的，明天下午开会",
      editedText: "明天下午开会",
    });
    assert.equal(extra.changes[0].kind, "delete");
    assert.equal(extra.changes[0].hop, "polish_extra");

    // 8. 纯标点微调
    const punct = analyzeEdit({
      asrText: "好的收到",
      pastedText: "好的收到",
      editedText: "好的，收到。",
    });
    assert.equal(punct.punctuationOnly, true);
    assert.equal(punct.charAccuracy, 1);
    assert.equal(punct.changes[0].category, "punctuation");
  });

  it("persists JSONL, deduplicates updates by audioId, excludes missed from denominator, and summarizes diagnostics", () => {
    const file = tempFile();
    const log = openQualityLog(file);
    const now = new Date("2026-12-12T12:00:00.000Z");

    // 3 句免改、1 句一跳错英文词（多次编辑同一 audioId 只算 1 句）、1 句润色漏词、1 句未读到输入框
    log.record({
      audioId: "c1",
      status: "clean",
      pastedText: "今天天气不错",
      asrText: "今天天气不错",
      app: "Antigravity.exe",
      route: "local:qwen3-asr-1.7b-q8->deepseek/deepseek-flash",
      ts: "2026-12-12T11:00:00.000Z",
    });
    log.record({
      audioId: "c2",
      status: "clean",
      pastedText: "这个接口速度很快",
      asrText: "这个接口速度很快",
      app: "Antigravity.exe",
      ts: "2026-12-12T11:05:00.000Z",
    });
    log.record({
      audioId: "c3",
      status: "clean",
      pastedText: "十天前的一条老记录",
      asrText: "十天前的一条老记录",
      app: "Antigravity.exe",
      ts: "2026-12-01T10:00:00.000Z",
    });
    // 同一 audioId 两次编辑：先改了一半，再改完整；只应按最后一版计 1 句
    log.record({
      audioId: "e1",
      status: "edited",
      asrText: "什么 Gemini 呀，什么 Leo 呢",
      pastedText: "什么 Gemini 呀，什么 Leo 呢",
      editedText: "什么 Gemini 呀，什么 Neo 呢",
      app: "Antigravity.exe",
      ts: "2026-12-12T11:10:00.000Z",
    });
    log.record({
      audioId: "e1",
      status: "edited",
      asrText: "什么 Gemini 呀，什么 Leo 呢",
      pastedText: "什么 Gemini 呀，什么 Leo 呢",
      editedText: "什么 Gemini 呀，什么 Neon 呢",
      app: "Antigravity.exe",
      ts: "2026-12-12T11:10:04.000Z",
    });
    log.record({
      audioId: "e2",
      status: "edited",
      asrText: "帮我检查一下 Gemini 里的配置",
      pastedText: "帮我检查一下配置",
      editedText: "帮我检查一下 Gemini 里的配置",
      app: "Antigravity.exe",
      ts: "2026-12-12T11:20:00.000Z",
    });
    log.record({
      audioId: "m1",
      status: "missed",
      app: "Weixin.exe",
      ts: "2026-12-12T11:25:00.000Z",
    });

    const report = log.report({ now });
    assert.equal(report.logPath, file);

    // 全部：tracked=5 (c1,c2,c3,e1,e2)，missed=1，clean=3，edited=2
    assert.equal(report.periods.total.tracked, 5);
    assert.equal(report.periods.total.missed, 1);
    assert.equal(report.periods.total.clean, 3);
    assert.equal(report.periods.total.edited, 2);
    assert.equal(report.periods.total.exactRate, 0.6);
    assert.equal(report.periods.total.byHop.asr, 1);
    assert.equal(report.periods.total.byHop.polish_drop, 1);
    assert.equal(report.periods.total.byCategory[0].id, "english_tech");
    assert.equal(report.periods.total.byCategory[0].count, 2);
    assert.deepEqual(
      report.periods.total.topMistakes.map((m) => m.to),
      ["Gemini 里的", "Neon"],
    );
    assert.equal(report.periods.total.diagnosis.topCategory, "english_tech");

    // 近 7 天：排除 12-01 的 c3 → tracked=4, clean=2, edited=2
    assert.equal(report.periods.week.tracked, 4);
    assert.equal(report.periods.week.clean, 2);
    assert.equal(report.periods.week.edited, 2);
    assert.equal(report.periods.today.tracked, 4);

    // 坏行容错：向文件追加一行损坏 JSON 不影响读取
    writeFileSync(file, `${"{broken json\n"}`, { flag: "a" });
    const reopened = openQualityLog(file).report({ now });
    assert.equal(reopened.periods.total.tracked, 5);
  });

  it("handles punctuation-only diagnosis, single-hop diagnosis, and large polish omission accuracy denominator", () => {
    const punctLog = openQualityLog(tempFile("punct.jsonl"));
    punctLog.record({
      audioId: "p1",
      status: "edited",
      pastedText: "好的收到",
      editedText: "好的，收到。",
      ts: "2026-12-12T11:00:00.000Z",
    });
    const punctReport = punctLog.report({ now: new Date("2026-12-12T12:00:00.000Z") });
    assert.equal(punctReport.periods.total.diagnosis.state, "punct_only");
    assert.equal(punctReport.periods.total.byCategory[0].share, 1);

    // 单跳模式（无 asrText）>= 5 句时走 analyzed_single_hop，不输出 0%
    const singleLog = openQualityLog(tempFile("single.jsonl"));
    for (let i = 0; i < 4; i += 1) {
      singleLog.record({
        audioId: `s-clean-${i}`,
        status: "clean",
        pastedText: "今天测试一下",
        ts: "2026-12-12T11:00:00.000Z",
      });
    }
    singleLog.record({
      audioId: "s-edit-1",
      status: "edited",
      pastedText: "用 Leo 写",
      editedText: "用 Neon 写",
      ts: "2026-12-12T11:10:00.000Z",
    });
    const singleReport = singleLog.report({ now: new Date("2026-12-12T12:00:00.000Z") });
    assert.equal(singleReport.periods.total.diagnosis.state, "analyzed_single_hop");

    // 整理漏掉大段话时，汇总 charAccuracy 分母取 max(pastedLen, editedLen)，不会误截成 0
    const bigDropLog = openQualityLog(tempFile("big-drop.jsonl"));
    bigDropLog.record({
      audioId: "d1",
      status: "edited",
      asrText: "这个方案不错但是后面还有三个关键限制需要补充",
      pastedText: "这个方案不错",
      editedText: "这个方案不错，但是后面还有三个关键限制需要补充",
      ts: "2026-12-12T11:00:00.000Z",
    });
    const bigDropReport = bigDropLog.report({ now: new Date("2026-12-12T12:00:00.000Z") });
    assert.ok(bigDropReport.periods.total.charAccuracy > 0.25);
  });

  it("preserves semantic numeric symbols, avoids blaming ASR for unverified insertions, classifies major rewrites, and respects snippet privacy", () => {
    // 小数点与负号属于数值语义变更，不能算纯标点或 100% 准确率
    const neg = analyzeEdit({ pastedText: "温度是5度", editedText: "温度是-5度", asrText: "温度是5度" });
    assert.equal(neg.punctuationOnly, false);
    assert.equal(neg.editDist, 1);
    assert.equal(neg.changes[0].category, "number_unit");
    assert.equal(neg.changes[0].to, "-5");

    const dec = analyzeEdit({ pastedText: "付15元", editedText: "付1.5元", asrText: "付15元" });
    assert.equal(dec.punctuationOnly, false);
    assert.equal(dec.editDist, 1);
    assert.equal(dec.changes[0].category, "number_unit");
    assert.equal(dec.changes[0].from, "15");
    assert.equal(dec.changes[0].to, "1.5");

    // 用户主动补充新词与漏识别无法仅凭文本区分，记为 unknown 而非自动归因给 asr
    const userAdd = analyzeEdit({ pastedText: "请检查文档", editedText: "请仔细检查文档", asrText: "请检查文档" });
    assert.equal(userAdd.changes[0].kind, "restore");
    assert.equal(userAdd.changes[0].hop, "unknown");

    // 大幅重写应显式归类为 major_rewrite，防止外层将其误记为免改 clean
    assert.deepEqual(classifyObservedEdit("", "今天开会", "明天取消"), { status: "major_rewrite" });

    // storeSnippets=false 时仅保留聚合指标，不落盘原文/手改文本片段，并输出样本覆盖率
    const file = tempFile("privacy.jsonl");
    const log = openQualityLog(file);
    const saved = log.record({
      audioId: "priv-1",
      status: "edited",
      pastedText: "付15元",
      editedText: "付1.5元",
      asrText: "付15元",
      storeSnippets: false,
      ts: "2026-12-12T11:00:00.000Z",
    });
    assert.equal("pastedText" in saved, false);
    assert.equal("editedText" in saved, false);
    assert.equal("asrText" in saved, false);
    log.record({
      audioId: "priv-2",
      status: "missed",
      reason: "major_rewrite",
      ts: "2026-12-12T11:05:00.000Z",
    });
    const report = log.report({ now: new Date("2026-12-12T12:00:00.000Z") });
    assert.equal(report.periods.total.coverageRate, 0.5);
    assert.ok(report.periods.total.editRate > 0);
  });
});
