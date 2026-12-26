const NORMALIZED_CHAR_RE = /[\p{L}\p{N}]/u;
const STRONG_BREAK_RE = /[。！？!?\n]/;
const CLAUSE_BREAK_RE = /[，,；;：:]/;
const SOFT_ENUM_RE = /[、]/;
const PAUSE_SPLIT_MS = 650;
const MAX_SEGMENT_CHARS = 28;
const MIN_CLAUSE_CHARS = 6;
const MIN_CLAUSE_PAUSE_MS = 220;
const MIN_CLAUSE_REMAINING_CHARS = 4;
const SOFT_ENUM_PAUSE_MS = 320;
const SOFT_ENUM_MIN_CHARS = 14;
const TINY_SEGMENT_MAX_CHARS = 3;
const MAX_MERGED_SEGMENT_CHARS = 20;
const MAX_MERGE_GAP_MS = 350;

function roundSeconds(milliseconds) {
  return Math.round(milliseconds) / 1000;
}

function pushNormalizedSpan(timeline, rawText, startMs, endMs) {
  const normalizedChars = Array.from(String(rawText ?? ''))
    .filter((char) => NORMALIZED_CHAR_RE.test(char))
    .map((char) => char.toLowerCase());
  if (normalizedChars.length === 0) return;
  const step = (endMs - startMs) / normalizedChars.length;
  for (let idx = 0; idx < normalizedChars.length; idx += 1) {
    timeline.push({
      char: normalizedChars[idx],
      startMs: startMs + step * idx,
      endMs: startMs + step * (idx + 1),
    });
  }
}

function buildBcutCharTimeline(utterances) {
  const timeline = [];
  for (const utterance of utterances || []) {
    const startMs = Number(utterance.start_time ?? utterance.startMs ?? 0);
    const endMs = Math.max(startMs, Number(utterance.end_time ?? utterance.endMs ?? startMs));
    const words = Array.isArray(utterance.words) ? utterance.words : [];

    if (words.length > 0) {
      for (const word of words) {
        const rawLabel = String(word.label ?? word.text ?? '');
        const wordStart = Number(word.start_time ?? word.startMs ?? startMs);
        const wordEnd = Math.max(wordStart, Number(word.end_time ?? word.endMs ?? wordStart));
        pushNormalizedSpan(timeline, rawLabel, wordStart, wordEnd);
      }
      continue;
    }

    const transcript = String(utterance.transcript ?? utterance.text ?? '');
    pushNormalizedSpan(timeline, transcript, startMs, endMs);
  }
  return timeline;
}

function extractNormalizedTarget(text) {
  const chars = Array.from(String(text ?? ''));
  const entries = [];
  for (let rawIndex = 0; rawIndex < chars.length; rawIndex += 1) {
    const char = chars[rawIndex];
    if (NORMALIZED_CHAR_RE.test(char)) {
      entries.push({
        rawIndex,
        char: char.toLowerCase(),
      });
    }
  }
  return { chars, entries };
}

function findAnchorPairs(targetChars, bcutChars) {
  const targetLen = targetChars.length;
  const bcutLen = bcutChars.length;
  if (targetLen === 0 || bcutLen === 0) return [];

  if (targetLen * bcutLen <= 2_500_000) {
    return lcsPairsDp(targetChars, bcutChars);
  }
  return greedyAnchorPairs(targetChars, bcutChars);
}

function lcsPairsDp(targetChars, bcutChars) {
  const rows = targetChars.length;
  const cols = bcutChars.length;
  const width = cols + 1;
  const table = new Uint32Array((rows + 1) * width);

  for (let row = rows - 1; row >= 0; row -= 1) {
    const targetChar = targetChars[row];
    const rowOffset = row * width;
    const nextRowOffset = (row + 1) * width;
    for (let col = cols - 1; col >= 0; col -= 1) {
      if (targetChar === bcutChars[col]) {
        table[rowOffset + col] = table[nextRowOffset + col + 1] + 1;
      } else {
        const down = table[nextRowOffset + col];
        const right = table[rowOffset + col + 1];
        table[rowOffset + col] = down >= right ? down : right;
      }
    }
  }

  const pairs = [];
  let row = 0;
  let col = 0;
  while (row < rows && col < cols) {
    if (targetChars[row] === bcutChars[col]) {
      pairs.push([row, col]);
      row += 1;
      col += 1;
    } else if (table[(row + 1) * width + col] >= table[row * width + col + 1]) {
      row += 1;
    } else {
      col += 1;
    }
  }
  return pairs;
}

