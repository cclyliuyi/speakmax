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

// ---------- 说话期自适应 RMS VAD 切句与静音裁剪 ----------

/** 裁剪首尾静音时各留 120 ms 软边，保护爆破音起音与鼻音收尾 */
const PAD_FRAMES = 6;
/** 紧贴当前流末尾保留 40 ms 安全区（远大于降采样 1ms 滤波半径；切点本身取停顿中点，天然距末尾 >= 450ms） */
const TAIL_GUARD_FRAMES = 2;
/** 判定自然句间停顿所需的最短连续安静时长：900 ms（45 帧），避免把 360ms 词间换气切碎 */
const CLAUSE_PAUSE_FRAMES = 45;
/** 定稿一个分句前至少要有 3.0 秒有效发声帧，给 Qwen3-ASR 留足语境，防止 1–2s 孤立短片误判成外语乱码 */
const MIN_SPEECH_FRAMES = 150;
/** 连续语流超过 18 秒仍无明显停顿时，在后半程最安静的谷底安全切一刀 */
const FORCE_CLAUSE_SECONDS = 18;
/** 独立收尾音频中若夹着 >= 1.2 秒的思考长静音且已说满 2 秒，再拆句送检 */
const LONG_PAUSE_FRAMES = 60;
const MIN_SPLIT_SPEECH_FRAMES = 100;
/** 严格静音底线 RMS：跳过前导空白时只认这条硬底线，绝不借自适应门限把轻声人声当静音吞掉 */
const STRICT_SILENCE_RMS = 0.0035;

/** 计算每 20 ms 一帧的均方根音量（RMS）及自适应安静门限（抗风扇/空调底噪与单样本尖刺） */
function analyzeFrames(samples, sampleRate) {
  const frameLen = Math.max(1, Math.round(FRAME_SECONDS * sampleRate));
  const count = Math.ceil(samples.length / frameLen);
  const rms = new Float32Array(count);
  if (count === 0) return { frameLen, count, rms, quietThreshold: SILENT_PEAK };

  for (let f = 0; f < count; f++) {
    const start = f * frameLen;
    const end = Math.min(samples.length, start + frameLen);
    let sumSq = 0;
    for (let i = start; i < end; i++) sumSq += samples[i] * samples[i];
    rms[f] = Math.sqrt(sumSq / (end - start));
  }

  const sorted = Float32Array.from(rms).sort();
  const p05 = sorted[Math.floor((count - 1) * 0.05)];
  const p90 = sorted[Math.floor((count - 1) * 0.9)];
  // 仅当 p05 处于常见环境底噪区间（< 0.008）时按底噪自适应；若整段都在发声（p05 >= 0.008），退回硬底线，防止裁掉轻声首尾
  const adaptive = p05 < 0.008 ? Math.min(0.012, Math.max(p05 * 1.8, STRICT_SILENCE_RMS)) : STRICT_SILENCE_RMS;
  const quietThreshold =
    p90 > 0.015 ? Math.max(STRICT_SILENCE_RMS, Math.min(adaptive, p90 * 0.15)) : STRICT_SILENCE_RMS;
  return { frameLen, count, rms, quietThreshold };
}

/** 裁剪一段语音首尾多余静音（保留 120 ms 软边）；若整段全是静音则返回空切片 */
export function trimSilence(samples, sampleRate) {
  if (!samples || samples.length === 0 || isSilent(samples))
    return samples ? samples.subarray(0, 0) : new Float32Array(0);
  const { frameLen, count, rms, quietThreshold } = analyzeFrames(samples, sampleRate);
  let first = 0;
  while (first < count && rms[first] < quietThreshold) first++;
  if (first >= count) return samples.subarray(0, 0);
  let last = count - 1;
  while (last > first && rms[last] < quietThreshold) last--;

  const startSample = Math.max(0, (first - PAD_FRAMES) * frameLen);
  const endSample = Math.min(samples.length, (last + 1 + PAD_FRAMES) * frameLen);
  // 首尾裁剪不足 240 ms 时原样交出，省去无谓切片
  if (startSample + (samples.length - endSample) < PAD_FRAMES * 2 * frameLen) return samples;
  return samples.subarray(startSample, endSample);
}

