// 光标上下文的规范化、裁剪、同窗口 3 分钟滚动工作记忆与语域自适应用户消息格式化。
// 所有动态语境、前文记忆、笔记实体与输出风格提示一律只拼进 user 消息，绝不修改 system prompt，100% 保住大模型 Prompt Cache。

export const CONTEXT_LIMITS = Object.freeze({
  app: 120,
  title: 200,
  before: 1500,
  selected: 500,
  after: 500,
  recentItem: 240,
  entityItem: 48,
});

// biome-ignore lint/suspicious/noControlCharactersInRegex: 需要剥除零宽与不可打印控制字符，防止干扰模型或注入分隔符
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
const CLOSING_TAG = /<\/(上下文|原文|识别结果|近期前文|笔记关联词|输出风格)>/g;

const CHAT_APPS =
  /\b(wechat|weixin|wxwork|feishu|lark|dingtalk|slack|discord|telegram|qq|tim|teams|messages|whatsapp)\b|(微信|企微|企业微信|飞书|钉钉)/i;
const MARKDOWN_APPS = /\b(obsidian|typora|logseq|marktext|notion)\b/i;
const CODE_EDITORS = /\b(code|vscode|cursor|windsurf|antigravity|zed|sublime_text|webstorm|pycharm|idea64|clion)\b/i;
const MARKDOWN_TITLE = /\.(md|markdown|mdx)\b/i;
const FORMAL_APPS = /\b(winword|word|wps|pages|outlook|thunderbird|foxmail|mail)\b/i;
const FORMAL_TITLES = /(\.(docx?|rtf)\b|公文|报告|结题|申请书|合同|纪要|实施方案|立项|邮件)/i;

/** 剥除控制字符（保留换行与制表符），并转义闭合边界标签以免文本伪造结构结束。 */
function sanitizeField(value, maxLength, { trim = false, tail = false } = {}) {
  if (typeof value !== "string") return "";
  let clean = value.replace(/\r\n?/g, "\n").replace(CONTROL_CHARS, "").replace(CLOSING_TAG, "<\\/$1>");
  if (trim) clean = clean.trim();
  if (!clean) return "";
  if (clean.length <= maxLength) return clean;
  return tail ? clean.slice(clean.length - maxLength) : clean.slice(0, maxLength);
}

function sanitizeStringList(list, itemMaxChars, maxItems) {
  if (!Array.isArray(list) || list.length === 0) return [];
  const out = [];
  for (const item of list) {
    const clean = sanitizeField(item, itemMaxChars, { trim: true });
    if (clean) {
      out.push(clean);
      if (out.length >= maxItems) break;
    }
  }
  return out;
}

/**
 * 规范化来自原生辅助程序或服务端增强后的上下文载荷。
 * 无任何有效字段时返回 null。
 */
export function normalizeContext(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const app = sanitizeField(raw.app, CONTEXT_LIMITS.app, { trim: true });
  const title = sanitizeField(raw.title, CONTEXT_LIMITS.title, { trim: true });
  const before = sanitizeField(raw.before, CONTEXT_LIMITS.before, { tail: true });
  const selected = sanitizeField(raw.selected, CONTEXT_LIMITS.selected);
  const after = sanitizeField(raw.after, CONTEXT_LIMITS.after);
  const recentDictations = sanitizeStringList(raw.recentDictations, CONTEXT_LIMITS.recentItem, 3);
  const noteEntities = sanitizeStringList(raw.noteEntities, CONTEXT_LIMITS.entityItem, 5);
  const writingStyle = {};
  if (["keep", "drop"].includes(raw.writingStyle?.period)) writingStyle.period = raw.writingStyle.period;
  if (["split", "compact"].includes(raw.writingStyle?.paragraphs))
    writingStyle.paragraphs = raw.writingStyle.paragraphs;
  if (!app && !title && !before && !selected && !after && recentDictations.length === 0 && noteEntities.length === 0) {
    return null;
  }
  const normalized = {};
  if (app) normalized.app = app;
  if (title) normalized.title = title;
  if (before) normalized.before = before;
  if (selected) normalized.selected = selected;
  if (after) normalized.after = after;
  if (Number.isSafeInteger(raw.window) && raw.window > 0) normalized.window = raw.window;
  if (typeof raw.fieldId === "string" && raw.fieldId.length > 0 && raw.fieldId.length <= 384) {
    normalized.fieldId = raw.fieldId;
  }
  if (recentDictations.length > 0) normalized.recentDictations = recentDictations;
  if (noteEntities.length > 0) normalized.noteEntities = noteEntities;
  if (Object.keys(writingStyle).length > 0) normalized.writingStyle = writingStyle;
  return normalized;
}

