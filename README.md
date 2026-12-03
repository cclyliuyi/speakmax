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

## 设计哲学：为什么 SpeakMax 能把「两跳识别」调教得更准？

许多语音输入法或工具在采用「**本机小模型转写（第一跳）+ 云端大模型润色（第二跳）**」架构时，常遇到一个致命痛点：**一旦第一跳把专有名词、中英混排术语听成同音错字，原始声学信息就已经丢失**——第二跳的大模型（如 DeepSeek）只看得到错字文本，根本无从猜出你原本想说什么。

这和电子信息 / 射频通信链路中的 **级联噪声系数（Friis 公式）** 原理如出一辙：**前端第一级的失真与信噪比恶化几乎是不可逆的，后端再强也难以凭空还原被前端淹没的信号**；而在带宽和容量极度受限的前端通道里，天线与射频系统靠的是**自适应空/频滤波**——只让当前方向与频段的目标信号以最高增益通过。

SpeakMax 将这套工程方法论抽象为 **「两跳级联解耦 + 动态空/频自适应热词注入」**：

```mermaid
flowchart LR
    CTX["窗口标题 + 光标周边词元 + 领域特征 + corrections.json"] -->|"动态打分重排 (rank.mjs)"| ASR["第一跳: 本机 ASR (如 Qwen3-ASR)\n前 20 锁定 + 动态热词窗 (800-1200 字)"]
    MIC["麦克风语音"] --> ASR
    ASR -->|"高保真初稿 (专有名词不失真)"| LLM["第二跳: 云端大模型润色 (如 DeepSeek)\n词典前缀保持静态以命中 Prompt Cache"]
    DICT["个人词典全集"] -->|"静态前缀"| LLM
    DICT -->|"前 20 锁定 + 尾部重排"| ASR
    LLM --> OUT["最终精准上屏"]
    OUT -->|"贴字后手动修改追踪"| FB["自学习新词 & 错词映射闭环"]
    FB --> DICT
```

- **第一跳｜端侧 ASR 物理注入（自适应滤波，解决「听得对」）**：
  端侧 ASR 模型（如 Qwen3-ASR）的热词窗口容量极窄（通常仅 `800–1200` 字），全量塞入上千词会触发截断甚至注意力稀释。SpeakMax 在 [`src/vocabulary/rank.mjs`](src/vocabulary/rank.mjs) 中采取 **「前 20 锁定 + 动态上下文打分重排」**：永远锁定前 20 个置顶或最新学到的高频词，同时在开口瞬间提取当前应用/窗口标题、光标周边英文词元与中文双字切片、场景领域（如开发 / 射频等）以及历史高频改错目标词（`corrections.json`），实时计算亲和度把当下最可能说到的专有名词推入有限的 ASR 热词窗口——就像自适应波束赋形一样，把有限增益精准对准当前会话方向。
- **第二跳｜LLM 语义纠偏与 Prompt Cache（动静解耦，解决「算得快、省得多」）**：
  一个容易被忽略的关键工程权衡是：**「第一跳动态变，第二跳大模型词典前缀保持静态稳定」**。DeepSeek、硅基流动等云端大模型 API 高度依赖 **Prompt Cache** 来压低首字延迟（TTFT）与 Token 成本；如果每句话都把动态重排后的词典全量塞给 LLM 头部，会导致每次请求都发生 Cache Miss。SpeakMax 把**动态性**留在第一跳 ASR 的窄窗里，把**静态稳定前缀**留给第二跳 LLM 的长上下文，兼顾了极高识别准确率与极速上屏体验。
- **贴字后自学习闭环（自适应反馈）**：
  贴字上屏后，系统短时追踪你的手动修正，自动提炼新术语并沉淀“听错 → 改对”映射，反哺下一次第一跳打分权重与第二跳纠偏上下文，让词库越用越准。

> **工程启示**：不同领域表象不同，但底层系统规律往往相通。把一门学科里真正吃透的方法论（如级联链路分析、受限信道下的自适应滤波、以及动静分离解耦）迁移到另一个陌生领域去拆解瓶颈，往往比堆砌算力或盲目调参有效得多——这也是验证自己是否真正掌握方法论的最好方式。

---

