import { alignTranscriptToBcut, utterancesToSegments } from './aligner.js';
import { formatSegmentsAsSrt, formatSegmentsAsVtt, formatVerboseJson } from './formatter.js';
import { optimizePlainText, optimizeSegments } from './optimizer.js';

export const PUBLIC_MODELS = [
  {
    id: 'minimax-transcribe',
    name: 'MiniMax Transcribe (Subtitle + Timeline)',
    channel: 'minimax',
    mode: 'subtitle',
    owned_by: 'transcribe-tools',
  },
  {
    id: 'qwen3-transcribe',
    name: 'Qwen3 Transcribe (Subtitle + Timeline)',
    channel: 'qwen',
    mode: 'subtitle',
    owned_by: 'transcribe-tools',
  },
  {
    id: 'bcut-transcribe',
    name: 'Bcut Transcribe (Subtitle + Timeline)',
    channel: 'bcut',
    mode: 'subtitle',
    owned_by: 'transcribe-tools',
  },
  {
    id: 'minimax-transcribe-raw',
    name: 'MiniMax Transcribe Raw (Text Only)',
    channel: 'minimax',
    mode: 'raw',
    subtitleCounterpart: 'minimax-transcribe',
    owned_by: 'transcribe-tools',
  },
  {
    id: 'qwen3-transcribe-raw',
    name: 'Qwen3 Transcribe Raw (Text Only)',
    channel: 'qwen',
    mode: 'raw',
    subtitleCounterpart: 'qwen3-transcribe',
    owned_by: 'transcribe-tools',
  },
];

const MODEL_SPEC_MAP = new Map(PUBLIC_MODELS.map((entry) => [entry.id, entry]));

const VALID_FORMATS = new Set(['json', 'text', 'srt', 'vtt', 'verbose_json']);
const TIMELINE_FORMATS = new Set(['srt', 'vtt', 'verbose_json']);
const VALID_OPTIMIZE_MODES = new Set(['rules', 'ai']);
const VALID_OPTIMIZE_DOMAINS = new Set(['general', 'tech']);

export function buildOptimizeHeaders({ optimizeStatus, optimizeReason } = {}) {
  const headers = {};
  if (optimizeStatus) {
    headers['X-Subtitle-Optimize-Status'] = String(optimizeStatus);
  }
  if (optimizeReason) {
    headers['X-Subtitle-Optimize-Reason'] = String(optimizeReason);
  }
  return headers;
}

const FORMAT_RENDERERS = {
  text: ({ primaryText }) => ({
    contentType: 'text/plain; charset=utf-8',
    body: primaryText,
  }),
  json: ({ primaryText }) => ({
    contentType: 'application/json; charset=utf-8',
    body: JSON.stringify({ text: primaryText }),
  }),
  srt: ({ segments }) => ({
    contentType: 'text/plain; charset=utf-8',
    body: formatSegmentsAsSrt(segments),
  }),
  vtt: ({ segments }) => ({
    contentType: 'text/vtt; charset=utf-8',
    body: formatSegmentsAsVtt(segments),
  }),
  verbose_json: ({ segments, primaryText, detectedLanguage }) => ({
    contentType: 'application/json; charset=utf-8',
    body: JSON.stringify(
      formatVerboseJson({
        segments,
        text: primaryText,
        language: detectedLanguage,
      }),
    ),
  }),
};

export class GatewayRequestError extends Error {
  constructor(message, { status = 400, code = 'invalid_request' } = {}) {
    super(message);
    this.name = 'GatewayRequestError';
    this.status = status;
    this.code = code;
  }
}

export class TranscribeGateway {
  constructor({ providers, optimizeDefaults = {}, fetchImpl } = {}) {
    if (!providers || !providers.bcut || !providers.qwen || !providers.minimax) {
      throw new Error('TranscribeGateway requires bcut, qwen, and minimax providers');
    }
    this.providers = providers;
    this.fetchImpl = fetchImpl;
    this.optimizeDefaults = {
      enabled: optimizeDefaults.enabled !== false,
      mode: optimizeDefaults.mode || 'rules',
      domain: optimizeDefaults.domain || 'general',
      aiConfig: optimizeDefaults.aiConfig,
    };
  }

  listModels() {
    const created = Math.floor(Date.now() / 1000);
    return PUBLIC_MODELS.map((entry) => ({
      id: entry.id,
      object: 'model',
      created,
      owned_by: entry.owned_by,
      kind: 'transcription',
    }));
  }

  health() {
    return {
      status: 'ok',
      models: PUBLIC_MODELS.map((entry) => entry.id),
    };
  }

  _resolveModelSpec(model) {
    const requested = String(model ?? '').trim();
    if (!requested) {
      throw new GatewayRequestError(
        `Missing required "model" parameter. Available models: ${PUBLIC_MODELS.map((entry) => entry.id).join(', ')}`,
        { status: 400, code: 'missing_model' },
      );
    }
    const spec = MODEL_SPEC_MAP.get(requested.toLowerCase());
    if (!spec) {
      throw new GatewayRequestError(
        `Unsupported model "${requested}". Available models: ${PUBLIC_MODELS.map((entry) => entry.id).join(', ')}`,
        { status: 400, code: 'model_not_found' },
      );
    }
    return spec;
  }

