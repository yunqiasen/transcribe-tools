import test from 'node:test';
import assert from 'node:assert/strict';
import { BcutProvider } from '../src/providers/bcut.js';
import { QwenProvider } from '../src/providers/qwen.js';
import { MiniMaxProvider, normalizeMiniMaxUrl } from '../src/providers/minimax.js';

test('BcutProvider uploads chunks, creates task, polls, and returns text with word-level utterances', async () => {
  const calls = [];
  let pollCount = 0;

  const fakeFetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET' });
    if (String(url).includes('/resource/create/complete')) {
      return Response.json({
        code: 0,
        message: 'ok',
        data: { resource_id: 'res-1', download_url: 'https://cdn.example/audio.mp3' },
      });
    }
    if (String(url).includes('/resource/create')) {
      return Response.json({
        code: 0,
        message: 'ok',
        data: {
          resource_id: 'res-1',
          in_boss_key: 'boss-1',
          size: 8,
          per_size: 4,
          upload_id: 'up-1',
          upload_urls: ['https://upload.example/part0', 'https://upload.example/part1'],
        },
      });
    }
    if (String(url).includes('upload.example/part')) {
      return new Response('', { status: 200, headers: { Etag: '"etag-chunk"' } });
    }
    if (String(url).includes('/task/result')) {
      pollCount += 1;
      if (pollCount === 1) {
        return Response.json({ code: 0, message: 'ok', data: { task_id: 'task-1', state: 1, remark: 'running', result: '' } });
      }
      return Response.json({
        code: 0,
        message: 'ok',
        data: {
          task_id: 'task-1',
          state: 4,
          remark: 'done',
          result: JSON.stringify({
            utterances: [
              {
                start_time: 100,
                end_time: 900,
                transcript: '你好',
                words: [
                  { label: '你', start_time: 100, end_time: 500 },
                  { label: '好', start_time: 500, end_time: 900 },
                ],
              },
            ],
          }),
        },
      });
    }
    if (String(url).includes('/task')) {
      return Response.json({ code: 0, message: 'ok', data: { task_id: 'task-1' } });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const provider = new BcutProvider({ fetchImpl: fakeFetch, pollIntervalMs: 1, pollTimeoutMs: 5000 });
  const result = await provider.transcribe({
    audioBuffer: Buffer.from('12345678'),
    filename: 'sample.mp3',
  });

  assert.equal(result.backend, 'bcut');
  assert.equal(result.text, '你好');
  assert.equal(result.utterances.length, 1);
  assert.equal(result.utterances[0].words.length, 2);
  assert.equal(calls.filter((call) => call.method === 'PUT').length, 2);
});

test('QwenProvider uploads audio to gradio and invokes asr_inference', async () => {
  let inferencePayload = null;
  const fakeFetch = async (url, init = {}) => {
    if (String(url).endsWith('/gradio_api/upload')) {
      return Response.json(['/tmp/gradio/audio.wav']);
    }
    if (String(url).endsWith('/gradio_api/run/asr_inference')) {
      inferencePayload = JSON.parse(init.body);
      return Response.json({ data: ['这是千问转录文本', 'zh'] });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const provider = new QwenProvider({
    baseUrl: 'https://qwen.example',
    fetchImpl: fakeFetch,
  });
  const result = await provider.transcribe({
    audioBuffer: Buffer.from('wav-bytes'),
    filename: 'demo.wav',
    language: 'zh',
    prompt: 'tech',
  });

  assert.equal(result.backend, 'qwen');
  assert.equal(result.text, '这是千问转录文本');
  assert.equal(result.language, 'zh');
  assert.equal(inferencePayload.data[0].path, '/tmp/gradio/audio.wav');
  assert.equal(inferencePayload.data[1], 'tech');
  assert.equal(inferencePayload.data[2], 'zh');
});

test('MiniMaxProvider posts OpenAI multipart transcription request with configured URL, key, and model', async () => {
  let capturedUrl = '';
  let capturedAuth = '';
  let capturedModel = '';
  let capturedFileName = '';

  const fakeFetch = async (url, init = {}) => {
    capturedUrl = String(url);
    capturedAuth = init.headers?.Authorization || init.headers?.authorization || '';
    capturedModel = init.body.get('model');
    const file = init.body.get('file');
    capturedFileName = file?.name || '';
    return Response.json({ text: '这是 MiniMax 转录结果', language: 'zh' });
  };

  const provider = new MiniMaxProvider({
    apiUrl: 'http://127.0.0.1:3425/v1/audio/transcriptions',
    apiKey: 'sk-test-token',
    upstreamModel: 'minimax-code/MiniMax-Transcribe',
    fetchImpl: fakeFetch,
  });

  const result = await provider.transcribe({
    audioBuffer: Buffer.from('mp3-bytes'),
    filename: 'clip.mp3',
    language: 'zh',
  });

  assert.equal(capturedUrl, 'http://127.0.0.1:3425/v1/audio/transcriptions');
  assert.equal(capturedAuth, 'Bearer sk-test-token');
  assert.equal(capturedModel, 'minimax-code/MiniMax-Transcribe');
  assert.equal(capturedFileName, 'clip.mp3');
  assert.equal(result.backend, 'minimax');
  assert.equal(result.text, '这是 MiniMax 转录结果');
});

test('normalizeMiniMaxUrl completes base URLs to /v1/audio/transcriptions', () => {
  assert.equal(
    normalizeMiniMaxUrl('http://127.0.0.1:3425'),
    'http://127.0.0.1:3425/v1/audio/transcriptions',
  );
  assert.equal(
    normalizeMiniMaxUrl('http://127.0.0.1:3425/v1/'),
    'http://127.0.0.1:3425/v1/audio/transcriptions',
  );
  assert.equal(
    normalizeMiniMaxUrl('https://relay.example.com/openai/v1/audio/transcriptions'),
    'https://relay.example.com/openai/v1/audio/transcriptions',
  );
});
