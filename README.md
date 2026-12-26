# Transcribe Tools

Magpie 供应商插件：把多渠道语音转文字（ASR）聚合为 Magpie 的 5 个转录模型，并提供「高精度文本 + 词级时间轴」的混合对齐与规则 + AI 字幕优化。

## 模型

| 模型 ID | 渠道 | 输出 | 说明 |
| --- | --- | --- | --- |
| `minimax-transcribe` | MiniMax | 字幕（时间轴 + 优化） | 需配置 MiniMax 上游 |
| `qwen3-transcribe` | 千问 Qwen3 ASR | 字幕（时间轴 + 优化） | 免凭据 |
| `bcut-transcribe` | 必剪 Bcut | 字幕（时间轴 + 优化） | 免凭据 |
| `minimax-transcribe-raw` | MiniMax | 纯文本 | 需配置 MiniMax 上游，不做优化 |
| `qwen3-transcribe-raw` | 千问 Qwen3 ASR | 纯文本 | 免凭据，不做优化 |

未配置 MiniMax 上游时，两个 `minimax-*` 模型不会出现在模型列表中。

## 安装

```bash
magpie plugin add github:yunqiasen/transcribe-tools
```

或从本地目录安装（改代码即时生效）：

```bash
magpie plugin add /path/to/Transcribe-Tools
```

更新到最新版：

```bash
magpie plugin update
```

## 配置

安装后必须登录配置至少一个方案（账号），否则插件没有任何可用模型：

```bash
magpie plugin login transcribe-tools
```

向导会依次询问方案名、是否配置 MiniMax（接口地址 / API Key / 从上游拉取模型后单选）、是否配置 AI 字幕优化（接口地址 / API Key / 从上游拉取模型后单选）。MiniMax 与 AI 优化都是可选的。

向导问题与对应配置：

| 向导问题 | 必填 | 说明 |
| --- | --- | --- |
| 配置方案名称 | 是 | 同名重新登录原地覆盖；不同名新增一个方案（多方案即多套备用凭据） |
| 是否配置 MiniMax 语音转录上游 | 否 | 选「暂不配置」则只启用千问与必剪，两个 `minimax-*` 模型不出现 |
| MiniMax 接口地址 | 选配置后必填 | 填到 `/v1` 或完整 `/v1/audio/transcriptions` 均可，`http://` 与 `https://` 都支持 |
| MiniMax API Key | 选配置后必填 | 存于 `~/.config/magpie/plugin-auth.json`，不会写入日志 |
| MiniMax 上游模型 | 选配置后必填 | 插件实时请求上游 `/v1/models` 后给出**单选列表**（ASR 模型优先）；接口不提供列表时回退手填 |
| 是否配置 AI 字幕优化 | 否 | 选「仅本地规则」则完全不联网做 AI 校准 |
| AI 优化接口地址 | 选配置后必填 | OpenAI 兼容的 Chat 接口，`http://` 与 `https://` 都支持；填到 `/v1` 即可 |
| AI 优化 API Key | 选配置后必填 | 保存前会实时探活一次，探活失败不会保存 |
| AI 优化模型 | 选配置后必填 | 同样是**拉取列表后单选**，可选「手动输入模型名…」 |

查看当前状态与已登录方案：

```bash
magpie plugin list
magpie quota transcribe-tools
```

## 调用

插件把 5 个模型注册到 Magpie 的原生转录接口 `POST /v1/audio/transcriptions`，用任何 OpenAI 兼容客户端都能直接调用。

### 端点与模型名

- **端点**：`http://127.0.0.1:3425/v1/audio/transcriptions`（Magpie 网关地址，可在 Magpie 设置里改）
- **模型名**：推荐写成 `transcribe-tools/<模型 ID>`（如 `transcribe-tools/qwen3-transcribe`），与 `/v1/models?kind=transcription` 列出的 ID 一致，可避免与其他供应商的同名模型冲突；裸模型 ID 目前也能被网关解析，但不保证长期可用
- **鉴权**：本机直连网关默认不需要 Key；通过局域网/公网访问时带上 `Authorization: Bearer <magpie gateway key>`（`magpie gateway-key list` 查看）
- **列出可用模型**：`curl "http://127.0.0.1:3425/v1/models?kind=transcription"`