  _resolveFormat(responseFormat) {
    const fmt = String(responseFormat || 'json').trim().toLowerCase();
    if (!VALID_FORMATS.has(fmt)) {
      throw new GatewayRequestError(
        `Unsupported response_format "${responseFormat}". Supported: json, text, srt, vtt, verbose_json`,
        { status: 400, code: 'unsupported_response_format' },
      );
    }
    return fmt;
  }

  async transcribe({
    model,
    audioBuffer,
    filename = 'audio.mp3',
    contentType = 'application/octet-stream',
    language = 'auto',
    prompt = '',
    responseFormat = 'json',
    optimize,
    optimizeDomain,
    optimizeMode,
    signal,
  }) {
    if (!audioBuffer || audioBuffer.length === 0) {
      throw new GatewayRequestError('No audio file provided', { status: 400, code: 'missing_file' });
    }

    const modelSpec = this._resolveModelSpec(model);
    const { channel, mode: modelMode, subtitleCounterpart } = modelSpec;
    const fmt = this._resolveFormat(responseFormat);
    const needsTimeline = TIMELINE_FORMATS.has(fmt);

    if (modelMode === 'raw' && needsTimeline) {
      throw new GatewayRequestError(
        `Model "${modelSpec.id}" returns raw transcription without timestamps and does not support response_format="${fmt}". Use "${subtitleCounterpart}" instead.`,
        { status: 400, code: 'unsupported_raw_format' },
      );
    }

    const shouldOptimize =
      modelMode === 'raw'
        ? false
        : optimize === undefined
          ? this.optimizeDefaults.enabled
          : Boolean(optimize);
    const resolvedDomain = optimizeDomain || this.optimizeDefaults.domain;
    const resolvedMode = optimizeMode || this.optimizeDefaults.mode;
    const resolvedAiConfig = this.optimizeDefaults.aiConfig;
    if (!VALID_OPTIMIZE_MODES.has(resolvedMode)) {
      throw new GatewayRequestError(
        `Unsupported optimize_mode "${resolvedMode}". Supported: rules, ai`,
        { status: 400, code: 'invalid_optimize_mode' },
      );
    }
    if (!VALID_OPTIMIZE_DOMAINS.has(resolvedDomain)) {
      throw new GatewayRequestError(
        `Unsupported optimize_domain "${resolvedDomain}". Supported: general, tech`,
        { status: 400, code: 'invalid_optimize_domain' },
      );
    }

    let primaryText = '';
    let detectedLanguage = language || 'auto';
    let segments = [];
    let optimizeStatus = 'skipped';
    let optimizeReason = null;
    const asrProfile = channel === 'qwen' ? 'qwen' : 'default';

    const runSegmentOptimization = async (inputSegments) => {
      if (!shouldOptimize || inputSegments.length === 0) {
        return inputSegments;
      }
      const optimized = await optimizeSegments(inputSegments, {
        enabled: true,
        mode: resolvedMode,
        domain: resolvedDomain,
        asrProfile,
        aiConfig: resolvedAiConfig,
        fetchImpl: this.fetchImpl,
        signal,
      });
      optimizeStatus = optimized.status;
      optimizeReason = optimized.reasonCode ?? null;
      return optimized.segments;
    };

    if (channel === 'bcut') {
      const bcutResult = await this.providers.bcut.transcribe({
        audioBuffer,
        filename,
        signal,
      });
      detectedLanguage = bcutResult.language || detectedLanguage;
      segments = await runSegmentOptimization(utterancesToSegments(bcutResult.utterances));
      primaryText = segments.map((seg) => seg.text).join('\n') || bcutResult.text;
    } else {
      const primaryPromise =
        channel === 'minimax'
          ? this.providers.minimax.transcribe({
              audioBuffer,
              filename,
              contentType,
              language,
              prompt,
              signal,
            })
          : this.providers.qwen.transcribe({
              audioBuffer,
              filename,
              language,
              prompt,
              signal,
            });

      if (modelMode === 'subtitle' && needsTimeline) {
        const bcutPromise = this.providers.bcut.transcribe({
          audioBuffer,
          filename,
          signal,
        });
        const [primaryResult, bcutResult] = await Promise.all([primaryPromise, bcutPromise]);
        detectedLanguage = primaryResult.language || detectedLanguage;
        primaryText = primaryResult.text || '';
        segments = await runSegmentOptimization(alignTranscriptToBcut(primaryText, bcutResult.utterances));
        if (shouldOptimize && segments.length > 0) {
          primaryText = segments.map((seg) => seg.text).join('\n');
        }
      } else {
        const primaryResult = await primaryPromise;
        detectedLanguage = primaryResult.language || detectedLanguage;
        primaryText = primaryResult.text || '';
        if (shouldOptimize && primaryText.trim()) {
          const optimizedText = await optimizePlainText(primaryText, {
            enabled: true,
            mode: resolvedMode,
            domain: resolvedDomain,
            asrProfile,
            aiConfig: resolvedAiConfig,
            fetchImpl: this.fetchImpl,
            signal,
          });
          primaryText = optimizedText.text;
          optimizeStatus = optimizedText.status;
          optimizeReason = optimizedText.reasonCode ?? null;
        }
      }
    }

    const rendered = FORMAT_RENDERERS[fmt]({ segments, primaryText, detectedLanguage });
    return {
      ...rendered,
      optimizeStatus,
      optimizeReason,
    };
  }
}
