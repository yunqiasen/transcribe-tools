import { GatewayRequestError } from './gateway.js';

const TRUE_BOOL_VALUES = new Set(['1', 'true', 'yes', 'on']);
const FALSE_BOOL_VALUES = new Set(['0', 'false', 'no', 'off']);

function parseStrictOptionalBool(value, fieldName) {
  if (value === null || value === undefined || value === '') return undefined;
  const normalized = String(value).trim().toLowerCase();
  if (TRUE_BOOL_VALUES.has(normalized)) return true;
  if (FALSE_BOOL_VALUES.has(normalized)) return false;
  throw new GatewayRequestError(
    `Invalid boolean value "${value}" for "${fieldName}". Expected true/false.`,
    { status: 400, code: `invalid_${fieldName}` },
  );
}

export function buildOpenAiErrorPayload(message, { status = 500, code = 'server_error' } = {}) {
  const type =
    status === 401
      ? 'authentication_error'
      : status >= 400 && status < 500
        ? 'invalid_request_error'
        : 'server_error';
  return { error: { message, type, code } };
}

export async function parseTranscriptionMultipart(request) {
  const contentType = request.headers.get('content-type') || '';
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    throw new GatewayRequestError('Content-Type must be multipart/form-data', {
      status: 400,
      code: 'invalid_content_type',
    });
  }

  let formData;
  try {
    formData = await request.formData();
  } catch {
    throw new GatewayRequestError('Invalid multipart/form-data body', {
      status: 400,
      code: 'invalid_multipart',
    });
  }

  const fileEntry = formData.get('file');
  if (!fileEntry || typeof fileEntry === 'string') {
    throw new GatewayRequestError('No audio file provided (missing "file" field)', {
      status: 400,
      code: 'missing_file',
    });
  }

  const audioBuffer = Buffer.from(await fileEntry.arrayBuffer());
  const modelRaw = formData.get('model');
  const model = modelRaw !== null ? String(modelRaw).trim() : '';
  const language = formData.get('language') ? String(formData.get('language')) : 'auto';
  const prompt = formData.get('prompt') ? String(formData.get('prompt')) : '';
  const responseFormat = formData.get('response_format')
    ? String(formData.get('response_format'))
    : 'json';

  const optimizeRaw = formData.get('optimize');
  const optimize = parseStrictOptionalBool(optimizeRaw, 'optimize');
  const optimizeDomain = formData.get('optimize_domain')
    ? String(formData.get('optimize_domain')).trim()
    : undefined;
  const optimizeMode = formData.get('optimize_mode')
    ? String(formData.get('optimize_mode')).trim()
    : undefined;

  return {
    model,
    audioBuffer,
    filename: fileEntry.name || 'audio.mp3',
    contentType: fileEntry.type || 'application/octet-stream',
    language,
    prompt,
    responseFormat,
    optimize,
    optimizeDomain,
    optimizeMode,
  };
}
