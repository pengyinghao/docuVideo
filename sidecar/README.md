# DocuVideo Python sidecar

Python 3.11+，macOS arm64。HTTP 服务和回退路径使用标准库。真实模型运行在独立的本机进程。FFmpeg/ffprobe 负责本地媒体，yt-dlp 仅用于获准的 YouTube 路径。Rust 负责校验项目路径、授权证据及审核快照，管理任务与版本，并独占 SQLite 读写。

## 启动与验证

从仓库根目录启动开发环境。

```sh
cd sidecar
mkdir -p .tmp
export UV_CACHE_DIR="$PWD/.uv-cache" TMPDIR="$PWD/.tmp"
uv venv --python 3.12
uv pip install -e '.[dev]'
.venv/bin/pytest -q
DOCUVIDEO_TOKEN=dev-token .venv/bin/python -m docuvideo_sidecar --port 8765
```

FFmpeg 测试需要 `libx264`、AAC 与 libass（烧录字幕）。测试生成合成画面和正弦测试音，在 `.tmp/pytest/` 下写产物。YouTube 用 runner mock，回调使用回环 HTTP 桩。运行服务时用 Ctrl-C 或 SIGTERM 停止，服务会取消活动任务并回收媒体子进程。

| 环境变量 | 默认 / 用途 |
|---|---|
| `DOCUVIDEO_PORT`、`DOCUVIDEO_SERVICE_PORT` | 8765，后者兼容 Rust 启动参数。CLI `--port` 优先 |
| `DOCUVIDEO_FFMPEG`、`DOCUVIDEO_FFPROBE`、`DOCUVIDEO_YT_DLP` | PATH 上的对应程序，可指定可执行文件 |
| `DOCUVIDEO_CALLBACK_URL`、`DOCUVIDEO_CALLBACK_TOKEN` | Rust 回环回调基址及令牌 |
| `DOCUVIDEO_TOKEN` | sidecar 入站令牌。缺省沿用回调令牌。独立开发运行建议显式设置 |
| `DOCUVIDEO_INFERENCE_URL`、`DOCUVIDEO_VLM_MODEL`、`DOCUVIDEO_LLM_MODEL` | 本机 JSON 推理桥及模型标识 |
| `DOCUVIDEO_OLLAMA_URL`、`DOCUVIDEO_VLM_FALLBACK`、`DOCUVIDEO_LLM_FALLBACK` | 桥连接 11435，默认小模型为 `qwen3-vl:2b`、`qwen3:1.7b` |
| `DOCUVIDEO_PIPER_MODEL`、`DOCUVIDEO_PIPER_BIN` | Huayan ONNX 绝对路径及 Piper CLI 路径。配置后启用本地预置声线 |
| `DOCUVIDEO_TTS_URL` | 自定义本机 TTS 桥，在未配置 Piper 模型时使用 |
| `DOCUVIDEO_WHISPER_PATH`、`DOCUVIDEO_ASR_MODEL` | 显式 faster-whisper 权重目录，或本机 Hugging Face 缓存仓库 ID，显式路径优先 |
| `DOCUVIDEO_ASR_PYTHON` | ASR 进程的 Python 路径，开发模式默认当前解释器。冻结版设置为独立 venv 的 Python |
| `DOCUVIDEO_WORK_DIR` | 运行目录，默认启动目录下 `.tmp`。媒体临时文件与对应输出同文件系统，便于原子发布 |

## Rust HTTP 契约

安装后提供 Rust 默认查找的 `docuvideo-engine` 命令，开发联调可将 sidecar 可执行路径设为 `sidecar/.venv/bin/docuvideo-engine`。服务仅监听 `127.0.0.1`。请求使用 camelCase。配置令牌后，除健康检查外均发送 `X-Internal-Token`。请求体使用 `Content-Type: application/json`。生产环境由 Rust 校验所有输入/输出路径、项目归属、文件权利及预置声线授权，传入绝对路径。进程仅运行一个任务，排队和快照保存在内存。重启恢复由 Rust 负责。

