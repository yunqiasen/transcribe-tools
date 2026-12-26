# Transcribe-Tools

Transcribe-Tools 是面向 Magpie 网关的语音转录供应商插件与本地调试服务，将多渠道 ASR、混合时间轴对齐与字幕校对整合为统一的 OpenAI 兼容转录能力。

## Language

### 转录渠道与模型

**渠道（Channel）**:
实际执行语音识别的上游服务来源，本项目限定为必剪（Bcut）、千问（Qwen3）与 MiniMax 三条。
_Avoid_: 后端、引擎、厂商

**字幕模型（Subtitle Model）**:
面向带时间轴字幕产出的暴露模型（`minimax-transcribe`、`qwen3-transcribe`、`bcut-transcribe`），执行时间轴对齐与字幕优化流水线。
_Avoid_: 高级模型、带参数模型

**直转模型（Raw Transcription Model）**:
不拼接时间轴且不做字幕优化的暴露模型（`minimax-transcribe-raw`、`qwen3-transcribe-raw`），直接透传对应上游的原生转录文本。
_Avoid_: 简单模型、`-asr` 模型

### 时间轴与优化

**时间轴骨架（Timeline Skeleton）**:
由必剪渠道产出的词/字级毫秒时间戳序列，用于为无原生时间轴的上游文本提供对齐基准。
_Avoid_: 假时间轴、估算时间

**混合对齐（Hybrid Alignment）**:
并行获取高精度文本与必剪时间轴骨架后，通过序列匹配与锚点插值将高精度文本绑定到真实时间轴的过程。
_Avoid_: 拼接、合并文件

**规则基线（Rules Baseline）**:
由内置 `subtitle-optimizer` 纯本地规则执行后的校对结果；当规则+AI 模式调用失败时，系统安全回退至此基线并保持时间轴不变。
_Avoid_: 原始输出、未处理文本

### 插件账号与状态

**配置方案（Account Profile）**:
Magpie 供应商插件中保存的一条账号记录，可在同一条记录内并存两组相互独立的上游凭据（MiniMax 转录上游与 AI 字幕优化上游），支持多套方案并存与切换。
_Avoid_: 单一密钥、登录态

**降级告警（Degradation Notice）**:
AI 字幕优化失败并回退至规则基线时，向调用方与用户暴露的显式状态信号（含响应头、供应商卡片状态、日志与通知）。
_Avoid_: 静默失败
