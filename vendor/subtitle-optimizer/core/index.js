'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { parseSRT, serializeSRT, validateStructure, parseStrictInput, renderChanges } = require('./srt');
const { loadDefaultRules, selectRules, applyRules, collectContextualHints } = require('./rules');
const { applyQwenRules, collectQwenHints } = require('./qwen-rules');
const { CoreFailure, resolveConfig, reviewSubtitles } = require('./ai-review');
const RATE_LIMITER = Symbol('rateLimiter');

function mergeConfig(baseConfig, overrideConfig) {
  if (!baseConfig && !overrideConfig) return undefined;
  const merged = { ...(baseConfig || {}), ...(overrideConfig || {}) };
  if (overrideConfig && typeof overrideConfig === 'object') {
    if (Object.hasOwn(overrideConfig, 'apiUrl') && !Object.hasOwn(overrideConfig, 'baseUrl')) delete merged.baseUrl;
    if (Object.hasOwn(overrideConfig, 'baseUrl') && !Object.hasOwn(overrideConfig, 'apiUrl')) delete merged.apiUrl;
    if (Object.hasOwn(overrideConfig, 'apiKey') && !Object.hasOwn(overrideConfig, 'apiKeyEnv')) delete merged.apiKeyEnv;
    if (Object.hasOwn(overrideConfig, 'apiKeyEnv') && !Object.hasOwn(overrideConfig, 'apiKey')) delete merged.apiKey;
  }
  return merged;
}

function formatMetaContext(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return '';
  const lines = [];
  const title = meta.title || meta.video_title;
  const author = meta.author || meta.uploader || meta.channel;
  const desc = meta.description || meta.desc || meta.summary;
  const tags = Array.isArray(meta.tags) ? meta.tags.filter(t => typeof t === 'string' && t.trim()) : [];
  if (typeof title === 'string' && title.trim()) lines.push(`视频标题：${title.trim()}`);
  if (typeof author === 'string' && author.trim()) lines.push(`作者：${author.trim()}`);
  if (tags.length) lines.push(`标签：${tags.slice(0, 20).join('、')}`);
  if (typeof desc === 'string' && desc.trim()) lines.push(`简介：${desc.trim().slice(0, 600)}`);
  return lines.join('\n');
}

async function runPipeline(subs, options = {}, verifyOutput = null) {
  const mode = options.mode || 'ai';
  const domain = options.domain || 'general';
  const asrProfile = options.asrProfile || 'default';
  if (!['ai', 'rules'].includes(mode)) throw new CoreFailure('invalid_arguments');
  if (!['general', 'tech'].includes(domain)) throw new CoreFailure('invalid_arguments');
  if (!['default', 'qwen'].includes(asrProfile)) throw new CoreFailure('invalid_arguments');

  const rules = selectRules(options.rules || loadDefaultRules(), domain);
  let baseline = applyRules(subs, rules);
  if (asrProfile === 'qwen') baseline = applyQwenRules(baseline);
  const ruleChangedCount = baseline.filter((s, i) => s.text !== subs[i].text).length;
  if (verifyOutput && ruleChangedCount && !verifyOutput(baseline)) throw new CoreFailure('invalid_rule_output');

  const hints = [
    ...collectContextualHints(baseline, rules),
    ...(asrProfile === 'qwen' ? collectQwenHints(baseline) : []),
  ];
  const terms = Array.isArray(options.terms)
    ? options.terms.map(s => String(s).trim()).filter(Boolean)
    : (typeof options.terms === 'string' ? options.terms.split(',').map(s => s.trim()).filter(Boolean) : []);
  const description = [options.description || '', formatMetaContext(options.meta)].filter(Boolean).join('\n\n');

  let fixed = baseline;
  let pending = hints.map(h => ({ id: h.cueId, before: h.matched, after: h.to, reason: h.reason, confidence: 'review', source: 'rule_hint' }));
  let status = 'rules_only';
  let reasonCode = null;
  let usage = null;
  let stats = { ruleChangedCount, unrecoverableRejectedCount: 0, sensitiveRejectedCount: 0, boundaryRejectedCount: 0 };

  if (mode === 'ai') {
    try {
      const config = resolveConfig(options.config, options.env || {}, {
        windowMode: options.windowMode,
        rateLimiter: options[RATE_LIMITER],
      });
      const result = await reviewSubtitles({
        config,
        original: subs,
        baseline,
        domain,
        asrProfile,
        terms,
        description,
        hints,
        onProgress: options.onProgress,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });
      if (verifyOutput && !verifyOutput(result.subtitles)) throw new CoreFailure('invalid_ai_output');
      fixed = result.subtitles;
      pending = result.pending;
      usage = result.usage;
      stats = { ...stats, ...result.counts };
      status = 'ai_completed';
    } catch (err) {
      reasonCode = err instanceof CoreFailure ? err.code : 'ai_processing_error';
      status = 'degraded_rules';
    }
  }

  return { fixed, pending, status, reasonCode, usage, stats };
}

