import assert from "node:assert/strict";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createTranslator } from "../../src/i18n/index.mjs";
import { openVocabulary, readImportFile, replaceFile } from "../../src/storage/vocabulary.mjs";
import { MAX_IMPORT_BYTES, MAX_TERM_LENGTH, MAX_TERMS } from "../../src/vocabulary/terms.mjs";

const zh = createTranslator("zh-CN");
/** 报错里给人看的那句，按中文翻出来对得上 */
const said = (pattern) => (error) => pattern.test(zh.text(error.problem ?? error.message));

let dir;
let file;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "speakmax-vocabulary-"));
  file = join(dir, "vocabulary.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const stored = () => JSON.parse(readFileSync(file, "utf8"));

test("没有文件就是空词典，不建文件", () => {
  assert.deepEqual(openVocabulary(file).terms(), []);
});

test("加词：规整后加在最前面，存成 { terms: [...] }；新开的一份读到的一样", () => {
  const vocabulary = openVocabulary(file);
  assert.equal(vocabulary.add("  Runzo "), "Runzo");
  vocabulary.add("Claude   Code");
  assert.deepEqual(vocabulary.terms(), ["Claude Code", "Runzo"]);
  assert.deepEqual(stored(), { terms: ["Claude Code", "Runzo"] });
  assert.deepEqual(openVocabulary(file).terms(), ["Claude Code", "Runzo"]);
});

test("加词：空的、太长的、已经有的（大小写不论）说清楚，不改文件", () => {
  const vocabulary = openVocabulary(file);
  vocabulary.add("GitHub");
  assert.throws(() => vocabulary.add("   "), said(/请输入/));
  assert.throws(() => vocabulary.add("x".repeat(MAX_TERM_LENGTH + 1)), said(new RegExp(`${MAX_TERM_LENGTH}`)));
  assert.throws(() => vocabulary.add("github"), said(/GitHub.*已在词典中/));
  assert.deepEqual(stored(), { terms: ["GitHub"] });
});

test("加词：满了就不加，说清上限", () => {
  writeFileSync(file, JSON.stringify({ terms: Array.from({ length: MAX_TERMS }, (_, i) => `t${i}`) }));
  assert.throws(() => openVocabulary(file).add("one more"), said(new RegExp(`${MAX_TERMS}`)));
});

test("改词：位置不变；改成别的已有词算重复；只改大小写可以；原来的词不在了说清楚", () => {
  const vocabulary = openVocabulary(file);
  for (const term of ["c", "b", "a"]) vocabulary.add(term);
  assert.equal(vocabulary.update("b", "Bee"), "Bee");
  assert.deepEqual(vocabulary.terms(), ["a", "Bee", "c"]);
  assert.throws(() => vocabulary.update("Bee", "A"), said(/已在词典中/));
  assert.equal(vocabulary.update("Bee", "BEE"), "BEE");
  assert.throws(() => vocabulary.update("zzz", "y"), said(/zzz/));
});

test("删词：一次删几个，按大小写不论认，回删了几个、哪些本来就不在（原样）", () => {
  const vocabulary = openVocabulary(file);
  for (const term of ["c", "b", "a"]) vocabulary.add(term);
  assert.deepEqual(vocabulary.remove(["A", "c", "nope"]), { removed: 2, missing: ["nope"] });
  assert.deepEqual(vocabulary.terms(), ["b"]);
});

test("learn：新词加到最前面；已在后面的或大小写不同的提到最前面；已在第一位且完全一致的不重写", () => {
  const vocabulary = openVocabulary(file);
  for (const term of ["Carbon", "Opus", "Claude"]) vocabulary.add(term);
  assert.deepEqual(vocabulary.learn("Neon"), { term: "Neon", action: "added" });
  assert.deepEqual(vocabulary.terms(), ["Neon", "Claude", "Opus", "Carbon"]);
  // 已在第一位且完全一致
  assert.deepEqual(vocabulary.learn("Neon"), { term: "Neon", action: "kept" });
  // 排在后面且大小写不同：提到最前并用新写法
  assert.deepEqual(vocabulary.learn("carbon"), { term: "carbon", action: "promoted" });
  assert.deepEqual(vocabulary.terms(), ["carbon", "Neon", "Claude", "Opus"]);
});

test("导入：先预览（去掉词典里已有的），再按文件里的先后加在最前面", () => {
  const vocabulary = openVocabulary(file);
  vocabulary.add("multica");
  const preview = vocabulary.preview("Runzo\nMultica\nAE-PM\nRunzo\n");
  assert.deepEqual(preview.terms, ["Runzo", "AE-PM"]);
  // 已在词典里的、文件里自己重复的分开数
  assert.equal(preview.existing, 1);
  assert.equal(preview.duplicates, 1);
  assert.equal(preview.room, MAX_TERMS - 1);
  assert.equal(vocabulary.importTerms(preview.terms), 2);
  assert.deepEqual(vocabulary.terms(), ["Runzo", "AE-PM", "multica"]);
});

test("导入：超出上限的整批不导，说清还能加几个；导入时又有重复的（两次导入之间加过）跳过", () => {
  const vocabulary = openVocabulary(file);
  writeFileSync(file, JSON.stringify({ terms: Array.from({ length: MAX_TERMS - 1 }, (_, i) => `t${i}`) }));
  assert.throws(() => vocabulary.importTerms(["x", "y"]), said(/还能添加 1 个/));
  assert.equal(vocabulary.importTerms(["t0", "x"]), 1);
});

test("别处改了文件（命令行、手改）下一次读就是新的；手改的词照样规整、去重，空的丢掉", () => {
  const vocabulary = openVocabulary(file);
  vocabulary.add("a");
  writeFileSync(file, JSON.stringify({ terms: ["  Runzo ", "runzo", "", "埋点"] }));
  assert.deepEqual(vocabulary.terms(), ["Runzo", "埋点"]);
});

test("文件坏了照实报错，说是哪个文件；不当成空词典、也不覆盖它", () => {
  writeFileSync(file, "{ not json");
  const vocabulary = openVocabulary(file);
  assert.throws(() => vocabulary.terms(), said(/vocabulary\.json/));
  assert.throws(() => vocabulary.add("a"), said(/vocabulary\.json/));
  assert.equal(readFileSync(file, "utf8"), "{ not json");
  writeFileSync(file, JSON.stringify({ terms: "a,b" }));
  assert.throws(() => openVocabulary(file).terms(), said(/vocabulary\.json/));
});

// ---------- 2026-10-19 对抗审查后补的 ----------

test("写是原子的：先写临时文件再换上去，不留临时文件；只有自己读得了", () => {
  const vocabulary = openVocabulary(file);
  vocabulary.add("Runzo");
  assert.deepEqual(readdirSync(dir), ["vocabulary.json"]);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("手改的文件开头带 BOM 也认；写坏了的报格式不对，报错里不带文件内容（这句话会进日志）", () => {
  writeFileSync(file, `\uFEFF${JSON.stringify({ terms: ["埋点"] })}`);
  assert.deepEqual(openVocabulary(file).terms(), ["埋点"]);
  writeFileSync(file, '{"terms": ["张三的秘密项目",]}');
  assert.throws(
    () => openVocabulary(file).terms(),
    (error) =>
      said(/格式不对/)(error) && !JSON.stringify(error.problem).includes("秘密") && !error.message.includes("秘密"),
  );
});

test("改词典之前重新读文件，不看缓存：别处在同一时刻改了（修改时间、大小都一样）也不会被冲掉", () => {
  const app = openVocabulary(file);
  app.add("abc");
  assert.deepEqual(app.terms(), ["abc"]);
  const when = statSync(file).mtime;
  openVocabulary(file).update("abc", "abd");
  utimesSync(file, when, when);
  app.add("xyz");
  assert.deepEqual(openVocabulary(file).terms(), ["xyz", "abd"]);
});

test("手改到超过上限：还能加的是 0，不是负数；加词照实说满了", () => {
  writeFileSync(file, JSON.stringify({ terms: Array.from({ length: MAX_TERMS + 5 }, (_, i) => `t${i}`) }));
  const vocabulary = openVocabulary(file);
  assert.equal(vocabulary.preview("new").room, 0);
  assert.throws(() => vocabulary.add("new"), said(/已满/));
  assert.throws(() => vocabulary.importTerms(["new"]), said(/还能添加 0 个/));
});

test("写不进去（没有权限）报成一句人话，说是哪个文件", {
  skip: process.platform === "win32" || process.getuid?.() === 0,
}, () => {
  const vocabulary = openVocabulary(file);
  vocabulary.add("a");
  chmodSync(dir, 0o500);
  try {
    assert.throws(() => vocabulary.add("b"), said(/写不进词典文件 .*vocabulary\.json：没有权限/));
  } finally {
    chmodSync(dir, 0o700);
  }
});

test("换上新文件：Windows 上目标正被别的程序开着（EPERM、EACCES、EBUSY）隔一会儿再试；别的错误、别的系统不重试", () => {
  /** 按给的错误代码依次失败，用完了就成功 */
  const failing = (...codes) => {
    const calls = [];
    const rename = (from, to) => {
      calls.push([from, to]);
      const code = codes.shift();
      if (code) throw Object.assign(new Error(code), { code });
    };
    return { calls, rename };
  };
  const waits = [0, 0, 0];

  let attempt = failing("EPERM", "EBUSY");
  replaceFile("tmp", "target", { rename: attempt.rename, platform: "win32", waits });
  assert.deepEqual(attempt.calls, [
    ["tmp", "target"],
    ["tmp", "target"],
    ["tmp", "target"],
  ]);

  // 一直被拒：等完了照原样抛出，交给上面报成"写不进去"
  attempt = failing("EACCES", "EACCES", "EACCES", "EACCES", "EACCES");
  assert.throws(() => replaceFile("tmp", "target", { rename: attempt.rename, platform: "win32", waits }), {
    code: "EACCES",
  });
  assert.equal(attempt.calls.length, waits.length + 1);

  attempt = failing("ENOENT");
  assert.throws(() => replaceFile("tmp", "target", { rename: attempt.rename, platform: "win32", waits }), {
    code: "ENOENT",
  });
  assert.equal(attempt.calls.length, 1);

  // macOS、Linux 上的 EPERM 就是没有权限，等也没用
  attempt = failing("EPERM");
  assert.throws(() => replaceFile("tmp", "target", { rename: attempt.rename, platform: "darwin", waits }), {
    code: "EPERM",
  });
  assert.equal(attempt.calls.length, 1);
});

test("读要导入的文件：UTF-8、带 BOM 的 UTF-16、GBK 都认；不是文本、太大、读不出都说清是哪个文件", async () => {
  const at = (name, bytes) => {
    const path = join(dir, name);
    writeFileSync(path, bytes);
    return path;
  };
  assert.equal(await readImportFile(at("u8.csv", "埋点\n")), "埋点\n");
  assert.equal(
    await readImportFile(at("le.txt", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("埋点", "utf16le")]))),
    "埋点",
  );
  // "埋点" 的 GBK：C2F1 B5E3
  assert.equal(await readImportFile(at("gbk.csv", Buffer.from([0xc2, 0xf1, 0xb5, 0xe3]))), "埋点");
  await assert.rejects(
    readImportFile(at("bin.csv", Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 1]))),
    said(/不是文本文件/),
  );
  await assert.rejects(readImportFile(at("big.csv", Buffer.alloc(MAX_IMPORT_BYTES + 1, 0x61))), said(/文件过大/));
  await assert.rejects(readImportFile(join(dir, "nope.csv")), said(/读不出 .*nope\.csv：文件不存在/));
});