/**
 * 把规范化后的光标上下文渲染为只进 user turn 的参考块。
 * 没有基础窗口/光标字段时返回空字符串。
 */
export function formatContextBlock(context) {
  const ctx = normalizeContext(context);
  if (!ctx || (!ctx.app && !ctx.title && !ctx.selected && !ctx.before && !ctx.after)) return "";
  const lines = ["<上下文>"];
  if (ctx.app) lines.push(`应用：${ctx.app}`);
  if (ctx.title) lines.push(`窗口：${ctx.title}`);
  if (ctx.selected) lines.push(`当前选中文字：\n${ctx.selected}`);
  if (ctx.before) lines.push(`光标前文字：\n${ctx.before}`);
  if (ctx.after) lines.push(`光标后文字：\n${ctx.after}`);
  lines.push("</上下文>");
  return lines.join("\n");
}

/**
 * 根据前台进程名与窗口标题推断当前应用语域：
 * - "chat"     即时通讯/群聊（保留自然口语与紧凑单行短句）
 * - "markdown" Markdown 笔记/代码仓库文档（允许原生 Markdown 列表与反引号代码标识）
 * - "formal"   Word / 邮件 / 公文报告（适度收敛零碎口语词为得体书面语）
 * - null       通用输入场景（沿用默认纯文本规则，不增加额外提示 token）
 * @param {object | null | undefined} context
 * @returns {"chat" | "markdown" | "formal" | null}
 */
export function detectOutputRegister(context) {
  if (!context || typeof context !== "object") return null;
  const app = String(context.app ?? "").trim();
  const title = String(context.title ?? "").trim();
  if (!app && !title) return null;

  const appBase = app.split(/[\\/]/).pop() ?? app;
  if (CHAT_APPS.test(appBase) || CHAT_APPS.test(title)) return "chat";
  if (MARKDOWN_APPS.test(appBase) || (CODE_EDITORS.test(appBase) && MARKDOWN_TITLE.test(title))) {
    return "markdown";
  }
  if (!CODE_EDITORS.test(appBase) && (FORMAL_APPS.test(appBase) || FORMAL_TITLES.test(title))) {
    return "formal";
  }
  return null;
}

const REGISTER_STYLE_HINTS = Object.freeze({
  chat: "当前处于即时聊天窗口：保持自然轻松的日常口语语气，短内容优先单行输出，除非明确列举多项事务否则不强行拆成编号列表。",
  formal:
    "当前处于正式文档/邮件编辑场景：适度收敛零碎随意的口语词（如“啥”“咋”“搞一下”可顺滑整理为得体书面表达），保持逻辑严谨、层次清晰。",
  markdown:
    "当前正在编辑 Markdown 笔记或技术文档：允许使用原生 Markdown 列表格式，技术标识符、命令、文件名与短代码符号可用行内反引号包裹。",
});

/**
 * 渲染仅注入 user 消息的增强语境块（同窗口 3 分钟滚动前文、笔记库事中专有词、应用语域风格提示）。
 * 100% 不触碰 system prompt，零破缓存风险。
 * @param {object | null | undefined} context
 * @param {{ includeStyle?: boolean }} [options]
 * @returns {string[]}
 */
