// 为 SpeakMax README 生成脱敏演示截图（全部存放在 docs/screenshots/，使用临时目录，不碰真实数据）。
// 用法：.\node_modules\.bin\electron scripts/dev/capture-screenshots.mjs

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, BrowserWindow, ipcMain, nativeTheme } from "electron";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const OUT_DIR = join(ROOT, "docs", "screenshots");
mkdirSync(OUT_DIR, { recursive: true });

const mod = (rel) => import(pathToFileURL(join(ROOT, rel)).href);
const { openHistory } = await mod("src/storage/history.mjs");
const { themeCss } = await mod("src/themes/contract.mjs");
const { findTheme, THEMES } = await mod("src/themes/index.mjs");
const { usageReport } = await mod("src/usage/report.mjs");
const { insights } = await mod("src/usage/insights.mjs");
const { describePlaza, loadPriceBook } = await mod("src/app/model-plaza.mjs");
const { resolveSettings, routeOf } = await mod("src/storage/settings.mjs");
const { MODE_ORDER } = await mod("src/renderer/hub/engine/plaza-view.mjs");
const { ACTIONS, MAX_CHORDS } = await mod("src/hotkeys/actions.mjs");

const VERSION = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
const HUB = { width: 1220, height: 820 };
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

const DEMO_TEXTS = [
  "把今天的跨时间语义共振检索迁到流式 Worker 里，大库场景下主线程完全不卡顿。",
  "周四上午十点同步一下 SpeakMax 1.0 的视觉方案，主推 Typeless 极简风加上四套 Agent 主题。",
  "查一下我上个月记在 Obsidian 里的 Qwen3-ASR 部署注意事项和标点恢复配置。",
  "明天上线前再确认三件事：\n1. Bento 信息看板与热力图数据对齐\n2. 语义共振测试检索延迟\n3. 中英双语 README 与演示截图",
  "贴字后自动学习词典会把误识别的中英混排词条沉淀下来，越用越顺手。",
  "请帮我把这段语音翻译成地道的英文技术文档摘要。",
];

const DEMO_TERMS = [
  "SpeakMax",
  "Qwen3-ASR",
  "Obsidian",
  "BGE-M3",
  "Bento Grid",
  "SQLite WAL",
  "OKLCH",
  "Typeless",
  "Electron",
  "Worker",
];

function seedHistory(history) {
  const now = Date.now();
  let n = 0;
  for (let day = 120; day >= 0; day--) {
    if (day > 16 && (day % 4 === 0 || day % 9 === 2)) continue;
    const count = day === 0 ? 5 : 3 + ((day * 5) % 16);
    for (let i = 0; i < count; i++) {
      const at = new Date(now - day * 86_400_000 - i * 41 * 60_000).toISOString();
      const id = `demo-${n++}`;
      const isTranslate = i % 5 === 4;
      history.addCall({
        purpose: "dictation",
        audioId: id,
        provider: i % 3 === 0 ? "openai" : "gemini",
        model: i % 3 === 0 ? "gpt-audio-mini" : "gemini-3.6-flash",
        inputTokens: 1400,
        audioTokens: 140,
        cachedTokens: 1100,
        outputTokens: 28,
        thinkingTokens: 0,
        costUsd: i % 3 === 0 ? 0.00042 : 0.00024,
        latencyMs: 920 + (i % 4) * 180,
        createdAt: at,
      });
      history.add({
        id,
        status: "completed",
        kind: isTranslate ? "translate" : "dictate",
        refinedText: DEMO_TEXTS[(day + i) % DEMO_TEXTS.length],
        error: null,
        duration: 4.5 + (i % 5) * 3.8,
        audioFile: null,
        createdAt: at,
      });
    }
  }
}

const workDir = mkdtempSync(join(tmpdir(), "speakmax-shots-"));
const history = openHistory(join(workDir, "history.db"));
seedHistory(history);

let currentTheme = findTheme("typeless");
const currentLocale = "zh-CN";
const HOTKEYS = {
  dictate: [["AltRight"]],
  translate: [["AltRight", "Space"]],
  lookup: [["AltRight", "Enter"]],
  cancel: [["Escape"]],
};

