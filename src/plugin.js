import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildOptimizeHeaders,
  GatewayRequestError,
  PUBLIC_MODELS,
  TranscribeGateway,
} from './gateway.js';
import { buildOpenAiErrorPayload, parseTranscriptionMultipart } from './multipart.js';
import { BcutProvider } from './providers/bcut.js';
import { MiniMaxProvider, normalizeMiniMaxUrl } from './providers/minimax.js';
import { QwenProvider } from './providers/qwen.js';
import { fetchUpstreamModels, normalizeAiConfig, probeAiConfig } from './ai_probe.js';

export const PROVIDER_ID = 'transcribe-tools';
export const PROVIDER_NAME = 'Transcribe Tools';
export const PROVIDER_API_BASE = 'https://transcribe-tools.local/v1';
const MANUAL_MODEL_VALUE = '__manual__';

function resolveHealthFilePath(options = {}) {
  if (options?.healthFilePath) return options.healthFilePath;
  const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(configHome, 'magpie', `${PROVIDER_ID}-health.json`);
}

function readPersistedHealth(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writePersistedHealth(filePath, data) {
  if (!filePath) return;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {}
}

function buildModelCatalog() {
  const models = {};
  for (const entry of PUBLIC_MODELS) {
    models[entry.id] = {
      id: entry.id,
      name: entry.name,
      modalities: {
        input: ['audio'],
        output: [],
      },
    };
  }
  return models;
}

export function extractProfileConfig(auth) {
  const metadata = auth?.metadata && typeof auth.metadata === 'object' ? auth.metadata : {};
  const accountName = String(metadata.email || metadata.profileName || 'default').trim() || 'default';
  const rawMiniMax = metadata.minimax && typeof metadata.minimax === 'object' ? metadata.minimax : null;
  const minimax =
    rawMiniMax && rawMiniMax.apiUrl && rawMiniMax.apiKey
      ? {
          apiUrl: normalizeMiniMaxUrl(rawMiniMax.apiUrl),
          model: String(rawMiniMax.model || 'minimax-code/MiniMax-Transcribe').trim(),
          apiKey: String(rawMiniMax.apiKey).trim(),
        }
      : null;
  const ai = normalizeAiConfig(metadata.ai || {});
  return { accountName, minimax, ai };
}

export function hasMiniMaxConfig(auth) {
  return Boolean(extractProfileConfig(auth).minimax);
}

function isValidHttpUrl(value) {
  try {
    const parsed = new URL(String(value || '').trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function resolveSelectedModel(choiceValue, manualValue) {
  const choice = String(choiceValue || '').trim();
  if (choice && choice !== MANUAL_MODEL_VALUE) {
    return choice;
  }
  return String(manualValue || '').trim();
}

function formatPromptForAsk(prompt) {
  return {
    type: prompt.type,
    key: prompt.key,
    message: prompt.message,
    ...(prompt.messages ? { messages: prompt.messages } : {}),
    placeholder: prompt.placeholder ?? '',
    ...(prompt.type === 'select'
      ? {
          options: (prompt.options || []).map((option) => ({
            label: option.label,
            value: option.value,
            hint: option.hint ?? '',
            ...(option.labels ? { labels: option.labels } : {}),
            ...(option.hints ? { hints: option.hints } : {}),
          })),
        }
      : {}),
  };
}

function buildModelSelectPrompt({ key, message, zhMessage, modelIds }) {
  return {
    type: 'select',
    key,
    message,
    messages: { zh: zhMessage },
    placeholder: '',
    options: [
      ...modelIds.map((id) => ({
        label: id,
        value: id,
        hint: '',
      })),
      {
        label: 'Enter model ID manually…',
        labels: { zh: '手动输入模型名…' },
        value: MANUAL_MODEL_VALUE,
        hint: 'Custom',
        hints: { zh: '自定义' },
      },
    ],
  };
}

function buildAuthPrompts() {
  return [
    {
      type: 'text',
      key: 'profileName',
      message: 'Profile name (same name overwrites existing profile)',
      messages: { zh: '配置方案名称（同名重新登录将原地覆盖，不同名新增方案）' },
      placeholder: 'default',
      validate: (value) => (String(value || '').trim() ? undefined : '请输入方案名称（例如 default）'),
    },
    {
      type: 'select',
      key: 'configureMinimax',
      message: 'Configure MiniMax ASR upstream?',
      messages: { zh: '是否配置 MiniMax 语音转录上游？（跳过仍可使用免费的千问与必剪）' },
      options: [
        {
          label: 'Configure MiniMax URL & Key',
          labels: { zh: '配置 MiniMax（解锁 minimax-transcribe 与直转模型）' },
          value: 'yes',
        },
        {
          label: 'Skip MiniMax (Free Qwen3 + Bcut only)',
          labels: { zh: '暂不配置（仅启用免费的千问与必剪渠道）' },
          value: 'no',
        },
      ],
    },
    {
      type: 'text',
      key: 'minimaxUrl',
      message: 'MiniMax Base URL or /v1/audio/transcriptions endpoint',
      messages: { zh: 'MiniMax 接口地址（填到 /v1 或完整 /v1/audio/transcriptions 均可）' },
      placeholder: 'http://127.0.0.1:3425/v1',
      when: { key: 'configureMinimax', op: 'eq', value: 'yes' },
      validate: (value) => (isValidHttpUrl(value) ? undefined : '请输入有效的 http:// 或 https:// 地址'),
    },
    {
      type: 'text',
      key: 'minimaxModel',
      message: 'MiniMax upstream model ID',
      messages: { zh: 'MiniMax 上游模型名' },
      placeholder: 'minimax-code/MiniMax-Transcribe',
      when: { key: 'configureMinimax', op: 'eq', value: 'yes' },
      validate: (value) => (String(value || '').trim() ? undefined : '请输入 MiniMax 上游模型名'),
    },
    {
      type: 'password',
      key: 'minimaxApiKey',
      message: 'MiniMax API Key',
      messages: { zh: 'MiniMax API Key' },
      placeholder: 'sk-…',
      when: { key: 'configureMinimax', op: 'eq', value: 'yes' },
      validate: (value) => (String(value || '').trim() ? undefined : '请输入 MiniMax API Key'),
    },
    {
      type: 'select',
      key: 'configureAi',
      message: 'Enable AI subtitle optimization (rules + LLM)?',
      messages: { zh: '是否配置 AI 字幕优化？（保存前将实时校验连通性）' },
      options: [
        {
          label: 'Rules only (no LLM required)',
          labels: { zh: '仅使用本地规则优化（零联网，推荐先用）' },
          value: 'no',
        },
        {
          label: 'Configure AI optimization (Rules + LLM)',
          labels: { zh: '配置规则 + AI 二次校准（需填写 Chat 接口 URL/模型/Key）' },
          value: 'yes',
        },
      ],
    },
    {
      type: 'text',
      key: 'aiBaseUrl',
      message: 'AI Chat Base URL (http:// or https://)',
      messages: { zh: 'AI 优化接口地址（支持 http:// 与 https://，例如 http://127.0.0.1:3425/v1）' },
      placeholder: 'http://127.0.0.1:3425/v1',
      when: { key: 'configureAi', op: 'eq', value: 'yes' },
      validate: (value) => (isValidHttpUrl(value) ? undefined : '请输入有效的接口地址'),
    },
    {
      type: 'text',
      key: 'aiModel',
      message: 'AI optimization model ID',
      messages: { zh: 'AI 优化模型名' },
      placeholder: 'gpt-4o-mini',
      when: { key: 'configureAi', op: 'eq', value: 'yes' },
      validate: (value) => (String(value || '').trim() ? undefined : '请输入 AI 优化模型名'),
    },
    {
      type: 'password',
      key: 'aiApiKey',
      message: 'AI optimization API Key',
      messages: { zh: 'AI 优化 API Key' },
      placeholder: 'sk-…',
      when: { key: 'configureAi', op: 'eq', value: 'yes' },
      validate: (value) => (String(value || '').trim() ? undefined : '请输入 AI 优化 API Key'),
    },
  ];
}

function buildAuthOptions() {
  return [
    {
      key: 'optimize',
      label: 'Subtitle optimization',
      labels: { zh: '启用字幕优化' },
      description: 'Run vendored subtitle-optimizer on subtitle models.',
      descriptions: { zh: '对 3 个字幕模型自动运行内置 subtitle-optimizer 校对（不影响直转模型）。' },
      default: true,
    },
    {
      key: 'ai_optimize',
      label: 'AI subtitle review',
      labels: { zh: '启用规则 + AI 二次校准' },
      description: 'Use configured AI chat model when available; falls back to rules if unavailable.',
      descriptions: { zh: '账号已配置 AI 优化凭据时启用规则 + AI 二次校准；未配置或关闭时走纯规则。' },
      default: true,
    },
    {
      key: 'tech_domain',
      label: 'Tech glossary domain',
      labels: { zh: '技术领域词库（tech）' },
      description: 'Enable programming and AI terminology rules in subtitle-optimizer.',
      descriptions: { zh: '开启编程与 AI 技术专有名词规则词库。' },
      default: false,
    },
  ];
}

function pluginJsonError(message, { status = 400, code = 'invalid_request' } = {}) {
  return new Response(JSON.stringify(buildOpenAiErrorPayload(message, { status, code })), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function readToggle(input, key, fallback) {
  const readFn = input?.magpie?.option;
  if (typeof readFn !== 'function') return fallback;
  const value = readFn(PROVIDER_ID, key);
  return typeof value === 'boolean' ? value : fallback;
}

function buildProvidersForProfile(profile, options, fetchImpl) {
  if (options?.providers) return options.providers;
  return {
    bcut: new BcutProvider({ fetchImpl }),
    qwen: new QwenProvider({ fetchImpl }),
    minimax: new MiniMaxProvider({
      apiUrl: profile.minimax?.apiUrl || '',
      apiKey: profile.minimax?.apiKey || '',
      upstreamModel: profile.minimax?.model || 'minimax-code/MiniMax-Transcribe',
      fetchImpl,
    }),
  };
}

async function notifyDegraded(input, accountName, reason) {
  const message = `Transcribe Tools (${accountName}) AI 字幕优化已降级为纯规则: ${reason || 'unknown'}`;
  try {
    await input?.client?.app?.log?.({
      body: {
        service: PROVIDER_ID,
        level: 'warn',
        message,
      },
    });
  } catch {}
  try {
    await input?.client?.tui?.showToast?.({
      body: {
        title: PROVIDER_NAME,
        message,
        variant: 'warning',
      },
    });
  } catch {}
}

export async function createTranscribeToolsPlugin(input = {}, options = {}) {
  const fetchImpl = options?.fetchImpl || globalThis.fetch;
  const healthFilePath = resolveHealthFilePath(options);
  const accountHealth = new Map();

  function recordAiStatus(accountName, status, reason = null) {
    const entry = { status, reason, updatedAt: Date.now() };
    accountHealth.set(accountName, entry);
    const persisted = readPersistedHealth(healthFilePath);
    persisted[accountName] = entry;
    writePersistedHealth(healthFilePath, persisted);
  }

  function getAiStatus(accountName) {
    const persisted = readPersistedHealth(healthFilePath);
    const diskEntry = persisted[accountName];
    const memEntry = accountHealth.get(accountName);
    if (diskEntry && (!memEntry || (diskEntry.updatedAt || 0) >= (memEntry.updatedAt || 0))) {
      accountHealth.set(accountName, diskEntry);
      return diskEntry;
    }
    return memEntry;
  }

  return {
    async config(cfg) {
      cfg.provider ??= {};
      cfg.provider[PROVIDER_ID] ??= {
        name: PROVIDER_NAME,
        npm: '@ai-sdk/openai-compatible',
        api: PROVIDER_API_BASE,
        models: buildModelCatalog(),
      };
    },
    provider: {
      id: PROVIDER_ID,
      async models(provider, { auth } = {}) {
        const catalog = buildModelCatalog();
        if (hasMiniMaxConfig(auth)) {
          return catalog;
        }
        const filtered = {};
        for (const [modelId, modelInfo] of Object.entries(catalog)) {
          if (!modelId.startsWith('minimax-')) {
            filtered[modelId] = modelInfo;
          }
        }
        return filtered;
      },
    },
    auth: {
      provider: PROVIDER_ID,
      options: buildAuthOptions(),
      methods: [
        {
          type: 'api',
          label: 'Configure Transcribe Tools Profile',
          labels: { zh: '配置 Transcribe Tools 方案（MiniMax / AI 字幕优化）' },
          prompts: buildAuthPrompts(),
          async ask(inputs = {}) {
            const promptsByKey = new Map(buildAuthPrompts().map((item) => [item.key, item]));
            if (!('profileName' in inputs)) {
              return formatPromptForAsk(promptsByKey.get('profileName'));
            }
            if (!('configureMinimax' in inputs)) {
              return formatPromptForAsk(promptsByKey.get('configureMinimax'));
            }
            if (inputs.configureMinimax === 'yes') {
              if (!('minimaxUrl' in inputs)) {
                return formatPromptForAsk(promptsByKey.get('minimaxUrl'));
              }
              if (!('minimaxApiKey' in inputs)) {
                return formatPromptForAsk(promptsByKey.get('minimaxApiKey'));
              }
              if (!('minimaxModelChoice' in inputs) && !('minimaxModel' in inputs)) {
                const modelIds = await fetchUpstreamModels(
                  { baseUrl: inputs.minimaxUrl, apiKey: inputs.minimaxApiKey },
                  { fetchImpl, kind: 'transcription' },
                );
                if (modelIds.length > 0) {
                  return buildModelSelectPrompt({
                    key: 'minimaxModelChoice',
                    message: 'Select MiniMax upstream ASR model (single choice)',
                    zhMessage: '选择 MiniMax 上游语音转文字模型（单选，仅列出 ASR 模型）',
                    modelIds,
                  });
                }
                return formatPromptForAsk(promptsByKey.get('minimaxModel'));
                return formatPromptForAsk(promptsByKey.get('minimaxModel'));
              }
              if (inputs.minimaxModelChoice === MANUAL_MODEL_VALUE && !('minimaxModel' in inputs)) {
                return formatPromptForAsk(promptsByKey.get('minimaxModel'));
              }
            }
            if (!('configureAi' in inputs)) {
              return formatPromptForAsk(promptsByKey.get('configureAi'));
            }
            if (inputs.configureAi === 'yes') {
              if (!('aiBaseUrl' in inputs)) {
                return formatPromptForAsk(promptsByKey.get('aiBaseUrl'));
              }
              if (!('aiApiKey' in inputs)) {
                return formatPromptForAsk(promptsByKey.get('aiApiKey'));
              }
              if (!('aiModelChoice' in inputs) && !('aiModel' in inputs)) {
                const modelIds = await fetchUpstreamModels(
                  { baseUrl: inputs.aiBaseUrl, apiKey: inputs.aiApiKey },
                  { fetchImpl },
                );
                if (modelIds.length > 0) {
                  return buildModelSelectPrompt({
                    key: 'aiModelChoice',
                    message: 'Select AI optimization model (single choice)',
                    zhMessage: '选择 AI 字幕优化模型（单选，已从接口获取）',
                    modelIds,
                  });
                }
                return formatPromptForAsk(promptsByKey.get('aiModel'));
              }
              if (inputs.aiModelChoice === MANUAL_MODEL_VALUE && !('aiModel' in inputs)) {
                return formatPromptForAsk(promptsByKey.get('aiModel'));
              }
            }
            return null;
          },
          async authorize(inputs = {}, ctx = {}) {
            const profileName = String(inputs.profileName || 'default').trim() || 'default';
            const wantsMiniMax = inputs.configureMinimax === 'yes';
            const wantsAi = inputs.configureAi === 'yes';

            let minimax = null;
            if (wantsMiniMax) {
              const rawUrl = String(inputs.minimaxUrl || '').trim();
              const model = resolveSelectedModel(inputs.minimaxModelChoice, inputs.minimaxModel);
              const apiKey = String(inputs.minimaxApiKey || '').trim();
              if (!isValidHttpUrl(rawUrl) || !model || !apiKey) {
                return {
                  type: 'failed',
                  error: 'MiniMax 配置不完整：需要有效的接口地址、模型名和 API Key',
                };
              }
              minimax = {
                apiUrl: normalizeMiniMaxUrl(rawUrl),
                model,
                apiKey,
              };
            }

            let ai = null;
            if (wantsAi) {
              const aiModel = resolveSelectedModel(inputs.aiModelChoice, inputs.aiModel);
              const candidateAi = normalizeAiConfig({
                baseUrl: inputs.aiBaseUrl,
                model: aiModel,
                apiKey: inputs.aiApiKey,
              });
              if (!candidateAi) {
                return {
                  type: 'failed',
                  error: 'AI 字幕优化的接口地址、模型名和 API Key 均不能为空',
                };
              }
              const probeResult = await probeAiConfig(candidateAi, {
                fetchImpl,
                signal: ctx?.signal,
              });
              if (!probeResult.ok) {
                return {
                  type: 'failed',
                  error: probeResult.error,
                };
              }
              ai = candidateAi;
              recordAiStatus(profileName, 'ok', null);
            }

            const storedKey = minimax?.apiKey || `transcribe-tools:${profileName}`;
            return {
              type: 'success',
              key: storedKey,
              metadata: {
                email: profileName,
                profileName,
                minimax,
                ai,
              },
            };
          },
        },
      ],
      async loader(getAuth) {
        return {
          baseURL: PROVIDER_API_BASE,
          apiKey: 'transcribe-tools',
          async fetch(requestInput, init = {}) {
            const urlString =
              typeof requestInput === 'string'
                ? requestInput
                : requestInput instanceof URL
                  ? requestInput.href
                  : String(requestInput?.url || '');

            let parsedUrl;
            try {
              parsedUrl = new URL(urlString);
            } catch {
              return pluginJsonError(`Invalid request URL: ${urlString}`, {
                status: 400,
                code: 'invalid_url',
              });
            }

            if (!/\/audio\/transcriptions\/?$/i.test(parsedUrl.pathname)) {
              return pluginJsonError(
                `Transcribe Tools only serves /v1/audio/transcriptions (received ${parsedUrl.pathname})`,
                { status: 400, code: 'unsupported_endpoint' },
              );
            }

            const auth = typeof getAuth === 'function' ? await getAuth() : null;
            const profile = extractProfileConfig(auth);
            const webRequest =
              requestInput instanceof Request
                ? requestInput
                : new Request(parsedUrl.href, {
                    method: init.method || 'POST',
                    headers: init.headers,
                    body: init.body,
                    signal: init.signal,
                  });

            try {
              const parsed = await parseTranscriptionMultipart(webRequest);
              const requestedModel = parsed.model.toLowerCase();
              if (requestedModel.startsWith('minimax-') && !profile.minimax) {
                return pluginJsonError(
                  `Account "${profile.accountName}" has no MiniMax upstream configured. Re-sign in to Transcribe Tools to add MiniMax URL and API Key.`,
                  { status: 400, code: 'minimax_not_configured' },
                );
              }

              const optimizeEnabled = readToggle(input, 'optimize', true);
              const aiToggle = readToggle(input, 'ai_optimize', true);
              const techDomain = readToggle(input, 'tech_domain', false);
              const defaultMode = profile.ai && aiToggle ? 'ai' : 'rules';

              const gateway = new TranscribeGateway({
                providers: buildProvidersForProfile(profile, options, fetchImpl),
                fetchImpl,
                optimizeDefaults: {
                  enabled: optimizeEnabled,
                  mode: defaultMode,
                  domain: techDomain ? 'tech' : 'general',
                  aiConfig: profile.ai || undefined,
                },
              });

              const output = await gateway.transcribe({
                ...parsed,
                signal: init.signal || webRequest.signal,
              });

              if (output.optimizeStatus === 'degraded_rules') {
                recordAiStatus(profile.accountName, 'degraded', output.optimizeReason);
                await notifyDegraded(input, profile.accountName, output.optimizeReason);
              } else if (output.optimizeStatus === 'ai_completed') {
                recordAiStatus(profile.accountName, 'ok', null);
              }

              return new Response(output.body, {
                status: 200,
                headers: {
                  'Content-Type': output.contentType,
                  ...buildOptimizeHeaders(output),
                },
              });
            } catch (err) {
              if (err instanceof GatewayRequestError) {
                return pluginJsonError(err.message, { status: err.status, code: err.code });
              }
              return pluginJsonError(err?.message || String(err), {
                status: 502,
                code: 'backend_error',
              });
            }
          },
        };
      },
      async usage(getAuth) {
        const auth = typeof getAuth === 'function' ? await getAuth() : null;
        const profile = extractProfileConfig(auth);
        const state = getAiStatus(profile.accountName);

        const minimaxSummary = profile.minimax
          ? `MiniMax: 已启用 (${profile.minimax.model})`
          : 'MiniMax: 未配置 (仅千问+必剪)';

        let aiSummary = 'AI 字幕优化: 仅本地规则';
        if (profile.ai) {
          if (state?.status === 'degraded') {
            aiSummary = `AI 字幕优化: 最近降级 (${state.reason || 'error'})`;
          } else {
            aiSummary = `AI 字幕优化: 正常 (${profile.ai.model})`;
          }
        }

        const actions =
          profile.ai && input?.magpie?.cardActions
            ? [
                {
                  id: 'test-ai',
                  label: 'Test AI Optimizer',
                  labels: { zh: '测试 AI 优化连接' },
                },
              ]
            : undefined;

        return {
          windows: [
            {
              name: 'Status',
              aside: true,
              display: `${minimaxSummary} · ${aiSummary}`,
            },
          ],
          ...(actions ? { actions } : {}),
        };
      },
      async action(getAuth, _provider, params = {}) {
        if (params.id !== 'test-ai') {
          throw new Error(`Unknown action: ${params.id}`);
        }
        const auth = typeof getAuth === 'function' ? await getAuth() : null;
        const profile = extractProfileConfig(auth);
        if (!profile.ai) {
          return {
            message: 'AI subtitle optimization is not configured for this profile.',
            messages: { zh: '当前方案未配置 AI 字幕优化，默认走本地规则。' },
          };
        }
        const probeResult = await probeAiConfig(profile.ai, {
          fetchImpl,
          signal: params.signal,
        });
        if (!probeResult.ok) {
          recordAiStatus(profile.accountName, 'degraded', probeResult.code);
          throw new Error(probeResult.error);
        }
        recordAiStatus(profile.accountName, 'ok', null);
        return {
          message: `AI subtitle optimizer connected (${profile.ai.model}).`,
          messages: { zh: `AI 字幕优化连接正常 (${profile.ai.model})。` },
        };
      },
    },
  };
}