## 核心亮点与近期演进

SpeakMax 在轻量化系统级语音输入体验之上，围绕「**更懂上下文、更懂你的知识库、更符合现代开发者审美的桌面体验**」完成了全面升级：

### 1. 跨时间语义共振（Ambient Memory Resonance）与笔记本索引
- **历史语音 + 本地笔记双源只读索引**：在「设置 › 智能与记忆 › 跨时间语义共振」开启后，可授权本地 Markdown / Obsidian 笔记目录（支持 `.md` / `.markdown`）。SpeakMax 仅做严格只读扫描，将切片与向量索引保存在自有数据目录（`memory.db`）中，**绝不写入或修改原始笔记目录**；配合每日早晚定时增量扫描（09:00 / 21:00）与手动「重建索引」，让知识库随时可用于事中共振与语音口令查笔记。
- **Worker 流式检索与 SQLite WAL**：大库向量检索运行在独立流式 Worker 线程中，搭配 SQLite WAL 模式，保障检索过程零阻塞、主界面丝滑响应。
- **事中静默唤醒与差异对比卡片**：长段口述上屏后，若与过往口述或笔记存在语义共鸣，悬浮条静默弹出小巧胶囊；点击展开记忆卡片，支持关键词段落定位高亮、悬停显示完整路径、一键对比差异并补充进当前输入框，或直接打开原笔记。
- **默认离线索引与专用 Embedding 扩展（匹配严格度可调）**：提供**高 / 中（推荐）/ 低**三档匹配严格度及设置页实时「测试检索」，支持两类向量化方案：
  - **默认机制（`local`：本机离线轻量模型）**：软件安装后**默认即启用本机零依赖离线向量模型**（`local-hash-v1`，512 维有符号特征哈希 + 中英文概念重叠度混合打分）。它零下载、零显存、完全离线，在**断网或纯本机隐私环境**下开箱即可为历史语音与笔记本建立索引并完成关键词/概念匹配；同时，当外部 Embedding 接口暂时不可用时也会自动回退到本地模型兜底。缺点是跨同义词、换句话表达时的语义泛化能力相对基础。
  - **加载专用 Embedding 模型（`api`：OpenAI 兼容 `/embeddings` 接口）**：如果需要更高的语义理解与跨表达召回准确度（尤其是笔记库较大时），可在「设置 › 智能与记忆 › 跨时间语义共振 › Embedding 向量方式」切换为 **云端 Embedding API（OpenAI 兼容）**，按需接入云端或本机专用向量模型：
    - **云端推荐（硅基流动 SiliconFlow 免费额度）**：API 地址填写 `https://api.siliconflow.cn/v1`，模型名可填 `BAAI/bge-m3`（中英多语推荐）、`BAAI/bge-large-zh-v1.5` 或 `Qwen/Qwen3-Embedding-8B` 等（也兼容 OpenAI `text-embedding-3-small`、百炼等任意标准 `/embeddings` 服务）。
    - **离线加载本机专用 Embedding（Ollama / LM Studio 等）**：若希望**既完全离线又使用真正的神经网络 Embedding 模型**，可在本地运行 Ollama / LM Studio 并拉取 `bge-m3`、`nomic-embed-text` 等向量模型，将 API 地址填为本地兼容端点（如 Ollama：`http://127.0.0.1:11434/v1`）、API Key 任意填写占位字符串（如 `ollama`）即可离线建库。
  - 填写地址、模型名与 Key 后，建议先点「**测试连通性**」确认向量维度正常，再点「**保存配置**」——系统会自动用新模型在后台重新建立笔记本索引（之后也可随时点「**重建索引**」并在下方「**测试检索**」验证命中效果）。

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

## 首次安装后一步步配置指南（推荐流程）

刚在新电脑上安装完 SpeakMax，按下面 6 步设置即可达到最顺手的状态：

1. **完成首次启动引导与系统权限**：
   - **选择数据存储位置**：Windows 在安装向导中选择安装/数据目录（默认 `~/.speakmax`）；macOS 首次从「应用程序」打开时会询问存储目录（本机 ASR 模型约 `0.2–1.6 GB`，系统盘空间紧张可先选到外置盘或大容量分区）。
   - **授权系统权限**：引导流程会自动演示并检测快捷键；**macOS** 需在引导页或「设置 › 权限」中授予 **麦克风**、**输入监控** 与 **辅助功能** 权限（缺辅助功能将无法自动贴字和划词取词）；**Windows** 无需手动额外授权。