const gemini = { id: "gemini", name: "Gemini", keyEnv: "GEMINI_API_KEY", key: "stored" };
const openai = { id: "openai", name: "OpenAI", keyEnv: "OPENAI_API_KEY", key: "stored" };
const deepseek = {
  id: "deepseek",
  name: "DeepSeek",
  keyEnv: "DEEPSEEK_API_KEY",
  key: "stored",
  hasKeyPage: true,
  defaultModel: "deepseek-flash",
  models: ["deepseek-flash", "deepseek-v4-pro"],
};

const ONLY_ENGINE = process.argv.includes("--only=engine");

const settings = resolveSettings({
  file: join(workDir, "none.json"),
  env: {
    SPEAKMAX_MODE: "local",
    SPEAKMAX_TRANSCRIBER: "qwen3-asr-1.7b-q8",
    SPEAKMAX_POLISH: "deepseek/deepseek-flash",
  },
});
const plaza = describePlaza({
  mode: "local",
  chosen: {
    native: settings.model.value,
    transcriber: settings.transcriber.value,
    privateTranscriber: settings.privateTranscriber.value,
    polish: settings.polish.value,
    customUrl: settings.customUrl.value,
    customParams: settings.customParams.value,
  },
  keys: { gemini: "stored", openai: "stored", deepseek: "stored" },
  status: {
    "qwen3-asr-1.7b-q8": { installed: true, download: null, partial: 0, problem: null },
    "qwen3-asr-0.6b-q8": { installed: true, download: null, partial: 0, problem: null },
  },
  chip: "apple-silicon",
  freeBytes: 1e11,
  prices: await loadPriceBook(),
  routes: Object.fromEntries(MODE_ORDER.map((id) => [id, routeOf(settings, id)])),
  presets: [],
  at: new Date(),
});

ipcMain.on("theme:get", (event) => {
  event.returnValue = themeCss(currentTheme);
});
ipcMain.on("locale:get", (event) => {
  event.returnValue = currentLocale;
});
ipcMain.handle("history:list", (_event, filter = {}) => history.list(filter));
ipcMain.handle("usage:report", () => usageReport(history, { now: new Date() }));
ipcMain.handle("insights:get", () => insights(history.dictations(), { now: new Date() }));
ipcMain.handle("app:info", () => ({ version: VERSION, hotkeys: HOTKEYS }));
ipcMain.handle("vocabulary:get", () => ({
  terms: DEMO_TERMS,
  pinned: ["SpeakMax", "Qwen3-ASR"],
  support: { kind: "prompt", limit: null },
}));
ipcMain.handle("setup:get", () => ({
  providerName: "DeepSeek",
  helper: "running",
  key: { state: "ready", source: "stored" },
  permissions: { microphone: "granted", listen: true, trusted: true },
  summary: { ready: true, missing: [], blocker: null, degraded: null },
  hotkeyActions: ACTIONS.map((action) => ({
    id: action.id,
    when: action.when,
    clearable: action.clearable,
    max: MAX_CHORDS,
    chords: HOTKEYS[action.id],
    inEffect: HOTKEYS[action.id],
    defaults: HOTKEYS[action.id],
    problems: [],
    env: null,
  })),
  theme: { value: currentTheme.id, choices: THEMES.map(({ id }) => id) },
  language: { value: "system", locale: currentLocale, choices: ["system", "en", "zh-CN", "zh-TW"] },
  outputScript: { value: "simplified", choices: ["simplified", "traditional-hk", "traditional-tw"] },
  openAtLogin: { supported: true, enabled: true },
  dockIcon: { supported: false, shown: false },
  barHint: { value: "on", source: "default" },
  livePreview: true,
  contextAware: true,
  autoLearn: true,
  memoryResurfacing: true,
  memory: {
    stats: {
      dictations: 318,
      noteFiles: 46,
      noteChunks: 512,
      models: [{ model: "BAAI/bge-m3", count: 512 }],
    },
    folders: ["~/Documents/Obsidian/Knowledge-Base", "~/Projects/SpeakMax/docs"],
    embed: { mode: "api", url: "https://api.siliconflow.cn/v1", model: "BAAI/bge-m3", hasKey: true },
    threshold: { value: "medium", choices: ["high", "medium", "low"] },
    sync: { running: false },
  },
  home: "~/.speakmax",
  version: VERSION,
  provider: deepseek,
  mode: { value: "local", choices: ["native", "local", "private"] },
  native: { model: "gemini/gemini-3.6-flash", providers: [gemini, openai] },
  local: {
    transcriber: "qwen3-asr-1.7b-q8",
    transcribers: [],
    chip: "apple-silicon",
    source: { value: "cn", choices: ["cn", "original"] },
    acceleration: { value: "auto", choices: ["auto", "cpu"] },
    memory: { value: "resident", choices: ["resident", "1m", "5m", "10m", "30m"] },
    polish: "deepseek/deepseek-flash",
    customUrl: "",
    vendors: [deepseek],
  },
  translate: {
    to: ["en", "ja"],
    choices: ["en", "zh-CN", "zh-TW", "ja", "ko", "fr", "de", "es"],
    max: 4,
  },
  lookup: {
    to: "zh-CN",
    choices: ["en", "zh-CN", "zh-TW", "ja", "ko", "fr", "de", "es"],
    model: "deepseek/deepseek-flash",
  },
  localModel: null,
  switchable: true,
  plaza,
}));
ipcMain.handle("setup:set-theme", (_event, themeId) => {
  const next = findTheme(themeId);
  if (next) currentTheme = next;
  return { ok: true };
});
ipcMain.handle("clipboard:write", () => {});

