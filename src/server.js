import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnvFile, parseBool } from './env.js';
import { buildOptimizeHeaders, GatewayRequestError, TranscribeGateway } from './gateway.js';
import { buildOpenAiErrorPayload, parseTranscriptionMultipart } from './multipart.js';
import { buildOptimizerAiConfig } from './optimizer.js';
import { BcutProvider } from './providers/bcut.js';
import { QwenProvider } from './providers/qwen.js';
import { MiniMaxProvider } from './providers/minimax.js';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

function errorResponse(message, { status = 500, code = 'server_error' } = {}) {
  return jsonResponse(buildOpenAiErrorPayload(message, { status, code }), status);
}

function isAuthorized(request, expectedKey) {
  if (!expectedKey) return true;
  const authHeader = request.headers.get('authorization') || '';
  return authHeader === expectedKey || authHeader === `Bearer ${expectedKey}`;
}

export function createGatewayFromEnv(env = process.env) {
  const bcut = new BcutProvider({
    httpTimeoutMs: Number(env.BCUT_HTTP_TIMEOUT_MS || 30_000),
    pollIntervalMs: Number(env.BCUT_POLL_INTERVAL_MS || 1_000),
    pollTimeoutMs: Number(env.BCUT_POLL_TIMEOUT_MS || 600_000),
  });
  const qwen = new QwenProvider({
    baseUrl: env.QWEN_BASE_URL || 'https://qwen-qwen3-asr-demo.ms.show',
    timeoutMs: Number(env.ASR_REQUEST_TIMEOUT_MS || 300_000),
  });
  const minimax = new MiniMaxProvider({
    apiUrl: env.MINIMAX_API_URL || '',
    apiKey: env.MINIMAX_API_KEY || '',
    upstreamModel: env.MINIMAX_MODEL || 'minimax-code/MiniMax-Transcribe',
    timeoutMs: Number(env.ASR_REQUEST_TIMEOUT_MS || 300_000),
  });

  return new TranscribeGateway({
    providers: { bcut, qwen, minimax },
    optimizeDefaults: {
      enabled: parseBool(env.SUBTITLE_OPTIMIZE, true),
      mode: env.SUBTITLE_OPTIMIZE_MODE || 'rules',
      domain: env.SUBTITLE_OPTIMIZE_DOMAIN || 'general',
      aiConfig: buildOptimizerAiConfig({
        apiUrl: env.SUBTITLE_AI_API_URL,
        baseUrl: env.SUBTITLE_AI_BASE_URL,
        apiKey: env.SUBTITLE_AI_KEY,
        model: env.SUBTITLE_AI_MODEL,
        jsonMode:
          env.SUBTITLE_AI_JSON_MODE !== undefined
            ? parseBool(env.SUBTITLE_AI_JSON_MODE, true)
            : undefined,
      }),
    },
  });
}

export function createHttpApp({ gateway, apiKey = '' } = {}) {
  return async function handleRequest(request) {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (request.method === 'GET' && (pathname === '/health' || pathname === '/v1/health')) {
      return jsonResponse(gateway.health(), 200);
    }

    if (request.method === 'GET' && pathname === '/v1/models') {
      return jsonResponse({ object: 'list', data: gateway.listModels() }, 200);
    }

    if (pathname === '/v1/audio/transcriptions') {
      if (request.method !== 'POST') {
        return errorResponse('Method not allowed', { status: 405, code: 'method_not_allowed' });
      }
      if (!isAuthorized(request, apiKey)) {
        return errorResponse('Unauthorized', { status: 401, code: 'unauthorized' });
      }
      try {
        const parsed = await parseTranscriptionMultipart(request);
        const output = await gateway.transcribe({
          ...parsed,
          signal: request.signal,
        });
        return new Response(output.body, {
          status: 200,
          headers: {
            'Content-Type': output.contentType,
            ...buildOptimizeHeaders(output),
            ...CORS_HEADERS,
          },
        });
      } catch (err) {
        if (err instanceof GatewayRequestError) {
          return errorResponse(err.message, { status: err.status, code: err.code });
        }
        return errorResponse(err?.message || String(err), { status: 502, code: 'backend_error' });
      }
    }

    return errorResponse(`Route not found: ${pathname}`, { status: 404, code: 'not_found' });
  };
}

async function readIncomingBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

export function createNodeServer({ gateway, apiKey = '' }) {
  const handleRequest = createHttpApp({ gateway, apiKey });
  return http.createServer(async (req, res) => {
    const abortController = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) abortController.abort();
    };
    req.on('close', onClose);
    try {
      const host = req.headers.host || '127.0.0.1';
      const url = `http://${host}${req.url || '/'}`;
      const method = req.method || 'GET';
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
          for (const item of value) headers.append(key, item);
        } else {
          headers.set(key, value);
        }
      }
      const hasBody = !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
      const body = hasBody ? await readIncomingBody(req) : undefined;
      const webRequest = new Request(url, {
        method,
        headers,
        body,
        signal: abortController.signal,
      });
      const webResponse = await handleRequest(webRequest);

      res.statusCode = webResponse.status;
      webResponse.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });
      const responseBuffer = Buffer.from(await webResponse.arrayBuffer());
      res.end(responseBuffer);
    } catch (err) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          error: {
            message: err?.message || String(err),
            type: 'server_error',
            code: 'internal_error',
          },
        }),
      );
    } finally {
      req.off('close', onClose);
    }
  });
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  loadEnvFile(projectRoot, process.env);
  const host = process.env.TRANSCRIBE_HOST || '127.0.0.1';
  const port = Number(process.env.TRANSCRIBE_PORT || 57831);
  const gateway = createGatewayFromEnv(process.env);
  const server = createNodeServer({
    gateway,
    apiKey: process.env.TRANSCRIBE_API_KEY || '',
  });
  server.listen(port, host, () => {
    console.log(`Transcribe-Tools listening on http://${host}:${port}`);
  });
}
