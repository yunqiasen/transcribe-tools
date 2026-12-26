import path from 'node:path';
import { createTimeoutSignal } from './http.js';

const API_REQ_UPLOAD = 'https://member.bilibili.com/x/bcut/rubick-interface/resource/create';
const API_COMMIT_UPLOAD = 'https://member.bilibili.com/x/bcut/rubick-interface/resource/create/complete';
const API_CREATE_TASK = 'https://member.bilibili.com/x/bcut/rubick-interface/task';
const API_QUERY_RESULT = 'https://member.bilibili.com/x/bcut/rubick-interface/task/result';
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const STATE_ERROR = 3;
const STATE_COMPLETE = 4;

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Bcut request aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new Error('Bcut request aborted'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function extractFileFormat(filename) {
  const ext = path.extname(filename || 'audio.mp3').replace(/^\./, '').toLowerCase();
  return ext || 'mp3';
}

export class BcutProvider {
  constructor(options = {}) {
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.httpTimeoutMs = Number(options.httpTimeoutMs ?? 30_000);
    this.pollIntervalMs = Number(options.pollIntervalMs ?? 1_000);
    this.pollTimeoutMs = Number(options.pollTimeoutMs ?? 600_000);
    this.taskRetries = Math.max(1, Number(options.taskRetries ?? 3));
    this.uploadConcurrency = Math.max(1, Number(options.uploadConcurrency ?? 4));
  }

  async _requestJson(url, init = {}, signal) {
    const combinedSignal = createTimeoutSignal(this.httpTimeoutMs, signal);
    const headers = { 'User-Agent': DEFAULT_USER_AGENT, ...(init.headers || {}) };
    const response = await this.fetchImpl(url, { ...init, headers, signal: combinedSignal });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Bcut HTTP ${response.status}: ${text.slice(0, 300)}`);
    }
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error(`Bcut invalid JSON: ${text.slice(0, 300)}`);
    }
    if (payload.code !== 0) {
      const err = new Error(`Bcut API error ${payload.code}: ${payload.message || 'unknown'}`);
      err.code = payload.code;
      throw err;
    }
    return payload.data;
  }

  async _upload(audioBuffer, filename, signal) {
    const format = extractFileFormat(filename);
    const createBody = new URLSearchParams({
      type: '2',
      name: filename || `audio.${format}`,
      size: String(audioBuffer.length),
      resource_file_type: format,
      model_id: '7',
    });
    const created = await this._requestJson(
      API_REQ_UPLOAD,
      { method: 'POST', body: createBody },
      signal,
    );

    const uploadUrls = created.upload_urls || [];
    const perSize = Number(created.per_size || audioBuffer.length);
    const etags = new Array(uploadUrls.length);

    let nextIndex = 0;
    const workerCount = Math.min(this.uploadConcurrency, Math.max(1, uploadUrls.length));
    const workers = Array.from({ length: workerCount }, async () => {
      while (nextIndex < uploadUrls.length) {
        const current = nextIndex;
        nextIndex += 1;
        const chunk = audioBuffer.subarray(current * perSize, (current + 1) * perSize);
        const combinedSignal = createTimeoutSignal(this.httpTimeoutMs, signal);
        const partRes = await this.fetchImpl(uploadUrls[current], {
          method: 'PUT',
          headers: { 'User-Agent': DEFAULT_USER_AGENT },
          body: chunk,
          signal: combinedSignal,
        });
        if (!partRes.ok) {
          throw new Error(`Bcut part upload ${current} failed: HTTP ${partRes.status}`);
        }
        etags[current] = partRes.headers.get('etag') || partRes.headers.get('Etag') || '';
      }
    });
    await Promise.all(workers);

    const commitBody = new URLSearchParams({
      in_boss_key: created.in_boss_key,
      resource_id: created.resource_id,
      etags: etags.join(','),
      upload_id: created.upload_id,
      model_id: '7',
    });
    const committed = await this._requestJson(
      API_COMMIT_UPLOAD,
      { method: 'POST', body: commitBody },
      signal,
    );
    return committed.download_url;
  }

  async _createTask(downloadUrl, signal) {
    for (let attempt = 1; attempt <= this.taskRetries; attempt += 1) {
      try {
        const taskData = await this._requestJson(
          API_CREATE_TASK,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ resource: downloadUrl, model_id: '7' }),
          },
          signal,
        );
        return taskData.task_id;
      } catch (err) {
        if (err.code === -504 && attempt < this.taskRetries) {
          await sleep(2000 * attempt, signal);
          continue;
        }
        throw err;
      }
    }
    throw new Error('Bcut create task failed');
  }

  async _pollResult(taskId, signal) {
    const deadline = Date.now() + this.pollTimeoutMs;
    const queryUrl = `${API_QUERY_RESULT}?model_id=7&task_id=${encodeURIComponent(taskId)}`;
    while (true) {
      const data = await this._requestJson(queryUrl, { method: 'GET' }, signal);
      if (data.state === STATE_COMPLETE) {
        const parsed = typeof data.result === 'string' ? JSON.parse(data.result) : data.result;
        const utterances = Array.isArray(parsed?.utterances) ? parsed.utterances : [];
        if (utterances.length === 0) {
          throw new Error('Bcut returned empty utterances');
        }
        return utterances;
      }
      if (data.state === STATE_ERROR) {
        throw new Error(`Bcut task failed: ${data.remark || 'unknown error'}`);
      }
      if (Date.now() >= deadline) {
        throw new Error(`Bcut polling timed out after ${this.pollTimeoutMs}ms`);
      }
      await sleep(this.pollIntervalMs, signal);
    }
  }

  async transcribe({ audioBuffer, filename = 'audio.mp3', signal }) {
    if (!audioBuffer || audioBuffer.length === 0) {
      throw new Error('Empty audio buffer for Bcut');
    }
    const downloadUrl = await this._upload(audioBuffer, filename, signal);
    const taskId = await this._createTask(downloadUrl, signal);
    const utterances = await this._pollResult(taskId, signal);
    const text = utterances
      .map((item) => String(item.transcript ?? '').trim())
      .filter(Boolean)
      .join('\n');
    return {
      backend: 'bcut',
      text,
      language: 'auto',
      utterances,
    };
  }
}
