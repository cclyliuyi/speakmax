import { h } from "../shared/dom.mjs";
import { t } from "../shared/i18n.mjs";
import { slidingIndicators } from "./indicators.mjs";

// 首页的识别准确率与错词分析卡：
// 统计数据由主进程（src/storage/quality.mjs）按 audioId 去重汇总，这里负责绘制周期切换、三大 KPI、
// 自动诊断结论、易错词类分布条、一跳/二跳归因与高频错词样本，以及一键复制本地日志路径。

const $ = (id) => document.getElementById(id);

function pct(ratio) {
  if (ratio === null || ratio === undefined || Number.isNaN(ratio)) return null;
  const value = ratio * 100;
  return value >= 99.95 ? "100" : value.toFixed(1).replace(/\.0$/, "");
}

function sharePct(ratio) {
  if (!ratio || ratio <= 0) return "0";
  const value = ratio * 100;
  return value < 1 ? "<1" : String(Math.round(value));
}

function setMetric(element, value, unit = "") {
  if (value === null) {
    element.textContent = "--";
    element.dataset.empty = "";
    return;
  }
  delete element.dataset.empty;
  if (!unit) {
    element.textContent = value;
    return;
  }
  const unitNode = document.createElement("span");
  unitNode.className = "unit";
  unitNode.textContent = unit;
  element.replaceChildren(value, unitNode);
}

function diagnosisText(bucket) {
  const d = bucket.diagnosis ?? { state: "empty" };
  if (d.state === "empty" || bucket.tracked === 0) {
    return t("home.quality.empty");
  }
  if (d.state === "perfect") {
    return t("home.quality.perfect", { tracked: bucket.tracked });
  }
  if (d.state === "punct_only") {
    return t("home.quality.punctOnly", { tracked: bucket.tracked, punct: d.punctuationOnlyCount ?? 0 });
  }
  const category = d.topCategory
    ? t(`home.quality.categories.${d.topCategory}`)
    : t("home.quality.categories.chinese_term");
  const categoryShare = sharePct(d.topCategoryShare);
  if (d.state === "low_sample") {
    return t("home.quality.lowSample", { tracked: bucket.tracked, category, share: categoryShare });
  }
  if (d.state === "analyzed_single_hop" || !d.topHop) {
    return t("home.quality.analyzedSingleHop", {
      category,
      categoryShare,
      changes: d.totalChanges ?? bucket.totalChanges ?? 0,
    });
  }
  const hop = t(`home.quality.hops.${d.topHop}`);
  const hopShare = sharePct(d.topHopShare);
  return t("home.quality.analyzed", {
    category,
    categoryShare,
    hop,
    hopShare,
    drop: d.polishDropCount ?? 0,
    alter: d.polishAlterCount ?? 0,
  });
}

function mistakeLabel(item) {
  if (item.kind === "restore") {
    const tag = item.hop === "polish_drop" ? t("home.quality.droppedTag") : t("home.quality.insertedTag");
    return `${tag} → ${item.to}`;
  }
  if (item.kind === "delete") {
    return t("home.quality.deletedSample", { text: item.from });
  }
  return `${item.from} → ${item.to}`;
}

