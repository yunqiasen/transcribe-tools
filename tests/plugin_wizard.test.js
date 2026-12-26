import test from 'node:test';
import assert from 'node:assert/strict';
import * as pluginModule from '../index.mjs';

test('plugin entry exports exactly one function and keeps helpers on _internal', () => {
  const exportedFunctions = Object.entries(pluginModule).filter(
    ([, value]) => typeof value === 'function',
  );
  assert.equal(exportedFunctions.length, 1);
  assert.equal(exportedFunctions[0][0], 'TranscribeToolsPlugin');
  assert.equal(typeof pluginModule._internal, 'object');
});

test('config hook declares transcribe-tools provider and all five transcribe models', async () => {
  const hooks = await pluginModule.TranscribeToolsPlugin({});
  const cfg = {};
  await hooks.config(cfg);

  const provider = cfg.provider['transcribe-tools'];
  assert.ok(provider);
  assert.equal(provider.name, 'Transcribe Tools');
  assert.equal(provider.npm, '@ai-sdk/openai-compatible');
  assert.deepEqual(Object.keys(provider.models), [
    'minimax-transcribe',
    'qwen3-transcribe',
    'bcut-transcribe',
    'minimax-transcribe-raw',
    'qwen3-transcribe-raw',
  ]);
  for (const modelId of Object.keys(provider.models)) {
    assert.match(modelId, /transcribe/);
    assert.deepEqual(provider.models[modelId].modalities, { input: ['audio'], output: [] });
  }
});

test('provider.models hides MiniMax models when account has no MiniMax config and exposes all 5 when configured', async () => {
  const hooks = await pluginModule.TranscribeToolsPlugin({});
  const cfg = {};
  await hooks.config(cfg);
  const providerDef = cfg.provider['transcribe-tools'];

  const freeOnlyModels = await hooks.provider.models(providerDef, {
    auth: {
      type: 'api',
      key: 'transcribe-tools:default',
      metadata: { email: 'default', minimax: null, ai: null },
    },
  });
  assert.deepEqual(Object.keys(freeOnlyModels), [
    'qwen3-transcribe',
    'bcut-transcribe',
    'qwen3-transcribe-raw',
  ]);

  const fullModels = await hooks.provider.models(providerDef, {
    auth: {
      type: 'api',
      key: 'sk-mm-live',
      metadata: {
        email: 'work',
        minimax: {
          apiUrl: 'http://127.0.0.1:3425/v1/audio/transcriptions',
          model: 'minimax-code/MiniMax-Transcribe',
          apiKey: 'sk-mm-live',
        },
        ai: null,
      },
    },
  });
  assert.deepEqual(Object.keys(fullModels), [
    'minimax-transcribe',
    'qwen3-transcribe',
    'bcut-transcribe',
    'minimax-transcribe-raw',
    'qwen3-transcribe-raw',
  ]);
});

test('auth method satisfies keyAsked and wizard saves free-only profile without MiniMax or AI', async () => {
  const hooks = await pluginModule.TranscribeToolsPlugin({});
  assert.equal(hooks.auth.provider, 'transcribe-tools');
  assert.equal(hooks.auth.methods.length, 1);

  const method = hooks.auth.methods[0];
  assert.equal(method.type, 'api');
  assert.equal(typeof method.authorize, 'function');
  assert.ok(method.prompts.some((prompt) => prompt.type === 'password'));

  const res = await method.authorize({
    profileName: 'free-profile',
    configureMinimax: 'no',
    configureAi: 'no',
  });
  assert.equal(res.type, 'success');
  assert.ok(res.key);
  assert.equal(res.metadata.email, 'free-profile');
  assert.equal(res.metadata.minimax, null);
  assert.equal(res.metadata.ai, null);
});

test('wizard probes AI optimizer endpoint before saving and blocks invalid AI credentials', async () => {
  let probedUrl = '';
  const failingFetch = async (url) => {
    probedUrl = String(url);
    return new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), { status: 401 });
  };

  const hooksFail = await pluginModule.TranscribeToolsPlugin({}, { fetchImpl: failingFetch });
  const failed = await hooksFail.auth.methods[0].authorize({
    profileName: 'pro',
    configureMinimax: 'yes',
    minimaxUrl: 'http://127.0.0.1:3425/v1',
    minimaxModel: 'minimax-code/MiniMax-Transcribe',
    minimaxApiKey: 'sk-mm-1',
    configureAi: 'yes',
    aiBaseUrl: 'http://127.0.0.1:3425/v1',
    aiModel: 'gpt-4o-mini',
    aiApiKey: 'sk-bad-ai',
  });
  assert.equal(probedUrl, 'http://127.0.0.1:3425/v1/chat/completions');
  assert.equal(failed.type, 'failed');
  assert.match(failed.error, /401|Invalid API key/);

  const okFetch = async () =>
    Response.json({
      choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
    });
  const hooksOk = await pluginModule.TranscribeToolsPlugin({}, { fetchImpl: okFetch });
  const saved = await hooksOk.auth.methods[0].authorize({
    profileName: 'pro',
    configureMinimax: 'yes',
    minimaxUrl: 'http://127.0.0.1:3425/v1',
    minimaxModel: 'minimax-code/MiniMax-Transcribe',
    minimaxApiKey: 'sk-mm-1',
    configureAi: 'yes',
    aiBaseUrl: 'http://127.0.0.1:3425/v1',
    aiModel: 'gpt-4o-mini',
    aiApiKey: 'sk-good-ai',
  });
  assert.equal(saved.type, 'success');
  assert.equal(saved.metadata.email, 'pro');
  assert.equal(saved.metadata.minimax.apiUrl, 'http://127.0.0.1:3425/v1/audio/transcriptions');
  assert.equal(saved.metadata.minimax.apiKey, 'sk-mm-1');
  assert.equal(saved.metadata.ai.baseUrl, 'http://127.0.0.1:3425/v1');
  assert.equal(saved.metadata.ai.model, 'gpt-4o-mini');
  assert.equal(saved.metadata.ai.apiKey, 'sk-good-ai');
});

