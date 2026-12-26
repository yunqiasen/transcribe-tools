export type OptimizeMode = 'ai' | 'rules';
export type OptimizeDomain = 'general' | 'tech';
export type AsrProfile = 'default' | 'qwen';

export interface AiConfig {
  apiUrl?: string;
  baseUrl?: string;
  model: string;
  apiKey?: string;
  apiKeyEnv?: string;
  thinking?: 'enabled' | 'disabled';
  jsonMode?: boolean;
  maxOutputTokens?: number;
  windowMode?: 'fixed' | 'auto';
  timeoutMs?: number;
  fileBudgetMs?: number;
  chunkSize?: number;
  contextSize?: number;
  maxChars?: number;
  minRequestIntervalMs?: number;
}

export interface VideoMetadata {
  title?: string;
  video_title?: string;
  author?: string;
  uploader?: string;
  channel?: string;
  description?: string;
  desc?: string;
  summary?: string;
  tags?: string[];
}

export interface ProgressEvent {
  done: number;
  total: number;
  windowIds: number[];
  durationMs: number;
}

export interface OptimizeOptions {
  mode?: OptimizeMode;
  domain?: OptimizeDomain;
  asrProfile?: AsrProfile;
  config?: AiConfig;
  env?: Record<string, string | undefined>;
  windowMode?: 'fixed' | 'auto';
  terms?: string | string[];
  description?: string;
  meta?: VideoMetadata;
  rules?: Array<Record<string, unknown>>;
  onProgress?: (event: ProgressEvent) => void;
}

export interface OptimizeFileOptions extends OptimizeOptions {
  outputFile?: string;
  out?: string;
  outDir?: string;
  overwrite?: boolean;
}

export interface PendingItem {
  id: number;
  before: string;
  after: string;
  confidence: string;
  reason: string;
  source?: string;
}

export interface OptimizeStats {
  ruleChangedCount: number;
  unrecoverableRejectedCount: number;
  sensitiveRejectedCount: number;
  boundaryRejectedCount: number;
}

export interface UsageItem {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}

export interface BaseOptimizeResult {
  status: 'ai_completed' | 'degraded_rules' | 'rules_only';
  reasonCode: string | null;
  appliedCount: number;
  reviewCount: number;
  pending: PendingItem[];
  stats: OptimizeStats;
  usage: UsageItem[] | null;
  durationMs: number;
}

export interface OptimizeTextResult extends BaseOptimizeResult {
  srt: string;
}

export interface OptimizePlainTextResult extends BaseOptimizeResult {
  text: string;
}

export interface OptimizeFileResult extends OptimizeTextResult {
  input: string;
  output: string | null;
}

export interface SubtitleItem {
  id: number;
  timestamp: string;
  text: string;
}

export interface OptimizerInstance {
  optimizeText(srtText: string, options?: OptimizeOptions): Promise<OptimizeTextResult>;
  optimizePlainText(plainText: string, options?: OptimizeOptions): Promise<OptimizePlainTextResult>;
  optimizeFile(inputPath: string, options?: OptimizeFileOptions): Promise<OptimizeFileResult>;
}

export function createOptimizer(defaults?: OptimizeOptions): OptimizerInstance;
export function optimizeText(srtText: string, options?: OptimizeOptions): Promise<OptimizeTextResult>;
export function optimizePlainText(plainText: string, options?: OptimizeOptions): Promise<OptimizePlainTextResult>;
export function optimizeFile(inputPath: string, options?: OptimizeFileOptions): Promise<OptimizeFileResult>;

export const srt: {
  readonly parse: (content: string) => SubtitleItem[];
  readonly serialize: (subtitles: SubtitleItem[]) => string;
  readonly validate: (original: SubtitleItem[], candidate: SubtitleItem[]) => string[];
};
