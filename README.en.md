<div align="center">
  <img src="assets/icon.svg" width="88" height="88" alt="SpeakMax Logo" />
  <h1>SpeakMax</h1>
  <p><strong>AI Voice Dictation &amp; Ambient Memory Desktop Companion</strong></p>
  <p>
    Press a hotkey, speak naturally, and paste polished text directly into any app.<br />
    Featuring cross-time semantic resonance, voice-triggered note lookup, self-learning dictionary, and 5 curated themes.
  </p>
  <p>
    <a href="https://github.com/cclyliuyi/speakmax/releases/tag/v1.0.0"><img src="https://img.shields.io/badge/version-v1.0.0-6366f1?style=flat-square" alt="Version v1.0.0" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-10b981?style=flat-square" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-1e293b?style=flat-square" alt="Windows | macOS" />
  </p>
  <p>
    <a href="README.md">简体中文</a> · <strong>English</strong>
  </p>
</div>

---

<p align="center">
  <img src="docs/screenshots/home-typeless-dark.png" width="49%" alt="SpeakMax Typeless Dark Bento Dashboard" />
  <img src="docs/screenshots/home-typeless-light.png" width="49%" alt="SpeakMax Typeless Light Bento Dashboard" />
</p>

---

## What's New & Core Highlights

Built on a fast, local-first voice input core, **SpeakMax** introduces major upgrades in contextual intelligence, personal knowledge retrieval, and modern desktop aesthetics:

### 1. Ambient Memory Resonance (Cross-Time Semantic Retrieval)
- **Read-Only Note + Dictation Dual Index**: Authorize local Markdown / Obsidian folders for strictly read-only scanning. Indexes stay isolated inside SpeakMax's `memory.db`—your original notes are never modified. Scheduled incremental scans run twice daily (09:00 / 21:00) plus one-click manual rebuilds.
- **Streaming Worker + SQLite WAL**: Vector retrieval across large vaults runs off the main thread in a streaming Worker backed by SQLite WAL mode for stutter-free performance.
- **Silent Pill & Diff Comparison Card**: When a dictation resonates with past voice notes or Markdown documents, a subtle pill appears on the floating bar. Click to inspect highlighted excerpts, full file path tooltips, side-by-side diff insertion, or open the source note directly.
- **Offline & Cloud Embeddings with Tunable Strictness**: Includes **High / Medium (Recommended) / Low** strictness presets, live retrieval testing in Settings, and two vectorization modes (click **Rebuild Index** in Settings after switching models):
  - **Built-in Lightweight Offline Embedding (`local`, Default)**: Zero-download, zero-dependency, and 100% offline—works out of the box for indexing dictation history and small note folders in strict privacy environments, with basic semantic matching capability.
  - **SiliconFlow Free Cloud Embedding (`api`, Recommended)**: For larger Obsidian / Markdown vaults and noticeably higher semantic recall accuracy across paraphrased expressions, switch to Cloud Embedding API under **Settings › Intelligence & Context › Memory Resonance**, set the endpoint to `https://api.siliconflow.cn/v1`, and use SiliconFlow's free OpenAI-compatible `/embeddings` models (such as `BAAI/bge-m3`, `BAAI/bge-large-zh-v1.5`, or `Qwen/Qwen3-Embedding-8B`).

### 2. Voice-Command Note Lookup
- Press the dictation hotkey and speak one of the built-in Chinese trigger patterns below to query your local notes and voice history directly. Matched commands **do not paste into the active text box**—SpeakMax strips filler phrases (such as `有没有 / 关于 / 一下`), verifies at least 2 meaningful characters remain, and pops up the Top 5 memory cards (regular sentences merely mentioning notes will not trigger lookup):
  - **Location-first pattern**: `[filler/请/帮我] + 去 / 到 / 在 + [我的 / 我] + [本地] + 笔记本 / 笔记库 / 笔记 / 知识库 / 历史记录 / 语音记录 / 记录 + [里面 / 里 / 中] + [帮我] + 找 / 查 / 搜 / 找一下 / 查一下 / 搜一下 / 搜索一下 / 检索一下 / 翻一下 / 看看 / 找找 / 查查 / 搜搜 + <query>`
    - Examples: `去笔记里找一下……`, `帮我到知识库里查一下……`, `在历史记录里搜一下……`
  - **Verb-first pattern**: `[filler/请/帮我] + 找 / 查 / 搜 / 找一下 / 查一下 / 搜一下 / 搜索一下 / 检索一下 / 翻一下 / 找找 / 查查 / 搜搜 + [我 / 我的] + [本地] + 笔记本 / 笔记库 / 笔记 / 知识库 / 历史记录 / 语音记录 / 之前记的 / 之前说的 / 以前记的 / 以前说的 + [里面 / 里 / 中] + <query>`
    - Examples: `查一下我笔记里关于……`, `帮我搜一下之前记的……`, `找找以前说的……`
  - Optional leading fillers supported: `哎 / 嗯 / 那个 / 然后 / 对了`, plus polite prefixes: `请 / 麻烦 / 劳驾 / 帮我 / 帮忙 / 你帮我 / 给我 / 先`.

