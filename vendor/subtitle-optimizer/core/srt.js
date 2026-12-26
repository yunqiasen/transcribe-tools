'use strict';

function attachSrtMeta(subtitles, meta = {}) {
  const defaults = { malformedBlocks: [], bom: '', newline: '\n', finalNewline: true };
  for (const [key, value] of Object.entries({ ...defaults, ...meta })) {
    Object.defineProperty(subtitles, key, { value, enumerable: false, configurable: true });
  }
  return subtitles;
}

function copySrtMeta(source, target) {
  return attachSrtMeta(target, {
    malformedBlocks: source.malformedBlocks || [],
    bom: source.bom || '',
    newline: source.newline || '\n',
    finalNewline: source.finalNewline !== false,
  });
}

function parseSRT(content) {
  const raw = String(content || '');
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const withoutBom = bom ? raw.slice(1) : raw;
  const newline = withoutBom.includes('\r\n') ? '\r\n' : '\n';
  const finalNewline = /(?:\r\n|\n)$/.test(withoutBom);
  const normalized = withoutBom.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const body = normalized.replace(/\n+$/, '');
  const subtitles = [];
  const malformed = [];
  const blocks = body ? body.split(/\n[ \t]*\n/) : [];

  for (const block of blocks) {
    const lines = block.split('\n');
    const idText = lines[0] || '';
    const timestamp = lines[1] || '';
    if (lines.length < 3 || !/^\d+$/.test(idText) || !timestamp.includes('-->')) {
      if (block.trim()) malformed.push(idText.slice(0, 40));
      continue;
    }
    subtitles.push({ id: Number(idText), timestamp, text: lines.slice(2).join('\n') });
  }
  return attachSrtMeta(subtitles, { malformedBlocks: malformed, bom, newline, finalNewline });
}

function serializeSRT(subtitles) {
  const newline = subtitles.newline || '\n';
  const body = subtitles.map(sub => {
    const text = String(sub.text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, newline);
    return `${sub.id}${newline}${sub.timestamp}${newline}${text}`;
  }).join(`${newline}${newline}`);
  return `${subtitles.bom || ''}${body}${subtitles.finalNewline === false ? '' : newline}`;
}

function validateStructure(original, candidate) {
  const issues = [];
  for (const bad of (candidate.malformedBlocks || [])) {
    issues.push(`候选字幕存在畸形块: '${bad}'`);
  }
  if (original.length !== candidate.length) {
    issues.push(`条目数不一致: original=${original.length}, candidate=${candidate.length}`);
    return issues;
  }
  const byId = new Map(candidate.map(s => [s.id, s]));
  for (const orig of original) {
    const cand = byId.get(orig.id);
    if (!cand) { issues.push(`条目 ${orig.id}: 缺失`); continue; }
    if (orig.timestamp !== cand.timestamp) issues.push(`条目 ${orig.id}: 时间码被修改`);
    if (orig.text.trim() && !cand.text.trim()) issues.push(`条目 ${orig.id}: 文本被清空`);
  }
  if (byId.size !== candidate.length) issues.push('候选字幕存在重复序号');
  return issues;
}

function parseStrictInput(raw) {
  const subs = parseSRT(raw);
  const tsPattern = /^\d{2,}:[0-5]\d:[0-5]\d,\d{3} --> \d{2,}:[0-5]\d:[0-5]\d,\d{3}$/;
  if (!subs.length || subs.malformedBlocks.length || new Set(subs.map(s => s.id)).size !== subs.length ||
      subs.some(s => !Number.isSafeInteger(s.id) || !tsPattern.test(s.timestamp))) {
    return null;
  }
  for (const s of subs) {
    const [start, end] = s.timestamp.split(' --> ').map(t => {
      const [h, m, sec, ms] = t.split(/[:,]/).map(Number);
      return ((h * 60 + m) * 60 + sec) * 1000 + ms;
    });
    if (!s.text.trim() || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start) return null;
  }
  if (validateStructure(subs, subs).length) return null;
  return subs;
}

function renderChanges(raw, original, fixed) {
  const byId = new Map(fixed.map(s => [s.id, s]));
  let count = 0;
  const text = raw.replace(/(^\uFEFF?\d+\r?\n[^\r\n]+\r?\n)([\s\S]*?)(?=\r?\n[ \t]*\r?\n|(?![\s\S]))/gm, (block, header, body) => {
    const id = Number(header.split(/\r?\n/)[0].replace(/^\uFEFF/, ''));
    const before = original[count++];
    const after = byId.get(id);
    if (!before || before.id !== id || !after) throw new Error('invalid_output');
    if (after.text === before.text) return block;
    const newline = header.includes('\r\n') ? '\r\n' : '\n';
    const finalBreaks = body.match(/(?:\r?\n)+$/)?.[0] || '';
    return header + after.text.replace(/\n/g, newline) + finalBreaks;
  });
  if (count !== original.length) throw new Error('invalid_output');
  return text;
}

module.exports = { attachSrtMeta, copySrtMeta, parseSRT, serializeSRT, validateStructure, parseStrictInput, renderChanges };
