'use strict';

const ENGLISH_DIGITS = {
  zero: '0', one: '1', two: '2', three: '3', four: '4',
  five: '5', six: '6', seven: '7', eight: '8', nine: '9',
};
const DIGIT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const STOP_PREFIXES = new Set([
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'a', 'an', 'the', 'or', 'to', 'and', 'of', 'in', 'on', 'at', 'for', 'by', 'with', 'from', 'into',
  'about', 'around', 'over', 'under', 'only', 'just', 'take', 'took', 'need', 'buy', 'get', 'got',
  'wait', 'step', 'steps', 'page', 'chapter', 'part', 'item', 'day', 'days', 'time', 'times',
  'year', 'years', 'month', 'months', 'week', 'weeks', 'hour', 'hours', 'minute', 'minutes',
  'second', 'seconds', 'number', 'no', 'not', 'every', 'each', 'first', 'last', 'next', 'top',
  'least', 'most', 'more', 'less', 'than', 'between', 'within', 'after', 'before',
]);

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function numberSignature(text) {
  const digits = { 零: '0', 〇: '0', 一: '1', 二: '2', 两: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9', 点: '.' };
  return (text.normalize('NFKC').replace(/−/g, '-').match(/[+\-负正]?[0-9零〇一二两三四五六七八九十百千万亿兆]+(?:[.点][0-9零〇一二两三四五六七八九]+)?(?:[ \t]*[%‰])?/g) || [])
    .map(token => Array.from(token.replace(/[ \t]/g, ''), c => digits[c] ?? c).join('')).join('|');
}

function numberAndEnglishWordSignature(text) {
  const normalized = text.normalize('NFKC').replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine)\b/gi,
    (_, word) => ENGLISH_DIGITS[word.toLowerCase()]);
  return numberSignature(normalized);
}

function extractProductNumberTokens(text) {
  const tokens = [];
  const seen = new Set();
  const pattern = /\b([A-Za-z]+)-?([0-9]{1,4})\b/g;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const prefix = match[1];
    const digits = match[2];
    const prefixLower = prefix.toLowerCase();
    if (STOP_PREFIXES.has(prefixLower)) continue;
    if (prefix.length < 2 && (prefixLower === 'a' || digits.length < 2)) continue;
    const key = `${prefixLower}:${digits}`;
    if (seen.has(key)) continue;
    seen.add(key);
    tokens.push({ prefixLower, digits });
  }
  return tokens;
}

function isLatinProductNumberOnlyChange(before, after) {
  const beforeNorm = before.normalize('NFKC');
  const afterNorm = after.normalize('NFKC');
  const tokens = extractProductNumberTokens(afterNorm);
  if (!tokens.length) return false;

  let normalizedBefore = beforeNorm;
  for (const { prefixLower, digits } of tokens) {
    const spokenDigits = Array.from(digits, digit => DIGIT_WORDS[Number(digit)]).join('[ \\t]+');
    const allowFiller = prefixLower.length >= 3 && digits.length === 1;
    const filler = allowFiller ? '(?:[ \\t]+(?:or|to|and))?' : '';
    const spokenRe = new RegExp(`\\b${escapeRegExp(prefixLower)}${filler}[ \\t]+${spokenDigits}\\b`, 'gi');
    normalizedBefore = normalizedBefore.replace(spokenRe, `${prefixLower}${digits}`);
    const spacedRe = new RegExp(`\\b${escapeRegExp(prefixLower)}[ \\t]+${escapeRegExp(digits)}\\b`, 'gi');
    normalizedBefore = normalizedBefore.replace(spacedRe, `${prefixLower}${digits}`);
  }

  if (normalizedBefore === beforeNorm) return false;
  return numberAndEnglishWordSignature(normalizedBefore) === numberAndEnglishWordSignature(afterNorm);
}