function greedyAnchorPairs(targetChars, bcutChars) {
  const bcutIndexMap = new Map();
  for (let col = 0; col < bcutChars.length; col += 1) {
    const char = bcutChars[col];
    let positions = bcutIndexMap.get(char);
    if (!positions) {
      positions = [];
      bcutIndexMap.set(char, positions);
    }
    positions.push(col);
  }

  const pairs = [];
  let minCol = 0;
  const ratio = bcutChars.length / Math.max(1, targetChars.length);
  const windowRadius = Math.max(64, Math.ceil(bcutChars.length * 0.08));

  for (let row = 0; row < targetChars.length; row += 1) {
    const positions = bcutIndexMap.get(targetChars[row]);
    if (!positions) continue;
    const expectedCol = row * ratio;
    const upperBound = expectedCol + windowRadius;
    for (const col of positions) {
      if (col < minCol) continue;
      if (col > upperBound) break;
      pairs.push([row, col]);
      minCol = col + 1;
      break;
    }
  }
  return pairs;
}

function assignCharTimestamps(targetEntries, timeline) {
  const targetLen = targetEntries.length;
  const totalStartMs = timeline[0].startMs;
  const totalEndMs = timeline[timeline.length - 1].endMs;
  const assigned = new Array(targetLen);

  const pairs = findAnchorPairs(
    targetEntries.map((entry) => entry.char),
    timeline.map((item) => item.char),
  );

  for (const [targetIdx, bcutIdx] of pairs) {
    assigned[targetIdx] = {
      startMs: timeline[bcutIdx].startMs,
      endMs: timeline[bcutIdx].endMs,
    };
  }

  let cursor = 0;
  while (cursor < targetLen) {
    if (assigned[cursor]) {
      cursor += 1;
      continue;
    }
    const gapStart = cursor;
    while (cursor < targetLen && !assigned[cursor]) {
      cursor += 1;
    }
    const gapEnd = cursor;
    const count = gapEnd - gapStart;
    const prevTime = gapStart > 0 ? assigned[gapStart - 1].endMs : totalStartMs;
    const nextTime = gapEnd < targetLen ? assigned[gapEnd].startMs : totalEndMs;
    const spanStart = Math.min(prevTime, nextTime);
    const spanEnd = Math.max(prevTime, nextTime);
    const step = (spanEnd - spanStart) / count;

    for (let offset = 0; offset < count; offset += 1) {
      assigned[gapStart + offset] = {
        startMs: spanStart + step * offset,
        endMs: spanStart + step * (offset + 1),
      };
    }
  }

  return assigned;
}

function splitAlignedSegments(chars, targetEntries, assignedTimes) {
  const rawToNorm = new Map();
  for (let idx = 0; idx < targetEntries.length; idx += 1) {
    rawToNorm.set(targetEntries[idx].rawIndex, idx);
  }

  const segments = [];
  let segStartRaw = 0;
  let segNormCount = 0;
  let lastNormIdx = -1;

  function flush(endRawExclusive) {
    const rawSlice = chars.slice(segStartRaw, endRawExclusive).join('').trim();
    if (!rawSlice) {
      segStartRaw = endRawExclusive;
      segNormCount = 0;
      return;
    }

    let firstNorm = -1;
    let finalNorm = -1;
    for (let pos = segStartRaw; pos < endRawExclusive; pos += 1) {
      const normIdx = rawToNorm.get(pos);
      if (normIdx !== undefined) {
        if (firstNorm === -1) firstNorm = normIdx;
        finalNorm = normIdx;
      }
    }

    if (firstNorm !== -1 && finalNorm !== -1) {
      const startMs = assignedTimes[firstNorm].startMs;
      const endMs = Math.max(startMs, assignedTimes[finalNorm].endMs);
      segments.push({
        id: segments.length,
        start: roundSeconds(startMs),
        end: roundSeconds(endMs),
        text: rawSlice,
      });
    } else if (segments.length > 0) {
      segments[segments.length - 1].text += rawSlice;
    }

    segStartRaw = endRawExclusive;
    segNormCount = 0;
  }

  const getPauseAhead = () => {
    const nextNorm = lastNormIdx + 1;
    const hasRemaining = nextNorm < assignedTimes.length;
    const pauseAhead =
      lastNormIdx !== -1 && hasRemaining
        ? assignedTimes[nextNorm].startMs - assignedTimes[lastNormIdx].endMs
        : 0;
    return { nextNorm, hasRemaining, pauseAhead };
  };

  for (let rawIdx = 0; rawIdx < chars.length; rawIdx += 1) {
    const char = chars[rawIdx];
    const normIdx = rawToNorm.get(rawIdx);

    if (normIdx !== undefined) {
      if (lastNormIdx !== -1 && segNormCount > 0) {
        const gapMs = assignedTimes[normIdx].startMs - assignedTimes[lastNormIdx].endMs;
        if (gapMs >= PAUSE_SPLIT_MS) {
          flush(rawIdx);
        }
      }
      segNormCount += 1;
      lastNormIdx = normIdx;
      continue;
    }

    if (STRONG_BREAK_RE.test(char)) {
      flush(rawIdx + 1);
      continue;
    }

    if (CLAUSE_BREAK_RE.test(char)) {
      const { nextNorm, hasRemaining: hasRemainingText, pauseAhead } = getPauseAhead();
      const remainingNormCount = assignedTimes.length - nextNorm;
      if (
        hasRemainingText &&
        (pauseAhead >= MIN_CLAUSE_PAUSE_MS ||
          (segNormCount >= MIN_CLAUSE_CHARS && remainingNormCount >= MIN_CLAUSE_REMAINING_CHARS))
      ) {
        flush(rawIdx + 1);
      }
      continue;
    }

    if (SOFT_ENUM_RE.test(char)) {
      const { hasRemaining, pauseAhead } = getPauseAhead();
      if (hasRemaining && (pauseAhead >= SOFT_ENUM_PAUSE_MS || segNormCount >= SOFT_ENUM_MIN_CHARS)) {
        flush(rawIdx + 1);
      }
      continue;
    }

    if (segNormCount >= MAX_SEGMENT_CHARS && /\s/.test(char)) {
      flush(rawIdx + 1);
    }
  }

  if (segStartRaw < chars.length) {
    flush(chars.length);
  }

  return mergeTinySegments(segments);
}

