<div align="center">
  <img src="assets/icon.svg" width="88" height="88" alt="SpeakMax Logo" />
  <h1>SpeakMax</h1>
  <p><strong>AI 语音输入与跨时间语义记忆桌面助手</strong></p>
  <p>
    按下热键开口说话，即刻将口述整理润色并贴入当前输入框；<br />
    内置跨时间语义共振、语音口令查笔记、贴字自学习词典与 5 套极客主题。
  </p>
  <p>
    <a href="https://github.com/cclyliuyi/speakmax/releases/tag/v1.0.0"><img src="https://img.shields.io/badge/version-v1.0.0-6366f1?style=flat-square" alt="Version v1.0.0" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-10b981?style=flat-square" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-1e293b?style=flat-square" alt="Windows | macOS" />
  </p>
  <p>
    <strong>简体中文</strong> · <a href="README.en.md">English</a>
  </p>
</div>

---

<p align="center">
  <img src="docs/screenshots/home-typeless-dark.png" width="49%" alt="SpeakMax Typeless 深色 Bento 首页" />
  <img src="docs/screenshots/home-typeless-light.png" width="49%" alt="SpeakMax Typeless 浅色 Bento 首页" />
</p>

---

## 核心亮点与近期演进

SpeakMax 在轻量化系统级语音输入体验之上，围绕「**更懂上下文、更懂你的知识库、更符合现代开发者审美的桌面体验**」完成了全面升级：

### 1. 跨时间语义共振（Ambient Memory Resonance）
- **历史语音 + 本地笔记双源只读检索**：授权本地 Markdown / Obsidian 笔记目录后，仅在 SpeakMax 自有数据目录（`memory.db`）建立轻量向量索引，**绝不写入或修改原始笔记目录**；结合每日早晚定时（09:00 / 21:00）增量扫描与手动重建索引，保持知识库新鲜度。
- **Worker 流式检索与 SQLite WAL**：大库向量检索运行在独立流式 Worker 线程中，搭配 SQLite WAL 模式，保障检索过程零阻塞、主界面丝滑响应。
- **事中静默唤醒与差异对比卡片**：长段口述上屏后，若与过往口述或笔记存在语义共鸣，悬浮条静默弹出小巧胶囊；点击展开记忆卡片，支持关键词段落定位高亮、悬停显示完整路径、一键对比差异并补充进当前输入框，或直接打开原笔记。
- **双模向量化与严格度调节**：提供**高 / 中（推荐）/ 低**三档匹配严格度及设置页实时测试检索，笔记索引支持两种向量化方案（切换后在设置页点击「重建索引」即可生效）：
  - **默认自带简易离线 Embedding 模型（`local`）**：零下载、零依赖、完全离线，开箱即可为历史语音与小型笔记目录建立基础索引，适合纯隐私或无网环境；但语义泛化与跨表达召回能力相对基础。
  - **推荐配置硅基流动（SiliconFlow）免费 Embedding 模型（`api`）**：若笔记库较大或希望获得更精准的中文/多语种语义共振效果，强烈建议在「设置 › 智能与上下文 › 语义共振」中选择云端 Embedding API，端点填写 `https://api.siliconflow.cn/v1`，搭配硅基流动提供的免费向量模型（如 `BAAI/bge-m3`、`BAAI/bge-large-zh-v1.5`、`Qwen/Qwen3-Embedding-8B` 等，兼容 OpenAI `/embeddings`），建索引速度快、零成本且检索召回显著更准。

