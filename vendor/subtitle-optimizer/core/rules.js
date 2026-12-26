'use strict';
const path = require('node:path');
const { copySrtMeta } = require('./srt');

let cachedDefaultRules = null;

function loadDefaultRules() {
  if (!cachedDefaultRules) {
    const raw = require(path.join(__dirname, 'corrections.json'));
    cachedDefaultRules = Object.freeze((Array.isArray(raw) ? raw : raw.corrections || []).map(normalizeRule));
  }
  return cachedDefaultRules;
}

function normalizeRule(rule) {
  const out = {
    from: String(rule.from || ''),
    to: String(rule.to || ''),
    reason: String(rule.reason || ''),
    regex: Boolean(rule.regex),
    domain: rule.domain || 'general',
  };
  if (rule.contextual) out.contextual = true;
  if (rule.caseSensitive) out.caseSensitive = true;
  return Object.freeze(out);
}

function selectRules(rules, domain = 'general') {
  if (!['general', 'tech'].includes(domain)) throw new Error('invalid_domain');
  if (!Array.isArray(rules)) throw new Error('invalid_rules');
  return rules.map(normalizeRule).filter(r => !r.domain || r.domain === 'general' || r.domain === domain);
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compileRegex(rule, extraFlags = '') {
  if (!rule.regex) return null;
  const flags = (rule.caseSensitive ? '' : 'i') + extraFlags;
  try { return new RegExp(rule.from, [...new Set(flags)].join('')); }
  catch { return null; }
}

function applyRuleToText(text, rule) {
  if (rule.regex) {
    const re = compileRegex(rule, 'g');
    return re ? text.replace(re, rule.to) : text;
  }
  return rule.from ? text.split(rule.from).join(rule.to) : text;
}

function applyRules(subtitles, rules) {
  const result = subtitles.map(sub => {
    let text = sub.text;
    const applied = [];
    for (const rule of rules) {
      if (rule.contextual) continue;
      const next = applyRuleToText(text, rule);
      if (next !== text) {
        applied.push({ from: rule.from, to: rule.to, reason: rule.reason });
        text = next;
      }
    }
    return { id: sub.id, timestamp: sub.timestamp, text, appliedCorrections: applied };
  });
  return copySrtMeta(subtitles, result);
}

function collectContextualHints(baseline, rules) {
  const hints = [];
  const seen = new Set();
  for (const sub of baseline) {
    for (const rule of rules) {
      if (!rule.contextual || !rule.from) continue;
      if (rule.regex) {
        const re = compileRegex(rule, 'g');
        const sticky = compileRegex(rule, 'y');
        if (!re || !sticky) continue;
        let match;
        let guard = 0;
        while ((match = re.exec(sub.text)) !== null && guard++ < 20) {
          if (!match[0].length) { re.lastIndex++; continue; }
          const start = match.index;
          const end = start + match[0].length;
          const key = `${sub.id}:${rule.from}:${start}:${end}`;
          if (seen.has(key)) continue;
          seen.add(key);
          sticky.lastIndex = start;
          const changed = sub.text.replace(sticky, rule.to);
          const to = changed.slice(start, changed.length - (sub.text.length - end));
          hints.push({
            cueId: sub.id,
            matched: match[0],
            to,
            span: [start, end],
            reason: rule.reason,
          });
        }
      } else {
        const re = new RegExp(escapeRegExp(rule.from), rule.caseSensitive ? 'g' : 'gi');
        let match;
        let guard = 0;
        while ((match = re.exec(sub.text)) !== null && guard++ < 20) {
          const start = match.index;
          const end = start + match[0].length;
          const key = `${sub.id}:${rule.from}:${start}:${end}`;
          if (seen.has(key)) continue;
          seen.add(key);
          hints.push({
            cueId: sub.id,
            matched: match[0],
            to: rule.to,
            span: [start, end],
            reason: rule.reason,
          });
        }
      }
    }
  }
  return hints;
}

module.exports = { loadDefaultRules, normalizeRule, selectRules, applyRules, collectContextualHints };
