import test from 'node:test';
import assert from 'node:assert/strict';
import { TranscribeGateway } from '../src/gateway.js';

function createStubProviders({ bcutShouldFail = false } = {}) {
  const callLog = [];
  return {
    callLog,
    bcut: {
      async transcribe() {
        callLog.push('bcut');
        if (bcutShouldFail) {
          throw new Error('bcut upstream down');
        }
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
        callLog.push('qwen');
        return {
          backend: 'qwen',
          text: '我们用 cloud code 写代码。',
          language: 'zh',
        };
      },
    },
    minimax: {
      async transcribe() {
        callLog.push('minimax');
        return {
          backend: 'minimax',
          text: '我们用Python写代码。',
          language: 'zh',
        };
      },
    },
  };
}

test('exposes exactly the five agreed transcription models and rejects legacy aliases', async () => {
  const gateway = new TranscribeGateway({ providers: createStubProviders() });
  const ids = gateway.listModels().map((card) => card.id);
  assert.deepEqual(ids, [
    'minimax-transcribe',
    'qwen3-transcribe',
    'bcut-transcribe',
    'minimax-transcribe-raw',
    'qwen3-transcribe-raw',
  ]);

  await assert.rejects(
    () =>
      gateway.transcribe({
        model: 'minimax-asr',
        audioBuffer: Buffer.from('audio'),
        filename: 'test.mp3',
      }),
    (err) => err.status === 400 && err.code === 'model_not_found',
  );
});

test('returns 400 when model parameter is omitted', async () => {
  const gateway = new TranscribeGateway({ providers: createStubProviders() });
  await assert.rejects(
    () =>
      gateway.transcribe({
        audioBuffer: Buffer.from('audio'),
        filename: 'test.mp3',
      }),
    (err) => err.status === 400 && err.code === 'missing_model',
  );
});

test('raw models skip bcut and subtitle-optimizer and reject timeline formats with 400', async () => {
  const providers = createStubProviders();
  const gateway = new TranscribeGateway({
    providers,
    optimizeDefaults: { enabled: true, mode: 'rules', domain: 'tech' },
  });

  const rawResult = await gateway.transcribe({
    model: 'qwen3-transcribe-raw',
    audioBuffer: Buffer.from('audio'),
    filename: 'test.mp3',
    responseFormat: 'json',
  });

  assert.deepEqual(providers.callLog, ['qwen']);
  assert.equal(rawResult.optimizeStatus, 'skipped');
  assert.equal(rawResult.optimizeReason, null);
  assert.deepEqual(JSON.parse(rawResult.body), { text: '我们用 cloud code 写代码。' });

  await assert.rejects(
    () =>
      gateway.transcribe({
        model: 'minimax-transcribe-raw',
        audioBuffer: Buffer.from('audio'),
        filename: 'test.mp3',
        responseFormat: 'srt',
      }),
    (err) =>
      err.status === 400 &&
      err.code === 'unsupported_raw_format' &&
      /minimax-transcribe/.test(err.message),
  );
});

test('skips bcut when minimax-transcribe is called with default json response_format', async () => {
  const providers = createStubProviders();
  const gateway = new TranscribeGateway({ providers });

  const result = await gateway.transcribe({
    model: 'minimax-transcribe',
    audioBuffer: Buffer.from('audio'),
    filename: 'test.mp3',
    responseFormat: 'json',
  });

  assert.deepEqual(providers.callLog, ['minimax']);
  assert.equal(result.contentType, 'application/json; charset=utf-8');
  assert.deepEqual(JSON.parse(result.body), { text: '我们用Python写代码。' });
});

test('applies subtitle-optimizer to plain json output when qwen3-transcribe skips bcut', async () => {
  const providers = createStubProviders();
  const gateway = new TranscribeGateway({
    providers,
    optimizeDefaults: { enabled: true, mode: 'rules', domain: 'tech' },
  });

  const result = await gateway.transcribe({
    model: 'qwen3-transcribe',
    audioBuffer: Buffer.from('audio'),
    filename: 'test.mp3',
    responseFormat: 'json',
  });

  assert.deepEqual(providers.callLog, ['qwen']);
  assert.match(JSON.parse(result.body).text, /Claude Code/);
});

test('returns 400 GatewayRequestError for invalid optimize_mode or optimize_domain', async () => {
  const gateway = new TranscribeGateway({ providers: createStubProviders() });

  await assert.rejects(
    () =>
      gateway.transcribe({
        model: 'minimax-transcribe',
        audioBuffer: Buffer.from('audio'),
        filename: 'test.mp3',
        optimizeMode: 'bogus',
      }),
    (err) => err.status === 400 && err.code === 'invalid_optimize_mode',
  );
});

test('combines qwen text with bcut timeline and runs subtitle-optimizer for srt output', async () => {
  const providers = createStubProviders();
  const gateway = new TranscribeGateway({
    providers,
    optimizeDefaults: { enabled: true, mode: 'rules', domain: 'tech' },
  });

  const result = await gateway.transcribe({
    model: 'qwen3-transcribe',
    audioBuffer: Buffer.from('audio'),
    filename: 'test.mp3',
    responseFormat: 'srt',
  });

  assert.ok(providers.callLog.includes('qwen'));
  assert.ok(providers.callLog.includes('bcut'));
  assert.equal(result.contentType, 'text/plain; charset=utf-8');
  assert.equal(result.optimizeStatus, 'rules_only');
  assert.equal(result.optimizeReason, null);
  assert.match(result.body, /00:00:01,000 --> 00:00:03,400/);
  assert.match(result.body, /Claude Code/);
});

test('reports degraded_rules and reasonCode when AI subtitle optimization fails', async () => {
  const providers = createStubProviders();
  const gateway = new TranscribeGateway({
    providers,
    optimizeDefaults: { enabled: true, mode: 'ai', domain: 'tech' },
  });

  const result = await gateway.transcribe({
    model: 'bcut-transcribe',
    audioBuffer: Buffer.from('audio'),
    filename: 'test.mp3',
    responseFormat: 'srt',
  });

  assert.equal(result.optimizeStatus, 'degraded_rules');
  assert.equal(result.optimizeReason, 'missing_ai_config');
});

test('fails with error instead of fabricating timestamps when bcut fails on srt request', async () => {
  const providers = createStubProviders({ bcutShouldFail: true });
  const gateway = new TranscribeGateway({ providers });

  await assert.rejects(
    () =>
      gateway.transcribe({
        model: 'minimax-transcribe',
        audioBuffer: Buffer.from('audio'),
        filename: 'test.mp3',
        responseFormat: 'srt',
      }),
    /bcut upstream down/,
  );
});

test('bcut-transcribe returns optimized verbose_json using native bcut utterances', async () => {
  const providers = createStubProviders();
  const gateway = new TranscribeGateway({ providers });

  const result = await gateway.transcribe({
    model: 'bcut-transcribe',
    audioBuffer: Buffer.from('audio'),
    filename: 'test.mp3',
    responseFormat: 'verbose_json',
  });

  assert.deepEqual(providers.callLog, ['bcut']);
  const payload = JSON.parse(result.body);
  assert.equal(payload.task, 'transcribe');
  assert.equal(payload.segments.length, 1);
  assert.equal(payload.segments[0].start, 1.0);
  assert.equal(payload.segments[0].end, 3.4);
  assert.equal(payload.segments[0].text, '我们用派森写代码');
});