### 2. 语音口令查笔记
- 按下听写快捷键直接说出以下预设口令结构，系统会**拦截贴字（不写入当前输入框）**，自动剥离“有没有 / 关于 / 一下”等口令套话与衔接虚词，将剩余核心检索词（不少于 2 字）直接送入语义检索并弹出 Top 5 记忆卡片；普通句子顺带提到“我的笔记”不会误触发：
  - **位置优先**：`[语气词/请/帮我] + 去 / 到 / 在 + [我的 / 我] + [本地] + 笔记本 / 笔记库 / 笔记 / 知识库 / 历史记录 / 语音记录 / 记录 + [里面 / 里 / 中] + [帮我] + 找 / 查 / 搜 / 找一下 / 查一下 / 搜一下 / 搜索一下 / 检索一下 / 翻一下 / 看看 / 找找 / 查查 / 搜搜 + 检索内容`
    - 示例：`去笔记里找一下……`、`帮我到知识库里查一下……`、`在历史记录里搜一下……`
  - **动作优先**：`[语气词/请/帮我] + 找 / 查 / 搜 / 找一下 / 查一下 / 搜一下 / 搜索一下 / 检索一下 / 翻一下 / 找找 / 查查 / 搜搜 + [我 / 我的] + [本地] + 笔记本 / 笔记库 / 笔记 / 知识库 / 历史记录 / 语音记录 / 之前记的 / 之前说的 / 以前记的 / 以前说的 + [里面 / 里 / 中] + 检索内容`
    - 示例：`查一下我笔记里关于……`、`帮我搜一下之前记的……`、`找找以前说的……`
  - 可选前置自然语气词：`哎 / 嗯 / 那个 / 然后 / 对了`，以及前置礼貌词：`请 / 麻烦 / 劳驾 / 帮我 / 帮忙 / 你帮我 / 给我 / 先`。

### 3. 光标上下文感知、动态热词注入 & 贴字自学习词典
- **焦点窗口与光标感知**：开口瞬间读取焦点输入框周围文本与前台窗口标题，精准消歧人名、项目术语与中英混排语境（纯本机隐私模式下自动禁用外部读取）。
- **动态上下文热词注入（Dynamic Hotword Injection）**：针对本机 ASR 模型（如 Qwen3-ASR）热词窗口长度受限的问题，第一跳识别前会锁定前 20 个置顶/最新自学习词，同时依据当前窗口标题、光标周边词元（英文词元与中文双字切片）、场景领域与历史高频改错目标词（`corrections.json`），从大容量个人词典中实时动态打分重排，把当下最可能说到的专有名词优先注入 ASR 热词窗口；第二跳润色大模型仍保持原词典前缀稳定以命中 Prompt Cache，完成双重精准纠偏。
- **贴字后纠错追踪与错词映射**：文字贴出后短时观察你的手动修订（兼容 IME 停顿、退格与中英同音词），自动提炼新术语写入个人词典，并沉淀“听错 → 改对”映射，支持词典置顶与大容量词库管理。

### 4. Qwen3-ASR 1.7B 接入与多引擎自由编排
- 支持 **Qwen3-ASR 0.6B / 1.7B** 本机转写模型，兼顾低延迟与高精度中英混排识别。
- 全面支持直出模式（Gemini / OpenAI）、两段式协同（本机转文字 + DeepSeek / Kimi / 智谱 / MiniMax / 百炼 / 自定义兼容服务润色）与**纯本机离线隐私模式**。
- 自定义大模型服务名称与端点参数**独立持久化**，切换其他厂商后再切回无需重填。

### 5. Typeless 极简美学与 5 套 Agent 主题 + Bento 信息看板
- **Typeless 极简默认主题**：采用极简纸感浅白与高对比深曜石双套精调，克制点缀电光靛紫微光，默认跟随系统浅/深色自动切换。
- **4 套年轻人偏爱的 Agent 主题风格**：**暖纸人文（Warm Paper）**、**极客暗夜（Cyber Indigo）**、**潮玩马卡龙（Pastel Synth）**、**终端赛博（Neon Terminal）**，全部通过 WCAG AA 对比度自动校验。
- **Bento Grid 信息看板与全新设置中心**：首页聚合核心听写 KPI、活跃热力图、智能记忆引擎概览、花费趋势与最近听写速览；设置中心提供左侧 7 栏分组、顶部实时搜索过滤与可视化 5 主题色板选择器。

<p align="center">
  <img src="docs/screenshots/themes-gallery.png" width="100%" alt="SpeakMax 四套 Agent 主题对比展示" />
</p>