/**
 * 扫描累积音频中自 cursor 起已经说完、出现自然停顿的完整分句。
 * 返回可立即送入本机 ASR 定稿的干净切片（附带各自推进到的样本下标，逐句原子提交），以及跳过前导静音后的起始游标。
 * @param {Float32Array} samples 累积解码后的 16 kHz 样本
 * @param {number} cursor 已处理到的样本下标
 * @param {number} sampleRate
 * @returns {{ clauses: Array<{ slice: Float32Array, endCursor: number }>, cursor: number }}
 */
export function scanIncrementalClauses(samples, cursor, sampleRate) {
  if (!samples || samples.length === 0) return { clauses: [], cursor };
  const { frameLen, count, rms, quietThreshold } = analyzeFrames(samples, sampleRate);
  const safeEndFrame = count - TAIL_GUARD_FRAMES;
  let curFrame = Math.floor(cursor / frameLen);
  if (curFrame >= safeEndFrame) return { clauses: [], cursor };

  const clauses = [];
  let baseCursor = cursor;
  let scanCursor = cursor;
  const forceFrames = Math.round(FORCE_CLAUSE_SECONDS / FRAME_SECONDS);
  const valleyWindow = Math.round(0.24 / FRAME_SECONDS);

  while (curFrame < safeEndFrame) {
    // 1. 只跳过句首连续超过 0.6 秒的严格纯静音，避免用户先思考时占着游标，同时绝不吞掉轻声人声
    let firstSpeech = curFrame;
    while (firstSpeech < safeEndFrame && rms[firstSpeech] < STRICT_SILENCE_RMS) firstSpeech++;
    if (firstSpeech - curFrame >= 30) {
      curFrame = Math.max(curFrame, firstSpeech - PAD_FRAMES);
      scanCursor = curFrame * frameLen;
      if (clauses.length === 0) baseCursor = scanCursor;
    }
    if (firstSpeech >= safeEndFrame) break;

    // 2. 向后扫描有效发声帧与连续安静停顿
    let activeFrames = 0;
    let firstActiveFrame = -1;
    let quietRun = 0;
    let cutFrame = -1;

    for (let f = curFrame; f < safeEndFrame; f++) {
      if (rms[f] < quietThreshold) {
        quietRun++;
        if (activeFrames >= MIN_SPEECH_FRAMES && quietRun >= CLAUSE_PAUSE_FRAMES) {
          // 切在安静停顿的正中间，前后分句各自留足自然呼吸边际
          cutFrame = f - Math.floor(quietRun / 2);
          break;
        }
      } else {
        if (firstActiveFrame === -1) firstActiveFrame = f;
        activeFrames++;
        quietRun = 0;
      }

      // 3. 连续语流超过 18 秒未换气（从首个有效发声帧算起，避免把前导底噪当成说话时长切出纯噪声片）
      if (firstActiveFrame !== -1 && f - firstActiveFrame >= forceFrames && activeFrames >= MIN_SPEECH_FRAMES) {
        const searchStart = firstActiveFrame + Math.floor(forceFrames * 0.5);
        const searchEnd = f - valleyWindow;
        let bestFrame = Math.floor((searchStart + f) / 2);
        let minEnergy = Number.POSITIVE_INFINITY;
        for (let v = searchStart; v <= searchEnd; v++) {
          let e = 0;
          for (let k = 0; k < valleyWindow; k++) e += rms[v + k] * rms[v + k];
          if (e < minEnergy) {
            minEnergy = e;
            bestFrame = v + Math.floor(valleyWindow / 2);
          }
        }
        cutFrame = bestFrame;
        break;
      }
    }

    if (cutFrame === -1) break;

    const segStart = Math.max(scanCursor, curFrame * frameLen);
    const segEnd = Math.min(samples.length, cutFrame * frameLen);
    const segRaw = samples.subarray(segStart, segEnd);
    const trimmed = trimSilence(segRaw, sampleRate);
    if (trimmed.length > 0) {
      clauses.push({ slice: trimmed, endCursor: segEnd });
    } else if (clauses.length === 0 && isSilent(segRaw)) {
      baseCursor = segEnd;
    }
    scanCursor = segEnd;
    curFrame = cutFrame;
  }

  return { clauses, cursor: baseCursor };
}

