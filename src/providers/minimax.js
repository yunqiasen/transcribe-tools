import { createTimeoutSignal } from './http.js';

export function normalizeMiniMaxUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return trimmed;
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (/\/audio\/transcriptions$/i.test(cleanPath)) {
    parsed.pathname = cleanPath;
    return parsed.href;
  }
  if (/\/v1$/i.test(cleanPath)) {
    parsed.pathname = `${cleanPath}/audio/transcriptions`;
    return parsed.href;
  }
  parsed.pathname = `${cleanPath}/v1/audio/transcriptions`;
  return parsed.href;
}

export class MiniMaxProvider {
  constructor(options = {}) {
    this.apiUrl = normalizeMiniMaxUrl(options.apiUrl);
    this.apiKey = String(options.apiKey || '').trim();
    this.upstreamModel = String(options.upstreamModel || 'minimax-code/MiniMax-Transcribe').trim();
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.timeoutMs = Number(options.timeoutMs ?? 300_000);
  }

  async transcribe({
    audioBuffer,
    filename = 'audio.mp3',
    contentType = 'application/octet-stream',
    language,
    prompt,
    signal,
  }) {
    const resolvedUrl = this.apiUrl;
    const resolvedKey = this.apiKey;
    const resolvedModel = this.upstreamModel;

    if (!resolvedUrl) {
      throw new Error('MiniMax API URL is not configured (set MINIMAX_API_URL)');
    }
    if (!resolvedModel) {
      throw new Error('MiniMax upstream model is not configured (set MINIMAX_MODEL)');
    }

    const form = new FormData();
    form.append('model', resolvedModel);
    form.append('file', new Blob([audioBuffer], { type: contentType }), filename || 'audio.mp3');
    if (language && language !== 'auto') {
      form.append('language', language);
    }
    if (prompt) {
      form.append('prompt', prompt);
    }

    const headers = {};
    if (resolvedKey) {
      headers.Authorization = /^Bearer\s+/i.test(resolvedKey) ? resolvedKey : `Bearer ${resolvedKey}`;
    }

    const combinedSignal = createTimeoutSignal(this.timeoutMs, signal);

    const response = await this.fetchImpl(resolvedUrl, {
      method: 'POST',
      headers,
      body: form,
      signal: combinedSignal,
    });
    const rawBody = await response.text();
    if (!response.ok) {
      throw new Error(`MiniMax upstream failed (${response.status}): ${rawBody.slice(0, 300)}`);
    }

    let parsed;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return {
        backend: 'minimax',
        text: rawBody.trim(),
        language: language || 'auto',
      };
    }

    const text = typeof parsed?.text === 'string' ? parsed.text : '';
    return {
      backend: 'minimax',
      text,
      language: typeof parsed?.language === 'string' ? parsed.language : language || 'auto',
    };
  }
}