<p align="center">
  <img src="docs/screenshots/settings-appearance.png" width="49%" alt="SpeakMax 外观与主题设置" />
  <img src="docs/screenshots/settings-intelligence.png" width="49%" alt="SpeakMax 智能与语义共振设置" />
</p>

### 6. Windows 与 macOS 原生双端打磨
- 针对 Windows 优化 UAC 管理员窗口剪贴板兜底提示、本机安装与打包流程、单实例与无边框视觉体验；macOS 原生支持 Apple Silicon / Intel 架构与全局热键监听。

---

## 基础核心能力

| 功能 | 说明 |
| --- | --- |
| **全局语音输入** | 在任意编辑器、浏览器、聊天窗口按下热键（默认右 `Alt` / 右 `Option`）开口即说，自动去除口头禅、纠正标点并分段贴入光标位置 |
| **实时语音翻译** | 按下语音翻译热键直接说出母语，自动整理并译为目标语言贴入；悬浮条胶囊支持单次临时切换语种 |
| **全局划词翻译** | 选中屏幕任意文字按下划词热键，弹出轻量卡片即时翻译，支持多语种切换与一键复制 |
| **BYOK 密钥自管** | 所有 API Key 均经系统安全存储加密保存于本机（`~/.speakmax`），零中转服务器、不经手任何第三方后端 |
| **引擎路由画布** | 直观的树状工作流画布，可视化对比延迟、价格、词典支持度与本机硬件占用 |
| **全功能 CLI (`speakmax`)** | 完整命令行管理：`speakmax start/stop/status/theme/mode/model/key/dict/history/move/uninstall` |

<p align="center">
  <img src="docs/screenshots/engine-canvas.png" width="90%" alt="SpeakMax 引擎路由画布" />
</p>

---

## 下载与一键安装（推荐）

支持从 [GitHub Releases](https://github.com/cclyliuyi/speakmax/releases/latest) 自动检测并更新版本，设置与 `~/.speakmax` 数据保留不丢失：

- **Windows（x86_64 / 64 位直装 `.exe`）**：[SpeakMax-Setup-x64.exe](https://github.com/cclyliuyi/speakmax/releases/latest/download/SpeakMax-Setup-x64.exe)

```powershell
# Windows（PowerShell 一键安装）
irm https://github.com/cclyliuyi/speakmax/releases/latest/download/install.ps1 | iex
```

```bash
# macOS（Apple Silicon / Intel）
curl -fsSL https://github.com/cclyliuyi/speakmax/releases/latest/download/install.sh | bash
```

---

## 快速开始（从源码运行）

> 环境要求：Node.js `^22.13.0 || >=23.4.0`

```bash
# 1. 克隆仓库
git clone https://github.com/cclyliuyi/speakmax.git
cd speakmax

# 2. 安装项目局部依赖
npm ci

# 3. 启动 SpeakMax（CLI 或桌面应用）
npm start
```

### 常用开发与检查命令

```bash
# 代码规范与格式化检查
npm run lint

# 运行单元测试（跨平台核心逻辑、主题对比度、样式规范、i18n 与存储测试）
npm run test:unit

# 编译原生小帮手（macOS / Windows）
npm run build:native

# 本地打包桌面应用
npm run dist
```

### 数据目录与隔离说明

SpeakMax 的配置、加密密钥、词典、历史库（`history.db`）、语义共振索引（`memory.db`）与本机模型统一存放在 `~/.speakmax`（可通过环境变量 `SPEAKMAX_HOME` 或设置中的“存储位置 › 更改”迁移到任意目录），与原版 SpeakMore 的 `.speakmore` 完全隔离、互不干扰。

---

## 开源协议与致谢

- 本项目采用 **[MIT License](LICENSE)** 开源发布（`Copyright (c) 2026 Zephyr Huang`、`Copyright (c) 2026 MaxFire`）。
- SpeakMax 基于优秀的开源项目 **[zephyr4123/speakmore](https://github.com/zephyr4123/speakmore)**（MIT License）进行深度重构与独立演进，向原作者 Zephyr Huang 致以诚挚感谢。