test("stableTerms：add / learn / importTerms 始终保持只追加顺序，提权旧词不打乱二跳缓存前缀且重启后仍稳定", () => {
  const vocabulary = openVocabulary(file);
  vocabulary.add("Runzo");
  vocabulary.add("Claude Code");
  vocabulary.add("Anthropic");
  assert.deepEqual(vocabulary.terms(), ["Anthropic", "Claude Code", "Runzo"]);
  assert.deepEqual(vocabulary.stableTerms(), ["Runzo", "Claude Code", "Anthropic"]);
  // 仅顺序追加时无需额外字段，保持原有 JSON 结构完全兼容
  assert.deepEqual(stored(), { terms: ["Anthropic", "Claude Code", "Runzo"] });

  // 把排在末尾的旧词提权到第一位：一跳 terms() 变了，二跳 stableTerms() 绝对不动
  assert.deepEqual(vocabulary.learn("Runzo"), { term: "Runzo", action: "promoted" });
  assert.deepEqual(vocabulary.terms(), ["Runzo", "Anthropic", "Claude Code"]);
  assert.deepEqual(vocabulary.stableTerms(), ["Runzo", "Claude Code", "Anthropic"]);
  assert.deepEqual(openVocabulary(file).stableTerms(), ["Runzo", "Claude Code", "Anthropic"]);

  // 学到全新词或批量导入：追加到 stableTerms 尾部，已有前缀零位移
  assert.deepEqual(vocabulary.learn("Neon"), { term: "Neon", action: "added" });
  vocabulary.importTerms(["Kymeta", "Haiku"]);
  assert.deepEqual(vocabulary.stableTerms(), ["Runzo", "Claude Code", "Anthropic", "Neon", "Kymeta", "Haiku"]);

  // 改写与删除在两份视图同步生效
  vocabulary.update("Claude Code", "claude-code");
  assert.deepEqual(vocabulary.stableTerms(), ["Runzo", "claude-code", "Anthropic", "Neon", "Kymeta", "Haiku"]);
  vocabulary.remove(["Anthropic", "Neon"]);
  assert.deepEqual(vocabulary.stableTerms(), ["Runzo", "claude-code", "Kymeta", "Haiku"]);
});