export function formatExtraContextBlocks(context, { includeStyle = true } = {}) {
  const ctx = normalizeContext(context);
  if (!ctx) return [];
  const blocks = [];

  if (ctx.recentDictations && ctx.recentDictations.length > 0) {
    const lines = [
      "<近期前文>",
      "同一窗口 3 分钟内刚输入的前文（仅供跨句指代消歧、术语统一与列表续接参考，绝不能复述或输出）：",
      ...ctx.recentDictations.map((entry) => `- ${entry}`),
      "</近期前文>",
    ];
    blocks.push(lines.join("\n"));
  }

  if (ctx.noteEntities && ctx.noteEntities.length > 0) {
    blocks.push(
      `<笔记关联词>\n用户本地笔记库中与当前话题相关的专有词汇/标题（若原文出现同音或近音错词，优先按此标准写法修正）：\n${ctx.noteEntities.map((e) => `- ${e}`).join("\n")}\n</笔记关联词>`,
    );
  }

  if (includeStyle) {
    const register = detectOutputRegister(ctx);
    if (register && REGISTER_STYLE_HINTS[register]) {
      blocks.push(`<输出风格>\n${REGISTER_STYLE_HINTS[register]}\n</输出风格>`);
    }
    if (ctx.writingStyle) {
      const cues = {
        keep: "保留陈述句的句末句号。",
        drop: "省略最终陈述句的句号，保留问号和感叹号。",
        split: "多句话转换到新主题时分段。",
        compact: "相关的句子放在同一段，优先紧凑表达。",
      };
      const learned = [cues[ctx.writingStyle.period], cues[ctx.writingStyle.paragraphs]].filter(Boolean).join("");
      blocks.push(`<输出风格>\n以下是用户反复确认的写作偏好，优先于默认格式。${learned}\n</输出风格>`);
    }
  }

  return blocks;
}

function fieldKeyOf(context) {
  if (!Number.isSafeInteger(context?.window) || context.window <= 0 || !context.fieldId) return null;
  const app = String(context.app ?? "")
    .trim()
    .split(/[\\/]/)
    .pop()
    ?.toLowerCase();
  const title = String(context.title ?? "").trim();
  if (!app && !title) return null;
  return JSON.stringify([app, title, context.window, context.fieldId]);
}

/**
 * 确认投递后为同一输入控件保存最近两条前文。读不到控件身份时跳过，避免串到同标题的另一个输入框。
 */
export function createRollingContextMemory({
  ttlMs = 180_000,
  maxEntriesPerWindow = 2,
  maxWindows = 16,
  maxEntryChars = CONTEXT_LIMITS.recentItem,
  now = () => Date.now(),
} = {}) {
  const windows = new Map();

  function prune(currentMs) {
    for (const [key, list] of windows) {
      const fresh = list.filter((item) => currentMs - item.at <= ttlMs);
      if (fresh.length === 0) windows.delete(key);
      else if (fresh.length !== list.length) windows.set(key, fresh);
    }
  }

  return {
    record(context, text) {
      const key = fieldKeyOf(context);
      if (!key) return;
      const clean = sanitizeField(text, maxEntryChars, { trim: true });
      if (!clean) return;
      const currentMs = now();
      prune(currentMs);

      const list = windows.get(key) ?? [];
      list.push({ text: clean, at: currentMs });
      while (list.length > maxEntriesPerWindow) list.shift();
      windows.delete(key);
      windows.set(key, list);

      while (windows.size > maxWindows) {
        const oldest = windows.keys().next().value;
        windows.delete(oldest);
      }
    },

    recall(context) {
      const key = fieldKeyOf(context);
      if (!key) return [];
      const currentMs = now();
      prune(currentMs);
      const list = windows.get(key);
      if (!list || list.length === 0) return [];
      const before = typeof context?.before === "string" ? context.before : "";
      return list.map((item) => item.text).filter((entry) => !before?.includes(entry));
    },

    clear() {
      windows.clear();
    },
  };
}