export function createQuality({ onCleared } = {}) {
  const card = $("home-quality");
  if (!card) return { render() {}, shown() {} };

  const indicators = slidingIndicators(card);
  let period = "week";
  let latest = null;
  let clearArmed = false;
  let clearTimer = null;
  let copyTimer = null;

  function disarmClear() {
    clearArmed = false;
    if (clearTimer) {
      clearTimeout(clearTimer);
      clearTimer = null;
    }
    const btn = $("quality-clear");
    if (btn) {
      btn.textContent = t("home.quality.clear");
      delete btn.dataset.armed;
    }
  }

  function renderPeriod() {
    for (const btn of card.querySelectorAll("#quality-periods .segment")) {
      btn.setAttribute("aria-checked", String(btn.dataset.period === period));
    }
    indicators.place();

    const bucket = latest?.periods?.[period];
    if (!bucket) return;

    const charPct = pct(bucket.charAccuracy);
    const exactPct = pct(bucket.exactRate);
    setMetric($("quality-char-acc"), charPct, charPct === null ? "" : "%");
    setMetric($("quality-exact-rate"), exactPct, exactPct === null ? "" : "%");

    const polishCount = bucket.polishIssues ?? 0;
    setMetric($("quality-polish-issues"), bucket.tracked === 0 ? null : String(polishCount), t("home.quality.countUnit"));

    // 副指标：已跟踪句数、免改数、未读到输入框数（如实展示，不虚报）
    const trackedSub =
      bucket.tracked === 0
        ? bucket.missed > 0
          ? t("home.quality.missedOnly", { missed: bucket.missed })
          : t("home.quality.noSamples")
        : bucket.missed > 0
          ? t("home.quality.trackedWithMissed", {
              clean: bucket.clean,
              tracked: bucket.tracked,
              missed: bucket.missed,
            })
          : t("home.quality.trackedSummary", { clean: bucket.clean, tracked: bucket.tracked });
    $("quality-exact-sub").textContent = trackedSub;

    const hop = bucket.byHop ?? {};
    const extraCount = hop.polish_extra ?? 0;
    $("quality-polish-sub").textContent =
      bucket.tracked === 0
        ? t("home.quality.polishSubEmpty")
        : extraCount > 0
          ? t("home.quality.polishSubWithExtra", {
              drop: hop.polish_drop ?? 0,
              alter: hop.polish_alter ?? 0,
              extra: extraCount,
              asr: hop.asr ?? 0,
            })
          : t("home.quality.polishSub", {
              drop: hop.polish_drop ?? 0,
              alter: hop.polish_alter ?? 0,
              asr: hop.asr ?? 0,
            });

    $("quality-diagnosis").textContent = diagnosisText(bucket);

    const hasDetails = (bucket.byCategory?.length ?? 0) > 0 || (bucket.topMistakes?.length ?? 0) > 0;
    $("quality-details").hidden = !hasDetails;
    if (!hasDetails) return;

    // 易错词类进度条
    const catList = $("quality-categories");
    const maxCat = Math.max(1, ...(bucket.byCategory ?? []).map((c) => c.count));
    catList.replaceChildren(
      ...(bucket.byCategory ?? []).map((item) =>
        h(
          "li",
          { class: "quality-cat-row" },
          h(
            "div",
            { class: "quality-cat-head" },
            h("span", { class: "quality-cat-name", text: t(`home.quality.categories.${item.id}`) }),
            h("span", {
              class: "quality-cat-meta",
              text: `${item.count} · ${sharePct(item.share)}%`,
            }),
          ),
          h(
            "div",
            { class: "quality-bar-track" },
            h("span", {
              class: "quality-bar-fill",
              style: `width:${Math.max(6, Math.round((item.count / maxCat) * 100))}%`,
            }),
          ),
        ),
      ),
    );

    // 步骤归因徽章（若两跳归因全为 0 但有单跳改动，也展示单跳计数）
    const hopItems = ["asr", "polish_drop", "polish_alter", "polish_extra", "both"]
      .map((id) => ({ id, count: hop[id] ?? 0 }))
      .filter((item) => item.count > 0);
    if (hopItems.length === 0 && (hop.unknown ?? 0) > 0) {
      hopItems.push({ id: "unknown", count: hop.unknown });
    }
    const hopWrap = $("quality-hops");
    hopWrap.replaceChildren(
      ...hopItems.map((item) =>
        h(
          "span",
          { class: "quality-pill", "data-hop": item.id },
          `${t(`home.quality.hops.${item.id}`)} ${item.count}`,
        ),
      ),
    );
    hopWrap.hidden = hopItems.length === 0;

    // 高频错词样本
    const mistakesWrap = $("quality-mistakes");
    const mistakes = bucket.topMistakes ?? [];
    mistakesWrap.replaceChildren(
      ...mistakes.map((item) =>
        h(
          "li",
          { class: "quality-mistake-item", "data-hop": item.hop },
          h("span", { class: "quality-mistake-text", text: mistakeLabel(item) }),
          h("span", { class: "quality-mistake-count", text: `×${item.count}` }),
        ),
      ),
    );
    mistakesWrap.hidden = mistakes.length === 0;
    const rightCol = hopWrap.closest(".quality-col");
    if (rightCol) rightCol.hidden = hopItems.length === 0 && mistakes.length === 0;
  }

  for (const btn of card.querySelectorAll("#quality-periods .segment")) {
    btn.addEventListener("click", () => {
      if (btn.dataset.period === period) return;
      period = btn.dataset.period;
      renderPeriod();
    });
  }

  $("quality-copy-log")?.addEventListener("click", async () => {
    if (!latest?.logPath) return;
    await window.speakmax.copyText(latest.logPath);
    const btn = $("quality-copy-log");
    btn.textContent = t("home.copied");
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copyTimer = null;
      btn.textContent = t("home.quality.copyLog");
    }, 1400);
  });

  $("quality-clear")?.addEventListener("click", async () => {
    const btn = $("quality-clear");
    if (!clearArmed) {
      clearArmed = true;
      btn.dataset.armed = "true";
      btn.textContent = t("home.quality.clearConfirm");
      clearTimer = setTimeout(disarmClear, 3500);
      return;
    }
    disarmClear();
    await window.speakmax.clearQualityLog();
    onCleared?.();
  });

  return {
    render(report) {
      latest = report;
      renderPeriod();
    },

    shown() {
      indicators.reset();
      indicators.place();
    },
  };
}
