import { ACTIONS } from "../../hotkeys/actions.mjs";
import { formatCount, formatSpan } from "../../usage/format.mjs";
import { activityGrid } from "../../usage/insights.mjs";
import { h } from "../shared/dom.mjs";
import { t } from "../shared/i18n.mjs";
import { keycapGroups } from "../shared/keycaps.mjs";
import { createQuality } from "./quality.mjs";
import { createSpend } from "./spend.mjs";

/** 首页标题下列出来的功能：任何时候都能按的动作（取消只在说话时管用，不列） */
const FEATURES = ACTIONS.filter((action) => action.when === "always");

// 首页：Bento Grid 信息看板——核心 KPI、活跃度热力图、智能与记忆概览、花费趋势以及最近听写速览。
// 统计数字由主进程算好（src/usage/insights.mjs、src/usage/report.mjs），这里只负责绘制与快捷跳转。

const $ = (id) => document.getElementById(id);

/** 热力图上每个格子多宽（加上间隔），和 hub.css 里的 --cell、--gap 一致：0.875rem + 0.375rem */
const CELL_PITCH = 20;
/** 热力图格子的五档，文案里的名字（home.levels.*）；月份同样（months.*） */
const LEVELS = ["none", "light", "moderate", "high", "power"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const dayLabel = new Intl.DateTimeFormat(t.locale, { month: "long", day: "numeric", weekday: "short" });
const timeLabel = new Intl.DateTimeFormat(t.locale, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

// 热力图左边那一列星期几（从星期日起）：按界面语言写最短的那种（S、M… / 日、一…）
const weekday = new Intl.DateTimeFormat(t.locale, { weekday: "narrow" });
document
  .getElementById("heatmap-weekdays")
  .replaceChildren(
    ...Array.from({ length: 7 }, (_, index) =>
      Object.assign(document.createElement("span"), { textContent: weekday.format(new Date(2026, 0, 4 + index)) }),
    ),
  );

/** 一个数加一个小一号的单位；还没有数时是两道横线 */
function setValue(element, value, unit) {
  if (value === null) {
    element.textContent = "--";
    element.dataset.empty = "";
    return;
  }
  delete element.dataset.empty;
  const unitNode = document.createElement("span");
  unitNode.className = "unit";
  unitNode.textContent = unit;
  element.replaceChildren(value, unitNode);
}

function setSpan(element, seconds) {
  const { value, unit } = formatSpan(seconds);
  setValue(element, value, t(`units.${unit}`));
}

function svgIcon(id) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#${id}`);
  svg.append(use);
  return svg;
}

/**
 * @param {{ onOpenMemory?: () => void, onOpenVocabulary?: () => void, onOpenHistory?: () => void }} [options]
 */
export function createHome({ onOpenMemory, onOpenVocabulary, onOpenHistory } = {}) {
  /** 最近一次拿到的统计；窗口变宽变窄时热力图要按它重画 */
  let latest = null;
  /** 热力图往前翻了几页（一页是当前能放下的那么多周）；0 是最近的 */
  let pagesBack = 0;
  let weeks = 0;

  function renderStats(insights) {
    const empty = insights.activeDays === 0;
    setValue($("stat-words"), empty ? null : formatCount(insights.words), t("units.words", { count: insights.words }));
    if (empty) {
      for (const id of ["stat-saved", "stat-time", "stat-speed"]) setValue($(id), null);
    } else {
      setSpan($("stat-saved"), insights.savedSeconds);
      setSpan($("stat-time"), insights.seconds);
      setValue($("stat-speed"), String(insights.wordsPerMinute), t("units.wpm"));
    }
    const days = (count) => t("units.days", { count });
    setValue($("stat-active"), String(insights.activeDays), days(insights.activeDays));
    setValue($("stat-current"), String(insights.currentStreak), days(insights.currentStreak));
    setValue($("stat-longest"), String(insights.longestStreak), days(insights.longestStreak));
  }

  function renderHeatmap() {
    if (latest === null) return;
    const container = $("heatmap-cells");
    // 放得下几周就画几周，至少一周
    weeks = Math.max(1, Math.floor((container.clientWidth + 6) / CELL_PITCH));
    const today = new Date();
    const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() - pagesBack * weeks * 7);
    const grid = activityGrid({ perDay: latest.perDay, firstDay: latest.firstDay, end, today, weeks });

    container.replaceChildren(
      ...grid.columns.flat().map((cell) => {
        const node = document.createElement("span");
        node.className = "cell";
        node.dataset.level = String(cell.level);
        node.dataset.state = cell.state;
        if (cell.state !== "future") {
          const [year, month, date] = cell.day.split("-").map(Number);
          const day = dayLabel.format(new Date(year, month - 1, date));
          const level = t(`home.levels.${LEVELS[cell.level]}`);
          node.title =
            cell.state === "before"
              ? t("home.notStarted", { day })
              : cell.count > 0
                ? t("home.dayCount", { day, count: cell.count, level })
                : t("home.dayLevel", { day, level });
        }
        return node;
      }),
    );
    // 月份写在这个月 1 号所在那一列的下面；列之间是均匀撑开的，按比例放
    const pitch = weeks > 1 ? (container.clientWidth - 14) / (weeks - 1) : 0;
    $("heatmap-months").replaceChildren(
      ...grid.months.map(({ column, month }) => {
        const label = document.createElement("span");
        label.textContent = t(`months.${MONTHS[month]}`);
        label.style.left = `${column * pitch}px`;
        return label;
      }),
    );
    $("heatmap-next").disabled = pagesBack === 0;
    // 第一天之前没什么可看的：最早一列已经在开始用之前了就不再往前翻
    const first = grid.columns[0][0].day;
    $("heatmap-back").disabled = latest.firstDay === null || first <= latest.firstDay;
  }

  function renderIntelligence(setup) {
    if (!setup) return;
    const enabled = setup.memoryResurfacing === true;
    const stats = setup.memory?.stats ?? {};
    $("home-memory-dot").dataset.tone = enabled ? "ok" : "standby";
    $("home-memory-status").textContent = t(enabled ? "home.memoryOn" : "home.memoryOff");
    $("home-memory-summary").textContent = t("home.memorySummary", {
      files: stats.noteFiles ?? 0,
      chunks: stats.noteChunks ?? 0,
      dictations: stats.dictations ?? 0,
    });
  }

  function renderVocabulary(vocabulary) {
    const count = vocabulary?.terms?.length ?? 0;
    $("home-vocab-count").textContent = t("home.vocabCount", { count });
  }

  function renderRecent(entries) {
    const list = $("home-recent-list");
    const empty = $("home-recent-empty");
    const items = (entries ?? []).filter((entry) => entry.refinedText || entry.rawText).slice(0, 3);
    empty.hidden = items.length > 0;
    list.hidden = items.length === 0;
    list.replaceChildren(
      ...items.map((entry) => {
        const text = entry.refinedText || entry.rawText || "";
        const kind = entry.kind || "dictate";
        const when = entry.createdAt ? timeLabel.format(new Date(entry.createdAt)) : "";
        const copyButton = h(
          "button",
          {
            type: "button",
            class: "icon-button recent-copy",
            "aria-label": t("history.copy"),
            title: t("history.copy"),
          },
          svgIcon("i-copy"),
        );
        copyButton.addEventListener("click", async () => {
          await window.speakmax.copyText(text);
          copyButton.replaceChildren(svgIcon("i-check"));
          copyButton.title = t("home.copied");
          setTimeout(() => {
            copyButton.replaceChildren(svgIcon("i-copy"));
            copyButton.title = t("history.copy");
          }, 1400);
        });
        return h(
          "li",
          { class: "recent-item" },
          h(
            "div",
            { class: "recent-meta" },
            h("span", { class: "tag", text: t(`actions.${kind}.name`) }),
            h("span", { class: "recent-time", text: when }),
          ),
          h("p", { class: "recent-text", text }),
          copyButton,
        );
      }),
    );
  }

  const spend = createSpend();
  const quality = createQuality();

  $("heatmap-back").addEventListener("click", () => {
    pagesBack++;
    renderHeatmap();
  });
  $("heatmap-next").addEventListener("click", () => {
    pagesBack = Math.max(0, pagesBack - 1);
    renderHeatmap();
  });
  $("home-open-memory")?.addEventListener("click", () => onOpenMemory?.());
  $("home-open-vocab")?.addEventListener("click", () => onOpenVocabulary?.());
  $("home-recent-all")?.addEventListener("click", () => onOpenHistory?.());
  // 窗口拉宽拉窄时，能放下的周数跟着变
  new ResizeObserver(() => renderHeatmap()).observe($("heatmap-cells"));

  return {
    /**
     * @param {{ insights: object, usage: object, app: { version: string, hotkeys: object }, recent?: object[], vocabulary?: object }} data
     */
    render({ insights, usage, app, recent = [], vocabulary, quality: qualityReport }) {
      latest = insights;
      renderStats(insights);
      renderHeatmap();
      spend.render(usage);
      if (qualityReport) quality.render(qualityReport);
      renderVocabulary(vocabulary);
      renderRecent(recent);
      // 清空了键的功能（划词翻译能清空）不列
      $("home-actions").replaceChildren(
        ...FEATURES.filter(({ id }) => app.hotkeys[id]?.length > 0).map(({ id }) =>
          h(
            "span",
            { class: "home-action" },
            ...keycapGroups(app.hotkeys[id] ?? []),
            h("span", { text: t(`actions.${id}.name`) }),
          ),
        ),
      );
      $("app-version").textContent = `v${app.version}`;
    },

    renderIntelligence,
    renderQuality: (report) => quality.render(report),

    /** 页面切到前台时，分段控件的底块要按真实宽度重新放（藏着时量不出来） */
    shown() {
      spend.shown();
      quality.shown();
    },
  };
}
