import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { formatSegmentsAsSrt } from './formatter.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const subtitleOptimizerCore = require(
  path.join(currentDir, '..', 'vendor', 'subtitle-optimizer', 'core', 'index.js'),
);
const subtitleSrtParser = require(
  path.join(currentDir, '..', 'vendor', 'subtitle-optimizer', 'core', 'srt.js'),
);

export function buildOptimizerAiConfig(raw = {}) {
  if (!raw || typeof raw !== 'object') return undefined;
  const apiUrl = String(raw.apiUrl || '').trim();
  const baseUrl = String(raw.baseUrl || '').trim();
  const apiKey = String(raw.apiKey || '').trim();
  const model = String(raw.model || '').trim();
  if (!apiUrl && !baseUrl && !apiKey && !model) return undefined;

  const config = {};
  if (apiUrl) config.apiUrl = apiUrl;
  if (baseUrl) config.baseUrl = baseUrl;
  if (apiKey) config.apiKey = apiKey;
  if (model) config.model = model;
  if (raw.jsonMode !== undefined) config.jsonMode = Boolean(raw.jsonMode);
  if (raw.chunkSize !== undefined) config.chunkSize = Number(raw.chunkSize);
  return config;
}

export async function optimizeSegments(segments, options = {}) {
  const enabled = options.enabled !== false;
  if (!enabled || !Array.isArray(segments) || segments.length === 0) {
    return {
      status: 'skipped',
      reasonCode: null,
      segments: Array.isArray(segments) ? segments : [],
      appliedCount: 0,
      reviewCount: 0,
    };
  }

  const srtInput = formatSegmentsAsSrt(segments);
  const config = buildOptimizerAiConfig(options.aiConfig);
  const result = await subtitleOptimizerCore.optimizeText(srtInput, {
    mode: options.mode || 'rules',
    domain: options.domain || 'general',
    asrProfile: options.asrProfile || 'default',
    ...(config ? { config } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });

  const reparsed = subtitleSrtParser.parseSRT(result.srt);
  if (!reparsed || reparsed.length !== segments.length) {
    return {
      status: 'fallback_original',
      reasonCode: 'srt_reparse_mismatch',
      segments,
      appliedCount: 0,
      reviewCount: result.reviewCount || 0,
    };
  }

  const optimizedSegments = segments.map((segment, index) => ({
    id: index,
    start: segment.start,
    end: segment.end,
    text: reparsed[index].text,
  }));

  return {
    status: result.status,
    reasonCode: result.reasonCode ?? null,
    segments: optimizedSegments,
    appliedCount: result.appliedCount || 0,
    reviewCount: result.reviewCount || 0,
  };
}

export async function optimizePlainText(text, options = {}) {
  const enabled = options.enabled !== false;
  const cleanText = String(text ?? '');
  if (!enabled || !cleanText.trim()) {
    return {
      status: 'skipped',
      reasonCode: null,
      text: cleanText,
      appliedCount: 0,
      reviewCount: 0,
    };
  }

  const config = buildOptimizerAiConfig(options.aiConfig);
  const result = await subtitleOptimizerCore.optimizePlainText(cleanText, {
    mode: options.mode || 'rules',
    domain: options.domain || 'general',
    asrProfile: options.asrProfile || 'default',
    ...(config ? { config } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return {
    status: result.status,
    reasonCode: result.reasonCode ?? null,
    text: result.text ?? cleanText,
    appliedCount: result.appliedCount || 0,
    reviewCount: result.reviewCount || 0,
  };
}
