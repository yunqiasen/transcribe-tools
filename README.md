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

安装后登录配置方案：

```bash
magpie plugin login transcribe-tools
```

向导会依次询问方案名、是否配置 MiniMax（接口地址 / API Key / 从上游拉取模型后单选）、是否配置 AI 字幕优化（接口地址 / API Key / 从上游拉取模型后单选）。MiniMax 与 AI 优化都是可选的。

## 使用

```bash
curl -X POST http://127.0.0.1:3425/v1/audio/transcriptions \
  -F "file=@audio.mp3" \
  -F "model=transcribe-tools/qwen3-transcribe" \
  -F "response_format=srt"
```

支持的 `response_format`：`json`、`text`（全部模型），`srt`、`vtt`、`verbose_json`（仅 3 个字幕模型）。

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