### 请求参数

`multipart/form-data` 表单字段：

| 字段 | 必填 | 取值 | 说明 |
| --- | --- | --- | --- |
| `file` | 是 | 音频文件 | 任意 ffmpeg 可解的格式（mp3 / wav / m4a / flac …） |
| `model` | 是 | `transcribe-tools/<模型 ID>` | 见上方模型表；未配置 MiniMax 时两个 `minimax-*` 不可用 |
| `response_format` | 否 | `json`（默认）/ `text` / `srt` / `vtt` / `verbose_json` | `srt` / `vtt` / `verbose_json` 仅 3 个字幕模型支持，直转模型传这些会返回 400 |
| `language` | 否 | 如 `zh` / `en`；默认 `auto` | 传给主渠道作识别提示 |
| `prompt` | 否 | 字符串 | 传给主渠道作上下文提示（必剪渠道忽略） |
| `optimize` | 否 | `true` / `false` | 仅本次请求覆盖「启用字幕优化」开关；非法值返回 400 |
| `optimize_mode` | 否 | `rules` / `ai` | 仅本次请求覆盖优化模式；非法值返回 400 |
| `optimize_domain` | 否 | `general` / `tech` | 仅本次请求覆盖词库领域；非法值返回 400 |

### 响应格式

| `response_format` | Content-Type | 直转模型 | 字幕模型 | 说明 |
| --- | --- | --- | --- | --- |
| `json` | `application/json` | ✅ | ✅ | `{"text": "..."}` |
| `text` | `text/plain` | ✅ | ✅ | 纯文本 |
| `srt` | `text/plain` | ❌ | ✅ | SubRip 字幕 |
| `vtt` | `text/vtt` | ❌ | ✅ | WebVTT 字幕 |
| `verbose_json` | `application/json` | ❌ | ✅ | `{task, language, duration, text, segments[{id,start,end,text}]}` |

### 示例

**curl — 生成 SRT 字幕**

```bash
curl -X POST http://127.0.0.1:3425/v1/audio/transcriptions \
  -F "file=@audio.mp3" \
  -F "model=transcribe-tools/qwen3-transcribe" \
  -F "response_format=srt"
```

**curl — 直转纯文本（最快，不做时间轴与优化）**

```bash
curl -X POST http://127.0.0.1:3425/v1/audio/transcriptions \
  -F "file=@audio.mp3" \
  -F "model=transcribe-tools/qwen3-transcribe-raw" \
  -F "response_format=json"
```

**curl — 语言提示 + 强制纯规则 + 技术词库**

```bash
curl -X POST http://127.0.0.1:3425/v1/audio/transcriptions \
  -F "file=@audio.mp3" \
  -F "model=transcribe-tools/minimax-transcribe" \
  -F "response_format=verbose_json" \
  -F "language=zh" \
  -F "optimize=true" \
  -F "optimize_mode=rules" \
  -F "optimize_domain=tech"
```

**curl — 只取转录文本**

```bash
curl -sS -X POST http://127.0.0.1:3425/v1/audio/transcriptions \
  -F "file=@audio.mp3" \
  -F "model=transcribe-tools/qwen3-transcribe" \
  -F "response_format=json" | jq -r .text
```

**Python（openai SDK）**

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:3425/v1", api_key="not-needed")

with open("audio.mp3", "rb") as f:
    result = client.audio.transcriptions.create(
        model="transcribe-tools/qwen3-transcribe",
        file=f,
        response_format="srt",
    )
print(result)
```

**Node.js（openai SDK）**

```js
import OpenAI from 'openai';
import fs from 'node:fs';

const client = new OpenAI({ baseURL: 'http://127.0.0.1:3425/v1', apiKey: 'not-needed' });

