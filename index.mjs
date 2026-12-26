import {
  createTranscribeToolsPlugin,
  extractProfileConfig,
  hasMiniMaxConfig,
  PROVIDER_ID,
} from './src/plugin.js';
import { normalizeAiConfig, probeAiConfig } from './src/ai_probe.js';

export const TranscribeToolsPlugin = async (input, options) =>
  createTranscribeToolsPlugin(input, options);

export const _internal = {
  PROVIDER_ID,
  extractProfileConfig,
  hasMiniMaxConfig,
  normalizeAiConfig,
  probeAiConfig,
};