2. **在「引擎」页选定语音识别路线并填写 API Key**：
   - **路线 A｜混合模式（推荐日常主力）**：在左侧「引擎 › 语音」选择 **混合** —— 第一跳「转文字」选本机模型 **Qwen3-ASR 0.6B / 1.7B**（软件默认优先走国内魔搭源高速下载）或云端 ASR，第二跳「整理」选 **DeepSeek / Kimi / 智谱 / MiniMax / 百炼 / 自定义兼容服务** 并填入对应 API Key。延迟低、成本极低、中英混排和说话时悬浮条实时预览兼得。
   - **路线 B｜直出模式（免下本机模型）**：保持默认的 **直出**，在 **Gemini** 或 **OpenAI** 中选择型号并填入 API Key，无需下载本地模型即可直接开口使用。
   - **路线 C｜离线模式（纯本机零联网）**：切换到 **离线** 并下载一个本机 ASR 模型（如 Qwen3-ASR），无需任何 API Key，音频与文字全程不离开本机（该模式不支持 LLM 润色与语音翻译）。
   - *小贴士*：可在「设置 › 通用 › 本机模型配置」按机器硬件调整下载源、显卡/CPU 加速以及模型内存驻留策略（`常驻` 或空闲 `1 / 5 / 10 / 30 分钟` 自动释放）。
3. **确认并按习惯调整全局快捷键**：
   - 前往「设置 › 快捷键」确认常用热键，默认键位为：
     - **语音输入**：右 `Alt`（macOS 为右 `Option`）
     - **语音翻译**：右 `Alt + Space`（macOS 为右 `Option + Space`）
     - **划词翻译**：右 `Alt + Enter`（macOS 为右 `Option + Enter`）
     - **取消本次录音/关闭卡片**：`Esc`
   - 若笔记本键盘没有右 `Alt` 键或与其他软件冲突，可点击对应行重新录制更顺手的组合键。
4. **保留智能输入辅助与个人词典**：
   - 建议保持「设置 › 智能与记忆 › 智能输入辅助」中的 **「读取光标周围文字以理解上下文」** 与 **「自动学习修改后的新词入词典」** 开启（默认已开启，纯离线模式下会自动跳过外部上下文读取）。
   - 若日常有固定人名、项目代号或专业英文缩写，可在左侧「词典」页提前批量导入或**置顶**常用词。
5. **开启「跨时间语义共振」并建立笔记本索引（可选但强烈推荐）**：
   - 打开「设置 › 智能与记忆 › 跨时间语义共振」，开启 **「跨时间语义共振（事中唤醒）」** 开关（默认关闭）。
   - 点击 **「授权笔记文件夹…」**，添加你的 Obsidian / 本地 Markdown 笔记目录（严格只读，不修改原文件）。
   - 选择 **Embedding 向量方式**：
     - **离线/省事直接用**：保留默认的 **「本机离线轻量模型」**，无需联网或填 Key 即可开始建索引。
     - **追求更准语义匹配（推荐）**：切换到 **「云端 Embedding API（OpenAI 兼容）」**，例如使用硅基流动免费额度（端点 `https://api.siliconflow.cn/v1`，模型 `BAAI/bge-m3`），或填入本地 Ollama/LM Studio 地址（如 `http://127.0.0.1:11434/v1`）实现离线高精度向量化；随后点 **「测试连通性」** → **「保存配置」**。
   - 等待后台索引完成后，直接在下方 **「测试检索」** 输入一句关键词或想法，确认能正常命中笔记；并按打扰偏好调节 **匹配严格度**（默认 **中（推荐）**）。
6. **按需微调外观、翻译语言与开机自启**：
   - 在「设置 › 翻译」设置语音翻译与划词翻译的默认目标语言；在「设置 › 外观与主题」（或侧边栏快捷入口）切换 5 套主题；在「设置 › 通用」按需开启 **「开机启动」**。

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
