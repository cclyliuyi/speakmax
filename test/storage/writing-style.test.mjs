import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as style from "../../src/storage/writing-style.mjs";

test("格式习惯要多次编辑才生效，按场景隔离，重启后还能读取并清除", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sm-writing-style-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "writing-style.json");
  const profile = style.openWritingStyle(file);
  const context = { app: "WeChat.exe", title: "某项目群" };
  for (const audioId of ["one", "one", "one"]) {
    profile.observe({ audioId, context, before: "请更新计划", after: "请更新计划。" });
  }
  assert.equal(profile.forContext(context), null);
  profile.observe({ audioId: "two", context, before: "已经处理", after: "已经处理。" });
  profile.observe({ audioId: "three", context, before: "看到啦", after: "看到啦。" });
  const reopened = style.openWritingStyle(file);
  assert.deepEqual(reopened.forContext(context), { period: "keep" });
  assert.equal(reopened.forContext({ app: "Word.exe", title: "写作.docx" }), null);
  assert.doesNotMatch(readFileSync(file, "utf8"), /某项目群|请更新|已经处理|看到啦/);
  reopened.reset();
  assert.equal(style.openWritingStyle(file).forContext(context), null);
});

test("语义改动不参与风格推断，重复添加段落才成为该场景偏好", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sm-writing-style-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const profile = style.openWritingStyle(join(dir, "writing-style.json"));
  const context = { app: "Obsidian" };
  for (const audioId of ["1", "2", "3"]) {
    profile.observe({ audioId, context, before: "预计明天交付。", after: "我们推迟到下周" });
  }
  assert.equal(profile.forContext(context), null);
  for (const audioId of ["4", "5", "6"]) {
    profile.observe({
      audioId,
      context,
      before: "第一点完善接口。第二点补齐测试",
      after: "第一点完善接口。\n\n第二点补齐测试",
    });
  }
  assert.deepEqual(profile.forContext(context), { paragraphs: "split" });
});
