import test from 'node:test';
import assert from 'node:assert/strict';
import { createGatewayFromEnv, createHttpApp } from '../src/server.js';
import { TranscribeGateway } from '../src/gateway.js';

function buildMockGateway() {
  return new TranscribeGateway({
    providers: {
      bcut: {
        async transcribe() {
          return {
            backend: 'bcut',
            text: '你好世界',
            language: 'zh',
            utterances: [
              {
                start_time: 0,
                end_time: 1600,
                transcript: '你好世界',
                words: [
                  { label: '你', start_time: 0, end_time: 400 },
                  { label: '好', start_time: 400, end_time: 800 },
                  { label: '世', start_time: 800, end_time: 1200 },
                  { label: '界', start_time: 1200, end_time: 1600 },
                ],
              },
            ],
          };
        },
      },
      qwen: {
        async transcribe() {
          return { backend: 'qwen', text: '你好，世界！', language: 'zh' };
        },
      },
      minimax: {
        async transcribe() {
          return { backend: 'minimax', text: '你好，世界。', language: 'zh' };
        },
      },
    },
  });
}

test('HTTP handler serves /health, /v1/models, and /v1/audio/transcriptions multipart requests', async () => {
  const handler = createHttpApp({
    gateway: buildMockGateway(),
    apiKey: 'secret-key',
  });

  const healthRes = await handler(new Request('http://localhost/health'));
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.status, 'ok');
  assert.deepEqual(healthJson.models, [
    'minimax-transcribe',
    'qwen3-transcribe',
    'bcut-transcribe',
    'minimax-transcribe-raw',
    'qwen3-transcribe-raw',
  ]);

  const modelsRes = await handler(new Request('http://localhost/v1/models'));
  assert.equal(modelsRes.status, 200);
  const modelsJson = await modelsRes.json();
  assert.equal(modelsJson.object, 'list');
  assert.equal(modelsJson.data.length, 5);

  const unauthForm = new FormData();
  unauthForm.append('model', 'minimax-transcribe');
  unauthForm.append('file', new Blob([Buffer.from('fake-audio')]), 'sample.mp3');
  const unauthRes = await handler(
    new Request('http://localhost/v1/audio/transcriptions', { method: 'POST', body: unauthForm }),
  );
  assert.equal(unauthRes.status, 401);

  const srtForm = new FormData();
  srtForm.append('model', 'minimax-transcribe');
  srtForm.append('response_format', 'srt');
  srtForm.append('file', new Blob([Buffer.from('fake-audio')]), 'sample.mp3');
  const srtRes = await handler(
    new Request('http://localhost/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: 'Bearer secret-key' },
      body: srtForm,
    }),
  );
  assert.equal(srtRes.status, 200);
  assert.equal(srtRes.headers.get('x-subtitle-optimize-status'), 'rules_only');
  assert.equal(srtRes.headers.get('x-subtitle-optimize-reason'), null);
  const srtText = await srtRes.text();
  assert.match(srtText, /00:00:00,000 --> 00:00:01,600\n你好，世界。/);
});

test('HTTP handler returns 400 when file or model is missing or unsupported', async () => {
  const handler = createHttpApp({ gateway: buildMockGateway() });

  const noFileForm = new FormData();
  noFileForm.append('model', 'bcut-transcribe');
  const noFileRes = await handler(
    new Request('http://localhost/v1/audio/transcriptions', { method: 'POST', body: noFileForm }),
  );
  assert.equal(noFileRes.status, 400);

  const badModelForm = new FormData();
  badModelForm.append('model', 'unknown-model');
  badModelForm.append('file', new Blob([Buffer.from('x')]), 'a.mp3');
  const badModelRes = await handler(
    new Request('http://localhost/v1/audio/transcriptions', { method: 'POST', body: badModelForm }),
  );
  assert.equal(badModelRes.status, 400);

  const noModelForm = new FormData();
  noModelForm.append('file', new Blob([Buffer.from('x')]), 'a.mp3');
  const noModelRes = await handler(
    new Request('http://localhost/v1/audio/transcriptions', { method: 'POST', body: noModelForm }),
  );
  assert.equal(noModelRes.status, 400);
});

test('createGatewayFromEnv wires SUBTITLE_AI_* environment variables into optimizeDefaults.aiConfig', () => {
  const gateway = createGatewayFromEnv({
    SUBTITLE_OPTIMIZE: 'true',
    SUBTITLE_OPTIMIZE_MODE: 'ai',
    SUBTITLE_OPTIMIZE_DOMAIN: 'tech',
    SUBTITLE_AI_BASE_URL: 'http://127.0.0.1:3425/v1',
    SUBTITLE_AI_KEY: 'sk-local',
    SUBTITLE_AI_MODEL: 'gpt-4o-mini',
  });

  assert.equal(gateway.optimizeDefaults.mode, 'ai');
  assert.equal(gateway.optimizeDefaults.domain, 'tech');
  assert.deepEqual(gateway.optimizeDefaults.aiConfig, {
    baseUrl: 'http://127.0.0.1:3425/v1',
    apiKey: 'sk-local',
    model: 'gpt-4o-mini',
  });
});