function negationSignature(text) {
  return (text.match(/[不没未无非勿别]|\b(?:no|not|never|cannot|without)\b|n['’]t\b/gi) || []).map(s => s.toLowerCase()).join('|');
}

function hasUnrecoverableText(original, baseline) {
  return original.includes('\uFFFD') || baseline.includes('\uFFFD');
}

function normalizeSpokenSeparators(text) {
  return text.replace(/[ \t]*(?:下划线|\bunderscore\b)[ \t]*/gi, '_').replace(/[ \t]*(?:点|\bdot\b)[ \t]*/gi, '.');
}

function edgePair(left, right) {
  const l = normalizeSpokenSeparators(left).trimEnd().match(/[A-Za-z0-9_.]+$/)?.[0];
  const r = normalizeSpokenSeparators(right).trimStart().match(/^[A-Za-z0-9_.]+/)?.[0];
  return l && r ? { left: l, right: r } : null;
}

function separators(pair) {
  return (pair.left.match(/[_.]+$/)?.[0] || '') + (pair.right.match(/^[_.]+/)?.[0] || '');
}

function crossesIdentifierBoundary(left, right) {
  const pair = edgePair(left, right);
  return pair && separators(pair) && /[A-Za-z0-9]/.test(pair.left) && /[A-Za-z0-9]/.test(pair.right) ? pair : null;
}

function identifierGroups(baseline) {
  const groups = [];
  for (let i = 0; i < baseline.length; i++) {
    if (i && crossesIdentifierBoundary(baseline[i - 1].text, baseline[i].text)) groups.at(-1).push(i);
    else groups.push([i]);
  }
  return groups;
}

function protectUnrecoverableChanges(original, baseline, candidate) {
  const rejected = new Set(), pending = [];
  for (let i = 0; i < baseline.length; i++) {
    if (!hasUnrecoverableText(original[i].text, baseline[i].text) || candidate[i].text === baseline[i].text) continue;
    rejected.add(baseline[i].id);
    pending.push({
      id: baseline[i].id,
      before: baseline[i].text,
      after: candidate[i].text,
      confidence: 'review',
      reason: '含不可恢复字符，保留规则基线，不猜补原话',
      source: 'unrecoverable_content',
    });
  }
  return { rejected, pending };
}

function protectSensitiveChanges(baseline, candidate) {
  const rejected = new Set(), pending = [];
  for (let i = 0; i < baseline.length; i++) {
    const before = baseline[i].text, after = candidate[i].text;
    if (before === after) continue;
    let reason;
    if (numberSignature(before) !== numberSignature(after) && !isLatinProductNumberOnlyChange(before, after)) {
      reason = '数字或量级发生变化，保留规则基线待核对';
    } else if (negationSignature(before) !== negationSignature(after)) {
      reason = '否定相关字词发生变化，保留规则基线待核对';
    }
    if (reason) {
      rejected.add(baseline[i].id);
      pending.push({ id: baseline[i].id, before, after, confidence: 'review', reason, source: 'sensitive_content' });
    }
  }
  return { rejected, pending };
}

function protectIdentifierBoundaries(baseline, candidate) {
  const rejected = new Set();
  const conflicts = new Map();
  const groups = identifierGroups(baseline);
  for (let i = 0; i < baseline.length - 1; i++) {
    const before = crossesIdentifierBoundary(baseline[i].text, baseline[i + 1].text);
    if (!before) continue;
    if (candidate[i].text === baseline[i].text && candidate[i + 1].text === baseline[i + 1].text) continue;
    const after = edgePair(candidate[i].text, candidate[i + 1].text);
    let reason;
    if (!after || separators(before) !== separators(after)) {
      reason = '跨字幕标识符分隔符数量或位置发生不确定变化';
    } else {
      const rightWord = before.right.replace(/^[_.]+/, '').toLowerCase();
      const afterRight = after.right.replace(/^[_.]+/, '').toLowerCase();
      const afterLeft = after.left.replace(/[_.]+$/, '').toLowerCase();
      const beforeLeft = before.left.replace(/[_.]+$/, '').toLowerCase();
      if (rightWord && afterRight === rightWord && (afterLeft.endsWith(`_${rightWord}`) || afterLeft.endsWith(`.${rightWord}`)) && !beforeLeft.endsWith(`_${rightWord}`) && !beforeLeft.endsWith(`.${rightWord}`)) {
        reason = '下一条标识符片段被重复补入前一条';
      }
      const leftParts = beforeLeft.split(/[_.]/).filter(Boolean);
      const afterParts = afterLeft.split(/[_.]/).filter(Boolean);
      if (leftParts.length > afterParts.length && leftParts.some(part => !afterParts.includes(part))) {
        reason = '跨字幕标识符已有片段被删去，无法确认';
      }
    }
    if (reason) { conflicts.set(i, reason); conflicts.set(i + 1, reason); }
  }
  for (const group of groups) {
    const conflict = group.find(i => conflicts.has(i));
    if (conflict === undefined) continue;
    for (const i of group) {
      if (candidate[i].text !== baseline[i].text) {
        rejected.add(baseline[i].id);
        conflicts.set(i, conflicts.get(conflict));
      }
    }
  }
  const pending = baseline.flatMap((s, i) => rejected.has(s.id) ? [{
    id: s.id, before: s.text, after: candidate[i].text, confidence: 'review',
    reason: conflicts.get(i), source: 'identifier_boundary',
  }] : []);
  return { rejected, pending };
}

function protectChanges(original, baseline, candidate) {
  const subtitles = candidate.map(s => ({ ...s }));
  const byId = new Map(baseline.map(s => [s.id, s]));
  const rejected = new Set();
  const pending = [];
  const counts = {};
  const stages = [
    ['unrecoverableRejectedCount', () => protectUnrecoverableChanges(original, baseline, subtitles)],
    ['sensitiveRejectedCount', () => protectSensitiveChanges(baseline, subtitles)],
    ['boundaryRejectedCount', () => protectIdentifierBoundaries(baseline, subtitles)],
  ];
  for (const [name, inspect] of stages) {
    const result = inspect();
    counts[name] = result.rejected.size;
    pending.push(...result.pending);
    for (const sub of subtitles) {
      if (!result.rejected.has(sub.id)) continue;
      rejected.add(sub.id);
      sub.text = byId.get(sub.id).text;
    }
  }
  return { subtitles, rejected, pending, counts };
}

function changedFragment(before, after) {
  let start = 0, end = 0;
  while (start < Math.min(before.length, after.length) && before[start] === after[start]) start++;
  while (end < Math.min(before.length, after.length) - start && before.at(-1 - end) === after.at(-1 - end)) end++;
  return after.slice(Math.max(0, start - 8), end ? Math.min(after.length, after.length - end + 8) : after.length);
}

function extractSeenEntities(text, anchorText = '') {
  const found = [];
  const seen = new Set();
  const add = value => {
    const clean = value.trim();
    if (!clean || clean.length < 2 || clean.length > 32 || seen.has(clean)) return;
    seen.add(clean);
    found.push(clean);
  };
  const latinPattern = /\b(?:[A-Z]{2,}[0-9A-Za-z_.-]*|[A-Z][a-z]+[A-Z][A-Za-z0-9_.-]*|[A-Za-z]{2,}[0-9]+[A-Za-z0-9_.-]*|[A-Z][a-z]{2,}[0-9]+)\b/g;
  let match;
  while ((match = latinPattern.exec(text)) !== null) {
    if (!STOP_PREFIXES.has(match[0].toLowerCase())) add(match[0]);
  }
  if (anchorText) {
    const cjkTerms = anchorText.match(/[\u4e00-\u9fff]{2,6}/g) || [];
    for (const term of cjkTerms) {
      if (text.includes(term)) add(term);
    }
  }
  return found;
}

module.exports = {
  protectSensitiveChanges,
  protectUnrecoverableChanges,
  protectIdentifierBoundaries,
  protectChanges,
  identifierGroups,
  hasUnrecoverableText,
  changedFragment,
  extractSeenEntities,
};