async function optimizeText(srtText, options = {}) {
  const started = Date.now();
  const raw = String(srtText ?? '');
  const subs = parseStrictInput(raw);
  if (!subs) throw new CoreFailure('invalid_subtitle');

  const verifySrt = rows => {
    const rendered = renderChanges(raw, subs, rows);
    const reparsed = parseStrictInput(rendered);
    return Boolean(reparsed && !validateStructure(subs, reparsed).length);
  };
  const { fixed, pending, status, reasonCode, usage, stats } = await runPipeline(subs, options, verifySrt);
  const appliedCount = fixed.filter((s, i) => s.text !== subs[i].text).length;
  const srt = appliedCount ? renderChanges(raw, subs, fixed) : raw;
  return {
    status,
    reasonCode,
    srt,
    appliedCount,
    reviewCount: pending.length,
    pending,
    stats,
    usage,
    durationMs: Date.now() - started,
  };
}

async function writeAtomic(outputPath, content, overwrite = false) {
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const temp = path.join(path.dirname(outputPath), `.${path.basename(outputPath)}.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temp, content, { flag: 'wx', mode: 0o600 });
    if (overwrite) await fs.rename(temp, outputPath);
    else await fs.link(temp, outputPath);
  } finally { await fs.rm(temp, { force: true }); }
}

async function ensureSafeOutputTarget(inputPath, outputPath, overwrite) {
  const resolvedInput = path.resolve(inputPath);
  const resolvedOutput = path.resolve(outputPath);
  if (resolvedOutput === resolvedInput) throw new CoreFailure('output_exists');
  let stat = null;
  try { stat = await fs.lstat(resolvedOutput); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
  if (!stat) return;
  if (!overwrite) throw new CoreFailure('output_exists');
  if (stat.isSymbolicLink()) {
    try {
      const realOut = await fs.realpath(resolvedOutput);
      const realIn = await fs.realpath(resolvedInput);
      if (realOut === realIn) throw new CoreFailure('output_exists');
    } catch (err) {
      if (err instanceof CoreFailure) throw err;
      throw new CoreFailure('output_exists');
    }
  }
}

async function optimizeFile(inputPath, options = {}) {
  if (options.outputFile && (options.outDir || options.out)) throw new CoreFailure('invalid_arguments');
  const outDir = options.outDir || options.out;
  let output = null;
  if (options.outputFile || outDir) {
    output = options.outputFile
      ? path.resolve(options.outputFile)
      : path.join(path.resolve(outDir), `${path.basename(inputPath, path.extname(inputPath))}_fixed.srt`);
    await ensureSafeOutputTarget(inputPath, output, Boolean(options.overwrite));
  }
  const raw = await fs.readFile(inputPath, 'utf8');
  const result = await optimizeText(raw, options);
  if (output) {
    await writeAtomic(output, result.srt, Boolean(options.overwrite));
  }
  return { ...result, input: inputPath, output };
}

function splitPlainTextSegments(rawText) {
  const text = String(rawText ?? '');
  if (!text.trim()) return [];
  const chunks = [];
  const lines = text.split(/(\r?\n)/);
  for (let i = 0; i < lines.length; i += 2) {
    const line = lines[i];
    const sep = lines[i + 1] || '';
    if (!line.trim()) {
      chunks.push({ isText: false, raw: line + sep });
      continue;
    }
    // 单行超过 120 字时按中文/英文句末标点切段，保持逐字拼接无损
    if (line.length > 120) {
      const parts = line.split(/(?<=[。！？!?])\s*/).filter(Boolean);
      let cursor = 0;
      for (const part of parts) {
        const idx = line.indexOf(part, cursor);
        if (idx > cursor) chunks.push({ isText: false, raw: line.slice(cursor, idx) });
        chunks.push({ isText: true, raw: part });
        cursor = idx + part.length;
      }
      if (cursor < line.length) chunks.push({ isText: false, raw: line.slice(cursor) });
      if (sep) chunks.push({ isText: false, raw: sep });
    } else {
      chunks.push({ isText: true, raw: line });
      if (sep) chunks.push({ isText: false, raw: sep });
    }
  }
  return chunks;
}

async function optimizePlainText(plainText, options = {}) {
  const started = Date.now();
  const raw = String(plainText ?? '');
  if (!raw.trim()) throw new CoreFailure('invalid_subtitle');
  const chunks = splitPlainTextSegments(raw);
  const subs = [];
  const chunkIndexById = new Map();
  let nextId = 1;
  for (let i = 0; i < chunks.length; i++) {
    if (!chunks[i].isText) continue;
    const id = nextId++;
    chunkIndexById.set(id, i);
    subs.push({ id, timestamp: `00:00:00,000 --> 00:00:01,000`, text: chunks[i].raw });
  }
  if (!subs.length) throw new CoreFailure('invalid_subtitle');

  const { fixed, pending, status, reasonCode, usage, stats } = await runPipeline(subs, options);
  const rebuilt = chunks.map(c => c.raw);
  let appliedCount = 0;
  for (let i = 0; i < fixed.length; i++) {
    if (fixed[i].text !== subs[i].text) {
      appliedCount++;
      rebuilt[chunkIndexById.get(fixed[i].id)] = fixed[i].text;
    }
  }
  return {
    status,
    reasonCode,
    text: rebuilt.join(''),
    appliedCount,
    reviewCount: pending.length,
    pending,
    stats,
    usage,
    durationMs: Date.now() - started,
  };
}

function createOptimizer(defaults = {}) {
  const limiters = new Map();
  const getLimiter = config => {
    const key = (config && (config.apiUrl || config.baseUrl)) || '__default__';
    if (!limiters.has(key)) limiters.set(key, { nextRequestAt: 0 });
    return limiters.get(key);
  };
  const merge = options => {
    const next = options && typeof options === 'object' ? options : {};
    const config = mergeConfig(defaults.config, next.config);
    const env = defaults.env || next.env ? { ...(defaults.env || {}), ...(next.env || {}) } : undefined;
    return {
      ...defaults,
      ...next,
      ...(config ? { config } : {}),
      ...(env ? { env } : {}),
      [RATE_LIMITER]: getLimiter(config),
    };
  };
  return {
    optimizeText: (srtText, options = {}) => optimizeText(srtText, merge(options)),
    optimizePlainText: (plainText, options = {}) => optimizePlainText(plainText, merge(options)),
    optimizeFile: (inputPath, options = {}) => optimizeFile(inputPath, merge(options)),
  };
}

const srt = Object.freeze({
  parse: parseSRT,
  serialize: serializeSRT,
  validate: validateStructure,
});

module.exports = { createOptimizer, optimizeText, optimizePlainText, optimizeFile, srt };
