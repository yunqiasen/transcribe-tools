import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TranscribeToolsPlugin } from '../index.mjs';

async function buildMultipartInit(fields) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (value && typeof value === 'object' && value.filename) {
      form.append(key, new Blob([value.bytes], { type: value.type || 'audio/mpeg' }), value.filename);
    } else if (value !== undefined) {
      form.append(key, String(value));
    }
  }
  const req = new Request('https://transcribe-tools.local/v1/audio/transcriptions', {
    method: 'POST',
    body: form,
  });
  const contentType = req.headers.get('content-type');
  const rawBytes = Buffer.from(await req.arrayBuffer());
  return {
    method: 'POST',
    headers: new Headers({ 'content-type': contentType }),
    body: rawBytes,
  };
}

function createStubProviders() {
  return {
    bcut: {
      async transcribe() {
        return {
          backend: 'bcut',
          text: '我们用派森写代码',
          language: 'zh',
          utterances: [
            {
              start_time: 1000,
              end_time: 3400,
              transcript: '我们用派森写代码',
              words: [
                { label: '我', start_time: 1000, end_time: 1300 },
                { label: '们', start_time: 1300, end_time: 1600 },
                { label: '用', start_time: 1600, end_time: 1900 },
                { label: '派', start_time: 1900, end_time: 2200 },
                { label: '森', start_time: 2200, end_time: 2500 },
                { label: '写', start_time: 2500, end_time: 2800 },
                { label: '代', start_time: 2800, end_time: 3100 },
                { label: '码', start_time: 3100, end_time: 3400 },
              ],
            },
          ],
        };
      },
    },
    qwen: {
      async transcribe() {
        return { backend: 'qwen', text: '我们用 cloud code 写代码。', language: 'zh' };
      },
    },
    minimax: {
      async transcribe() {
        return { backend: 'minimax', text: '我们用Python写代码。', language: 'zh' };
      },
    },
  };
}

test('auth.loader().fetch handles binary Buffer multipart transcription, options hot toggle, and rejects non-transcription paths', async () => {
  const toggleState = { optimize: true, ai_optimize: false, tech_domain: true };
  const hooks = await TranscribeToolsPlugin(
    {
      magpie: {
        option: (_provider, key) => toggleState[key],
        cardActions: true,
      },
    },
    { providers: createStubProviders() },
  );

  const freeAuth = {
    type: 'api',
    key: 'transcribe-tools:default',
    metadata: { email: 'default', profileName: 'default', minimax: null, ai: null },
  };
  const loaded = await hooks.auth.loader(async () => freeAuth);
  assert.equal(typeof loaded.fetch, 'function');

  const nonAudioRes = await loaded.fetch('https://transcribe-tools.local/v1/chat/completions', {
    method: 'POST',
    body: JSON.stringify({ model: 'qwen3-transcribe' }),
  });
  assert.equal(nonAudioRes.status, 400);

  const binaryAudio = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0xfe, 0x80]);
  const srtInit = await buildMultipartInit({
    model: 'qwen3-transcribe',
    response_format: 'srt',
    file: { bytes: binaryAudio, filename: 'clip.mp3' },
  });
  const srtRes = await loaded.fetch('https://transcribe-tools.local/v1/audio/transcriptions', srtInit);
  assert.equal(srtRes.status, 200);
  assert.equal(srtRes.headers.get('x-subtitle-optimize-status'), 'rules_only');
  const srtBody = await srtRes.text();
  assert.match(srtBody, /00:00:01,000 --> 00:00:03,400/);
  assert.match(srtBody, /Claude Code/);

  toggleState.tech_domain = false;
  const rawInit = await buildMultipartInit({
    model: 'qwen3-transcribe-raw',
    response_format: 'json',
    file: { bytes: binaryAudio, filename: 'clip.mp3' },
  });
  const rawRes = await loaded.fetch('https://transcribe-tools.local/v1/audio/transcriptions', rawInit);
  assert.equal(rawRes.status, 200);
  assert.equal(rawRes.headers.get('x-subtitle-optimize-status'), 'skipped');
  assert.deepEqual(await rawRes.json(), { text: '我们用 cloud code 写代码。' });

  const unconfiguredMiniMaxInit = await buildMultipartInit({
    model: 'minimax-transcribe',
    response_format: 'srt',
    file: { bytes: binaryAudio, filename: 'clip.mp3' },
  });
  const unconfiguredRes = await loaded.fetch(
    'https://transcribe-tools.local/v1/audio/transcriptions',
    unconfiguredMiniMaxInit,
  );
  assert.equal(unconfiguredRes.status, 400);
  assert.match(await unconfiguredRes.text(), /MiniMax/);
});