/**
 * 对收尾剩余音频（或未经过增量扫描的长录音）剔除 >= 0.8 秒的长静音并按自然停顿切为干净短句，
 * 既省去静音白算耗时，又消除小模型在长静音和超长句上的漏字与幻觉。
 * @param {Float32Array} samples
 * @param {number} sampleRate
 * @returns {Float32Array[]}
 */
export function splitSpeechClauses(samples, sampleRate) {
  if (!samples || samples.length === 0 || isSilent(samples)) return [];
  const { frameLen, count, rms, quietThreshold } = analyzeFrames(samples, sampleRate);
  const forceFrames = Math.round(FORCE_CLAUSE_SECONDS / FRAME_SECONDS);
  const valleyWindow = Math.round(0.24 / FRAME_SECONDS);

  const slices = [];
  let segStartFrame = 0;
  let firstActiveFrame = -1;
  let activeFrames = 0;
  let quietRun = 0;

  const pushRange = (startF, endF) => {
    const raw = samples.subarray(startF * frameLen, Math.min(samples.length, endF * frameLen));
    const trimmed = trimSilence(raw, sampleRate);
    if (trimmed.length > 0) slices.push(trimmed);
  };

  for (let f = 0; f < count; f++) {
    if (rms[f] < quietThreshold) {
      quietRun++;
      if (activeFrames >= MIN_SPLIT_SPEECH_FRAMES && quietRun >= LONG_PAUSE_FRAMES) {
        const cut = f - Math.floor(quietRun / 2);
        pushRange(segStartFrame, cut);
        segStartFrame = cut;
        firstActiveFrame = -1;
        activeFrames = 0;
        quietRun = 0;
      }
    } else {
      if (firstActiveFrame === -1) firstActiveFrame = f;
      activeFrames++;
      quietRun = 0;
    }

    if (firstActiveFrame !== -1 && f - firstActiveFrame >= forceFrames && activeFrames >= MIN_SPLIT_SPEECH_FRAMES) {
      const searchStart = firstActiveFrame + Math.floor(forceFrames * 0.5);
      const searchEnd = f - valleyWindow;
      let bestFrame = Math.floor((searchStart + f) / 2);
      let minEnergy = Number.POSITIVE_INFINITY;
      for (let v = searchStart; v <= searchEnd; v++) {
        let e = 0;
        for (let k = 0; k < valleyWindow; k++) e += rms[v + k] * rms[v + k];
        if (e < minEnergy) {
          minEnergy = e;
          bestFrame = v + Math.floor(valleyWindow / 2);
        }
      }
      pushRange(segStartFrame, bestFrame);
      segStartFrame = bestFrame;
      firstActiveFrame = -1;
      activeFrames = 0;
      quietRun = 0;
      // 回退到切点处重扫 [bestFrame, f] 之间的已发声帧，避免强切后后半截语音被漏计或整段丢弃
      if (bestFrame > 0) f = bestFrame - 1;
    }
  }

  // 尾部纯环境底噪（无任何有效发声帧）不再单独送给 ASR，避免空噪诱发幻觉
  if (segStartFrame < count && activeFrames > 0) pushRange(segStartFrame, count);
  return slices;
}
