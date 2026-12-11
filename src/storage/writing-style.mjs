import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { detectOutputRegister } from "../server/context.mjs";
import { replaceFile } from "./vocabulary.mjs";

const REGISTERS = ["general", "chat", "markdown", "formal"];
const PERIOD = /[。.]$/u;
const BREAK = /\n\s*\n/;
const registerOf = (context) => detectOutputRegister(context) ?? "general";
const comparable = (text) => text.replace(/\s+/gu, " ").replace(/([。！？]) (?=\p{Script=Han})/gu, "$1");

function preferenceOf(scores) {
  const result = {};
  if (Math.abs(scores?.period) >= 3) result.period = scores.period > 0 ? "keep" : "drop";
  if (Math.abs(scores?.paragraphs) >= 3) result.paragraphs = scores.paragraphs > 0 ? "split" : "compact";
  return Object.keys(result).length ? result : null;
}

/** 本机只存计数。观察多条不同听写中的纯格式改动，避免把语义改写记成习惯。 */
export function openWritingStyle(file) {
  let profiles = null;
  const observed = new Set();

  function data() {
    if (profiles) return profiles;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      profiles = Object.fromEntries(
        REGISTERS.flatMap((register) => {
          const entry = parsed?.[register];
          if (!entry || typeof entry !== "object") return [];
          const valid = Object.fromEntries(
            ["period", "paragraphs"].flatMap((key) => {
              const value = entry[key];
              return Number.isInteger(value) && Math.abs(value) <= 6 ? [[key, value]] : [];
            }),
          );
          return [[register, valid]];
        }),
      );
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      profiles = {};
    }
    return profiles;
  }

  function write(next) {
    const temp = `${file}.${process.pid}.tmp`;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(temp, `${JSON.stringify(next)}\n`, { mode: 0o600 });
      replaceFile(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
    profiles = next;
  }

  return {
    forContext: (context) => preferenceOf(data()[registerOf(context)]),

    summary: () =>
      REGISTERS.flatMap((register) => {
        const preference = preferenceOf(data()[register]);
        return preference ? [{ register, ...preference }] : [];
      }),

    observe({ audioId, context, before, after }) {
      if (!audioId || typeof before !== "string" || typeof after !== "string") return;
      const prior = before.trim();
      const edited = after.trim();
      if (!prior || !edited || prior === edited) return;
      const register = registerOf(context);
      const votes = {};
      if (prior.replace(PERIOD, "") === edited.replace(PERIOD, "") && PERIOD.test(prior) !== PERIOD.test(edited)) {
        votes.period = PERIOD.test(edited) ? 1 : -1;
      }
      if (comparable(prior) === comparable(edited) && BREAK.test(prior) !== BREAK.test(edited)) {
        votes.paragraphs = BREAK.test(edited) ? 1 : -1;
      }
      const changes = Object.entries(votes).filter(([key]) => !observed.has(`${audioId}:${key}`));
      if (changes.length === 0) return;
      const scores = { ...data()[register] };
      for (const [key, vote] of changes) scores[key] = Math.min(6, Math.max(-6, (scores[key] ?? 0) + vote));
      write({ ...data(), [register]: scores });
      for (const [key] of changes) observed.add(`${audioId}:${key}`);
      while (observed.size > 128) observed.delete(observed.values().next().value);
    },

    reset() {
      rmSync(file, { force: true });
      profiles = {};
      observed.clear();
    },
  };
}
