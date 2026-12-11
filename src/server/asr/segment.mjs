// 长录音分段。每个模型一次能吃的音频有上限，写在清单里的 maxSeconds。超过上限的录音先切成几段，逐段转写，
// 再按顺序把文字接起来（engines/index.mjs 的 loadTranscriber 统一做这件事，适配器只管一段）。
// 切点放在两句话之间最安静的地方：在"上限的一半到上限"这一截里，找平均音量最低的一小段，从它中间切开。
// 只看音量，不另用语音检测模型，所以和用哪个模型、哪个运行库都无关。
// 全是静音的段不交给模型：实测 Qwen3-ASR 拿到 7.9 秒的纯静音会吐出一个 "None"，有的模型还会编出字来。

/** 每 20 ms 算一次音量 */
const FRAME_SECONDS = 0.02;
/** 按 300 ms 的平均音量找停顿：比这短的静音只是字和字之间的空隙 */
const QUIET_SECONDS = 0.3;
/** 切点从上限的一半往后找，段不至于切得太碎 */
const SEARCH_FROM = 0.5;
/** 整段最响的一下都不到这个数就是静音：16 位录音里约 160，说话再轻也远高于它 */
const SILENT_PEAK = 0.005;
/** 裁剪首尾与句中超长停顿时在人声边缘保留 150 ms 软边缓冲，防止切碎句首气音或句尾轻声字 */
const SPEECH_PAD_SECONDS = 0.15;
/** 句中超过 1.2 秒的连续纯静音（思考停顿）直接切开剔除，所有本地模型（无论有无 maxSeconds）均受益 */
const LONG_PAUSE_SECONDS = 1.2;
/** 说话期 VAD 增量切句定稿：至少累积 1.0 秒有效人声后，遇到 >= 550 ms 自然句间静音即在静音中点切句定稿 */
const VAD_MIN_CLAUSE_SPEECH_SECONDS = 1.0;
const VAD_CLAUSE_PAUSE_SECONDS = 0.55;
const VAD_LIVE_TAIL_GUARD_SECONDS = 0.25;

/**
 * 在录音进行中从 fromSample 起向后扫描已完成分句的 VAD 静音切点：
 * 每个切点前至少有 1.0s 有效人声，切在 >= 550ms 静音段的中点（双侧均自然保留 >= 275ms > 150ms 软边缓冲），
 * 且距离当前流末尾至少留 250ms 余量以免切在刚开口的气音边缘。
 * @param {Float32Array} samples
 * @param {number} sampleRate
 * @param {number} [fromSample]
 * @returns {number[]} 新增的样本切点下标列表
 */
export function findVadClauseCuts(samples, sampleRate, fromSample = 0) {
  if (!samples || samples.length === 0) return [];
  const frame = Math.max(1, Math.round(FRAME_SECONDS * sampleRate));
  const startFrame = Math.max(0, Math.floor(fromSample / frame));
  const totalFrames = Math.floor(samples.length / frame);
  if (totalFrames - startFrame < 10) return [];

  const minSpeechFrames = Math.max(1, Math.round(VAD_MIN_CLAUSE_SPEECH_SECONDS / FRAME_SECONDS));
  const minPauseFrames = Math.max(2, Math.round(VAD_CLAUSE_PAUSE_SECONDS / FRAME_SECONDS));
  const padSamples = Math.round(SPEECH_PAD_SECONDS * sampleRate);
  const tailGuardSamples = Math.round(VAD_LIVE_TAIL_GUARD_SECONDS * sampleRate);

  const cuts = [];
  let speechFrames = 0;
  let quietStart = -1;

  const tryCommitPause = (qStart, qEnd) => {
    const pauseFrames = qEnd - qStart;
    if (speechFrames < minSpeechFrames || pauseFrames < minPauseFrames) return false;
    const pauseStartSample = qStart * frame;
    const pauseEndSample = Math.min(samples.length, qEnd * frame);
    const mid = Math.round((pauseStartSample + pauseEndSample) / 2);
    const cut = Math.max(pauseStartSample + padSamples, Math.min(pauseEndSample - padSamples, mid));
    if (samples.length - cut < tailGuardSamples) return false;
    cuts.push(cut);
    speechFrames = 0;
    return true;
  };

  for (let f = startFrame; f < totalFrames; f += 1) {
    const s = f * frame;
    const e = Math.min(samples.length, s + frame);
    let active = false;
    for (let i = s; i < e; i += 1) {
      if (Math.abs(samples[i]) >= SILENT_PEAK) {
        active = true;
        break;
      }
    }
    if (active) {
      if (quietStart !== -1) {
        tryCommitPause(quietStart, f);
        quietStart = -1;
      }
      speechFrames += 1;
    } else if (speechFrames > 0 && quietStart === -1) {
      quietStart = f;
    }
  }

  // 若当前块刚好停在一段足够长的句尾静音里（如用户说完第一句正在停顿思考），满足尾部余量也可提前定稿
  if (quietStart !== -1) {
    tryCommitPause(quietStart, totalFrames);
  }

  return cuts;
}

/** 这一段是不是静音（空的也算） */
export function isSilent(samples) {
  for (const value of samples) if (Math.abs(value) >= SILENT_PEAK) return false;
  return true;
}

