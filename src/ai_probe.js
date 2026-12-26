import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createTimeoutSignal } from './providers/http.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const aiReviewCore = require(
  path.join(currentDir, '..', 'vendor', 'subtitle-optimizer', 'core', 'ai-review.js'),
);

const DEFAULT_PROBE_TIMEOUT_MS = 15_000;
const DEFAULT_MODELS_TIMEOUT_MS = 10_000;
const ASR_MODEL_HINT_RE = /(transcribe|whisper|asr|speech|stt)/i;

export function normalizeAiConfig(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const rawUrl = String(source.apiUrl || source.baseUrl || '').trim();
  const model = String(source.model || '').trim();
  const apiKey = String(source.apiKey || '').trim();
  if (!rawUrl || !model || !apiKey) {
    return null;
  }
  const isFullEndpoint = /\/chat\/completions\/?$/i.test(rawUrl);
  if (isFullEndpoint) {
    return { apiUrl: rawUrl.replace(/\/+$/, ''), model, apiKey };
  }
  return { baseUrl: rawUrl.replace(/\/+$/, ''), model, apiKey };
}

export function resolveModelsEndpoint(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (/\/models$/i.test(cleanPath)) {
    parsed.pathname = cleanPath;
  } else if (/\/chat\/completions$/i.test(cleanPath)) {
    parsed.pathname = cleanPath.replace(/\/chat\/completions$/i, '/models');
  } else if (/\/audio\/transcriptions$/i.test(cleanPath)) {
    parsed.pathname = cleanPath.replace(/\/audio\/transcriptions$/i, '/models');
  } else if (/\/v1$/i.test(cleanPath)) {
    parsed.pathname = `${cleanPath}/models`;
  } else {
    parsed.pathname = `${cleanPath}/v1/models`;
  }
  parsed.search = '';
  parsed.hash = '';
  return parsed.href;
}

function uniqueModelIds(list) {
  const seen = new Set();
  const ids = [];
  for (const item of Array.isArray(list) ? list : []) {
    const id = typeof item === 'string' ? item.trim() : String(item?.id || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function isAsrModelEntry(item) {
  if (item && typeof item === 'object' && item.kind === 'transcription') return true;
  return ASR_MODEL_HINT_RE.test(typeof item === 'string' ? item : String(item?.id || ''));
}

function isChatModelEntry(item) {
  if (item && typeof item === 'object' && item.kind === 'transcription') return false;
  const output = item?.modalities?.output;
  return !(Array.isArray(output) && output.length === 0);
}

export async function fetchUpstreamModels(
  { baseUrl, apiKey },
  { fetchImpl = globalThis.fetch, signal, timeoutMs = DEFAULT_MODELS_TIMEOUT_MS, kind = 'chat' } = {},
) {
  const endpoint = resolveModelsEndpoint(baseUrl);
  if (!endpoint) return [];
  const headers = { Accept: 'application/json' };
  const trimmedKey = String(apiKey || '').trim();
  if (trimmedKey) {
    headers.Authorization = /^Bearer\s+/i.test(trimmedKey) ? trimmedKey : `Bearer ${trimmedKey}`;
  }
  const combinedSignal = createTimeoutSignal(timeoutMs, signal);
  const requestList = async (url) => {
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      headers,
      signal: combinedSignal,
    });
    if (!response.ok) return [];
    const payload = await response.json();
    return Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : [];
  };
  try {
    if (kind === 'transcription') {
      const asrList = await requestList(`${endpoint}?kind=transcription`);
      const asrIds = uniqueModelIds(asrList.filter(isAsrModelEntry));
      return asrIds.length > 0 ? asrIds : uniqueModelIds((await requestList(endpoint)).filter(isAsrModelEntry));
    }
    const allList = await requestList(endpoint);
    return uniqueModelIds(allList.filter(isChatModelEntry));
  } catch {
    return [];
  }
}

export async function probeAiConfig(rawConfig, { fetchImpl = globalThis.fetch, signal, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS } = {}) {
  const normalized = normalizeAiConfig(rawConfig);
  if (!normalized) {
    return { ok: false, code: 'missing_ai_config', error: 'AI 字幕优化的接口地址、模型名和 API Key 均不能为空' };
  }

  let resolved;
  try {
    resolved = aiReviewCore.resolveConfig(normalized, {});
  } catch (err) {
    const code = err?.code || 'invalid_config';
    const hint =
      code === 'invalid_api_url'
        ? 'AI 接口地址无效：请填写有效的 http:// 或 https:// 地址（不含查询参数或凭据）'
        : `AI 配置校验失败 (${code})`;
    return { ok: false, code, error: hint };
  }

  const combinedSignal = createTimeoutSignal(timeoutMs, signal);
  try {
    const response = await fetchImpl(resolved.apiUrl, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${resolved.apiKey}`,
      },
      body: JSON.stringify({
        model: resolved.model,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        temperature: 0,
      }),
      signal: combinedSignal,
    });
    const rawText = await response.text();
    if (!response.ok) {
      let detail = rawText.slice(0, 200);
      try {
        const parsed = JSON.parse(rawText);
        if (parsed?.error?.message) detail = String(parsed.error.message).slice(0, 200);
      } catch {}
      return {
        ok: false,
        code: `ai_http_${response.status}`,
        error: `AI 接口校验失败 (HTTP ${response.status}): ${detail}`,
      };
    }
    return {
      ok: true,
      code: null,
      apiUrl: resolved.apiUrl,
      model: resolved.model,
    };
  } catch (err) {
    return {
      ok: false,
      code: 'ai_network_error',
      error: `无法连接 AI 接口: ${err?.message || String(err)}`.slice(0, 300),
    };
  }
}
