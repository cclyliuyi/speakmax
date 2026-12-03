// 为公众号方法论复盘文章生成 4 张高清（2x DPI）信息图：
// 1. fig1-friis-vs-twohop.png — 射频级联噪声系数（Friis 公式）vs 两跳语音识别链路
// 2. fig2-decoupled-architecture.png — 两跳级联解耦 + 自适应热词注入 + Prompt Cache 架构图
// 3. fig3-bilingual-accuracy-showcase.png — 真实脱敏中英混排口述识别与耗时/缓存实测展示
// 4. fig4-methodology-transfer.png — 电子信息方法论向 AI 系统工程迁移对照图
//
// 用法：.\node_modules\.bin\electron scripts/dev/render-article-images.mjs

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow } from "electron";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const OUT_DIR = join(ROOT, "docs", "articles", "images");
mkdirSync(OUT_DIR, { recursive: true });

app.commandLine.appendSwitch("force-device-scale-factor", "2");

const BASE_CSS = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1120px;
    background: #FAF9F6;
    color: #0F172A;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .canvas {
    width: 1120px;
    padding: 40px 44px 38px;
    background:
      radial-gradient(circle at 92% 6%, rgba(79, 70, 229, 0.06), transparent 36%),
      radial-gradient(circle at 8% 92%, rgba(5, 150, 105, 0.05), transparent 36%),
      #FAF9F6;
  }
  .eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #4F46E5;
    background: rgba(79, 70, 229, 0.08);
    border: 1px solid rgba(79, 70, 229, 0.18);
    padding: 5px 12px;
    border-radius: 999px;
    margin-bottom: 14px;
  }
  .title {
    font-size: 28px;
    font-weight: 800;
    line-height: 1.28;
    letter-spacing: -0.02em;
    color: #0F172A;
    margin-bottom: 8px;
  }
  .subtitle {
    font-size: 15px;
    line-height: 1.6;
    color: #475569;
    margin-bottom: 26px;
  }
  .card {
    background: #FFFFFF;
    border: 1px solid #E2E8F0;
    border-radius: 16px;
    box-shadow: 0 4px 20px rgba(15, 23, 42, 0.04);
  }
  .mono {
    font-family: "JetBrains Mono", "Cascadia Code", "Consolas", "SFMono-Regular", monospace;
  }
  .footer-note {
    margin-top: 20px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 12.5px;
    color: #64748B;
    border-top: 1px dashed #CBD5E1;
    padding-top: 14px;
  }
  .badge {
    display: inline-block;
    font-size: 11.5px;
    font-weight: 700;
    padding: 3px 9px;
    border-radius: 6px;
  }
  .badge-indigo { background: #EEF2FF; color: #4338CA; border: 1px solid #C7D2FE; }
  .badge-emerald { background: #ECFDF5; color: #047857; border: 1px solid #A7F3D0; }
  .badge-amber { background: #FFFBEB; color: #B45309; border: 1px solid #FDE68A; }
  .badge-rose { background: #FFF1F2; color: #BE123C; border: 1px solid #FECDD3; }
  .badge-slate { background: #F1F5F9; color: #334155; border: 1px solid #CBD5E1; }
`;

const PAGES = [
  {
    name: "fig1-friis-vs-twohop.png",
    html: `
      <div class="canvas">
        <div class="eyebrow">FIG 01 · CASCADE BOTTLENECK PRINCIPLE</div>
        <div class="title">为什么第二跳的大模型救不回第一跳的失真？</div>
        <div class="subtitle">从射频通信级联噪声系数（Friis 公式）看「端侧小模型 + 云端大模型」两跳语音链路的本质瓶颈</div>

        <div class="card" style="padding: 24px 26px; margin-bottom: 18px;">
          <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:16px;">
            <div style="display:flex; align-items:center; gap:10px;">
              <span class="badge badge-indigo">电子信息 / 射频系统</span>
              <span style="font-size:17px; font-weight:700;">级联接收机链路：首级噪声系数主导系统极限</span>
            </div>
            <div class="mono" style="font-size:15px; font-weight:700; color:#4338CA; background:#EEF2FF; padding:6px 14px; border-radius:8px;">
              F_total = F₁ + (F₂ - 1) / G₁
            </div>
          </div>

          <div style="display:grid; grid-template-columns: 1fr 48px 1.2fr 48px 1.2fr 48px 1.15fr; align-items:center; gap:6px;">
            <div style="background:#F8FAFC; border:1px solid #CBD5E1; border-radius:12px; padding:14px; text-align:center;">
              <div style="font-size:12px; color:#64748B; font-weight:600;">微弱输入信号</div>
              <div style="font-size:15px; font-weight:700; margin-top:4px;">天线接收电磁波</div>
            </div>
            <div style="text-align:center; font-size:22px; color:#64748B; font-weight:700;">→</div>
            <div style="background:#FFF1F2; border:1.5px solid #FDA4AF; border-radius:12px; padding:14px;">
              <div style="font-size:12px; color:#BE123C; font-weight:700;">第一级（决定上限）</div>
              <div style="font-size:15px; font-weight:800; margin-top:3px;">LNA 低噪声放大 / 滤波</div>
              <div style="font-size:12.5px; color:#881337; margin-top:5px;">若首级 F₁ 恶化、带外干扰未滤除，信噪比永久受损</div>
            </div>
            <div style="text-align:center; font-size:22px; color:#64748B; font-weight:700;">→</div>
            <div style="background:#F8FAFC; border:1px solid #CBD5E1; border-radius:12px; padding:14px;">
              <div style="font-size:12px; color:#475569; font-weight:700;">第二级（被 ÷ G₁ 衰减）</div>
              <div style="font-size:15px; font-weight:800; margin-top:3px;">后级混频 / 基带解调</div>
              <div style="font-size:12.5px; color:#475569; margin-top:5px;">只能处理前端送来的失真信号，无法无中生有还原</div>
            </div>
            <div style="text-align:center; font-size:22px; color:#64748B; font-weight:700;">→</div>
            <div style="background:#FFFBEB; border:1px solid #FCD34D; border-radius:12px; padding:14px; text-align:center;">
              <div style="font-size:12px; color:#B45309; font-weight:700;">链路结论</div>
              <div style="font-size:14px; font-weight:700; color:#78350F; margin-top:4px;">前端丢了 SNR<br/>后端再强也白搭</div>
            </div>
          </div>
        </div>

        <div style="display:grid; grid-template-columns: 1fr 1fr; gap:18px;">
          <div class="card" style="padding:22px 24px; border-color:#FECDD3; background:linear-gradient(180deg, #FFFBFB 0%, #FFFFFF 100%);">
            <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:12px;">
              <span class="badge badge-rose">传统朴素两跳（信息不可逆丢失）</span>
              <span style="font-size:12.5px; color:#BE123C; font-weight:700;">❌ 常见翻车现场</span>
            </div>
            <div style="font-size:14.5px; color:#334155; line-height:1.7;">
              <div style="background:#F8FAFC; border-radius:10px; padding:11px 14px; margin-bottom:10px; border:1px solid #E2E8F0;">
                <span style="color:#64748B; font-size:12.5px;">用户原话：</span>
                <div style="font-weight:700; color:#0F172A; margin-top:2px;">「把 <span style="color:#4F46E5;">KaTeX</span> 渲染和 <span style="color:#4F46E5;">Prompt Cache</span> 查一下」</div>
              </div>
              <div style="background:#FFF1F2; border-radius:10px; padding:11px 14px; margin-bottom:10px; border:1px solid #FECDD3;">
                <span style="color:#BE123C; font-size:12.5px; font-weight:700;">Hop 1（无自适应注入的本地小 ASR）：</span>
                <div style="font-weight:700; color:#881337; margin-top:2px;">「把 <span style="text-decoration:underline;">卡泰克斯</span> 渲染和 <span style="text-decoration:underline;">胖扑开吃</span> 查一下」</div>
                <div style="font-size:12px; color:#9F1239; margin-top:4px;">声学特征已被丢弃，仅剩错误汉字传给下一级</div>
              </div>
              <div style="background:#F8FAFC; border-radius:10px; padding:11px 14px; border:1px solid #E2E8F0;">
                <span style="color:#64748B; font-size:12.5px;">Hop 2（DeepSeek 等云端大模型）：</span>
                <div style="font-weight:700; color:#475569; margin-top:2px;">面对「胖扑开吃」，只看文字极难逆推回技术词</div>
              </div>
            </div>
          </div>

          <div class="card" style="padding:22px 24px; border-color:#A7F3D0; background:linear-gradient(180deg, #F7FEFB 0%, #FFFFFF 100%);">
            <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:12px;">
              <span class="badge badge-emerald">SpeakMax 方法论改造（首级保真）</span>
              <span style="font-size:12.5px; color:#047857; font-weight:700;">✓ 从源头守住信噪比</span>
            </div>
            <div style="font-size:14.5px; color:#334155; line-height:1.7;">
              <div style="background:#ECFDF5; border-radius:10px; padding:11px 14px; margin-bottom:10px; border:1px solid #A7F3D0;">
                <span style="color:#047857; font-size:12.5px; font-weight:700;">Step 1｜开口瞬间动态自适应滤波：</span>
                <div style="color:#065F46; margin-top:2px;">捕捉窗口标题 + 光标周围词元 + 历史纠错词，将 <span class="mono" style="font-weight:700;">KaTeX / Prompt Cache</span> 实时推入有限 ASR 热词窗</div>
              </div>
              <div style="background:#F8FAFC; border-radius:10px; padding:11px 14px; margin-bottom:10px; border:1px solid #E2E8F0;">
                <span style="color:#4338CA; font-size:12.5px; font-weight:700;">Hop 1 输出（端侧 ASR 声学偏置成功）：</span>
                <div style="font-weight:700; color:#0F172A; margin-top:2px;">「把 <span style="color:#059669;">KaTeX</span> 渲染和 <span style="color:#059669;">Prompt Cache</span> 查一下」</div>
              </div>
              <div style="background:#EEF2FF; border-radius:10px; padding:11px 14px; border:1px solid #C7D2FE;">
                <span style="color:#4338CA; font-size:12.5px; font-weight:700;">Hop 2（静态词典前缀命中 Prompt Cache）：</span>
                <div style="color:#312E81; margin-top:2px;">轻装顺滑标点、去口头禅，<strong>75%+ 缓存命中</strong>极速贴字</div>
              </div>
            </div>
          </div>
        </div>

        <div class="footer-note">
          <span>核心洞察：在多级级联系统里，把优化精力砸在「第一跳的信号保真」上，收益远高于指望「第二跳强行脑补」。</span>
          <span class="mono">SpeakMax Engineering Notes · Fig 01</span>
        </div>
      </div>
    `,
  },
  {
    name: "fig2-decoupled-architecture.png",
    html: `
      <div class="canvas">
        <div class="eyebrow">FIG 02 · CASCADED DECOUPLING & ADAPTIVE INJECTION</div>
        <div class="title">两跳级联解耦：动态留给 ASR，静态留给 Prompt Cache</div>
        <div class="subtitle">第一跳（800–1200 字窄窗口）实时自适应聚焦当前会话；第二跳保持词典前缀绝对稳定以最大化缓存命中</div>

        <div style="display:grid; grid-template-columns: 1.05fr 36px 1.25fr 36px 1.15fr; align-items:stretch; gap:4px;">
          <!-- Left: Context & Dictionary -->
          <div class="card" style="padding:20px; display:flex; flex-direction:column; justify-content:space-between; background:#F8FAFC;">
            <div>
              <div class="badge badge-slate" style="margin-bottom:10px;">输入信号源</div>
              <div style="font-size:17px; font-weight:800; margin-bottom:12px;">上下文与个人词库</div>

              <div style="background:#FFFFFF; border:1px solid #E2E8F0; border-radius:10px; padding:12px; margin-bottom:10px;">
                <div style="font-size:12.5px; font-weight:700; color:#4F46E5; margin-bottom:6px;">实时上下文探针（开口瞬间采样）</div>
                <ul style="font-size:12.5px; color:#334155; line-height:1.65; padding-left:16px;">
                  <li>前台应用名 & 窗口标题</li>
                  <li>光标周边英文 Token & 中文双字切片</li>
                  <li>领域信号（开发 / 射频天线等）</li>
                  <li>历史高频改错目标 <span class="mono">corrections.json</span></li>
                </ul>
              </div>

              <div style="background:#FFFFFF; border:1px solid #E2E8F0; border-radius:10px; padding:12px;">
                <div style="font-size:12.5px; font-weight:700; color:#0F172A; margin-bottom:4px;">个人词典全集 <span class="mono" style="color:#64748B;">vocabulary.json</span></div>
                <div style="font-size:12.5px; color:#475569; line-height:1.6;">
                  数百至上千条人名、术语、中英缩写。<br/>
                  前 <strong style="color:#0F172A;">20</strong> 词为置顶与最新学习词。
                </div>
              </div>
            </div>
            <div style="margin-top:12px; font-size:12px; color:#64748B; background:#EEF2FF; padding:8px 10px; border-radius:8px;">
              类比天线波束赋形：按当前方位动态分配有限热词增益
            </div>
          </div>

          <div style="display:flex; align-items:center; justify-content:center; font-size:24px; font-weight:800; color:#4F46E5;">→</div>

          <!-- Center: Hop 1 -->
          <div class="card" style="padding:20px; border:1.5px solid #818CF8; background:linear-gradient(180deg, #F5F7FF 0%, #FFFFFF 100%); display:flex; flex-direction:column; justify-content:space-between;">
            <div>
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
                <span class="badge badge-indigo">第一跳 · 动态自适应滤波</span>
                <span class="mono" style="font-size:11.5px; color:#4338CA; font-weight:700;">rank.mjs</span>
              </div>
              <div style="font-size:17px; font-weight:800; margin-bottom:10px;">端侧 ASR 物理注入（如 Qwen3-ASR）</div>

              <div style="background:#FFFFFF; border:1px solid #C7D2FE; border-radius:10px; padding:12px; margin-bottom:10px;">
                <div style="font-size:12px; font-weight:700; color:#4338CA; margin-bottom:6px;">有限热词窗预算（约 800–1200 字）</div>
                <div style="display:flex; gap:6px; margin-bottom:8px;">
                  <div style="flex:0 0 38%; background:#4F46E5; color:#FFFFFF; border-radius:7px; padding:8px 10px; font-size:12px; font-weight:700; text-align:center;">
                    前 20 词锁定<br/><span style="font-weight:400; font-size:11px; opacity:0.9;">置顶 + 最新词</span>
                  </div>
                  <div style="flex:1; background:#EEF2FF; color:#312E81; border:1px dashed #6366F1; border-radius:7px; padding:8px 10px; font-size:12px; font-weight:700; text-align:center;">
                    动态打分重排尾部词<br/><span style="font-weight:400; font-size:11px;">上下文命中 +100 / 切片 +30 / 错词 +40</span>
                  </div>
                </div>
                <div style="font-size:12px; color:#475569; line-height:1.55;">
                  把当下最可能说到的专有名词精准塞入窄窗口，规避显存/注意力稀释。
                </div>
              </div>

              <div style="display:flex; justify-content:space-between; font-size:12.5px; color:#0F172A; background:#FFFFFF; border:1px solid #E2E8F0; border-radius:8px; padding:9px 12px;">
                <span>本机声学转写延迟</span>
                <strong class="mono" style="color:#059669;">~0.8–1.1s · $0</strong>
              </div>
            </div>
            <div style="margin-top:12px; font-size:12px; color:#312E81; background:#E0E7FF; padding:8px 10px; border-radius:8px; font-weight:600;">
              动态性全部消化在第一跳：每句话的热词排序实时变化
            </div>
          </div>

          <div style="display:flex; align-items:center; justify-content:center; font-size:24px; font-weight:800; color:#059669;">→</div>

          <!-- Right: Hop 2 -->
          <div class="card" style="padding:20px; border:1.5px solid #34D399; background:linear-gradient(180deg, #F2FBF7 0%, #FFFFFF 100%); display:flex; flex-direction:column; justify-content:space-between;">
            <div>
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
                <span class="badge badge-emerald">第二跳 · 静态稳态前缀</span>
                <span class="mono" style="font-size:11.5px; color:#047857; font-weight:700;">Prompt Cache</span>
              </div>
              <div style="font-size:17px; font-weight:800; margin-bottom:10px;">云端 LLM 润色（如 DeepSeek）</div>

              <div style="background:#FFFFFF; border:1px solid #A7F3D0; border-radius:10px; padding:12px; margin-bottom:10px;">
                <div style="font-size:12px; font-weight:700; color:#047857; margin-bottom:6px;">为什么绝不把重排词典传给 LLM？</div>
                <div style="background:#ECFDF5; border-radius:7px; padding:8px 10px; font-size:12px; color:#065F46; line-height:1.6; margin-bottom:7px;">
                  <strong>System + 原顺序全量词典前缀（保持不变）</strong><br/>
                  → 每次请求稳稳命中服务端 KV Cache
                </div>
                <div style="font-size:12px; color:#475569; line-height:1.55;">
                  若头部词序随每句话乱跳，将导致 100% Cache Miss，TTFT 与费用双双暴涨。
                </div>
              </div>

              <div style="display:flex; justify-content:space-between; font-size:12.5px; color:#0F172A; background:#FFFFFF; border:1px solid #E2E8F0; border-radius:8px; padding:9px 12px;">
                <span>近期会话缓存命中率</span>
                <strong class="mono" style="color:#059669;">75% – 97%</strong>
              </div>
            </div>
            <div style="margin-top:12px; font-size:12px; color:#065F46; background:#D1FAE5; padding:8px 10px; border-radius:8px; font-weight:600;">
              只做轻量去口癖、加标点与残余纠偏，极速上屏
            </div>
          </div>
        </div>

        <!-- Bottom Feedback Loop -->
        <div class="card" style="margin-top:16px; padding:14px 20px; background:#FFFBEB; border-color:#FDE68A; display:flex; align-items:center; justify-content:space-between; gap:18px;">
          <div style="display:flex; align-items:center; gap:12px;">
            <span class="badge badge-amber" style="white-space:nowrap;">闭环自适应反馈</span>
            <span style="font-size:13.5px; color:#78350F; font-weight:600; line-height:1.5;">
              贴字上屏后，短时监听用户的手动改错（兼容 IME 停顿与同音词）→ 自动提炼新术语写入 <span class="mono">vocabulary.json</span>，沉淀「听错 → 改对」映射至 <span class="mono">corrections.json</span>
            </span>
          </div>
          <span style="font-size:13px; font-weight:800; color:#B45309; white-space:nowrap;">反哺下一轮第一跳打分 ↺</span>
        </div>

        <div class="footer-note">
          <span>工程解耦原则：把高频变化隔离在低成本端侧前端，把前缀稳定性留给依赖 KV Cache 的云端推理后端。</span>
          <span class="mono">SpeakMax Engineering Notes · Fig 02</span>
        </div>
      </div>
    `,
  },
  {
    name: "fig3-bilingual-accuracy-showcase.png",
    html: `
      <div class="canvas">
        <div class="eyebrow">FIG 03 · REAL BILINGUAL DICTATION SAMPLES</div>
        <div class="title">真实中英混排口述实测：一次说清，几乎零手动修改</div>
        <div class="subtitle">以下片段均取自日常真实语音记录（已过滤任何敏感信息），由「Qwen3-ASR 1.7B 本机转写 + DeepSeek 润色」两跳流水线直出</div>

        <div style="display:grid; grid-template-columns: 1fr 1fr; gap:16px; margin-bottom:16px;">
          <!-- Sample 1 -->
          <div class="card" style="padding:18px 20px;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
              <span class="badge badge-indigo">长句技术讨论 · 50.9 秒连续口述</span>
              <span class="mono" style="font-size:12px; color:#64748B;">ASR 1.95s + LLM 1.49s · Cache 75.1%</span>
            </div>
            <div style="font-size:14px; line-height:1.75; color:#1E293B; background:#F8FAFC; padding:12px 14px; border-radius:10px; border:1px solid #E2E8F0;">
              「第二阶段的内容里，本地 <mark style="background:#EEF2FF; color:#4338CA; padding:1px 5px; border-radius:4px; font-weight:700;">Markdown</mark> 笔记或者得到笔记是要让我自己去加载一个笔记本，对吧？要能在软件设置里面选一个、授权一个文件夹，然后才去做本地轻量的 <mark style="background:#EEF2FF; color:#4338CA; padding:1px 5px; border-radius:4px; font-weight:700;">Embedding</mark> 模型。不过这样会不会影响我这些笔记？……比如我自己新建了 <mark style="background:#EEF2FF; color:#4338CA; padding:1px 5px; border-radius:4px; font-weight:700;">Obsidian</mark> 的笔记本，里面有很多笔记，你要是都建 <mark style="background:#EEF2FF; color:#4338CA; padding:1px 5px; border-radius:4px; font-weight:700;">Embedding</mark> 会不会有问题？」
            </div>
          </div>

          <!-- Sample 2 -->
          <div class="card" style="padding:18px 20px;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
              <span class="badge badge-emerald">开发工作流指令 · 19.3 秒</span>
              <span class="mono" style="font-size:12px; color:#64748B;">ASR 0.53s + LLM 1.58s · Cache 78.4%</span>
            </div>
            <div style="font-size:14px; line-height:1.75; color:#1E293B; background:#F8FAFC; padding:12px 14px; border-radius:10px; border:1px solid #E2E8F0; margin-bottom:12px;">
              「这个功能还不错，你帮我推送到 <mark style="background:#ECFDF5; color:#047857; padding:1px 5px; border-radius:4px; font-weight:700;">GitHub</mark> 吧，合并到主分支，我觉得没问题了。然后再给我发布一个新的 <mark style="background:#ECFDF5; color:#047857; padding:1px 5px; border-radius:4px; font-weight:700;">exe</mark> 的 <mark style="background:#ECFDF5; color:#047857; padding:1px 5px; border-radius:4px; font-weight:700;">release</mark> 版本」
            </div>
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
              <span class="badge badge-indigo">多模型专有名词 · 18.7 秒</span>
              <span class="mono" style="font-size:12px; color:#64748B;">ASR 0.57s + LLM 0.93s · 总耗时 1.50s</span>
            </div>
            <div style="font-size:14px; line-height:1.75; color:#1E293B; background:#F8FAFC; padding:12px 14px; border-radius:10px; border:1px solid #E2E8F0;">
              「现在测试一下本地的这个 <mark style="background:#EEF2FF; color:#4338CA; padding:1px 5px; border-radius:4px; font-weight:700;">1.7B</mark> 的模型，到底能够识别比如谷歌的 <mark style="background:#EEF2FF; color:#4338CA; padding:1px 5px; border-radius:4px; font-weight:700;">Gemini</mark> 模型、<mark style="background:#EEF2FF; color:#4338CA; padding:1px 5px; border-radius:4px; font-weight:700;">ChatGPT</mark> 模型，还有这个 <mark style="background:#EEF2FF; color:#4338CA; padding:1px 5px; border-radius:4px; font-weight:700;">DeepSeek</mark> 模型吧」
            </div>
          </div>
        </div>

        <div class="card" style="padding:18px 20px; margin-bottom:16px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
            <span class="badge badge-amber">跨项目名混排 + 高缓存复用 · 21.2 秒口述原文直出</span>
            <span class="mono" style="font-size:12px; color:#64748B;">ASR 0.87s + LLM 1.45s · Prompt Cache 97.7% (3968 / 4063 tokens)</span>
          </div>
          <div style="font-size:14.5px; line-height:1.75; color:#1E293B; background:#FFFDF7; padding:12px 16px; border-radius:10px; border:1px solid #FDE68A;">
            「这是我基于一个开源项目叫 <mark style="background:#FEF3C7; color:#92400E; padding:1px 5px; border-radius:4px; font-weight:700;">SpeakMore</mark> 改的，它其实也是逆向了 <mark style="background:#FEF3C7; color:#92400E; padding:1px 5px; border-radius:4px; font-weight:700;">Typeless</mark>。现在改完我觉得识别得很准了，特别是你自己把一些常用的词都加进去之后，语音输入会特别准。不准的话你到时候改一下，它会自己加入词库」
          </div>
        </div>

        <!-- Telemetry Summary Bar -->
        <div style="display:grid; grid-template-columns: repeat(4, 1fr); gap:14px;">
          <div class="card" style="padding:14px 16px; text-align:center;">
            <div style="font-size:12px; color:#64748B; font-weight:600;">端侧 ASR 平均耗时</div>
            <div class="mono" style="font-size:24px; font-weight:800; color:#4F46E5; margin-top:4px;">1.10s</div>
            <div style="font-size:11.5px; color:#64748B; margin-top:2px;">Qwen3-ASR 1.7B · 本地 $0</div>
          </div>
          <div class="card" style="padding:14px 16px; text-align:center;">
            <div style="font-size:12px; color:#64748B; font-weight:600;">单次云端润色均价</div>
            <div class="mono" style="font-size:24px; font-weight:800; color:#059669; margin-top:4px;">~0.13 分</div>
            <div style="font-size:11.5px; color:#64748B; margin-top:2px;">DeepSeek API · 约 $0.000175/次</div>
          </div>
          <div class="card" style="padding:14px 16px; text-align:center;">
            <div style="font-size:12px; color:#64748B; font-weight:600;">Prompt Cache 命中</div>
            <div class="mono" style="font-size:24px; font-weight:800; color:#0F172A; margin-top:4px;">75%–97%</div>
            <div style="font-size:11.5px; color:#64748B; margin-top:2px;">近期长上下文稳定复用</div>
          </div>
          <div class="card" style="padding:14px 16px; text-align:center;">
            <div style="font-size:12px; color:#64748B; font-weight:600;">端侧模型隐私与成本</div>
            <div class="mono" style="font-size:24px; font-weight:800; color:#D97706; margin-top:4px;">100% 本地</div>
            <div style="font-size:11.5px; color:#64748B; margin-top:2px;">音频不上传 · 仅文本润色</div>
          </div>
        </div>

        <div class="footer-note">
          <span>数据来源：本机 history.db 真实运行统计（Qwen3-ASR 1.7B n=182、DeepSeek 直连 n=39、近期会话 n=289）</span>
          <span class="mono">SpeakMax Engineering Notes · Fig 03</span>
        </div>
      </div>
    `,
  },
  {
    name: "fig4-methodology-transfer.png",
    html: `
      <div class="canvas">
        <div class="eyebrow">FIG 04 · CROSS-DISCIPLINARY METHODOLOGY MATRIX</div>
        <div class="title">软件只是副产品，跨界方法论迁移才是真壁垒</div>
        <div class="subtitle">四条源自电子信息 / 射频天线工程的底层思考模型，如何一一映射为高准确率 AI 语音系统的工程实现</div>

        <div class="card" style="overflow:hidden;">
          <div style="display:grid; grid-template-columns: 1.05fr 1.2fr 1.35fr; background:#0F172A; color:#F8FAFC; font-size:13px; font-weight:700; padding:13px 22px;">
            <div>电子信息 / 射频原生问题</div>
            <div>抽象出的通用工程方法论</div>
            <div>在 AI 语音系统中的迁移落地</div>
          </div>

          <!-- Row 1 -->
          <div style="display:grid; grid-template-columns: 1.05fr 1.2fr 1.35fr; padding:18px 22px; border-bottom:1px solid #E2E8F0; align-items:center; gap:16px;">
            <div>
              <span class="badge badge-rose" style="margin-bottom:6px;">01 · 级联噪声系数 (Friis)</span>
              <div style="font-size:14.5px; font-weight:700; color:#0F172A;">首级 LNA 噪声决定系统下限</div>
              <div style="font-size:12.5px; color:#64748B; margin-top:3px;">前端信号一旦被噪声淹没，后端基带算法再强也无法还原</div>
            </div>
            <div style="font-size:13.5px; color:#1E293B; line-height:1.6;">
              <strong>守住「第一级信息保真」</strong>：识别并优先解决级联链路中不可逆的信息损失点，而非在下游堆砌算力硬猜
            </div>
            <div style="font-size:13px; color:#334155; background:#F8FAFC; padding:10px 13px; border-radius:9px; border:1px solid #E2E8F0; line-height:1.55;">
              把优化重心从调 Prompt 移回 <strong>Hop 1 端侧 ASR</strong>，防止专有名词在声学解码时被吞成同音错字
            </div>
          </div>

          <!-- Row 2 -->
          <div style="display:grid; grid-template-columns: 1.05fr 1.2fr 1.35fr; padding:18px 22px; border-bottom:1px solid #E2E8F0; align-items:center; gap:16px; background:#FCFDFE;">
            <div>
              <span class="badge badge-indigo" style="margin-bottom:6px;">02 · 自适应空 / 频滤波</span>
              <div style="font-size:14.5px; font-weight:700; color:#0F172A;">相控阵波束指向当前目标</div>
              <div style="font-size:12.5px; color:#64748B; margin-top:3px;">发射/接收增益与通带极其有限，必须实时把能量对准有效方向</div>
            </div>
            <div style="font-size:13.5px; color:#1E293B; line-height:1.6;">
              <strong>受限通道下的「动态上下文聚焦」</strong>：用低成本实时先验信号重排资源，把窄窗口留给当下最高概率对象
            </div>
            <div style="font-size:13px; color:#334155; background:#EEF2FF; padding:10px 13px; border-radius:9px; border:1px solid #C7D2FE; line-height:1.55;">
              在 <span class="mono">800–1200</span> 字 ASR 窄窗内：<strong>前 20 词锁定 + 光标双字切片/窗口标题/历史错词实时打分</strong>
            </div>
          </div>

          <!-- Row 3 -->
          <div style="display:grid; grid-template-columns: 1.05fr 1.2fr 1.35fr; padding:18px 22px; border-bottom:1px solid #E2E8F0; align-items:center; gap:16px;">
            <div>
              <span class="badge badge-emerald" style="margin-bottom:6px;">03 · 各级阻抗与分工解耦</span>
              <div style="font-size:14.5px; font-weight:700; color:#0F172A;">前后端特性不同，绝不混为一谈</div>
              <div style="font-size:12.5px; color:#64748B; margin-top:3px;">让高频可变电路与稳态处理电路各司其职，避免互相拖累</div>
            </div>
            <div style="font-size:13.5px; color:#1E293B; line-height:1.6;">
              <strong>「动静分离」的级联解耦</strong>：把必须高频变化的部分留在前级，把依赖缓存/稳态的部分绝对固化在后级
            </div>
            <div style="font-size:13px; color:#334155; background:#ECFDF5; padding:10px 13px; border-radius:9px; border:1px solid #A7F3D0; line-height:1.55;">
              <strong>Hop 1 动态重排，Hop 2 前缀静态</strong>——既吃满上下文准确率，又保住 <strong>75%–97% Prompt Cache</strong>
            </div>
          </div>

          <!-- Row 4 -->
          <div style="display:grid; grid-template-columns: 1.05fr 1.2fr 1.35fr; padding:18px 22px; align-items:center; gap:16px; background:#FCFDFE;">
            <div>
              <span class="badge badge-amber" style="margin-bottom:6px;">04 · 闭环自适应校准</span>
              <div style="font-size:14.5px; font-weight:700; color:#0F172A;">基于误差信号的自适应迭代</div>
              <div style="font-size:12.5px; color:#64748B; margin-top:3px;">通过观测输出偏差持续微调滤波器权系数（LMS 思想）</div>
            </div>
            <div style="font-size:13.5px; color:#1E293B; line-height:1.6;">
              <strong>零额外操作的「隐式误差反馈」</strong>：把用户正常纠错行为自动转化为系统下一轮的先验权重
            </div>
            <div style="font-size:13px; color:#334155; background:#FFFBEB; padding:10px 13px; border-radius:9px; border:1px solid #FDE68A; line-height:1.55;">
              贴字后短时追踪手动改错，自动沉淀词典与 <span class="mono">corrections.json</span> 映射，<strong>越用越贴合个人语境</strong>
            </div>
          </div>
        </div>

        <div class="footer-note">
          <span>在别的领域用本专业的方法论解决真实难题，是检验「真学会了」还是「只背了概念」的最好试金石。</span>
          <span class="mono">SpeakMax Engineering Notes · Fig 04</span>
        </div>
      </div>
    `,
  },
];

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1120,
    height: 900,
    useContentSize: true,
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
    },
  });

  try {
    for (const page of PAGES) {
      const fullHtml = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><style>${BASE_CSS}</style></head><body>${page.html}</body></html>`;
      await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(fullHtml)}`);
      const height = await win.webContents.executeJavaScript(
        "Math.ceil(document.querySelector('.canvas').getBoundingClientRect().height)",
      );
      win.setContentSize(1120, height);
      await win.webContents.executeJavaScript(
        "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))",
      );
      await new Promise((r) => setTimeout(r, 150));
      const image = await win.webContents.capturePage();
      const outPath = join(OUT_DIR, page.name);
      writeFileSync(outPath, image.toPNG());
      console.log(`Generated ${page.name} (1120x${height} @2x)`);
    }
  } finally {
    win.destroy();
    app.exit(0);
  }
});