| 路径 | 返回 |
|---|---|
| `GET /health` | `status`、`version`、`ffmpegOk`、`modelsReady`。模型字段表示配置或本地文件存在 |
| `GET /voices` | 预置声线槽位及待核权利标记 |
| `POST /tasks` | 202 和任务快照。建议直接传 Rust 已落库的 `taskId` |
| `GET /tasks/{id}` | 最新快照，含 `cancelRequested` |
| `GET /tasks/{id}/events?afterSeq=0` | `application/x-ndjson`，重放大于游标的事件并持续到终态。网络重连可用最新已接收序号 |
| `POST /tasks/{id}/cancel` | JSON 请求体可为 `{}`。202 返回当前快照，最终以事件终态为准 |

```json
{"taskId":"rust-task-1","kind":"media.probe","payload":{"path":"/absolute/input.mp4"}}
```

```json
{"taskId":"rust-task-1","seq":2,"status":"running","stage":"media.probe","progress":0,"message":"Task started"}
{"taskId":"rust-task-1","seq":3,"status":"completed","stage":"media.probe","progress":100,"message":"Task completed","result":{"duration":4.0,"hasAudio":true}}
```

事件序号每任务从 1 递增，进度是 0–100 整数，终态为 `completed`、`failed`、`cancelled`。失败和取消终态携带 `error`。已提交 ID 重复返回 409。取消与文件发布相邻时，以真实终态为准。FFmpeg、yt-dlp 可立即协作取消，本机 HTTP 推理在调用返回或超时后观察取消。faster-whisper 在迭代到下个结果时检查取消。

配置回调后，sidecar 向 Rust `/internal/v1/tasks/{taskId}/progress|complete|fail` 发送对应状态。进度包含 `stage/progress/message/seq` 和 `payload.seq`，成功包含 `resultPayload`，失败包含 `errorCode/errorMessage`。入参有 `materialId` 或 `exportId` 时，对应任务会用 `/internal/v1/materials/{id}/result` 或 `/internal/v1/exports/{id}/result` 上报产物。取消通过进度端点上报 `status:cancelled`，NDJSON 终态同时带 `CANCELLED`。回调是尽力投递，交付失败可查询 sidecar 快照补偿。当前 Rust 回调可接受额外的 `seq`，消费去重与落库顺序仍待联调。

### 任务类型与 payload

| `kind` | 参数及产物 |
|---|---|
| `media.probe` | `path`，返回 `duration,width,height,fps,frameRate,hasAudio,hasVideo,codec,audioCodec,videoStreamIndex,timeBase` |
| `media.thumbnails` | `path,times,outputDir`，可选 `width,imageFormat`，新目录内返回每帧 `time,path` |
| `media.peaks` | `path,buckets`，返回 `peaks`，无音轨为空数组 |
| `edl.preview` | `sourceDuration,segments`，可选 `fullFidelity,sourceTimes,outputTimes`，返回摘要、连续 `clips` 和双向 seek 查询结果 |
| `ingest.parse` | `url`，返回白名单中的候选元数据 |
| `ingest.download` | `url,dest,rights`，`dest` 使用新 `.mkv` 路径，可选 `materialId,knownSourceIds,knownFingerprints,resumeIdentity` |
| `ingest.importLocal` | `path,dest,rights`，可选 `materialId,knownFingerprints`，校验并复制本地文件 |
| `pipeline.segment` | `path`，可选 `materialId,sampleInterval,useModel,allowFallback`，返回新建议修订，状态初始均为 `keep` |
| `pipeline.script` | `segment,planConfirmed`，可选 `authorizedNotes,draft,charsPerSec,pauseSec,useModel,allowFallback`，返回段级候选、规则提示及字速预算 |
| `pipeline.voice`、`pipeline.voiceRegenerate` | `segment:{id,text,confirmed,locked?,availableSec?},voiceId,outPath`，可选 `params,fallbackVoiceId`。每次生成仅写本段新 WAV/MP3 路径 |
| `pipeline.naturalness` | `path`，可选 `text`，返回静音比例、响度范围、削波、估计字速与试听提示 |
| `pipeline.subtitle` | `text,confirmed` 与 `audioPath` 或 `audioDuration`，可选 `outputStart,clipDuration` 或 `edl,sourceStart`，可选 `checkAsr,alignment`。返回 `cues,srt,asrCues,syncReview` |
| `export` | `sourcePath,edl,outputDir,project,collection,episode,revision,editPlanVersion,source,rights,quality,planConfirmed,budgetApproved,cues`，可选 `exportId,render`，返回包路径、文件清单和元数据 |

