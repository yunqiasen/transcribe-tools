# subtitle-optimizer 核心嵌入包接入说明

零依赖、纯 Node.js 22+ 进程内调用。直接将本 `core/` 目录复制到你的项目中即可使用，无需 `npm install`。

## 1. 创建实例（推荐，配置一次反复调用）

```js
const { createOptimizer } = require('./core');

const optimizer = createOptimizer({
  mode: 'ai',          // 'ai'（规则+AI二次校准）或 'rules'（纯本地规则，不联网）
  domain: 'general',   // 'general' 或 'tech'
  asrProfile: 'default', // 处理 asr-lite Qwen 输出时设为 'qwen'（无损数字/编号规则 + Qwen针对性AI提示）
  config: {
    baseUrl: 'https://your-provider.com/v1', // 或 apiUrl: '.../v1/chat/completions'
    model: 'your-model',
    apiKey: process.env.YOUR_API_KEY,        // 若改用 apiKeyEnv，需同时传 env: { YOUR_API_KEY: process.env.YOUR_API_KEY }
    chunkSize: 20,
    jsonMode: true,
    // 可选：windowMode: 'auto', maxOutputTokens: 4096, minRequestIntervalMs: 1000
  },
});

// 内存级调用（上游转录完直接传入 SRT 字符串）
const res = await optimizer.optimizeText(srtString, {
  // 可选：把视频标题/简介/标签喂给模型，大幅提升专名纠错率
  meta: { title: '视频标题', tags: ['关键词1', '关键词2'], description: '视频简介' },
  onProgress: ({ done, total, durationMs }) => console.log(`${done}/${total} (${durationMs}ms)`),
});

// 纯文本直调（适配 asr-lite Qwen 等无时间戳转录输出，不伪造时间轴）
const plainRes = await optimizer.optimizePlainText(qwenTranscriptText, { asrProfile: 'qwen' });

// 文件级调用（支持 outputFile 或 out / outDir，默认绝不覆盖已有文件）
const fileRes = await optimizer.optimizeFile('./raw.srt', { outputFile: './fixed.srt' });
```

## 2. 单次调用与底层工具

```js
const { optimizeText, optimizePlainText, optimizeFile, srt } = require('./core');

const res = await optimizeText(srtString, { mode: 'rules' });
const items = srt.parse(res.srt);
```

## 3. 返回字段与状态说明

| 字段 | 说明 |
|---|---|
| `status` | `ai_completed`（AI完成）/ `degraded_rules`（AI失败已安全降级为规则基线）/ `rules_only`（纯规则） |
| `reasonCode` | 降级原因码（如 `ai_http_429`、`ai_network_error`、`missing_ai_config`），成功为 `null` |
| `srt` | 最终字幕字符串，已通过时间轴与结构校验 |
| `appliedCount` | 实际改动条目数 |
| `pending` | 需人工确认的候选/被保护拦截项 |
