import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import {
  autoSyncSlotKey,
  createMemoryController,
  DEFAULT_AUTO_SYNC_HOURS,
} from "../../../src/app/memory/controller.mjs";

let dir;
let controller;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sm-memory-ctrl-"));
});

afterEach(() => {
  controller?.dispose();
  controller = null;
  rmSync(dir, { recursive: true, force: true });
});

test("离线模式与离线记录绝不向外部向量化 API 发送文本", async () => {
  const externalInputs = [];
  const cloudEmbedder = {
    model: "cloud-embed",
    isLocal: false,
    async embed(text) {
      externalInputs.push(text);
      return { model: "cloud-embed", vec: new Float32Array([1, 0]), isLocal: false };
    },
    async embedBatch(texts) {
      externalInputs.push(...texts);
      return texts.map(() => ({ model: "cloud-embed", vec: new Float32Array([1, 0]), isLocal: false }));
    },
  };

  let privateNow = true;
  controller = createMemoryController({
    dbFile: join(dir, "data", "memory-private.db"),
    isEnabled: () => true,
    isPrivateMode: () => privateNow,
    folders: () => [],
    readHistory: () => [
      {
        id: "p-hist",
        text: "这是一条离线隐私模式产生的长听写内容，字数超过二十五个字但绝对不能发送到外部向量接口",
        createdAt: "2026-12-12T10:00:00.000Z",
        mode: "private",
      },
      {
        id: "n-hist",
        text: "这是一条普通在线模式产生的长听写内容，字数超过二十五个字且允许正常建立云端向量索引",
        createdAt: "2026-12-12T10:05:00.000Z",
        mode: "local",
      },
    ],
    pushCapsule: () => {},
    card: { isOpen: false, show() {}, update() {}, hide() {} },
    paste: async () => ({ ok: true }),
    copy: () => {},
    getEmbedder: () => cloudEmbedder,
  });

  // 离线模式下实时上屏和全量同步：零外部请求
  await controller.onDelivered({
    audioId: "p-live",
    kind: "dictate",
    text: "离线模式下说的一段超过六十个字的隐私内容，绝对不允许通过云端向量化接口发送到外部服务器去。",
    durationSeconds: 5,
    mode: "private",
  });
  await controller.syncAll();
  assert.deepEqual(externalInputs, []);

  // 切回在线模式后同步历史：仅同步非离线记录，离线来源记录依然绝不外发
  privateNow = false;
  await controller.syncAll();
  assert.equal(externalInputs.length, 1);
  assert.match(externalInputs[0], /普通在线模式/);

  // 在线模式下如果收到带 mode: "private" 的补录上屏，也绝不外发
  externalInputs.length = 0;
  await controller.onDelivered({
    audioId: "p-late",
    kind: "dictate",
    text: "这是一条开始于离线模式的滞后听写结果，同样绝对不能发往外部向量接口。",
    durationSeconds: 4,
    mode: "private",
  });
  assert.deepEqual(externalInputs, []);
});

test("完整闭环：上屏撞库推送细胶囊 → 点击展开记忆卡片 → 一键对比差异 → 补充到输入框 → 不相关关闭", async () => {
  const capsules = [];
  const cardViews = [];
  const pasted = [];
  const copied = [];
  let cardOpen = false;

  controller = createMemoryController({
    dbFile: join(dir, "data", "memory.db"),
    isEnabled: () => true,
    folders: () => [],
    readHistory: () => [
      {
        id: "hist-old",
        text: "端侧语音架构必须控制功耗和内存上限，否则笔记本电池续航撑不住，绝对不能常驻大模型",
        createdAt: new Date(Date.now() - 21 * 86400 * 1000).toISOString(),
      },
    ],
    pushCapsule: (payload) => capsules.push(payload),
    card: {
      get isOpen() {
        return cardOpen;
      },
      show(view) {
        cardOpen = true;
        cardViews.push(view);
      },
      update(view) {
        cardViews.push(view);
      },
      hide() {
        cardOpen = false;
      },
    },
    paste: async (text) => {
      pasted.push(text);
      return { ok: true };
    },
    copy: (text) => copied.push(text),
    complete: async () => "1. 延续与共识：端侧架构控制。\n2. 变化：关注冷启动。\n3. 遗漏约束：不能常驻大模型。",
  });

  await controller.syncAll();

  await controller.onDelivered({
    audioId: "cur-1",
    kind: "dictate",
    text: "这次端侧语音架构我想优化一下冷启动耗时，同时注意控制功耗和内存上限以免影响电池续航",
    durationSeconds: 32,
  });

  assert.equal(capsules.length, 1);
  assert.match(capsules[0].summary, /3 周前你也提过类似想法/);

  controller.onBarAction({ action: "open", id: capsules[0].id });
  assert.equal(controller.open, true);
  assert.equal(cardViews.at(-1).hits[0].sourceId, "hist-old");

  await controller.onCardAction("compare");
  assert.equal(cardViews.at(-1).compare.status, "done");
  assert.equal(cardViews.at(-1).compare.mode, "llm");
  assert.match(cardViews.at(-1).compare.text, /不能常驻大模型/);

  await controller.onCardAction("append");
  assert.equal(pasted.length, 1);
  assert.match(pasted[0], /绝对不能常驻大模型/);

  await controller.onCardAction("copy");
  assert.equal(copied.length, 1);

  await controller.onCardAction("dismiss");
  assert.equal(controller.open, false);
});