test("recordAffinity：按应用与窗口标题自动累计专有词领域亲和度，删词时同步清理", () => {
  const vocabulary = openVocabulary(file);
  vocabulary.add("冠状动脉");
  vocabulary.add("阿司匹林");
  vocabulary.recordAffinity(["冠状动脉", "不在词典里的词"], {
    app: "HISClient.exe",
    title: "心内科门诊病历 - 张三",
  });
  const snap = openVocabulary(file).affinity();
  assert.ok(snap.冠状动脉);
  assert.equal(snap.不在词典里的词, undefined);
  assert.ok(snap.冠状动脉["app:hisclient"] >= 1);

  vocabulary.remove(["冠状动脉"]);
  assert.equal(openVocabulary(file).affinity().冠状动脉, undefined);
});

test("autoTerms：手动 add/import 保持纯 { terms } 兼容；learn 新词记入 auto，提权手动词不改变其手动身份，update/remove 同步", () => {
  const vocabulary = openVocabulary(file);
  vocabulary.add("ManualOne");
  vocabulary.importTerms(["ManualTwo"]);
  assert.deepEqual(vocabulary.autoTerms(), []);
  assert.deepEqual(stored(), { terms: ["ManualTwo", "ManualOne"] });

  // 自动学习新词记入 auto
  assert.deepEqual(vocabulary.learn("AutoOne"), { term: "AutoOne", action: "added" });
  assert.deepEqual(vocabulary.autoTerms(), ["AutoOne"]);
  assert.deepEqual(openVocabulary(file).autoTerms(), ["AutoOne"]);

  // 对手动词调用 learn 提权：保留其手动身份，stableTerms 前缀不动
  const stableBefore = vocabulary.stableTerms();
  assert.deepEqual(vocabulary.learn("ManualOne"), { term: "ManualOne", action: "promoted" });
  assert.deepEqual(vocabulary.autoTerms(), ["AutoOne"]);
  assert.deepEqual(vocabulary.stableTerms(), stableBefore);

  // 对 auto 词执行手动 update：仍同步更新 auto 键与写法（不丢弃或转正手动）
  vocabulary.update("AutoOne", "AutoRenamed");
  assert.deepEqual(vocabulary.autoTerms(), ["AutoRenamed"]);

  // 重新导入同名手动词或删除时清除 auto 标记
  vocabulary.remove(["AutoRenamed"]);
  assert.deepEqual(vocabulary.autoTerms(), []);
  assert.equal(stored().auto, undefined);
});