EDL 段为 `{id,srcIn,srcOut,order,status}`。默认按源顺序处理 `keep/pending`，`removed/deleted/delete` 表示确认删减。时间为秒，内部取整到微秒并用半开区间。时码落在删除段或最终边界时返回 `null`。剪裁产生的未覆盖区间同样计入删减。压缩比是删减时长除以原时长。接受当前 Rust `EdlDocument`，其中 `originalDurationSec` 和 `clips[].{segmentId,order,srcInSec,srcOutSec}` 构成裁剪计划。兼容 Rust 传入的比例和输出时码仅作展示参考，sidecar 按源边界重新计算。

抓取和导出接收 Rust 审核快照 `rights:{status,evidenceRef,scopeApproved,validNow}`。平台取图还要求 `platformPathApproved:true`，可选 `resumeIdentity:{sourceUrl,formatId,rangeSupported,validator}`，由 Rust 确认 Range 和资源验证标记。未给出可校验的续传快照或资源标识变化时，从零开始。yt-dlp 使用 HTTPS video-only 格式，发布前只保留视频流，丢弃容器元数据、章节及附加轨道。返回的指纹是抓取文件原始字节的 SHA-256，项目内去重需要 Rust 提供已知 ID 和指纹并在落库时复查。

导出要求方案和预算已确认，以及 `quality.approved:true` 和 `quality.subtitleSync:{maxErrorMs,crossSegment:false,overlap:false}`。字幕跨剪辑边界、越界、重叠或误差超过 300 ms 会阻断。原创性、去 AI 味、自然度等审核记录通过 `quality` 存入元数据。适用许可的署名文本通过 `rights.attribution` 提交。渲染选项包括 `narrationPath,sourceVolume,narrationVolume,fadeSec,vertical,burnSubtitles`，原声默认为 0，启用需 `rights.localSourceAudioApproved:true`。导出目录采用 `项目-合集-E003-r02/`，内含 `video.mp4`、UTF-8 `zh-Hans.srt`、`meta.json` 和适用时的 `attribution.txt`。

### 错误

HTTP 路由错误和任务事件错误使用 `{"code":"MODEL_MISSING","message":"Local model has not been configured"}`，可带 `detail`。受理后的业务错误随任务终态返回。

- 契约与状态：`BAD_REQUEST`、`UNAUTHORIZED`、`INVALID_TRANSITION`、`NOT_FOUND`、`NOT_IMPLEMENTED`、`CANCELLED`。
- 模型：`MODEL_MISSING`、`MEMORY_INSUFFICIENT`、`INFERENCE_UNAVAILABLE`。
- 工具与媒体：`FFMPEG_NOT_FOUND`、`YTDLP_NOT_FOUND`、`INVALID_MEDIA`、`PROCESS_FAILED`、`PROCESS_TIMEOUT`、`DISK_FULL`、`IO_ERROR`、`INTERNAL`。Rust 启动阶段处理 `SIDECAR_NOT_FOUND`。
- 抓取：`DUPLICATE_ASSET`、`INGEST_NETWORK`、`INGEST_LOGIN_REQUIRED`、`INGEST_UNAVAILABLE`、`INGEST_RATE_LIMITED`、`INGEST_FAILED`。
- 门禁：`RIGHTS_BLOCKED`、`QUALITY_BLOCKED`、`BUDGET_BLOCKED`。

## 本机模型接入

在 `sidecar/` 目录执行。当前试验使用 arm64 Mac、24 GB 统一内存和现有 `Systran/faster-whisper-small` 缓存。所有安装和脚本产物写入 sidecar 的 venv、缓存、构建或临时目录。

```sh
scripts/download_models.sh runtime
scripts/download_models.sh tts
scripts/download_piper_g2pw.sh
scripts/serve_ollama.sh
```