/**
 * 扫描整段音频提取有效人声区间：裁掉首尾静音、剔除 >= 1.2s 的思考空白段，并在每段两侧保留 150ms 软边缓冲。
 * @param {Float32Array} samples
 * @param {number} sampleRate
 * @returns {[number, number][]}
 */
export function compactSpeechSpans(samples, sampleRate) {
  if (!samples || samples.length === 0) return [];
  const frame = Math.max(1, Math.round(FRAME_SECONDS * sampleRate));
  const totalFrames = Math.ceil(samples.length / frame);
  const padSamples = Math.round(SPEECH_PAD_SECONDS * sampleRate);
  const mergeGapFrames = Math.max(1, Math.round(LONG_PAUSE_SECONDS / FRAME_SECONDS));

  const rawIslands = [];
  let activeStart = -1;
  let lastActive = -1;

  for (let f = 0; f < totalFrames; f += 1) {
    const start = f * frame;
    const end = Math.min(samples.length, start + frame);
    let active = false;
    for (let i = start; i < end; i += 1) {
      if (Math.abs(samples[i]) >= SILENT_PEAK) {
        active = true;
        break;
      }
    }
    if (active) {
      if (activeStart === -1) {
        activeStart = f;
      } else if (f - lastActive > mergeGapFrames) {
        rawIslands.push([activeStart * frame, Math.min(samples.length, (lastActive + 1) * frame)]);
        activeStart = f;
      }
      lastActive = f;
    }
  }
  if (activeStart !== -1) {
    rawIslands.push([activeStart * frame, Math.min(samples.length, (lastActive + 1) * frame)]);
  }
  if (rawIslands.length === 0) return [];

  const padded = [];
  for (const [s, e] of rawIslands) {
    const ps = Math.max(0, s - padSamples);
    const pe = Math.min(samples.length, e + padSamples);
    if (padded.length > 0 && ps <= padded[padded.length - 1][1]) {
      padded[padded.length - 1][1] = Math.max(padded[padded.length - 1][1], pe);
    } else {
      padded.push([ps, pe]);
    }
  }
  return padded;
}

/**
 * 真正要交给模型的几段：先对所有模型统一裁剪首尾静音与句中超长空白，再对超出 maxSeconds 的长段按最安静处切分。
 * @param {number | null | undefined} maxSeconds 没有上限时按裁剪后的人声段直接交
 * @returns {[number, number][]}
 */
export function planWindows(samples, sampleRate, maxSeconds) {
  const islands = compactSpeechSpans(samples, sampleRate);
  if (islands.length === 0) return [];
  if (!maxSeconds) return islands;

  const windows = [];
  for (const [islandStart, islandEnd] of islands) {
    const sub = samples.subarray(islandStart, islandEnd);
    for (const [relStart, relEnd] of splitPoints(sub, sampleRate, maxSeconds)) {
      const absStart = islandStart + relStart;
      const absEnd = islandStart + relEnd;
      if (!isSilent(samples.subarray(absStart, absEnd))) {
        windows.push([absStart, absEnd]);
      }
    }
  }
  return windows;
}

/**
 * @param {Float32Array} samples
 * @param {number} sampleRate
 * @param {number} maxSeconds 一段最长多少秒
 * @returns {[number, number][]} 各段的 [起, 止) 样本下标，首尾相接、覆盖整段录音
 */
export function splitPoints(samples, sampleRate, maxSeconds) {
  const limit = Math.floor(maxSeconds * sampleRate);
  if (samples.length <= limit) return [[0, samples.length]];

  const frame = Math.round(FRAME_SECONDS * sampleRate);
  const frames = Math.ceil(samples.length / frame);
  // 音量的前缀和：任意一截的平均音量都能一步算出来
  const prefix = new Float64Array(frames + 1);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const end = Math.min(samples.length, (f + 1) * frame);
    for (let i = f * frame; i < end; i++) sum += samples[i] * samples[i];
    prefix[f + 1] = prefix[f] + sum;
  }
  const window = Math.round(QUIET_SECONDS / FRAME_SECONDS);

  const segments = [];
  let start = 0;
  while (samples.length - start > limit) {
    const from = start + Math.floor(limit * SEARCH_FROM);
    const to = start + limit;
    let quietest = null;
    let lowest = Number.POSITIVE_INFINITY;
    for (let f = Math.ceil(from / frame); (f + window) * frame <= to; f++) {
      const energy = prefix[f + window] - prefix[f];
      if (energy < lowest) {
        lowest = energy;
        quietest = f;
      }
    }
    const cut = quietest === null ? to : Math.min(to, (quietest + Math.floor(window / 2)) * frame);
    segments.push([start, cut]);
    start = cut;
  }
  segments.push([start, samples.length]);
  return segments;
}

/** 各段的文字按顺序接起来：中文直接接；接口两边都是英文字母或数字时加一个空格，免得两个词粘在一起 */
export function joinTexts(parts) {
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .reduce((joined, part) => {
      if (joined === "") return part;
      const spaced = /[A-Za-z0-9]$/.test(joined) && /^[A-Za-z0-9]/.test(part);
      return `${joined}${spaced ? " " : ""}${part}`;
    }, "");
}
