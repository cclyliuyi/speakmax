<div align="center">
  <img src="assets/icon.svg" width="88" height="88" alt="SpeakMax Logo" />
  <h1>SpeakMax</h1>
  <p><strong>AI Voice Dictation &amp; Ambient Memory Desktop Companion</strong></p>
  <p>
    Press a hotkey, speak naturally, and paste polished text directly into any app.<br />
    Featuring cross-time semantic resonance, voice-triggered note lookup, self-learning dictionary, and 5 curated themes.
  </p>
  <p>
    <a href="https://github.com/cclyliuyi/speakmax"><img src="https://img.shields.io/badge/source-v1.2.0-6366f1?style=flat-square" alt="Source version v1.2.0" /></a>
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

## Top Pick: On-Device ASR + Official DeepSeek API

If you are setting up SpeakMax for the first time, we strongly recommend **Hybrid Mode: on-device `Qwen3-ASR 0.6B / 1.7B` (Hop 1) + official DeepSeek API `deepseek-flash` / `deepseek-v4-pro` (Hop 2)**:

- **Signature Two-Hop Accuracy**: Combines dynamic context hotword injection, dynamic/static Prompt Cache decoupling, and post-paste self-learning to keep proper nouns and bilingual phrasing accurate, complete with live floating-bar preview while speaking.
- **Blazing Fast Response**: Audio is segmented and transcribed locally as you speak; on key release, only text is sent straight to the official DeepSeek API (thinking disabled by default) for snappy turnaround without extra proxy hops.
- **Ultra-Low Cost**: Hop 1 runs free on-device, and Hop 2 sends plain text while keeping the dictionary prefix static for Prompt Cache hits—costing a fraction of a cent per dictation, so heavy daily use stays pennies a day.