test("scheduleSync 后台单飞队列并发合并与实时进度上报", async () => {
  const vault = join(dir, "vault");
  mkdirSync(vault, { recursive: true });
  for (let i = 0; i < 4; i++) {
    writeFileSync(
      join(vault, `n-${i}.md`),
      `# 笔记 ${i}\n\n这是一段用于验证后台分片进度回调与非阻塞队列的笔记内容 ${i}。`,
    );
  }
  const progressEvents = [];
  controller = createMemoryController({
    dbFile: join(dir, "data", "memory.db"),
    isEnabled: () => true,
    folders: () => [vault],
    readHistory: () => [],
    pushCapsule: () => {},
    card: { isOpen: false, show() {}, update() {}, hide() {} },
    paste: async () => ({ ok: true }),
    copy: () => {},
    onProgress: (state) => progressEvents.push(state),
  });

  const p1 = controller.scheduleSync({ includeHistory: false });
  const p2 = controller.scheduleSync({ includeHistory: false });
  const result = await Promise.all([p1, p2]);
  assert.equal(result[0].scannedFiles, 4);
  assert.ok(progressEvents.some((e) => e.running === true));
  assert.equal(progressEvents.at(-1).running, false);
  assert.equal(controller.syncState().running, false);
});

test("切换模型 restart=true 立刻中止旧同步并改用新模型；云端报错时显式进入 error 状态", async () => {
  const vault = join(dir, "vault-restart");
  mkdirSync(vault, { recursive: true });
  for (let i = 0; i < 4; i++) {
    writeFileSync(join(vault, `m-${i}.md`), `# 标题 ${i}\n\n验证切换向量模型后立刻中止旧任务并用新模型建索引 ${i}。`);
  }

  let current = {
    model: "old-bad-model",
    isLocal: false,
    async embed() {
      return { model: "old-bad-model", vec: new Float32Array([1, 0]), isLocal: false };
    },
    async embedBatch(texts, opts) {
      await new Promise((resolve) => setTimeout(resolve, 40));
      if (opts?.signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      }
      return texts.map(() => ({ model: "old-bad-model", vec: new Float32Array([1, 0]), isLocal: false }));
    },
  };

  controller = createMemoryController({
    dbFile: join(dir, "data", "memory.db"),
    isEnabled: () => true,
    folders: () => [vault],
    readHistory: () => [],
    pushCapsule: () => {},
    card: { isOpen: false, show() {}, update() {}, hide() {} },
    paste: async () => ({ ok: true }),
    copy: () => {},
    getEmbedder: () => current,
  });

  const firstRun = controller.scheduleSync({ includeHistory: false });
  await new Promise((resolve) => setTimeout(resolve, 15));
  current = {
    model: "Qwen/Qwen3-Embedding-0.6B",
    isLocal: false,
    async embed() {
      return { model: "Qwen/Qwen3-Embedding-0.6B", vec: new Float32Array([0, 1]), isLocal: false };
    },
    async embedBatch(texts) {
      return texts.map(() => ({ model: "Qwen/Qwen3-Embedding-0.6B", vec: new Float32Array([0, 1]), isLocal: false }));
    },
  };
  const restarted = await controller.scheduleSync({ includeHistory: true, restart: true });
  await firstRun;

  assert.equal(restarted.model, "Qwen/Qwen3-Embedding-0.6B");
  assert.equal(controller.syncState().phase, "idle");
  assert.equal(controller.syncState().lastCompleted.model, "Qwen/Qwen3-Embedding-0.6B");
  assert.deepEqual(controller.stats().models, [{ model: "Qwen/Qwen3-Embedding-0.6B", dim: 2, chunks: 4 }]);

  // 云端 400 错误应显式停下并记录到 syncState().error，而不是静默吞错
  writeFileSync(join(vault, "m-new.md"), "# 新增\n\n触发云端模型错误检测的一段长笔记正文内容。");
  current = {
    model: "bad-model",
    isLocal: false,
    async embed() {
      return { model: "bad-model", vec: new Float32Array([1, 0]), isLocal: false };
    },
    async embedBatch() {
      const err = new Error("HTTP 400：Model does not exist.");
      err.status = 400;
      throw err;
    },
  };
  await controller.scheduleSync({ includeHistory: false, restart: true });
  const state = controller.syncState();
  assert.equal(state.running, false);
  assert.equal(state.phase, "error");
  assert.equal(state.model, "bad-model");
  assert.match(state.error, /HTTP 400/);
});