test("stageCandidate：普通中文同音词按 audioId 去重累计 2 次转正入 auto，超过 30 天过期自动清理", () => {
  const vocabulary = openVocabulary(file);
  const day0 = Date.parse("2026-12-01T00:00:00.000Z");
  const day1 = Date.parse("2026-12-02T00:00:00.000Z");
  const day40 = Date.parse("2027-01-10T00:00:00.000Z");

  // 首次命中仅进入观察池，不进 terms()
  assert.deepEqual(vocabulary.stageCandidate("次世代", { audioId: "a1", from: "次时代", now: day0 }), {
    term: "次世代",
    action: "staged",
    count: 1,
  });
  assert.deepEqual(vocabulary.terms(), []);
  assert.equal(vocabulary.candidates().length, 1);

  // 同一 audioId 重复调用不累加
  assert.deepEqual(vocabulary.stageCandidate("次世代", { audioId: "a1", from: "次时代", now: day0 }), {
    term: "次世代",
    action: "staged",
    count: 1,
  });
  assert.deepEqual(vocabulary.terms(), []);

  // 第 2 次不同会话命中自动转正，并移出观察池进入 autoTerms 与 stableTerms
  assert.deepEqual(vocabulary.stageCandidate("次世代", { audioId: "a2", from: "次时代", now: day1 }), {
    term: "次世代",
    action: "added",
    count: 2,
    from: "次时代",
  });
  assert.deepEqual(vocabulary.terms(), ["次世代"]);
  assert.deepEqual(vocabulary.autoTerms(), ["次世代"]);
  assert.deepEqual(vocabulary.stableTerms(), ["次世代"]);
  assert.deepEqual(vocabulary.candidates(), []);

  // 另一个词超过 30 天未再命中，会被过期淘汰并重新计数为 1
  assert.deepEqual(vocabulary.stageCandidate("吸波体", { audioId: "b1", from: "细胞", now: day0 }), {
    term: "吸波体",
    action: "staged",
    count: 1,
  });
  assert.deepEqual(openVocabulary(file).stageCandidate("吸波体", { audioId: "b2", from: "细胞", now: day40 }), {
    term: "吸波体",
    action: "staged",
    count: 1,
  });
  assert.deepEqual(openVocabulary(file).terms(), ["次世代"]);

  // 已在词典中且排在后面的手动词：调用 stageCandidate 时无需二次观察，直接提权并保持手动身份
  vocabulary.add("电流元");
  vocabulary.add("前导词");
  assert.deepEqual(vocabulary.terms()[0], "前导词");
  assert.deepEqual(vocabulary.stageCandidate("电流元", { audioId: "p1", from: "电路元", now: day40 }), {
    term: "电流元",
    action: "promoted",
    count: 2,
  });
  assert.equal(vocabulary.terms()[0], "电流元");
  assert.equal(vocabulary.autoTerms().includes("电流元"), false);

  // candidates() 读取时即过滤已超过 30 天的过期项（无需等下一次 stageCandidate）
  vocabulary.stageCandidate("偶极子", { audioId: "exp-1", from: "偶吉子", now: day0 });
  assert.equal(
    openVocabulary(file)
      .candidates(day40)
      .some((c) => c.term === "偶极子"),
    false,
  );

  // 自定义 threshold > 5 时，跨重新读取仍保留足够 audioIds 做去重（不被硬编码 .slice(-5) 截断）
  for (let i = 1; i <= 6; i += 1) {
    assert.deepEqual(
      openVocabulary(file).stageCandidate("谐振器", { audioId: `a${i}`, from: "鞋阵器", now: day40, threshold: 7 }),
      { term: "谐振器", action: "staged", count: i },
    );
  }
  assert.deepEqual(
    openVocabulary(file).stageCandidate("谐振器", { audioId: "a1", from: "鞋阵器", now: day40, threshold: 7 }),
    { term: "谐振器", action: "staged", count: 6 },
  );
});