const result = await client.audio.transcriptions.create({
  model: 'transcribe-tools/qwen3-transcribe',
  file: fs.createReadStream('audio.mp3'),
  response_format: 'srt',
});
console.log(result);
```

**在 Magpie 内使用**

- **语音输入 / 听写**：`magpie settings set speechToText transcribe-tools/qwen3-transcribe`
- **Agent / MCP 工具**：让 Agent 直接 `POST /v1/audio/transcriptions`（Magpie 内置工具说明已包含该端点提示）

### 错误码

Magpie 网关会把插件返回的 OpenAI 错误体**包一层**再转给客户端：`error.code` 字段为 `null`，原始 `code` 只出现在 `error.message` 文本里。判断错误请以 `message` 文本和 HTTP 状态码为准。

| HTTP | 触发条件 | `error.message` 关键片段 |
| --- | --- | --- |
| 400 | 缺少 `file` 字段 | `No audio file provided` |
| 400 | 模型名不在 5 个模型内 | `Unsupported model "xxx". Available models: ...` |
| 400 | `response_format` 不在 5 种取值内 | `Unsupported response_format "xml". Supported: json, text, srt, vtt, verbose_json` |
| 400 | 直转模型请求 `srt` / `vtt` / `verbose_json` | `Model "qwen3-transcribe-raw" ... does not support response_format="srt". Use "qwen3-transcribe" instead.` |
| 400 | 请求 `minimax-*` 但当前方案未配置 MiniMax 上游 | `Account "xxx" has no MiniMax upstream configured.` |
| 400 | `optimize` 不是布尔值 | `Invalid boolean value "maybe" for "optimize". Expected true/false.` |
| 400 | `optimize_mode` / `optimize_domain` 取值非法 | `Unsupported optimize_mode "fast". Supported: rules, ai` |
| 400 | 请求体不是 `multipart/form-data` | `Content-Type must be multipart/form-data` |
| 400 | 请求了 `/v1/audio/transcriptions` 之外的路径 | `Transcribe Tools only serves /v1/audio/transcriptions` |
| 404 | 供应商总开关被关闭 | `Transcribe Tools is switched off in Magpie` |
| 502 | 上游渠道失败（含必剪限流 `HTTP 412`） | 上游原始错误，不会伪造时间轴 |

### 关于 `model` 字段

- **省略 `model` 时不会报错**，网关会按 `speechToText` 设置（或自动挑选）路由到某个转录模型 —— 可能是其他供应商的模型。要固定用本插件，请**始终显式传 `model`**。
- 多方案（多账号）并存时，网关会把同一模型 ID 依次尝试各方案凭据；若首个方案不支持该模型（如未配置 MiniMax 却请求 `minimax-transcribe`），会在 `message` 里留下 `tried first: ...` 后自动换下一个方案重试。

### 排查状态

AI 字幕优化的运行状态在网关外部看不到（Magpie 会过滤插件的自定义响应头），需要从这三处确认：

```bash
magpie quota transcribe-tools                   # 供应商卡片：正常 / 最近降级
magpie quota action transcribe-tools test-ai    # 手动重新探活 AI 接口
magpie log -n 50                                # app.log 中的降级告警
```

健康状态文件：`~/.config/magpie/transcribe-tools-health.json`

## 工作原理

1. **主渠道出文本**：MiniMax 或千问提供高准确率文本。
2. **必剪出时间轴**：必剪返回词级毫秒时间戳，作为时间轴骨架。
3. **混合对齐**：字级序列匹配 + 锚点插值 + 停顿切分，把主渠道文本对齐到必剪时间轴。
4. **字幕优化**：本地规则初校，再由可选的 LLM 做二次校准；只采纳高置信度修改，时间码不变。

必剪失败时直接返回 502，不伪造时间轴。AI 优化失败时自动降级为纯规则并保留完整响应。

## 插件选项

- **启用字幕优化**：对 3 个字幕模型运行内置 `subtitle-optimizer`。
- **启用规则 + AI 二次校准**：已配置 AI 凭据时启用 LLM 校准；未配置或关闭时走纯规则。
- **技术领域词库（tech）**：启用编程与 AI 术语规则。

## 独立 HTTP 服务（可选）

插件本身不依赖该服务，但同一套网关也可独立运行：

```bash
cp .env.example .env
npm start
```

## 开发

```bash
npm test
```

要求 Node.js >= 22。无第三方运行时依赖。

## 已知限制

- 必剪接口短时间高频调用会返回 `HTTP 412`，间隔数秒后恢复。
- Magpie 网关会过滤插件的自定义响应头，优化状态需通过供应商卡片、`app.log` 或 `magpie quota` 查看。
- 免凭据渠道（千问演示站、必剪）依赖第三方服务，可用性不受本项目控制。

## 许可证

MIT