test('auth.options declares optimize, ai_optimize, and tech_domain hot toggles', async () => {
  const hooks = await pluginModule.TranscribeToolsPlugin({});
  const keys = (hooks.auth.options || []).map((opt) => opt.key);
  assert.deepEqual(keys, ['optimize', 'ai_optimize', 'tech_domain']);
});

test('wizard allows non-loopback plain http:// AI endpoint and handles null probe safely', async () => {
  const nullProbe = await pluginModule._internal.probeAiConfig(null);
  assert.equal(nullProbe.ok, false);
  assert.equal(nullProbe.code, 'missing_ai_config');

  let probedUrl = '';
  const okFetch = async (url) => {
    probedUrl = String(url);
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
    });
  };
  const hooks = await pluginModule.TranscribeToolsPlugin({}, { fetchImpl: okFetch });
  const saved = await hooks.auth.methods[0].authorize({
    profileName: 'lan-http',
    configureMinimax: 'no',
    configureAi: 'yes',
    aiBaseUrl: 'http://192.168.1.10:3425/v1',
    aiModelChoice: 'auto/hy4flash-free',
    aiApiKey: 'sk-lan-key',
  });
  assert.equal(probedUrl, 'http://192.168.1.10:3425/v1/chat/completions');
  assert.equal(saved.type, 'success');
  assert.equal(saved.metadata.ai.baseUrl, 'http://192.168.1.10:3425/v1');
  assert.equal(saved.metadata.ai.model, 'auto/hy4flash-free');
});

test('wizard ask(inputs) fetches models for single-choice select and falls back to manual input', async () => {
  const requestedUrls = [];
  const mockFetch = async (url) => {
    const href = String(url);
    requestedUrls.push(href);
    if (href.endsWith('/v1/models?kind=transcription')) {
      return Response.json({
        data: [
          { id: 'x666/transcribe-2-pro', kind: 'transcription' },
          { id: 'minimax-code/MiniMax-Transcribe', kind: 'transcription' },
        ],
      });
    }
    if (href.endsWith('/v1/models')) {
      return Response.json({
        data: [
          { id: 'minimax-code/MiniMax-Transcribe', kind: 'transcription' },
          { id: 'auto/hy4flash-free' },
          { id: 'group/qwen4-max' },
        ],
      });
    }
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
    });
  };

  const hooks = await pluginModule.TranscribeToolsPlugin({}, { fetchImpl: mockFetch });
  const method = hooks.auth.methods[0];
  assert.equal(typeof method.ask, 'function');

  const minimaxSelect = await method.ask({
    profileName: 'dynamic',
    configureMinimax: 'yes',
    minimaxUrl: 'http://192.168.1.10:3425/v1',
    minimaxApiKey: 'sk-mm',
  });
  assert.equal(minimaxSelect.type, 'select');
  assert.equal(minimaxSelect.key, 'minimaxModelChoice');
  assert.deepEqual(
    minimaxSelect.options.map((option) => option.value),
    ['x666/transcribe-2-pro', 'minimax-code/MiniMax-Transcribe', '__manual__'],
  );
  assert.equal(minimaxSelect.options[minimaxSelect.options.length - 1].value, '__manual__');

  const aiSelect = await method.ask({
    profileName: 'dynamic',
    configureMinimax: 'yes',
    minimaxUrl: 'http://192.168.1.10:3425/v1',
    minimaxApiKey: 'sk-mm',
    minimaxModelChoice: 'minimax-code/MiniMax-Transcribe',
    configureAi: 'yes',
    aiBaseUrl: 'http://192.168.1.10:3425/v1',
    aiApiKey: 'sk-ai',
  });
  assert.equal(aiSelect.type, 'select');
  assert.equal(aiSelect.key, 'aiModelChoice');
  assert.deepEqual(
    aiSelect.options.map((option) => option.value),
    ['auto/hy4flash-free', 'group/qwen4-max', '__manual__'],
  );

  const manualPrompt = await method.ask({
    profileName: 'dynamic',
    configureMinimax: 'no',
    configureAi: 'yes',
    aiBaseUrl: 'http://192.168.1.10:3425/v1',
    aiApiKey: 'sk-ai',
    aiModelChoice: '__manual__',
  });
  assert.equal(manualPrompt.type, 'text');
  assert.equal(manualPrompt.key, 'aiModel');

  const done = await method.ask({
    profileName: 'dynamic',
    configureMinimax: 'no',
    configureAi: 'yes',
    aiBaseUrl: 'http://192.168.1.10:3425/v1',
    aiApiKey: 'sk-ai',
    aiModelChoice: 'auto/hy4flash-free',
  });
  assert.equal(done, null);
  assert.ok(requestedUrls.includes('http://192.168.1.10:3425/v1/models?kind=transcription'));
  assert.ok(requestedUrls.some((u) => u === 'http://192.168.1.10:3425/v1/models'));
});
