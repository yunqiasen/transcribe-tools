import test from 'node:test';
import assert from 'node:assert/strict';
import { formatSegmentsAsSrt, formatSegmentsAsVtt, formatVerboseJson } from '../src/formatter.js';
import { optimizeSegments } from '../src/optimizer.js';

test('formats segments into valid SRT, VTT, and OpenAI verbose_json', () => {
  const segments = [
    { id: 0, start: 0.5, end: 2.345, text: '第一句字幕' },
    { id: 1, start: 65.1, end: 3661.007, text: '第二句字幕' },
  ];

  const srt = formatSegmentsAsSrt(segments);
  assert.equal(
    srt,
    [
      '1',
      '00:00:00,500 --> 00:00:02,345',
      '第一句字幕',
      '',
      '2',
      '00:01:05,100 --> 01:01:01,007',
      '第二句字幕',
    ].join('\n'),
  );

  const vtt = formatSegmentsAsVtt(segments);
  assert.equal(
    vtt,
    [
      'WEBVTT',
      '',
      '00:00:00.500 --> 00:00:02.345',
      '第一句字幕',
      '',
      '00:01:05.100 --> 01:01:01.007',
      '第二句字幕',
    ].join('\n'),
  );

  const verbose = formatVerboseJson({
    segments,
    language: 'zh',
    text: '第一句字幕\n第二句字幕',
  });
  assert.equal(verbose.task, 'transcribe');
  assert.equal(verbose.language, 'zh');
  assert.equal(verbose.duration, 3661.007);
  assert.equal(verbose.segments.length, 2);
  assert.equal(verbose.segments[1].text, '第二句字幕');
});

test('optimizes segments through vendored subtitle-optimizer core while keeping timestamps intact', async () => {
  const segments = [
    { id: 0, start: 1.0, end: 3.5, text: '我们在用 cloud code 写代码' },
    { id: 1, start: 4.0, end: 6.25, text: '第二句保持不变' },
  ];

  const result = await optimizeSegments(segments, {
    enabled: true,
    mode: 'rules',
    domain: 'tech',
    asrProfile: 'default',
  });

  assert.equal(result.status, 'rules_only');
  assert.equal(result.segments.length, 2);
  assert.equal(result.segments[0].start, 1.0);
  assert.equal(result.segments[0].end, 3.5);
  assert.equal(result.segments[1].start, 4.0);
  assert.equal(result.segments[1].end, 6.25);
  assert.match(result.segments[0].text, /Claude Code/);
  assert.equal(result.appliedCount, 1);
});

test('returns original segments untouched when optimization is disabled', async () => {
  const segments = [{ id: 0, start: 0.2, end: 1.4, text: 'git hub' }];
  const result = await optimizeSegments(segments, { enabled: false });

  assert.equal(result.status, 'skipped');
  assert.deepEqual(result.segments, segments);
});

test('passes AI config (baseUrl/apiKey/model) through to subtitle-optimizer core in ai mode', async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedAuth = '';
  let capturedModel = '';

  globalThis.fetch = async (url, init = {}) => {
    capturedUrl = String(url);
    capturedAuth = init.headers?.Authorization || '';
    const body = JSON.parse(init.body);
    capturedModel = body.model;
    return Response.json({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              reviewedIds: [1],
              suggestions: [
                {
                  id: 1,
                  before: '我用派森写代码',
                  after: '我用Python写代码',
                  reason: '专有名词纠错',
                  confidence: 'high',
                },
              ],
              ruleReviews: [],
            }),
          },
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    });
  };

  try {
    const segments = [{ id: 0, start: 0.5, end: 2.0, text: '我用派森写代码' }];
    const result = await optimizeSegments(segments, {
      enabled: true,
      mode: 'ai',
      domain: 'tech',
      aiConfig: {
        baseUrl: 'http://127.0.0.1:3425/v1',
        apiKey: 'sk-ai-test',
        model: 'gpt-4o-mini',
      },
    });

    assert.equal(capturedUrl, 'http://127.0.0.1:3425/v1/chat/completions');
    assert.equal(capturedAuth, 'Bearer sk-ai-test');
    assert.equal(capturedModel, 'gpt-4o-mini');
    assert.equal(result.status, 'ai_completed');
    assert.equal(result.segments[0].text, '我用Python写代码');
    assert.equal(result.segments[0].start, 0.5);
    assert.equal(result.segments[0].end, 2.0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('routes AI review through the injected fetchImpl instead of global fetch', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('global fetch must not be called when fetchImpl is injected');
  };

  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), auth: init.headers?.Authorization || '', model: JSON.parse(init.body).model });
    return Response.json({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content: JSON.stringify({
              reviewedIds: [1],
              suggestions: [
                {
                  id: 1,
                  before: '我用派森写代码',
                  after: '我用Python写代码',
                  reason: '专有名词纠错',
                  confidence: 'high',
                },
              ],
              ruleReviews: [],
            }),
          },
        },
      ],
    });
  };

  try {
    const segments = [{ id: 0, start: 0.5, end: 2.0, text: '我用派森写代码' }];
    const result = await optimizeSegments(segments, {
      enabled: true,
      mode: 'ai',
      domain: 'tech',
      fetchImpl,
      aiConfig: {
        baseUrl: 'http://127.0.0.1:3425/v1',
        apiKey: 'sk-ai-test',
        model: 'gpt-4o-mini',
      },
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://127.0.0.1:3425/v1/chat/completions');
    assert.equal(calls[0].auth, 'Bearer sk-ai-test');
    assert.equal(calls[0].model, 'gpt-4o-mini');
    assert.equal(result.status, 'ai_completed');
    assert.equal(result.segments[0].text, '我用Python写代码');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('aborts the AI review request when the parent signal is aborted', async () => {
  const controller = new AbortController();
  let observedSignal = null;
  const fetchImpl = async (_url, init = {}) => {
    observedSignal = init.signal;
    controller.abort();
    return await new Promise((_resolve, reject) => {
      const signal = init.signal;
      if (signal?.aborted) {
        reject(signal.reason ?? new Error('aborted'));
        return;
      }
      signal?.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')), { once: true });
    });
  };

  const segments = [{ id: 0, start: 0.5, end: 2.0, text: '我用派森写代码' }];
  const result = await optimizeSegments(segments, {
    enabled: true,
    mode: 'ai',
    domain: 'tech',
    fetchImpl,
    signal: controller.signal,
    aiConfig: {
      baseUrl: 'http://127.0.0.1:3425/v1',
      apiKey: 'sk-ai-test',
      model: 'gpt-4o-mini',
    },
  });

  assert.ok(observedSignal, 'AI request must receive a combined abort signal');
  assert.equal(observedSignal.aborted, true);
  assert.equal(result.status, 'degraded_rules');
});
