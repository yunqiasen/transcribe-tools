---
status: accepted
---

# 单插件多方案双凭据模型与“5 模型显式拆分”接入 Magpie ASR 协议

Magpie 供应商插件以“账号”为单位存储配置，且通过模型 ID 规则（含 `transcribe` 关键字）将插件模型自动归入语音转录（ASR）目录而非聊天模型列表。因此我们决定：将每个插件账号建模为一套“配置方案（Account Profile）”，通过条件分步向导在同一账号中并存两组独立凭据（可选 MiniMax 转录上游 + 可选 AI 字幕优化上游，未配 MiniMax 时自动隐藏 MiniMax 模型，AI 配置保存前硬校验）；同时把“字幕流水线”与“原生直转”显式拆为 5 个带 `transcribe` 标识的模型，避免依赖非标准请求参数区分主模式。

## Considered Options

- 拆成两个独立 Magpie 插件（一个管 ASR，一个管字幕优化）：配置割裂，且 Magpie 网关无法自动串联两个独立供应商插件。
- 仅暴露 3 个模型并靠自定义表单参数区分直转与字幕模式，或用 `-asr` 命名：标准 OpenAI 客户端与 Magpie 内置听写难以传递自定义参数，且 `-asr` 后缀无法自动命中 Magpie 的转录模型识别规则。

## Consequences

- 同一供应商内免配即可使用免费的千问与必剪，配置 MiniMax 后自动解锁全部 5 个模型；多账号能力天然支持保存多套备用 MiniMax / AI 优化组合。
- `ASR/Transcribe-Tools/` 原地演进为 Magpie Provider 插件包，同时保留 `src/server.js` 供脱离 Magpie 的本地独立调试。