**Quick Setup**: After installing, open **Engine › Voice → Hybrid → Transcribe: `Qwen3-ASR` → Refine: `DeepSeek`**, then paste your [DeepSeek API Key](https://platform.deepseek.com/api_keys).

---

## Design Philosophy: Why SpeakMax Makes Two-Hop Recognition Unusually Accurate

Many voice tools that combine a **small on-device ASR model (Hop 1) + a cloud LLM refiner (Hop 2)** hit the same fundamental wall: **once Hop 1 mishears a proper noun or bilingual term as a homophone, the original acoustic signal is gone**—leaving Hop 2 (e.g., DeepSeek) staring at garbled text with no reliable way to guess what you actually meant.

This mirrors **Friis' formula for cascade noise figure** in RF and communications engineering: **front-end distortion and SNR loss are virtually irreversible downstream, no matter how powerful the second stage is**. When front-end channel bandwidth is severely constrained, antennas and RF front-ends rely on **adaptive spatial/frequency filtering**—focusing maximum gain strictly onto the target direction and band of interest.

SpeakMax applies that same systems-engineering discipline as a **Two-Hop Cascaded Decoupling + Adaptive Context Hotword Injection** architecture:

```mermaid
flowchart LR
    CTX["Window title + Cursor tokens/bigrams + Domain hints + corrections.json"] -->|"Dynamic scoring (rank.mjs)"| ASR["Hop 1: On-Device ASR (e.g. Qwen3-ASR)\nTop 20 pinned + Dynamic hotword window"]
    MIC["Voice Input"] --> ASR
    ASR -->|"High-fidelity draft"| LLM["Hop 2: Cloud LLM Refiner (e.g. DeepSeek)\nStatic dictionary prefix for Prompt Cache hits"]
    DICT["Personal Dictionary"] -->|"Static prefix"| LLM
    DICT -->|"Top 20 pinned + Ranked tail"| ASR
    LLM --> OUT["Polished Paste Output"]
    OUT -->|"Post-paste edit tracking"| FB["Self-learning terms & mistake-map feedback"]
    FB --> DICT
```

- **Hop 1 | Physical Injection at On-Device ASR (Adaptive Filtering for Accuracy)**:
  Local ASR models (such as Qwen3-ASR) have a tightly bounded hotword budget (typically `800–1200` characters). Stuffing hundreds of terms into it causes truncation or attention dilution. In [`src/vocabulary/rank.mjs`](src/vocabulary/rank.mjs), SpeakMax locks the **Top 20** pinned or most recently learned terms, and dynamically scores and re-ranks the rest of your personal dictionary at dictation start using the active window title, cursor-adjacent English tokens and CJK bigrams, domain hints, and historical correction targets (`corrections.json`). Just like adaptive beamforming, it steers the narrow ASR hotword window toward the exact terms you are most likely to speak right now.
- **Hop 2 | LLM Semantic Refinement + Prompt Cache (Dynamic/Static Decoupling for Speed & Cost)**:
  A subtle but decisive engineering choice is **keeping dynamism in Hop 1 while keeping the LLM dictionary prefix strictly static in Hop 2**. Cloud LLM APIs (DeepSeek, SiliconFlow, etc.) rely heavily on **Prompt Caching** to slash Time-To-First-Token (TTFT) and token cost; passing a freshly shuffled dictionary to the LLM on every utterance would cause constant Cache Misses. Isolating dynamism to Hop 1 and prefix stability to Hop 2 delivers both sharp term accuracy and snappy output.
- **Closed-Loop Self-Learning Feedback**:
  Right after pasting, SpeakMax observes your manual edits to capture new terminology and persist `"mistake -> target"` mappings, feeding directly back into future Hop 1 ranking and Hop 2 refinement.

> **Engineering Takeaway**: Surface domains differ, yet system principles travel remarkably well. Taking first-principles methodology mastered in one discipline—cascade bottleneck analysis, adaptive filtering under tight bandwidth, and dynamic/static decoupling—and applying it to solve a hard problem in another field is one of the surest ways to build something genuinely better and verify that you truly own the underlying craft.

---

## What's New & Core Highlights

Built on a fast, local-first voice input core, **SpeakMax** introduces major upgrades in contextual intelligence, personal knowledge retrieval, and modern desktop aesthetics:

### 1. Ambient Memory Resonance & Notebook Indexing
- **Read-Only Note + Dictation Dual Index**: Once enabled under **Settings › Intelligence › Ambient Memory Resonance**, you can authorize local Markdown / Obsidian folders (`.md` / `.markdown`). SpeakMax performs strictly read-only scans and stores chunks and vector indexes inside `~/.speakmax/memory.db`—**your original note files are never written to or modified**. Scheduled incremental scans run twice daily (09:00 / 21:00) alongside manual **Rebuild index** triggers, keeping both ambient resurfacing and voice-command note lookup up to date.
- **Streaming Worker + SQLite WAL**: Vector retrieval across large vaults runs off the main thread in a streaming Worker backed by SQLite WAL mode for stutter-free performance.
- **Silent Pill & Diff Comparison Card**: When a dictation resonates with past voice notes or Markdown documents, a subtle pill appears on the floating bar. Click to inspect highlighted excerpts, full file path tooltips, side-by-side diff insertion, or open the source note directly.
- **Default Offline Indexing & Dedicated Embedding Options (with Tunable Threshold)**: Includes **High / Medium (recommended) / Low** match threshold presets and live **Test retrieval** in Settings, supporting two vectorization modes:
  - **Default Built-in Offline Model (`local`)**: Out of the box, SpeakMax uses its zero-download, zero-dependency local vector model (`local-hash-v1`, 512-dim signed feature hashing + CJK/English term overlap scoring). It works **100% offline** in air-gapped or strict privacy environments without configuring any API key, and also acts as an automatic fallback if an external Embedding endpoint is temporarily unreachable. Note that its semantic generalization across paraphrased wording is relatively basic.
  - **Load a Dedicated Embedding Model (`api`, OpenAI-compatible `/embeddings`)**: For large Obsidian / Markdown vaults and significantly stronger semantic recall across paraphrased expressions, switch **Embedding method** to **Cloud Embedding API (OpenAI-compatible)** and connect either a cloud or local dedicated Embedding model:
    - **Cloud (Recommended free option)**: Use SiliconFlow (`https://api.siliconflow.cn/v1`) with free models such as `BAAI/bge-m3` (recommended for bilingual CN/EN), `BAAI/bge-large-zh-v1.5`, or `Qwen/Qwen3-Embedding-8B` (also compatible with OpenAI `text-embedding-3-small`, DashScope/Bailian, etc.).
    - **Dedicated Local Offline Embedding (Ollama / LM Studio, etc.)**: If you want **both 100% offline privacy and neural semantic embeddings**, run Ollama or LM Studio locally with models like `bge-m3` or `nomic-embed-text`, set the API Base URL to your local endpoint (e.g., `http://127.0.0.1:11434/v1` for Ollama), and enter any placeholder string (such as `ollama`) as the API Key.
  - After entering the URL, model name, and key, click **Test connection** to verify vector dimensions, then click **Save settings**—SpeakMax automatically rebuilds your index in the background with the active model (you can also click **Rebuild index** anytime and verify hits via **Test retrieval**).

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
- **Local Transcript Fallback**: Audio is decoded as it arrives, and settled speech segments carry through to polishing. When polishing fails or changes an explicit time or version number, SpeakMax pastes the local transcript. In History, select two-stage rerun and **Polish only the existing text** to skip ASR.
- **Input-Aware Delivery**: With context awareness enabled and a known target, switching Windows windows or macOS apps sends the result to the clipboard. Recent dictations are recalled only for the same identifiable input field after paste acknowledgement.
- **Writing Preferences**: Two-stage dictation learns vocabulary corrections, final punctuation, and paragraph preferences on-device. Review or reset the learned formatting preferences in Settings → Intelligence.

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

## First-Time Setup Guide (Step-by-Step)

After a fresh install on a new machine, follow these 6 steps for the best out-of-the-box experience:

1. **Complete First-Run Onboarding & System Permissions**:
   - **Choose Data Storage Location**: On Windows, pick your install/data directory in the setup wizard (default `~/.speakmax`). On macOS, first launch from *Applications* prompts for your storage folder (on-device ASR models take ~`0.2–1.6 GB`, so choose another drive if your system disk is tight).
   - **Grant OS Permissions**: Onboarding walks through features and tests your shortcuts. On **macOS**, grant **Microphone**, **Input Monitoring**, and **Accessibility** permissions (required for auto-pasting and selection lookup) during onboarding or under **Settings › Permissions**. **Windows** requires no manual permission grants.
2. **Select Your Speech Pipeline & Add an API Key (`Engine` Page)**:
   - **Option A — Hybrid Mode (Top Pick: On-Device ASR + Official DeepSeek API)**: Under **Engine › Voice**, choose **Hybrid**—pick an on-device ASR model such as **Qwen3-ASR 0.6B / 1.7B** (free local transcription, or a cloud ASR) for **Transcribe**, and pair it with the **official DeepSeek API** (very fast direct response with thinking disabled and ultra-low per-dictation cost via Prompt Cache) for **Refine**—or optionally Kimi / Zhipu / MiniMax / Bailian / OpenAI / Custom OpenAI-compatible endpoints. Delivers low latency, minimal cost, strong bilingual accuracy, and live voice-bar preview.
   - **Option B — Direct Mode (Zero Local Model Download)**: Keep the default **Direct** mode, pick a **Gemini** or **OpenAI** model, and enter your API key to start immediately.
   - **Option C — Offline Mode (100% On-Device Privacy)**: Switch to **Offline** and download a local ASR model (e.g., Qwen3-ASR). Requires no API key and sends zero audio or text externally (LLM refinement and voice translation are unavailable in this mode).
   - *Tip*: Adjust model download mirrors, GPU/CPU acceleration, and memory residency (**Always keep loaded** vs idle unload after `1m / 5m / 10m / 30m`) under **Settings › General › On-device models**.
3. **Verify or Customize Global Shortcuts (`Settings › Shortcuts`)**:
   - Default bindings:
     - **Dictate**: Right `Alt` (Right `Option` on macOS)
     - **Voice translation**: Right `Alt + Space` (Right `Option + Space` on macOS)
     - **Selection translation**: Right `Alt + Enter` (Right `Option + Enter` on macOS)
     - **Cancel recording / close card**: `Esc`
   - If your laptop lacks a Right `Alt` key or a combo conflicts with another app, click the binding to record a custom shortcut.
4. **Keep Smart Input & Personal Dictionary Enabled (`Settings › Intelligence › Smart Input`)**:
   - Keep **Read text around cursor for context** and **Auto-learn edits into dictionary** turned on (enabled by default; context reading is automatically bypassed in Offline mode).
   - If you regularly dictate specific names, project codenames, or technical acronyms, import or **pin** them on the **Dictionary** page.
5. **Enable Ambient Memory Resonance & Index Your Notebook (Optional, Recommended)**:
   - Open **Settings › Intelligence › Ambient Memory Resonance** and turn on **Ambient memory resurfacing** (off by default).
   - Click **Authorize folder…** to add your Obsidian / local Markdown folders (strictly read-only).
   - Choose your **Embedding method**:
     - **Zero-setup / Offline**: Keep the default **On-device offline lightweight model**—works immediately with no network or API key.
     - **Higher Semantic Accuracy (Recommended)**: Switch to **Cloud Embedding API (OpenAI-compatible)** using e.g. SiliconFlow's free tier (`https://api.siliconflow.cn/v1` with `BAAI/bge-m3`), or a local Ollama / LM Studio server (`http://127.0.0.1:11434/v1`) for offline neural embeddings. Click **Test connection** → **Save settings**.
   - Once background indexing finishes, run a query under **Test retrieval** to confirm hits and tune **Match threshold** (default **Medium (recommended)**).
6. **Optional Personalization**:
   - Set default target languages for voice and selection translation under **Settings › Translation**, pick from 5 themes under **Settings › Appearance** (or the sidebar theme switcher), and toggle **Launch at login** under **Settings › General**.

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