### 3. Cursor Context Awareness, Dynamic Hotword Injection & Auto-Learning Dictionary
- **Live Cursor & Window Context**: Reads surrounding text and the active window title at dictation start to disambiguate names, acronyms, and bilingual terminology (automatically bypassed in Private mode).
- **Dynamic Context-Aware Hotword Injection**: Because on-device ASR models (such as Qwen3-ASR) have a bounded hotword budget, SpeakMax locks your top 20 pinned/recently learned terms and dynamically scores and re-ranks the rest of your personal vocabulary before first-pass ASR using active window titles, cursor-adjacent English tokens and CJK bigrams, domain hints, and historical correction targets (`corrections.json`)—pushing the terms you are most likely to say right now into the ASR hotword window. Meanwhile, the second-pass LLM refiner keeps the original vocabulary order intact to maximize Prompt Cache hit rates.
- **Post-Paste Edit Tracking & Mistake Mapping**: Tracks manual corrections right after pasting—handling IME pauses, backspaces, and Chinese homophones—to learn new terms and persist `"mistake -> target"` correction pairs, complete with pinned entries and large-vocabulary management.

### 4. Qwen3-ASR 1.7B & Persistent Custom Model Workflows
- Supports **Qwen3-ASR 0.6B / 1.7B** on-device transcription for high-accuracy bilingual speech recognition.
- Flexibly route between **Direct** (Gemini / OpenAI), **Local + Refine** (on-device ASR + DeepSeek / Kimi / Zhipu / MiniMax / Bailian / Custom OpenAI-compatible endpoints), and **Private On-Device** pipelines.
- Custom LLM model identifiers persist independently when switching across providers.

### 5. Typeless Minimalist Aesthetics, 5 Themes & Bento Dashboard
- **Typeless Default Theme**: Dual-tuned crisp paper light & obsidian dark palettes with restrained electric indigo highlights, automatically following your OS appearance.
- **4 Agent-Inspired Themes**: **Warm Paper** (Claude-inspired), **Cyber Indigo** (Linear / Raycast), **Pastel Synth** (Catppuccin), and **Neon Terminal** (OpenCode / Warp)—all verified against WCAG AA contrast rules.
- **Bento Grid Home & Redesigned Settings**: Home combines core KPIs, activity heatmap, intelligence/memory overview, spend breakdown, and recent dictations; Settings adds 7 categorized panes, live search filtering, and a visual 5-theme swatch gallery.

<p align="center">
  <img src="docs/screenshots/themes-gallery.png" width="100%" alt="SpeakMax Four Agent Themes Showcase" />
</p>

<p align="center">
  <img src="docs/screenshots/settings-appearance.png" width="49%" alt="SpeakMax Appearance & Theme Picker" />
  <img src="docs/screenshots/settings-intelligence.png" width="49%" alt="SpeakMax Intelligence & Memory Settings" />
</p>

### 6. Native Windows & macOS Experience
- Polished Windows native packaging, UAC clipboard fallback guidance, and single-instance reliability alongside macOS Apple Silicon / Intel native helper support.

---

## Essential Features

| Feature | Description |
| --- | --- |
| **System-Wide Dictation** | Press a global hotkey (default Right `Alt` / Right `Option`) in any app to dictate, clean up filler words, punctuate, and paste at the cursor |
| **Voice Translation** | Speak in your native language and paste translated output directly; switch target languages on the fly from the floating bar |
| **Selection Translation** | Highlight text anywhere and press the lookup shortcut to translate in a crisp floating card |
| **BYOK Privacy First** | API keys are encrypted locally using OS key storage inside `~/.speakmax`—no proxy servers or telemetry |
| **Engine Routing Canvas** | Visual tree canvas comparing latency, cost, dictionary support, and local footprint across providers |
| **Full CLI (`speakmax`)** | Manage everything from the terminal: `speakmax start/stop/status/theme/mode/model/key/dict/history/move/uninstall` |

<p align="center">
  <img src="docs/screenshots/engine-canvas.png" width="90%" alt="SpeakMax Engine Routing Canvas" />
</p>

---

## Download & Quick Install (Recommended)

Supports automatic version checks & updates via [GitHub Releases](https://github.com/cclyliuyi/speakmax/releases/latest) while preserving all settings and `~/.speakmax` data:

- **Windows (x86_64 / 64-bit Installer `.exe`)**: [SpeakMax-Setup-x64.exe](https://github.com/cclyliuyi/speakmax/releases/latest/download/SpeakMax-Setup-x64.exe)

```powershell
# Windows (PowerShell one-liner)
irm https://github.com/cclyliuyi/speakmax/releases/latest/download/install.ps1 | iex
```

```bash
# macOS (Apple Silicon / Intel)
curl -fsSL https://github.com/cclyliuyi/speakmax/releases/latest/download/install.sh | bash
```

---

## Quick Start (From Source)

> Prerequisites: Node.js `^22.13.0 || >=23.4.0`

```bash
# 1. Clone the repository
git clone https://github.com/cclyliuyi/speakmax.git
cd speakmax

# 2. Install local dependencies
npm ci

# 3. Start SpeakMax
npm start
```

### Development & Verification

```bash
# Lint & formatting check
npm run lint

# Run unit tests
npm run test:unit

# Build native helper binaries (macOS / Windows)
npm run build:native

# Package desktop app locally
npm run dist
```

### Isolated Storage Layout

SpeakMax stores all settings, encrypted keys, dictionary, history (`history.db`), semantic memory index (`memory.db`), and local models under `~/.speakmax` (override via `SPEAKMAX_HOME` or **Settings › General › Storage location**), completely isolated from `~/.speakmore`.

---

## License & Acknowledgments

- Released under the **[MIT License](LICENSE)** (`Copyright (c) 2026 Zephyr Huang`, `Copyright (c) 2026 MaxFire`).
- SpeakMax is independently evolved and redesigned from **[zephyr4123/speakmore](https://github.com/zephyr4123/speakmore)** (MIT License). Special thanks to Zephyr Huang for the foundational architecture.