test("autoSyncSlotKey 按本地早晚整点划分窗口并处理跨日跨年边界", () => {
  assert.deepEqual(DEFAULT_AUTO_SYNC_HOURS, [9, 21]);
  assert.equal(autoSyncSlotKey(new Date(2026, 5, 10, 8, 59)), "2026-06-09#21");
  assert.equal(autoSyncSlotKey(new Date(2026, 5, 10, 9, 0)), "2026-06-10#09");
  assert.equal(autoSyncSlotKey(new Date(2026, 5, 10, 15, 30)), "2026-06-10#09");
  assert.equal(autoSyncSlotKey(new Date(2026, 5, 10, 21, 0)), "2026-06-10#21");
  assert.equal(autoSyncSlotKey(new Date(2026, 5, 11, 0, 5)), "2026-06-10#21");
  assert.equal(autoSyncSlotKey(new Date(2026, 0, 1, 2, 0)), "2025-12-31#21");
  assert.equal(autoSyncSlotKey(new Date(2026, 5, 10, 10, 0), []), null);
});

test("autoSync 开启后仅在每天早晚时间点各触发一次增量扫描，不再实时监听目录变动", async () => {
  const vault = join(dir, "vault-schedule");
  mkdirSync(vault, { recursive: true });
  writeFileSync(join(vault, "init.md"), "# 初始\n\n初始已经存在的本地笔记内容段落足够长。");

  let fakeNow = new Date(2026, 5, 10, 8, 50, 0);
  controller = createMemoryController({
    dbFile: join(dir, "data", "memory.db"),
    isEnabled: () => true,
    folders: () => [vault],
    readHistory: () => [],
    pushCapsule: () => {},
    card: { isOpen: false, show() {}, update() {}, hide() {} },
    paste: async () => ({ ok: true }),
    copy: () => {},
    autoSync: true,
    autoSyncHours: [9, 21],
    autoSyncCheckIntervalMs: 20,
    now: () => fakeNow,
  });

  await controller.syncAll();
  assert.equal(controller.stats().noteFiles, 1);

  // 未到早间扫描点，仅新增文件不应实时触发扫描
  writeFileSync(join(vault, "morning.md"), "# 早间新增\n\n这是一篇在早间扫描点之前新建进文件夹里的笔记。");
  fakeNow = new Date(2026, 5, 10, 8, 55, 0);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(controller.stats().noteFiles, 1);

  // 到达早间 09:00 触发一次增量扫描
  fakeNow = new Date(2026, 5, 10, 9, 0, 0);
  const morningDeadline = Date.now() + 2000;
  while (Date.now() < morningDeadline && controller.stats().noteFiles < 2) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(controller.stats().noteFiles, 2);

  // 同一早间窗口（14:00）新增文件不重复扫描
  writeFileSync(join(vault, "afternoon.md"), "# 午后新增\n\n这是一篇在下午新建的笔记，应等待晚间窗口再增量索引。");
  fakeNow = new Date(2026, 5, 10, 14, 0, 0);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(controller.stats().noteFiles, 2);

  // 到达晚间 21:00 触发第二次增量扫描
  fakeNow = new Date(2026, 5, 10, 21, 0, 0);
  const eveningDeadline = Date.now() + 2000;
  while (Date.now() < eveningDeadline && controller.stats().noteFiles < 3) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(controller.stats().noteFiles, 3);

  // 同一晚间窗口（23:30）不再触发额外扫描
  writeFileSync(join(vault, "night.md"), "# 深夜新增\n\n这是一篇深夜新建的笔记，应等待次日早间窗口再增量索引。");
  fakeNow = new Date(2026, 5, 10, 23, 30, 0);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(controller.stats().noteFiles, 3);
});

