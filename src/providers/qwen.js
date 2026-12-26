import { createTimeoutSignal } from './http.js';

const DEFAULT_QWEN_BASE_URL = 'https://qwen-qwen3-asr-demo.ms.show';
const DEFAULT_USER_AGENT = 'Mozilla/5.0 AppleWebKit/537.36 Chrome/143 Safari/537';

export class QwenProvider {
  constructor(options = {}) {
    this.baseUrl = String(options.baseUrl || DEFAULT_QWEN_BASE_URL).replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.timeoutMs = Number(options.timeoutMs ?? 300_000);
    this.defaultLanguage = options.defaultLanguage || 'auto';
  }

  _headers(extra = {}) {
    return {
      'User-Agent': DEFAULT_USER_AGENT,
      Referer: this.baseUrl,
      ...extra,
    };
  }

  async _upload(audioBuffer, filename, signal) {
    const form = new FormData();
    const blob = new Blob([audioBuffer], { type: 'application/octet-stream' });
    form.append('files', blob, filename || 'audio.wav');
    const combinedSignal = createTimeoutSignal(this.timeoutMs, signal);

    const response = await this.fetchImpl(`${this.baseUrl}/gradio_api/upload`, {
      method: 'POST',
      headers: this._headers(),
      body: form,
      signal: combinedSignal,
    });
    const body = await response.text();
    if (!response.ok) {
      throw new Error(`Qwen upload failed (${response.status}): ${body.slice(0, 300)}`);
    }
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new Error(`Qwen upload returned invalid JSON: ${body.slice(0, 300)}`);
    }
    if (!Array.isArray(parsed) || !parsed[0]) {
      throw new Error(`Qwen upload returned unexpected payload: ${body.slice(0, 300)}`);
    }
    return String(parsed[0]);
  }

  async transcribe({
    audioBuffer,
    filename = 'audio.wav',
    prompt = '',
    language,
    signal,
  }) {
    const remotePath = await this._upload(audioBuffer, filename, signal);
    const combinedSignal = createTimeoutSignal(this.timeoutMs, signal);

    const payload = {
      data: [
        { path: remotePath, meta: { _type: 'gradio.FileData' } },
        prompt || '',
        language || this.defaultLanguage,
        false,
      ],
    };

    const response = await this.fetchImpl(`${this.baseUrl}/gradio_api/run/asr_inference`, {
      method: 'POST',
      headers: this._headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
      signal: combinedSignal,
    });
    const body = await response.text();
    if (!response.ok) {
      throw new Error(`Qwen inference failed (${response.status}): ${body.slice(0, 300)}`);
    }
    let decoded;
    try {
      decoded = JSON.parse(body);
    } catch {
      throw new Error(`Qwen inference returned invalid JSON: ${body.slice(0, 300)}`);
    }
    const data = decoded?.data;
    if (!Array.isArray(data) || typeof data[0] !== 'string') {
      throw new Error(`Qwen inference returned unexpected payload: ${body.slice(0, 300)}`);
    }
    return {
      backend: 'qwen',
      text: data[0],
      language: typeof data[1] === 'string' ? data[1] : language || this.defaultLanguage,
    };
  }
}