在第二个终端执行。GGUF 下载约 3.76 GB，导入还需等量空间。脚本从固定版本的 Hugging Face 仓库下载，再将模型与视觉投影文件交给本机 Ollama。也可在 registry 可达的机器上运行 `scripts/download_models.sh ollama qwen3:1.7b qwen3-vl:2b`。实测 registry 清单可达，CDN 在本机 DNS 返回 `198.18.0.125`，Ollama 拒绝该重定向，GGUF 导入已通过。

```sh
scripts/download_models.sh gguf
export DOCUVIDEO_WORK_DIR="$PWD/.tmp"
export DOCUVIDEO_LLM_FALLBACK=docuvideo-qwen3:1.7b
export DOCUVIDEO_VLM_FALLBACK=docuvideo-qwen3-vl:2b
.venv/bin/docuvideo-engine bridge --port 8766
```

在引擎终端执行。下列主模型配置用于复现缺主权重时切换至小模型的路径。

```sh
export DOCUVIDEO_WORK_DIR="$PWD/.tmp" TMPDIR="$PWD/.tmp"
export DOCUVIDEO_INFERENCE_URL=http://127.0.0.1:8766/infer
export DOCUVIDEO_VLM_MODEL=qwen3-vl:4b DOCUVIDEO_LLM_MODEL=qwen3:4b
export DOCUVIDEO_ASR_MODEL=Systran/faster-whisper-small
export DOCUVIDEO_PIPER_MODEL="$PWD/.tmp/models/zh_CN-huayan-medium.onnx"
export DOCUVIDEO_PIPER_BIN="$PWD/.venv/bin/piper"
.venv/bin/docuvideo-engine --port 8765
```

缓存缺失时可显式下载 ASR 权重到 sidecar，再设置 `DOCUVIDEO_WHISPER_PATH`。

```sh
HF_HOME="$PWD/.tmp/hf" .venv/bin/hf download Systran/faster-whisper-small --local-dir "$PWD/.tmp/models/faster-whisper-small"
export DOCUVIDEO_WHISPER_PATH="$PWD/.tmp/models/faster-whisper-small"
```