const preload = join(ROOT, "src/preload/preload.cjs");
const hubHtml = join(ROOT, "src/renderer/hub/hub.html");

async function makeGalleryCollage(images) {
  const canvasWin = new BrowserWindow({ width: 1200, height: 820, show: false });
  await canvasWin.loadURL("about:blank");
  const b64s = images.map((img) => img.toPNG().toString("base64"));
  const dataUrl = await canvasWin.webContents.executeJavaScript(`(async () => {
    const imgs = await Promise.all(${JSON.stringify(b64s)}.map((b) => new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = rej;
      i.src = "data:image/png;base64," + b;
    })));
    const w = 960, h = 645, pad = 28;
    const c = document.createElement("canvas");
    c.width = w * 2 + pad * 3;
    c.height = h * 2 + pad * 3;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#0e1018";
    ctx.fillRect(0, 0, c.width, c.height);
    const coords = [
      [pad, pad],
      [w + pad * 2, pad],
      [pad, h + pad * 2],
      [w + pad * 2, h + pad * 2],
    ];
    imgs.forEach((im, idx) => {
      const [x, y] = coords[idx];
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 20);
      ctx.clip();
      ctx.drawImage(im, x, y, w, h);
      ctx.restore();
    });
    return c.toDataURL("image/png");
  })()`);
  canvasWin.destroy();
  return Buffer.from(dataUrl.split(",")[1], "base64");
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    ...HUB,
    useContentSize: true,
    show: false,
    webPreferences: { preload, sandbox: true, contextIsolation: true },
  });
  win.webContents.on("console-message", (_e, level, msg) => {
    if (level >= 2) console.error("[renderer]", msg);
  });
  try {
    if (!ONLY_ENGINE) {
      // 1. Typeless 浅色 & 深色 Bento 首页
      currentTheme = findTheme("typeless");
      nativeTheme.themeSource = "light";
      await win.loadFile(hubHtml);
      await wait(900);
      writeFileSync(join(OUT_DIR, "home-typeless-light.png"), (await win.webContents.capturePage()).toPNG());
      console.log("Saved home-typeless-light.png");

      nativeTheme.themeSource = "dark";
      await win.loadFile(hubHtml);
      await wait(900);
      writeFileSync(join(OUT_DIR, "home-typeless-dark.png"), (await win.webContents.capturePage()).toPNG());
      console.log("Saved home-typeless-dark.png");

      // 2. 4 套 Agent 主题对比拼图
      const themeSamples = [
        { id: "warm-paper", scheme: "light" },
        { id: "cyber-indigo", scheme: "dark" },
        { id: "pastel-synth", scheme: "dark" },
        { id: "neon-terminal", scheme: "dark" },
      ];
      const themeImages = [];
      for (const sample of themeSamples) {
        currentTheme = findTheme(sample.id);
        nativeTheme.themeSource = sample.scheme;
        await win.loadFile(hubHtml);
        await wait(750);
        themeImages.push(await win.webContents.capturePage());
      }
      writeFileSync(join(OUT_DIR, "themes-gallery.png"), await makeGalleryCollage(themeImages));
      console.log("Saved themes-gallery.png");

      const waitReady = () =>
        win.webContents.executeJavaScript(
          "new Promise((resolve) => { const tick = () => document.getElementById('mode-chip')?.children.length ? resolve() : setTimeout(tick, 50); tick(); })",
        );

      // 3. 新设置页：外观与 5 主题选择器（Typeless 深色）
      currentTheme = findTheme("typeless");
      nativeTheme.themeSource = "dark";
      await win.loadFile(hubHtml);
      await waitReady();
      await win.webContents.insertCSS(
        "*, *::before, *::after { animation: none !important; transition: none !important; }",
      );
      await win.webContents.executeJavaScript(`(() => {
        localStorage.setItem("settings.pane", "appearance");
        document.getElementById("open-settings").click();
        document.querySelector('.menu-item[data-pane="appearance"]').click();
        const d = document.getElementById("settings");
        if (d.open) d.close();
        d.show();
        d.style.position = "fixed";
        d.style.inset = "0";
        d.style.margin = "auto";
        d.style.zIndex = "999";
      })()`);
      await wait(500);
      writeFileSync(join(OUT_DIR, "settings-appearance.png"), (await win.webContents.capturePage()).toPNG());
      console.log("Saved settings-appearance.png");

      // 4. 新设置页：智能与跨时间语义共振（Typeless 浅色）
      const intelWin = new BrowserWindow({
        ...HUB,
        useContentSize: true,
        show: false,
        webPreferences: { preload, sandbox: true, contextIsolation: true },
      });
      nativeTheme.themeSource = "light";
      await intelWin.loadFile(hubHtml);
      await intelWin.webContents.executeJavaScript(
        "new Promise((resolve) => { const tick = () => document.getElementById('mode-chip')?.children.length ? resolve() : setTimeout(tick, 50); tick(); })",
      );
      await intelWin.webContents.insertCSS(
        "*, *::before, *::after { animation: none !important; transition: none !important; }",
      );
      const intelState = await intelWin.webContents.executeJavaScript(`(() => {
        localStorage.setItem("settings.pane", "intelligence");
        document.getElementById("open-settings").click();
        document.querySelector('.menu-item[data-pane="intelligence"]').click();
        const d = document.getElementById("settings");
        if (d.open) d.close();
        d.show();
        d.style.position = "fixed";
        d.style.inset = "0";
        d.style.margin = "auto";
        d.style.zIndex = "999";
        const s = getComputedStyle(d);
        const r = d.getBoundingClientRect();
        return { open: d.open, display: s.display, opacity: s.opacity, rect: { x: r.x, y: r.y, w: r.width, h: r.height } };
      })()`);
      console.log("intelState:", intelState);
      intelWin.webContents.invalidate();
      await intelWin.webContents.executeJavaScript(
        "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))",
      );
      await wait(600);
      writeFileSync(join(OUT_DIR, "settings-intelligence.png"), (await intelWin.webContents.capturePage()).toPNG());
      intelWin.destroy();
      console.log("Saved settings-intelligence.png");
    }

    // 5. 引擎路由画布（Typeless 深色，混合模式：Qwen3-ASR 1.7B + DeepSeek）
    currentTheme = findTheme("typeless");
    nativeTheme.themeSource = "dark";
    await win.loadFile(hubHtml, { query: { route: "models" } });
    await wait(900);
    await win.webContents.executeJavaScript("document.getElementById('zoom-fit')?.click()");
    await wait(450);
    writeFileSync(join(OUT_DIR, "engine-canvas.png"), (await win.webContents.capturePage()).toPNG());
    console.log("Saved engine-canvas.png");
  } finally {
    win.destroy();
    history.close();
    rmSync(workDir, { recursive: true, force: true });
    app.exit(0);
  }
});