test("controller.testSearch 返回带 ageLabel 的 Top3 测试结果，空输入或云端失败不静默误报", async () => {
  const vault = join(dir, "vault-test-search");
  mkdirSync(vault, { recursive: true });
  writeFileSync(join(vault, "architecture.md"), "# 语音管线设计\n\n端侧模型需要关注冷启动速度与显存占用上限。");

  controller = createMemoryController({
    dbFile: join(dir, "data", "memory.db"),
    isEnabled: () => true,
    folders: () => [vault],
    readHistory: () => [],
    pushCapsule: () => {},
    card: { isOpen: false, show() {}, update() {}, hide() {} },
    paste: async () => ({ ok: true }),
    copy: () => {},
  });

  await controller.syncAll();

  const empty = await controller.testSearch("   ");
  assert.equal(empty.ok, false);

  const ok = await controller.testSearch("端侧模型冷启动和显存占用");
  assert.equal(ok.ok, true);
  assert.equal(ok.scanned, 1);
  assert.equal(ok.hits.length, 1);
  assert.equal(ok.hits[0].ageLabel, "architecture.md");
});

test("onCardAction('openNote') 仅对本地笔记调用 openFile 并关闭记忆卡片", async () => {
  const vault = join(dir, "vault-open-note");
  mkdirSync(vault, { recursive: true });
  const noteFile = join(vault, "pipeline.md");
  writeFileSync(noteFile, "# 语音管线设计\n\n端侧模型需要关注冷启动速度、功耗限制和显存占用上限。");

  const capsules = [];
  const opened = [];
  let cardOpen = false;

  controller = createMemoryController({
    dbFile: join(dir, "data", "memory.db"),
    isEnabled: () => true,
    folders: () => [vault],
    readHistory: () => [],
    pushCapsule: (p) => capsules.push(p),
    card: {
      get isOpen() {
        return cardOpen;
      },
      show() {
        cardOpen = true;
      },
      update() {},
      hide() {
        cardOpen = false;
      },
    },
    paste: async () => ({ ok: true }),
    copy: () => {},
    openFile: (filePath) => opened.push(filePath),
  });

  await controller.syncAll();
  await controller.onDelivered({
    audioId: "cur-open",
    kind: "dictate",
    text: "这次端侧语音管线设计要兼顾冷启动速度、功耗限制以及显存占用上限",
    durationSeconds: 30,
  });

  assert.equal(capsules.length, 1);
  controller.onBarAction({ action: "open", id: capsules[0].id });
  assert.equal(controller.open, true);

  await controller.onCardAction("openNote");
  assert.deepEqual(opened, [noteFile]);
  assert.equal(controller.open, false);
});

test("onVoiceCommand 识别口令后按方案 A 仅弹出排序后的 Top5 记忆卡片，普通句子返回 handled=false", async () => {
  const vault = join(dir, "vault-voice-cmd");
  mkdirSync(vault, { recursive: true });
  writeFileSync(
    join(vault, "em-antenna.md"),
    "# 电磁空间与天线调研\n\n之前在电磁空间与具身智能方向讨论过超表面天线与波束成形结构。",
  );
  writeFileSync(join(vault, "cooking.md"), "# 烘焙笔记\n\n全麦面包发酵温度控制在二十八度左右。");

  const capsules = [];
  const cardViews = [];
  let cardOpen = false;

  controller = createMemoryController({
    dbFile: join(dir, "data", "memory.db"),
    isEnabled: () => true,
    folders: () => [vault],
    readHistory: () => [],
    pushCapsule: (p) => capsules.push(p),
    card: {
      get isOpen() {
        return cardOpen;
      },
      show(v) {
        cardOpen = true;
        cardViews.push(v);
      },
      update(v) {
        cardViews.push(v);
      },
      hide() {
        cardOpen = false;
      },
    },
    paste: async () => ({ ok: true }),
    copy: () => {},
  });

  await controller.syncAll();

  const normal = await controller.onVoiceCommand({
    audioId: "norm-1",
    text: "我今天把电磁空间与天线笔记重新归档了",
  });
  assert.equal(normal.handled, false);
  assert.equal(controller.open, false);

  const cmd = await controller.onVoiceCommand({
    audioId: "cmd-1",
    text: "去我的笔记里找一下有没有电磁空间、具身智能相关的，当时说过一些天线方面东西的",
  });
  assert.equal(cmd.handled, true);
  assert.ok(cmd.hits >= 1);
  assert.equal(controller.open, true);
  assert.equal(cardViews.at(-1).hits[0].title, "em-antenna.md");
  // 直接弹出记忆卡片并清空胶囊，不贴文字
  assert.equal(capsules.at(-1), null);
});