| 能力 | 实测与验收边界 |
|---|---|
| 分段与画面建议 | 长片在抽样灰度帧上确定候选边界，再可将时间码与 JPEG 提交 VLM 逐段简述及评分。使用 Qwen3-VL 2B Instruct Q4_K_M、FP16 投影实测三帧，可返回结构化结果。模型置信度仅供复核，候选的删减要经确认。长片 VLM 全量吞吐及建议准确率待验收。 |
| 文案 | 本机 Qwen3 1.7B Q8_0 返回中文段级候选。输入仅包含画面、用户草稿与备注及字数预算。润色质量和口播仍需人工审阅。 |
| 声线 | Piper 1.9.3 的单人 Huayan 预置映射至 `zh-gentle`，已生成 WAV 和局部重生成 MP3。Piper 模型卡将训练数据许可标为 Unknown，测试声线的使用和分发权利待核。其他三个 ID 仍为产品声线槽位，真实多声线及 MOS 待验收。[Huayan 模型卡](https://huggingface.co/rhasspy/piper-voices/blob/b35e8d70c72a6e090b48d2886a80bce91d8a9593/zh/zh_CN/huayan/medium/MODEL_CARD) |
| ASR | faster-whisper 1.2.1/small CPU int8，固定 PyAV 16.1.0。可识别含词级时码的中文解说，以原文锚定匹配段，未匹配处保留低置信度时码。同步报告对比时长分摊基线和 ASR，300 ms 的阻断阈值保留。人工标注与强制对齐待验收，强制模式返回 `NOT_IMPLEMENTED`。 |
| 回退与状态 | 结构化字段缺失、超时或不可用时尝试已安装的小模型，允许降级的任务可返回启发式建议或带来源的脚本文案占位。桥支持取消时断开 Ollama 请求。缺权重和内存错误有独立代码。引擎 `/health` 添加 `vlmReady,llmReady,ttsReady,asrReady`，现有字段保留。`/voices` 添加 `available`，Piper 有独立的许可状态。真实设备 OOM 待验收。 |

桥保留原协议 `POST /infer {operation,model,input}`。只接收回环请求，Ollama 默认启用本地模式。`segment` 输出 `sceneSummary,reasonType,reason,confidence`，`script` 输出 `candidates`。两者都返回实际 `modelVersion`，改用其他模型时桥另带 `routedFrom`。引擎及任务接口路径与既有 payload 兼容，`pipeline.subtitle` 的 `asrCues[].words` 以成片时码返回。Rust 可继续送入复核过的 `quality.subtitleSync` 阈值快照。使用自定义 TTS 桥时，`available` 只表示已检测到的 Piper 预置状态。

## yt-dlp 真实冒烟

```sh
.venv/bin/python scripts/smoke_yt_dlp.py 'https://www.youtube.com/watch?v=aqz-KE-bpKQ'   --evidence-ref 'Blender Foundation Big Buck Bunny，YouTube 页面显示 CC BY'
```

yt-dlp 2026.10.26 实测解析成功并以单次、每命令 25 秒、已知大小上限 12 MiB 的配置取回 256×144 H.264，文件 4,428,783 字节。抓取命令带字幕、自动字幕、源描述和 info JSON 禁用开关，视频格式选择器限制 HTTPS 无音轨，发布只保留视频轨。14 条进度事件到达 99%，命令使用 `-c`。原始抓取字节 SHA-256 为 `36919a7bbad56c335f77f1918a0173e70e8b89d3ac123a572328ae1ca2518dfc`，发布文件重新计算 SHA-256，重复本地导入返回 `DUPLICATE_ASSET`。真实中断后的 Range 恢复仍待验收，资源标识变化和续传条件由 mock 覆盖。证据在 `.tmp/yt-dlp-wfu17244/evidence.json`。 [公开视频](https://www.youtube.com/watch?v=aqz-KE-bpKQ)

## 20 分钟回归和冻结

保持桥和 Ollama 运行，在已配置引擎环境的终端执行。

```sh
/usr/bin/time -l .venv/bin/python scripts/e2e_20min.py
.venv/bin/pytest -q
UV_CACHE_DIR="$PWD/.uv-cache" uv pip install --python .venv/bin/python pyinstaller
scripts/build_sidecar.sh
dist/docuvideo-engine/docuvideo-engine --port 8765
```

回归脚本调用 HTTP 服务使用的同一组任务处理函数。生成 640×360、2 fps 带静音轨的 1,200 秒片源，对整段片源使用启发式分段，对 3 秒摘录使用真 VLM，按确认 EDL 去除 120 秒。真实 LLM 出稿后用固定的经测试确认的文案合成 WAV，局部重生成 MP3，再以真实 ASR 对齐。测试样本的导出审核值由脚本注入，ASR 实测差值单独记录并用来验证超限时阻断。输出在 `.tmp/e2e-20min-*/`，含 `evidence.json`、源片、解说和成片包。无 TTS 权重的机器可显式传 `--allow-placeholder-voice` 使用静音占位。

本机记录于 .tmp/e2e-20min-l3g69liy/evidence.json。源片 1,200.000 s，成片 1,080.000 s、H.264 + AAC，独立 SRT 经 ffprobe 验证为 1 个字幕包。导出 MP4 21,639,976 字节、SRT 72 字节、meta.json 1,066 字节。外部计时 34.52 s，脚本计时 34.13 s，VLM 摘录 17.54 s，导出 3.83 s。Python 峰值 RSS 32.97 MiB，最大子进程峰值 RSS 906.62 MiB。Ollama 单独运行，内存另计。ASR 对齐 1 条字幕，粗排与 ASR 的边界最大差 378.594 ms，代入门禁返回 `QUALITY_BLOCKED`。另外实测取消请求 2.054 s 返回 `CANCELLED`，Ollama 日志为 HTTP 499。pytest 32 passed。本次证据为功能回归，正式发布须使用经审核的字幕同步与授权记录。

冻结脚本产出 `dist/docuvideo-engine/docuvideo-engine` 和其配套 `_internal/` 目录。已用 arm64 可执行文件启动并请求 `/health`、`/voices`，并通过 HTTP/NDJSON 完成真实 ASR 字幕任务。冻结版 ASR 使用安装了本项目与 faster-whisper 的 venv。Tauri externalBin 集成需一起分发依赖目录，FFmpeg、yt-dlp、Ollama 和选用的模型运行时由宿主提供。Tauri 安装、签名、公证和清洁机器启动待发布验收。
