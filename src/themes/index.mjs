// 登记在册的主题。界面和命令行都从这里拿，不直接引用某一套。
// 主题叫什么、一句话介绍在文案里（themes.<id>.name / describe），按界面语言写。

import { LOCALES } from "../i18n/index.mjs";
import cyberIndigo from "./cyber-indigo.mjs";
import neonTerminal from "./neon-terminal.mjs";
import pastelSynth from "./pastel-synth.mjs";
import typeless from "./typeless.mjs";
import warmPaper from "./warm-paper.mjs";

/** 按这个顺序列给用户看：默认 Typeless + 四套 Agent 风格主题 */
export const THEMES = [typeless, warmPaper, cyberIndigo, pastelSynth, neonTerminal];

/** 没选过时用哪一套 */
export const DEFAULT_THEME = typeless.id;

/**
 * 按 id 或者名字找，名字认哪种语言的都行（"typeless"、"Typeless 极简"、"Warm Paper"）。
 * @returns {(typeof THEMES)[number] | null} 没有这一套时是 null
 */
export function findTheme(idOrName) {
  const named = (theme) => LOCALES.some(({ messages }) => messages.themes[theme.id]?.name === idOrName);
  return THEMES.find((theme) => theme.id === idOrName || named(theme)) ?? null;
}