function normalizedLength(text) {
  return Array.from(String(text || '')).filter((char) => NORMALIZED_CHAR_RE.test(char)).length;
}

function endsWithStrongBreak(text) {
  const trimmed = String(text || '').trim();
  return trimmed.length > 0 && STRONG_BREAK_RE.test(trimmed[trimmed.length - 1]);
}

function mergeTinySegments(segments) {
  if (segments.length <= 1) return segments;
  const merged = [];

  for (const current of segments) {
    if (merged.length === 0) {
      merged.push({ ...current });
      continue;
    }
    const prev = merged[merged.length - 1];
    const gapMs = Math.round((current.start - prev.end) * 1000);
    const prevLen = normalizedLength(prev.text);
    const currLen = normalizedLength(current.text);
    const combinedLen = prevLen + currLen;
    const canMerge =
      !endsWithStrongBreak(prev.text) &&
      gapMs <= MAX_MERGE_GAP_MS &&
      combinedLen <= MAX_MERGED_SEGMENT_CHARS &&
      (prevLen <= TINY_SEGMENT_MAX_CHARS || currLen <= TINY_SEGMENT_MAX_CHARS);

    if (canMerge) {
      const needsSpace =
        /[A-Za-z0-9]$/.test(prev.text) && /^[A-Za-z0-9]/.test(current.text);
      prev.text = needsSpace ? `${prev.text} ${current.text}` : `${prev.text}${current.text}`;
      prev.end = Math.max(prev.end, current.end);
    } else {
      merged.push({ ...current });
    }
  }

  return merged.map((seg, index) => ({ ...seg, id: index }));
}

export function utterancesToSegments(bcutUtterances) {
  const segments = [];
  for (const utterance of bcutUtterances || []) {
    const text = String(utterance.transcript ?? utterance.text ?? '').trim();
    if (!text) continue;
    const startMs = Number(utterance.start_time ?? utterance.startMs ?? 0);
    const endMs = Math.max(startMs, Number(utterance.end_time ?? utterance.endMs ?? startMs));
    segments.push({
      id: segments.length,
      start: roundSeconds(startMs),
      end: roundSeconds(endMs),
      text,
    });
  }
  return segments;
}

export function alignTranscriptToBcut(highPrecisionText, bcutUtterances) {
  const cleanText = String(highPrecisionText ?? '').trim();
  if (!cleanText) {
    return [];
  }

  const timeline = buildBcutCharTimeline(bcutUtterances);
  if (timeline.length === 0) {
    throw new Error('Bcut utterances contain no usable timestamps for alignment');
  }

  const { chars, entries } = extractNormalizedTarget(cleanText);
  if (entries.length === 0) {
    return [
      {
        id: 0,
        start: roundSeconds(timeline[0].startMs),
        end: roundSeconds(timeline[timeline.length - 1].endMs),
        text: cleanText,
      },
    ];
  }

  const assignedTimes = assignCharTimestamps(entries, timeline);
  return splitAlignedSegments(chars, entries, assignedTimes);
}