test('degraded AI optimization emits log + toast + headers and surfaces in auth.usage, and auth.action test-ai refreshes health', async () => {
  const logs = [];
  const toasts = [];
  let aiReachable = false;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-health-'));
  const healthFilePath = path.join(tempDir, 'health.json');

  const originalFetch = globalThis.fetch;
  const mockProbeAndReviewFetch = async (url) => {
    if (String(url).includes('/chat/completions')) {
      if (!aiReachable) {
        return new Response(JSON.stringify({ error: { message: 'token expired' } }), { status: 401 });
      }
      return Response.json({
        choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
      });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };
  globalThis.fetch = mockProbeAndReviewFetch;

  try {
    const hooks = await TranscribeToolsPlugin(
      {
        client: {
          app: {
            log: async (entry) => {
              logs.push(entry);
            },
          },
          tui: {
            showToast: async (toast) => {
              toasts.push(toast);
            },
          },
        },
        magpie: {
          option: (_provider, key) => ({ optimize: true, ai_optimize: true, tech_domain: false }[key]),
          cardActions: true,
        },
      },
      { providers: createStubProviders(), fetchImpl: mockProbeAndReviewFetch, healthFilePath },
    );

    const aiAuth = {
      type: 'api',
      key: 'transcribe-tools:pro',
      metadata: {
        email: 'pro',
        profileName: 'pro',
        minimax: null,
        ai: {
          baseUrl: 'http://127.0.0.1:3425/v1',
          model: 'gpt-4o-mini',
          apiKey: 'sk-ai-key',
        },
      },
    };

    const loaded = await hooks.auth.loader(async () => aiAuth);
    const init = await buildMultipartInit({
      model: 'bcut-transcribe',
      response_format: 'srt',
      file: { bytes: Buffer.from([0xff, 0xfb, 0x01]), filename: 'clip.mp3' },
    });
    const res = await loaded.fetch('https://transcribe-tools.local/v1/audio/transcriptions', init);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-subtitle-optimize-status'), 'degraded_rules');
    assert.equal(res.headers.get('x-subtitle-optimize-reason'), 'ai_http_401');
    assert.equal(logs.length, 1);
    assert.equal(toasts.length, 1);

    const usageDegraded = await hooks.auth.usage(async () => aiAuth);
    assert.ok(Array.isArray(usageDegraded.windows));
    assert.equal(usageDegraded.windows[0].aside, true);
    assert.equal(usageDegraded.windows[0].used, undefined);
    assert.match(usageDegraded.windows[0].display, /ai_http_401/);
    assert.equal(usageDegraded.actions[0].id, 'test-ai');

    const freshHooks = await TranscribeToolsPlugin(
      { magpie: { cardActions: true } },
      { providers: createStubProviders(), fetchImpl: mockProbeAndReviewFetch, healthFilePath },
    );
    const usageAcrossProcess = await freshHooks.auth.usage(async () => aiAuth);
    assert.match(usageAcrossProcess.windows[0].display, /ai_http_401/);

    aiReachable = true;
    const actionRes = await hooks.auth.action(async () => aiAuth, 'transcribe-tools', {
      id: 'test-ai',
    });
    assert.match(actionRes.message, /connected/i);
    assert.match(actionRes.messages.zh, /正常/);

    const usageHealthy = await hooks.auth.usage(async () => aiAuth);
    assert.match(usageHealthy.windows[0].display, /正常/);

    aiReachable = false;
    await assert.rejects(
      () => hooks.auth.action(async () => aiAuth, 'transcribe-tools', { id: 'test-ai' }),
      /401|token expired/,
    );
    const usageFailedAgain = await hooks.auth.usage(async () => aiAuth);
    assert.match(usageFailedAgain.windows[0].display, /ai_http_401/);
  } finally {
    globalThis.fetch = originalFetch;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
