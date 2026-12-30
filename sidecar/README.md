# DocuVideo Python sidecar

Python 3.11+，macOS arm64。HTTP 服务使用标准库，模型下载使用 Requests 和 urllib3。真实模型运行在独立的本机进程。FFmpeg/ffprobe 负责本地媒体，yt-dlp 仅用于获准的 YouTube 路径。Rust 负责校验项目路径、授权证据及审核快照，管理任务与版本，并独占 SQLite 读写。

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
| `DOCUVIDEO_TOKEN` | sidecar 入站令牌，缺省沿用回调令牌。两者都为空时，仅 `GET /health` 可访问 |
| `DOCUVIDEO_ALLOWED_ROOTS` | 冒号分隔的绝对目录，设置后作为完整允许列表。缺省允许进程启动目录及 `DOCUVIDEO_WORK_DIR` |
| `DOCUVIDEO_MAX_PENDING`、`DOCUVIDEO_MAX_COMPLETED`、`DOCUVIDEO_MAX_EVENTS` | 分别默认 64 条排队任务、200 条终态快照和每任务 2000 条事件 |
| `DOCUVIDEO_INFERENCE_URL`、`DOCUVIDEO_VLM_MODEL`、`DOCUVIDEO_LLM_MODEL` | 本机 JSON 推理桥及模型标识 |
| `DOCUVIDEO_CLOUD_ENABLED` | 仅字符串 `true` 开启云端推理，默认关闭 |
| `DOCUVIDEO_CLOUD_BASE_URL`、`DOCUVIDEO_CLOUD_MODEL`、`DOCUVIDEO_CLOUD_API_KEY` | OpenAI 兼容基址、模型名和 Bearer 密钥。Rust 从 Keychain 取密钥后经进程环境传入。支持 HTTP 和 HTTPS。远程使用 HTTPS 时传输受 TLS 保护 |
| `DOCUVIDEO_MODELS_DIR` | 模型根目录，未设置时为 `~/.docuvideo/models` |
| `DOCUVIDEO_OLLAMA_MODELS`、`OLLAMA_MODELS` | 默认 `<modelsRoot>/ollama`。显式设置时均须指向该子目录，`OLLAMA_MODELS` 须传给 Ollama 守护进程 |
| `DOCUVIDEO_OLLAMA_URL`、`DOCUVIDEO_VLM_FALLBACK`、`DOCUVIDEO_LLM_FALLBACK` | 引擎和桥默认连接 `http://127.0.0.1:11435`，默认小模型为 `docuvideo-qwen3-vl:2b`、`docuvideo-qwen3:1.7b` |
| `DOCUVIDEO_PIPER_MODEL`、`DOCUVIDEO_PIPER_BIN` | 默认 `<modelsRoot>/tts/piper-huayan/zh_CN-huayan-medium.onnx`，可显式指定 ONNX 路径。Piper CLI 默认先查 PATH，再查当前 Python 同目录和 `DOCUVIDEO_ASR_PYTHON` 同目录。显式指定路径时按该路径查找 |
| `DOCUVIDEO_TTS_URL` | 已获审核许可的其他声线槽位可调用的本机 TTS 桥 |
| `DOCUVIDEO_WHISPER_PATH`、`DOCUVIDEO_ASR_MODEL` | 默认 `<modelsRoot>/asr/faster-whisper-small`，可显式指定权重路径。若提供旧版仓库 ID，权重目录不全时可读取旧 Hugging Face 快照 |
| `DOCUVIDEO_ASR_PYTHON` | ASR 与 Kokoro 辅助进程的 Python 路径，开发模式默认当前解释器。冻结版设置为独立 venv 的 Python |
| `DOCUVIDEO_WORK_DIR` | 运行目录，默认启动目录下 `.tmp`。媒体临时文件与对应输出同文件系统，便于原子发布 |

## Rust HTTP 契约

安装后提供 Rust 默认查找的 `docuvideo-engine` 命令，开发联调可将 sidecar 可执行路径设为 `sidecar/.venv/bin/docuvideo-engine`。服务仅监听 `127.0.0.1`。请求使用 camelCase。除健康检查外均须发送 `X-Internal-Token`，缺少配置或凭据错误返回 HTTP 401。请求体使用 `Content-Type: application/json`。Rust 启动 sidecar 时，应设置 `DOCUVIDEO_ALLOWED_ROOTS` 为允许访问的媒体库、项目、导出及任务临时目录，任务调用者传入这些目录下的绝对路径。sidecar 在受理和执行时解析并校验 `path,sourcePath,dest,outPath,outputDir,audioPath,render.narrationPath,render.bgmPath,videoPaths[]`，越出允许根返回 `PATH_FORBIDDEN`。Rust 管理这些目录的写权限及项目归属，并校验文件权利和声线授权。关联 ID（`taskId,projectId,materialId,exportId`）若传入，须符合 `[A-Za-z0-9_-]{1,128}`。队列、历史及待补发回调保存在内存，重启恢复由 Rust 负责。

| 路径 | 返回 |
|---|---|
| `GET /health` | `service:"docuvideo-engine",version,ffmpegOk,models,cloud`。依次执行 FFmpeg 和 ffprobe 的 `-version`。 `models` 含 `vlm,llm,asr,tts`，各为 `{configured,available,model,modelId,installed,status,downloadRequired}`（模型未知时 `model:null`）。VLM/LLM 根据本机桥报告的安装及能力检查主模型和回退模型。ASR 检查权重及 Python 运行时，Piper 检查可执行文件和合成资源。Piper 可用时 TTS 状态报告 Piper，否则在 Kokoro 预置可用时报告 `kokoro-zh`。各声线的状态见 `/voices`。自定义 TTS 桥缺少可探测的模型状态，返回已配置但可用性未确认（`available:false`） |
| `GET /models[?verify=1]` | 模型目录、剩余空间、已安装文件占用及模型状态，见下文 |
| `GET /voices` | `{voices:[{id,name,status,available,description,sourceModel,licenseStatus}]}`。四个 canonical ID 见下文 |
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

事件序号每任务从 1 递增。回调单独占用的序号和事件滚动都可能让 NDJSON 游标有跳号。重连时服务重放序号大于 `afterSeq` 的保留事件。只有一个 worker，额外最多排队 64 条，队列满返回 HTTP 429 `QUEUE_FULL`。排队任务取消时立即释放队列槽。终态快照按最近完成或查询的顺序保留 200 条，淘汰后查询返回 404。每任务事件滚动保留最新 2000 条。保留期内重复提交 ID 返回 409，Rust 应使用持久化的唯一任务 ID。

配置回调后，`/internal/v1/tasks/{taskId}/progress|complete|fail` 以及 `/internal/v1/materials/{materialId}/result`、`/internal/v1/exports/{exportId}/result` 都携带顶层 `taskId,seq` 和 `payload.seq`。Rust 应以 `(taskId,seq)` 幂等确认，重复收到已应用的事件时返回 2xx。序号单调递增，允许跳号。进度含 `stage,progress,message,status`，完成含 `resultPayload`，失败含 `errorCode,errorMessage`。取消用进度端点报告 `status:"cancelled",errorCode:"CANCELLED"`，NDJSON 终态也携带 `CANCELLED`。正在运行的 FFmpeg 和 yt-dlp 子进程支持协作取消和进程组清理。

带关联 ID 的物料/导出任务先发送产物 result，再在收到 2xx 后发布任务完成。导出 result 的 `status,packagePath,files,metadata` 与任务产物一致，`metadata` 对应包内 `meta.json`。成功产物回调连续三次未获确认时，任务终态为 `failed` 并发送 `CALLBACK_FAILED`，磁盘上已发布的文件仍可供 Rust 对账。超时可能发生在 Rust 已落库之后，Rust 应在重新调度前检查产物记录。结果回调失败重试耗尽后停止补发该产物。每次重试沿用原 callback body 和 seq，退避 50 ms、150 ms。进度积压时允许跳过中间状态。进度及任务终态的未送达事件可在空闲时补发，保留最近最多 128 条，同任务较新事件覆盖较旧待补发事件，进程退出时队列失效。Rust 可通过 sidecar 快照核对终态和产物。

### 任务类型与 payload

| `kind` | 参数及产物 |
|---|---|
| `models.download`、`models.verify`、`models.delete` | `{modelId}`，返回模型状态或带错误码的终态。下载阶段为 `download`、`verify`、`import` |
| `media.probe` | `path`，返回 `duration,width,height,fps,frameRate,hasAudio,hasVideo,codec,audioCodec,videoStreamIndex,timeBase,nominalFrameRate,frameCount,videoDuration` |
| `media.thumbnails` | `path,times,outputDir`，可选 `width,imageFormat`，新目录内返回每帧 `time,path` |
| `media.peaks` | `path,buckets`，返回 `peaks`，无音轨为空数组 |
| `edl.preview` | `sourceDuration,segments` 或 Rust `originalDurationSec,clips`，可选 `fullFidelity,sourceTimes,outputTimes`，返回摘要、连续 `clips` 和双向 seek 查询结果 |
| `ingest.parse` | `url`，返回白名单中的候选元数据 |
| `ingest.search` | `query`，可选 `limit,projectId`，返回 `{candidates:[...]}` |
| `ingest.download` | `url,dest,rights`，`dest` 使用新 `.mkv` 路径，可选 `materialId,knownSourceIds,knownFingerprints,knownRawFingerprints,resumeIdentity` |
| `ingest.importLocal` | `path,dest,rights`，可选 `materialId,knownFingerprints`，校验并复制本地文件 |
| `pipeline.style` | `videoPaths`，可选 `sampleText,useModel,allowFallback`，返回 `{styleProfile:{...}}` |
| `pipeline.segment` | `path`，可选 `materialId,sampleInterval,useModel,maxModelSegments,allowFallback`，返回新建议修订，状态初始均为 `keep` |
| `pipeline.script` | `segment,planConfirmed`，可选 `authorizedNotes,draft,charsPerSec,pauseSec,useModel,allowFallback,allowCloudFallback,useCloud`，返回段级候选、规则提示及字速预算 |
| `pipeline.voice`、`pipeline.voiceRegenerate` | `segment:{id,text,confirmed,locked?,availableSec?},voiceId,outPath`，可选 `params,fallbackVoiceId,voiceRightsApproved`。每次生成仅写本段新 WAV/MP3 路径 |
| `pipeline.naturalness` | `path`，可选 `text`，返回静音比例、响度范围、削波、估计字速与试听提示 |
| `pipeline.subtitle` | `text,confirmed` 与 `audioPath` 或 `audioDuration`，可选 `outputStart,clipDuration` 或 `edl,sourceStart`，可选 `checkAsr,alignment`。返回 `cues,srt,asrCues,syncReview` |
| `export` | `sourcePath,edl,outputDir,project,collection,episode,revision,editPlanVersion,source,rights,quality,planConfirmed,budgetApproved,cues`，可选 `exportId,render`，返回包路径、文件清单和元数据 |

EDL 段为 `{id,srcIn,srcOut,order,status}`。按 `order` 排列 `keep/pending`，`removed/deleted/delete` 表示确认删减。Rust `EdlDocument` 使用 `originalDurationSec` 和 `clips[].{segmentId,order,srcInSec,srcOutSec}`。支持 `srcIn/srcOut` 简写。全部 clips 均省略 `order` 时按数组顺序，全部提供时按唯一非负整数排序，允许跳号。示例 `clips:[{srcIn:4,srcOut:8,order:1},{srcIn:0,srcOut:4,order:2}]` 的成片先播放 4–8 秒，然后播放 0–4 秒。源区间单独校验无重叠、无越界且 `srcIn < srcOut`。预览的 `timelineIn/timelineOut`（兼容别名 `outputIn/outputOut`）、成片时长和双向映射均由时间线重算。时间为秒，按微秒取整并用半开区间，落在删除段或最终边界时返回 `null`。未覆盖源区间计入删减。 `fullFidelity:true` 恢复整段源时间线。

`ingest.search` 接收去除首尾空白后 1–200 个可打印字符，`limit` 为 1–20 的整数，默认 10。yt-dlp 在 30 秒内进行 YouTube flat 搜索，只输出候选字段。每项为 `{id,title,durationSec,thumbnail,uploader,webpageUrl,rightsStatus}`，缺少标题、时长或频道时对应字段为 `null`，缩略图可用标准 YouTube 缩略图地址回填。空搜索返回 `{candidates:[]}`，权利状态始终为 `"unknown"`。发现阶段不下载视频、不读取或写出描述及字幕，也不创建素材。本任务通过 NDJSON 终态及任务完成回调返回结果。参数错误为 `BAD_REQUEST`，平台或传输失败为 `INGEST_NETWORK`（含超时）、`INGEST_RATE_LIMITED`、`INGEST_UNAVAILABLE` 或 `INGEST_FAILED`，本机工具缺失为 `YTDLP_NOT_FOUND`。

抓取、导入和导出接收由 Rust 核验的快照 `rights:{status,evidenceRef,scopeApproved,validNow}`。状态只允许 `authorized,owned,licensed,cc`（大小写不敏感），需要非空字符串证据引用，以及 `scopeApproved:true,validNow:true`。 `unknown` 会阻断，平台下载另需 `platformPathApproved:true`。导出在 `meta.json` 保存权限快照与 `rightsSnapshotSha256`，摘要覆盖 `rights`、存在的关联 ID 和 `editPlanVersion`，供追溯 Rust 审核输入。

下载返回 `rawFingerprint`（原始字节 SHA-256）、`publishedFingerprint`（发布 MKV SHA-256）和 `fingerprint`（等于发布指纹）。物料回调原样携带这些字段，`metadata.rawFingerprint` 可用于保留旧抓取指纹。本地导入原样复制文件，`rawFingerprint`、`publishedFingerprint` 和 `fingerprint` 都等于复制文件的字节 SHA-256，`metadata` 中的两种指纹同样相等。去重仍按发布指纹。 `knownFingerprints` 用于发布指纹，`knownRawFingerprints` 用于下载原始指纹。Rust 在落库时按项目复查发布指纹和来源 ID。yt-dlp 下载限 HTTPS video-only，发布仅保留视频流。

续传请求可带 `resumeIdentity:{sourceUrl,formatId,rangeSupported,validator}`，在签名 URL、格式、快照和大小相符时才复用本地检查点。sidecar 在 YouTube 直链支持时，以无跳转 HTTPS HEAD 取得 ETag（优先）或 Last-Modified，与请求和已有检查点比对，发现变化即清除旧片段。无法探测时，保持满足快照条件的续传并返回 `metadata.validatorVerified:false`。 `true` 表示所选直链的响应验证值匹配，此值只覆盖检查点验证。下载结果有实测值时返回 `validator`，有平台稳定 ID 时返回 `sourceId`。

| Canonical ID | 本机预置 | 模型许可与状态 |
|---|---|---|
| `voice-docu-male` | Piper Huayan，历史默认声线 | 模型卡的训练数据许可为 Unknown。保持已有本机合成功能，`licenseStatus:"unverified"`，发布前需核实权利。 |
| `voice-warm-female` | Kokoro `zf_001`，女声，温和解说槽位 | Apache-2.0，`licenseStatus:"verified"` |
| `voice-casual-host` | Kokoro `zm_009`，男声，口语主持槽位 | Apache-2.0，`licenseStatus:"verified"` |
| `voice-news-anchor` | Kokoro `zm_010`，男声，新闻播报槽位，speaker ID 59 | Apache-2.0，`licenseStatus:"verified"`。已实测普通话 WAV。 |

`GET /voices` 按各本机预置所需文件与运行时报告 `available`。Kokoro 三个固定 speaker 只接受文本和已有的语速、音高、停顿、读音参数，不接收参考音频。声线风格表示产品槽位，尚未做听评。模型与词典位于 `<modelsRoot>/tts/kokoro-zh`，安装 `kokoro-zh` 后三条声线共用文件。Sherpa 转换包固定 revision `155831f1b4ba23b1f5c058be6a61df90cefb2a37`，许可证文件也在下载校验清单中。 [上游模型卡](https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh) [固定版本许可证](https://huggingface.co/csukuangfj/kokoro-int8-multi-lang-v1_1/blob/155831f1b4ba23b1f5c058be6a61df90cefb2a37/LICENSE) [speaker ID 映射](https://k2-fsa.github.io/sherpa/onnx/tts/all/Chinese-English/kokoro-multi-lang-v1_1.html)

Piper 中文目录还有小雅和超文。小雅的训练数据限非商业使用。超文新增数据为 CC0，但从小雅微调，评估商业使用时需要核对完整训练链，因此两者均未映射。 [小雅模型卡](https://huggingface.co/rhasspy/piper-voices/blob/a60bfb1358818a92675b3a2d9d48fb8ea47035c1/zh/zh_CN/xiao_ya/medium/MODEL_CARD) [超文模型卡](https://huggingface.co/rhasspy/piper-voices/blob/a60bfb1358818a92675b3a2d9d48fb8ea47035c1/zh/zh_CN/chaowen/medium/MODEL_CARD) [Piper 许可说明](https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/LICENSING.md)
声线参数为 `{speed,pitch,pauseMs,pronunciations?}`，范围分别为 0.25–4 倍、-24–24 半音和 0–5000 毫秒，发音替换为文本到文本的映射。旧 `zh-*` ID 或 `pauseLevel/emotionLevel` 等旧参数键返回 `BAD_REQUEST`。

导出要求方案和预算已确认，以及 `quality.approved:true` 和 `quality.subtitleSync:{maxErrorMs,crossSegment:false,overlap:false}`。字幕跨剪辑边界、越界、重叠或误差超过 300 ms 会阻断。原创性、去 AI 味、自然度等审核记录通过 `quality` 存入元数据。适用许可的署名文本通过 `rights.attribution` 提交。渲染选项包括 `narrationPath,sourceVolume,narrationVolume,fadeSec,vertical,burnSubtitles`，`meta.json` 的 `render.width/height` 记录对实际生成的 MP4 探测所得尺寸，原声默认为 0，启用需 `rights.localSourceAudioApproved:true`。导出目录采用 `项目-合集-E003-r02/`，内含 `video.mp4`、UTF-8 `zh-Hans.srt`、`meta.json` 和适用时的 `attribution.txt`。

#### OpenAI 兼容云端回退

- sidecar 根据 Rust 传入的四个 `DOCUVIDEO_CLOUD_*` 环境变量配置云端。以 `POST {baseUrl}/chat/completions` 发送 `model,messages`，请求 JSON 文本并复用现有结构校验。分段需要支持图片输入的模型，上传抽样 JPEG 帧。写稿上传画面简述、授权备注和草稿。密钥仅作 Authorization 请求头。禁止重定向，关闭代理环境变量和 netrc，子进程环境过滤云端密钥。
- `useModel:false` 直接走离线规则。云端启用且配置完整时，默认先尝试本机主模型与回退模型，本机推理不可用时才调用云端。`allowCloudFallback:false` 禁止自动云端回退。`useCloud:true` 显式云优先，失败时依 `allowFallback` 尝试本机和离线规则。全局关闭时 `useCloud:true` 也无法联网。`allowFallback:false` 会传播无法恢复的推理错误。
- 成功云结果提供 `inferenceSource:"cloud"` 和 `modelVersion`。云优先后回到本机时返回 `inferenceSource:"local"` 与 `fallbackError`。离线降级沿用已有 `fallbackError`。
- `GET /health` 增加 `cloud:{enabled,configured,available}`。该字段不发出云端探测请求。`available` 表示已开启且配置有效，最近一次完成的云推理失败后变为 `false`，之后成功会恢复。
- 云配置未就绪或 HTTP 404 为 `MODEL_MISSING`。401、403、429、超时和无效响应为 `INFERENCE_UNAVAILABLE`，507 或云端报告 OOM 为 `MEMORY_INSUFFICIENT`。取消为 `CANCELLED`，任务可立即结束，已发送的请求可能仍在远端执行。云回退不自动重试计费 POST。

#### 进阶导出

- 画面使用全片统一的恒定帧率网格。优先选合理的源标称帧率（整数或常见的 NTSC 分数），异常标称率按平均帧率选最接近的 24/25/30/50/60 fps。每段按源半开区间取帧，累积成片边界四舍五入到输出帧，最终帧数为 `round(outputDuration * fps)`。采样相位继承成片网格，普通接缝不补尾帧。慢放或 VFR 缺帧时可保持已有画面；若源音轨长于视频轨，保留超出视频轨的源尾部时沿用最后一帧。发布前验证 MP4 帧率、帧数和视频轨时长，容器时长与 EDL 偏差须在一帧以内。 `meta.json` 中 `outputDuration` 为 EDL 时长，`renderedDuration` 为容器时长，`render.fps/frameRate/frameCount/videoDuration` 记录实际画面参数。
- 内部画面接缝采用硬切，保留用户选定的跳切，不混叠画面或插黑。 `fadeSec` 仅控制全片首尾。经批准的原声在内部接缝两侧各做最多 5 ms 的淡化，短段限制为段长的一半。按片段变速而需拆分的旁白也应用该淡化。成片时码下的连续旁白和 BGM 不随画面切开，BGM 的首尾淡化仍由 `bgmFadeSec` 控制。

- `edl.preview` 接受顶层 `speed` 及 `segments[].speed` 或 `clips[].speed`，有限数值范围 0.5–2，默认 1。导出全局速度也可传 `render.speed`，优先级是片段速度、`edl.speed`、`render.speed`、默认值。完全保真使用全局速度覆盖整段。每个输出 clip 含 `speed`，输出边界与双向映射按速度重算。`removedDuration` 和 `compressionRatio` 只度量源区间删减，慢放可使成片长于源片。
- `render.timing` 默认为 `"output"`，表示 `cues` 和 `render.narrationPath` 已使用变速后的成片时码。`"beforeSpeed"` 表示两者基于按 EDL 顺序拼接、各段 1 倍速的时间线。sidecar 逐段映射字幕，逐段以 `atempo` 变速解说，重新校验成片字幕范围和重叠。原声获准且音量大于 0 时独立跟随该片段变速。调用方提交最终时间线的字幕同步审核快照。`pipeline.subtitle` 使用含速度的 `edl` 与 `sourceStart` 时，将原速输入音频时长和 ASR 时码换算为成片时码。
- `render.vertical:true` 等比缩放并居中裁切为 1080×1920，输出方形像素。宿主 FFmpeg 需支持 `scale.reset_sar`，验证版本为 9.1。
- `render.bgmPath` 为允许根内的本地音频绝对路径，须提供 `rights.bgmApproved:true`，随原有权利快照一起审核。短配乐循环至成片长度。`render.bgmVolume` 范围 0–1，默认 0.15，`render.bgmFadeSec` 范围 0–成片时长的一半，默认 0，首尾对称淡变。配乐与解说和获准原声音量相加并限峰，默认以解说为主。 `metadata.bgm` 与包内 `meta.json` 记录 `{path,volume,fadeSec,rights}`。有变速时 `metadata.clips` 记录实际映射。
- 非法速度、布尔值、时码模式、音量和淡变参数返回 `BAD_REQUEST`。配乐未授权返回 `RIGHTS_BLOCKED`，文件缺失返回 `NOT_FOUND`，非音频素材返回 `INVALID_MEDIA` 或媒体探测的 `PROCESS_FAILED`，路径越界由 HTTP 403 `PATH_FORBIDDEN` 阻断。字幕越段、重叠或审核未通过仍返回 `QUALITY_BLOCKED`。

#### 参考视频风格分析

`pipeline.style` 接收 1–10 个有权分析的本地视频绝对路径，可选 `sampleText`（最多 20,000 字符）。`useModel` 和 `allowFallback` 均默认为 `true`。请求使用本机 faster-whisper 权重和运行时，权重缺失、推理不可用或内存不足时允许回退；显式 `allowFallback:false` 会返回相应错误。 `useModel:false` 直接使用 FFmpeg。路径越权、文件缺失、无视频及媒体解码失败分别使用 `PATH_FORBIDDEN`、`NOT_FOUND`、`INVALID_MEDIA`、`PROCESS_FAILED`。无音轨或未检测到可分析音频时跳过 ASR。

- `styleProfile.engine` 为 `ffmpeg-heuristic` 或 `ffmpeg-heuristic+faster-whisper`，`confidence` 是 0–1 的启发式置信度，`fallbackCodes` 和 `notes` 说明分析限制。
- `scores.{pacing,speechPacing,shotPacing,audioStyle}` 为 0–100 的强度指标。镜头节奏以每秒 1 个切点为满刻度，口播节奏以有声区间每秒 8 字为满刻度，综合节奏平均可用项，音频风格当前反映音频活动占比。缺少口播估计时 `speechPacing:null`。
- `features` 含 `durationSec,cutCount,shotCount,avgShotDurationSec,activeAudioRatio,silenceRatio,speechCharsPerSec,speechRatio,speechCoverageRatio,unclassifiedActiveAudioRatio,sceneThreshold,videos`。切点使用场景分数 0.30 阈值，音频活动用 -40 dB / 250 ms 静音检测。 `videos[]` 含按输入顺序排列的各片时长、切点、镜头数和平均镜头时长，以及 `hasAudioTrack,activeAudioSec,speechSec,speechCharCount,speechCharsPerSec,speechDetected,speechEngine`。总体镜头均长按镜头数加权，音频比率按相应有效时长加权，字速按 ASR 语音区间加权。语音比例仅覆盖已分析的时间，覆盖率单独报告。环境声、音乐和解说角色的占比为 `null`，字幕和构图分析标为 `missing`。
- `sampleTextStats` 含 `charCount,sentenceCount,avgSentenceChars`，仅用于样本长度统计。返回结果及回调不含样本文本、ASR 原文和原始媒体。此任务复用任务队列、鉴权、NDJSON、取消和状态回调。

进阶任务复用宿主 yt-dlp、FFmpeg/ffprobe 和现有可选 faster-whisper 运行时。未新增 Python 依赖。

### 错误

HTTP 路由错误和任务事件错误使用 `{"code":"MODEL_MISSING","message":"Local model has not been configured"}`，可带 `detail`。受理后的业务错误随任务终态返回。

- 契约与状态：`BAD_REQUEST`、`UNAUTHORIZED`、`PATH_FORBIDDEN`、`QUEUE_FULL`、`INVALID_TRANSITION`、`NOT_FOUND`、`NOT_IMPLEMENTED`、`CANCELLED`。
- 模型：`MODEL_MISSING`、`MODEL_NOT_FOUND`、`MODEL_DOWNLOAD_FAILED`、`CHECKSUM_MISMATCH`、`MODEL_IN_USE`、`MEMORY_INSUFFICIENT`、`INFERENCE_UNAVAILABLE`。
- 工具与媒体：`FFMPEG_NOT_FOUND`、`YTDLP_NOT_FOUND`、`INVALID_MEDIA`、`PROCESS_FAILED`、`PROCESS_TIMEOUT`、`DISK_FULL`、`IO_ERROR`、`INTERNAL`。Rust 启动阶段处理 `SIDECAR_NOT_FOUND`。
- 抓取：`DUPLICATE_ASSET`、`INGEST_NETWORK`、`INGEST_LOGIN_REQUIRED`、`INGEST_UNAVAILABLE`、`INGEST_RATE_LIMITED`、`INGEST_FAILED`。
- 门禁：`RIGHTS_BLOCKED`、`VOICE_UNVERIFIED`、`QUALITY_BLOCKED`、`BUDGET_BLOCKED`。
- 回调：`CALLBACK_FAILED`（已发布的产物连续三次未获 Rust 确认）。

## 本机模型接入

权重和运行时模型数据放在统一根目录。Rust 可使用 `~/Library/Application Support/com.docuvideo.desktop/models` 或设置页选择的绝对路径。

```text
<modelsRoot>/
  vlm/                   Qwen3-VL GGUF 和视觉投影
  llm/                   Qwen3 GGUF
  asr/faster-whisper-small/
  tts/piper-huayan/      Huayan ONNX、配置、模型卡和 g2pW/bert 资源
  tts/kokoro-zh/         Kokoro INT8、预置 speaker、词典和许可证
  ollama/                Ollama 模型清单和 blob
```

`docuvideo_sidecar/models_manifest.json` 定义四个必需模型和可选 Kokoro 中文预置。条目字段为 `id,role,name,description,required,source,license,version,files,totalBytes`，Ollama 条目另有 `ollamaModel`。下载文件字段为 `path,url,sizeBytes,sha256`，路径相对于模型根目录。归档资源可带 `outputs`，为每个允许解包的成员记录 `member,path,sizeBytes,sha256`。`scripts/model-sha256.txt` 是用 `.venv/bin/python -m docuvideo_sidecar.models checksums` 生成的校验索引。Huayan 的许可待核实。

`GET /models` 需要 `X-Internal-Token`，返回 `{modelsRoot,diskFreeBytes,totalInstalledBytes,totalDiskBytes,models}`。模型含清单字段、`installed,status,installedBytes,missingFiles,invalidFiles,ollamaImported,sha256Verified`。返回的 `files[]` 含 `path,sizeBytes,sha256,downloaded`，也列出解包产物。快速扫描按文件存在和大小判定 `missing/partial/installed/invalid/downloading`。VLM/LLM 所需文件及 Ollama 模型清单和 blob 齐全才标为 `installed`。GGUF 已下载但等待 Ollama 导入时为 `partial`，重试相同任务会复用已校验文件。`installedBytes` 和 `totalInstalledBytes` 统计已发布的清单文件及解包产物的逻辑大小，`totalDiskBytes` 统计根目录中的所有普通文件，包括 Ollama blob 和未完成的 `.part`，同一 inode 只统计一次。只有 `?verify=1` 或显式校验任务会全量读文件计算 SHA-256。`/health.models` 的 `installed` 指托管模型安装状态，`available` 指当前配置和运行时可用性。显式配置的兼容权重可用时，托管模型仍可显示缺失。

```sh
curl -H "X-Internal-Token: $DOCUVIDEO_TOKEN" http://127.0.0.1:8765/models
curl -H "X-Internal-Token: $DOCUVIDEO_TOKEN" -H 'Content-Type: application/json' \
  -d '{"taskId":"model-install-1","kind":"models.download","payload":{"modelId":"faster-whisper-small"}}' \
  http://127.0.0.1:8765/tasks
curl -N -H "X-Internal-Token: $DOCUVIDEO_TOKEN" \
  http://127.0.0.1:8765/tasks/model-install-1/events
```

在相同 `POST /tasks` 契约中使用 `models.verify` 或 `models.delete`，每次传新的 `taskId`。进度随 NDJSON 事件返回，`message` 含当前文件、字节数、速度及预计剩余时间。下载终态结果含 `modelId,installedBytes,status,sha256Verified`。校验结果含 `sha256Verified,missingFiles,invalidFiles`，若失败在 `error.detail` 返回同样的数据。下载和校验复用任务队列及取消端点。取消或网络中断保留 `.part`，同一模型下次下载发送 Range，服务器返回完整响应时从头下载。临时 HTTP 错误及连接失败会限次重试。摘要错误删除失败的 `.part`，文件只在校验通过后原子发布。`MODEL_NOT_FOUND` 表示未知 ID，`MODEL_MISSING` 表示验证缺文件或运行缺模型，`MODEL_DOWNLOAD_FAILED` 表示传输或导入失败，`CHECKSUM_MISMATCH` 表示完整性失败，`DISK_FULL` 表示剩余空间不足，`MODEL_IN_USE` 表示存储操作冲突或 Ollama 未确认删除。删除通过 Ollama API 移除对应标签，再移除其对应的源文件、运行资源及断点。需要保留原始 GGUF 以便离线重新导入与显式校验，导入时另预留至多等量空间。

Rust 启动引擎和桥时传入相同的 `DOCUVIDEO_MODELS_DIR` 和 Ollama URL。若显式传 `DOCUVIDEO_PIPER_MODEL` 与 `DOCUVIDEO_WHISPER_PATH`，默认值应按上表计算。启动对应 Ollama 守护进程时传入 `OLLAMA_MODELS=<modelsRoot>/ollama`。引擎会在写入前通过一次临时 blob 的 HEAD 请求确认 Ollama 使用该存储。桥在 `/health` 返回同一存储下实际可用的标签。使用推理时为引擎设置 `DOCUVIDEO_INFERENCE_URL=http://127.0.0.1:8766/infer`。Ollama 不可用时，可先下载 ASR/TTS。GGUF 下载完成但导入失败会保留已校验源文件，启动正确的 Ollama 后重试同一模型。

在 `sidecar/` 下执行 CLI，环境变量也适用于 HTTP 和桥进程。

```sh
export DOCUVIDEO_MODELS_DIR="$HOME/.docuvideo/models"
scripts/download_models.sh runtime
export DOCUVIDEO_PIPER_BIN="$PWD/.venv/bin/piper"
scripts/download_models.sh asr
scripts/download_models.sh tts
scripts/serve_ollama.sh
```

另一终端继承相同的模型根目录，用 `scripts/download_models.sh gguf` 下载、校验并导入两个 Qwen 模型，或用 `scripts/download_models.sh download MODEL_ID` 安装单个条目。`scripts/download_piper_g2pw.sh` 等价于完整 Huayan 安装。CLI 使用 `.venv/bin/python -m docuvideo_sidecar.models list`、`verify MODEL_ID`、`delete MODEL_ID`。

下载实现复用 Requests（Apache-2.0）处理 HTTP/TLS、流式响应和重定向，用 urllib3（MIT）处理限次重试。Requests 的间接依赖包括 certifi（MPL-2.0）、idna（BSD-3-Clause）和 charset-normalizer（MIT）。Hugging Face 固定版本 URL 和 PyPI 发音词典包走同一传输路径，避免引入另一套缓存及取消契约。当前 Hugging Face Hub 客户端的本地下载路径使用进程独有的临时文件，不能直接复用本项目跨任务的命名 `.part`。应用继续负责 Range 校验、SHA-256、原子发布及 NDJSON 业务进度，文件校验用标准库 `hashlib`。终端进度条和额外重试框架无需加入冻结包。

| 能力 | 实测与验收边界 |
|---|---|
| 分段与画面建议 | 长片在抽样灰度帧上确定候选边界，再可将时间码与 JPEG 提交 VLM 逐段简述及评分。使用 Qwen3-VL 2B Instruct Q4_K_M、FP16 投影实测三帧，可返回结构化结果。模型置信度仅供复核，候选的删减要经确认。20 分钟稀疏采样结果见下文。逐镜头建议准确率待验收。 |
| 文案 | 本机 Qwen3 1.7B Q8_0 返回中文段级候选。输入仅包含画面、用户草稿与备注及字数预算。润色质量和口播仍需人工审阅。 |
| 声线 | Piper 1.9.3 的单人 Huayan 预置映射至 `voice-docu-male`，已生成 WAV 和局部重生成 MP3。Piper 模型卡将训练数据许可标为 Unknown，测试声线的使用和分发权利待核。Kokoro 三条中文声线也已通过真实 WAV 合成。MOS 待验收。[Huayan 模型卡](https://huggingface.co/rhasspy/piper-voices/blob/b35e8d70c72a6e090b48d2886a80bce91d8a9593/zh/zh_CN/huayan/medium/MODEL_CARD) |
| ASR | faster-whisper 1.2.1/small CPU int8，固定 PyAV 16.1.0。存在本机权重、运行时和音频时，默认以词级时码锚定匹配的原文句子。显式 `checkAsr:false` 使用时长分摊。自动 ASR 可在模型缺失、内存不足或推理不可用时回退。显式 `checkAsr:true` 将这些错误返回调用方。未匹配处保留低置信度时码。默认锚定模式保留与时长分摊基线的对比。强制模式的同步门禁口径见下文。合成样本边界误差见下文。强制模式可容忍部分识别错字和漏字。 |
| 回退与状态 | 结构化字段缺失、超时或不可用时尝试已安装的小模型，允许降级的任务可返回启发式建议或带来源的脚本文案占位。桥支持取消时断开 Ollama 请求。缺权重和内存错误有独立代码。引擎 `/health.models` 提供各模型配置和可用性。真实设备 OOM 待验收。 |

桥保留原协议 `POST /infer {operation,model,input}`。只接收回环请求，Ollama 默认启用本地模式。`segment` 输出 `sceneSummary,reasonType,reason,confidence`，`script` 输出 `candidates`。两者都返回实际 `modelVersion`，改用其他模型时桥另带 `routedFrom`。引擎及任务接口路径与既有 payload 兼容，`pipeline.subtitle` 的 `asrCues[].words` 以成片时码返回。Rust 可继续送入复核过的 `quality.subtitleSync` 阈值快照。使用自定义 TTS 桥时，`available` 仍只表示已检测到的本机预置状态。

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
UV_CACHE_DIR="$PWD/.uv-cache" uv pip install --python .venv/bin/python -e ".[freeze]"
scripts/build_sidecar.sh
dist/docuvideo-engine/docuvideo-engine --port 8765
```

回归脚本调用 HTTP 服务使用的同一组任务处理函数。生成 640×360、2 fps 带静音轨的 1,200 秒片源，对整段片源使用启发式分段，对 3 秒摘录使用真 VLM，按确认 EDL 去除 120 秒。真实 LLM 出稿后用固定的经测试确认的文案合成 WAV，局部重生成 MP3，再以真实 ASR 对齐。测试样本的导出审核值由脚本注入，ASR 实测差值单独记录并用来验证超限时阻断。输出在 `.tmp/e2e-20min-*/`，含 `evidence.json`、源片、解说和成片包。无 TTS 权重的机器可显式传 `--allow-placeholder-voice` 使用静音占位。

本机记录于 .tmp/e2e-20min-l3g69liy/evidence.json。源片 1,200.000 s，成片 1,080.000 s、H.264 + AAC，独立 SRT 经 ffprobe 验证为 1 个字幕包。导出 MP4 21,639,976 字节、SRT 72 字节、meta.json 1,066 字节。外部计时 34.52 s，脚本计时 34.13 s，VLM 摘录 17.54 s，导出 3.83 s。Python 峰值 RSS 32.97 MiB，最大子进程峰值 RSS 906.62 MiB。Ollama 单独运行，内存另计。ASR 对齐 1 条字幕，粗排与 ASR 的边界最大差 378.594 ms，代入门禁返回 `QUALITY_BLOCKED`。另外实测取消请求 2.054 s 返回 `CANCELLED`，Ollama 日志为 HTTP 499。该阶段 pytest 为 32 passed。该批证据为功能回归，正式发布须使用经审核的字幕同步与授权记录。

本轮返修回归见 `.tmp/e2e-20min-ap77h_3h/evidence.json`。在未配置 VLM/LLM 桥的环境，Piper Huayan 真实合成和局部 MP3 重生成、faster-whisper 对齐及导出通过，源片 1,200 s，成片 1,080 s。冻结版另经 HTTP/NDJSON 完成真实声线和 ASR 字幕，探测结果见 `.tmp/acceptance-frozen-smoke.json`。

### 公网模型安装与长片 VLM 实测

- 在空的临时模型根目录通过鉴权的 `models.download` 下载 Kokoro 的 9 个文件，共 176,390,815 字节。任务 NDJSON 到达 `installed`，随后 `GET /models?verify=1` 返回相同安装状态与字节数，`sha256Verified:true`。从提交到 HTTP 全量校验读完为 65.41 秒。公开端点中途取消后实测保留 1,048,576 字节的 `.part`。再次提交从该字节偏移继续传输，安装后 SHA-256 核对通过。第三次安装只校验已存在的文件。首轮续传尝试未取得成功终态，第二轮通过。证据见 `.tmp/remaining/download.ndjson`、`.tmp/remaining/public-models.json` 与 `.tmp/remaining/public-resume.json`。
- Apple M4、24 GiB 内存，使用原 1,200 秒 640×360 合成片，从首至尾分 10 个连续的 120 秒窗口，每窗取中点 JPEG，经同一 Ollama bridge 的 `segment` 推理调用本地 Qwen3-VL 2B Q4_K_M。总耗时 54.67 秒，抽帧合计 0.78 秒，每窗中位耗时 5.32 秒（4.58–7.69 秒）。Ollama runner 各次调用后的 RSS 采样最大 3,510 MiB，Metal 独立分配与瞬时峰值未纳入该口径。
- 10/10 返回 `reasonType,reason,sceneSummary,confidence,modelVersion`，无错误回退。九个窗口置信度为 0.99，纯黑窗为 0.0。相似测试信号被判成 `keep`、`filler` 和 `repeat`，置信度并不能预测建议的一致性。当前分段默认见下文。分段置信度低于 0.8 时需人工复核。证据见 `.tmp/remaining/vlm.json`、`vlm-ollama.log`。

### 默认分段推理预算

`pipeline.segment` 默认先按 `sampleInterval:1` 秒启发式扫描全片，保留全部候选段及原边界。配置模型时，将按候选段顺序分成最多 6 组，每组选最长候选段做 VLM 推理，等长时优先选中间段。每次推理发送该段的 1–3 张关键帧。其余段保留启发式建议，标记为待复核。该预算限制提交给模型路由的候选段数，同一候选段的模型回退可能产生额外请求。

常规预览使用默认值。需要细评时可设置 `maxModelSegments` 为 1–100，或传 `useModel:true,maxModelSegments:0` 逐段推理。显式 `useModel:false` 全程只用启发式。对 146 秒真实片源，历史逐段模式为 53 次、403.740 秒。按历史均速估算，默认 6 次推理约需 46 秒，另计扫描、模型启动及回退开销。

本地 Qwen3-VL 2B 预热后，同一 10 秒合成片保留全部 10 个候选段。默认模式获得 6 条模型描述，耗时 31.857 秒。全量模式获得 10 条模型描述，耗时 35.659 秒。该轮减少 40% 的模型调用，总耗时下降 10.7%。未送模型的 4 段只有启发式建议。小样本只验证时延与候选保留，真实素材的描述覆盖率与建议准确率待人工验收。证据见 `.tmp/selfcheck/smoke.json`。

### 合成样本字幕边界验证

用同一固定声线合成三句已知中文，在 -40 dB 样本幅度阈值处裁首尾并拼接，每句前和末尾插入 1 秒静音。拼接时记录的样本位置作为句界参考。时长分摊的六个边界平均绝对误差为 666.67 ms，最大 1,000.00 ms。默认 ASR 耗时 2.87 秒，平均 566.72 ms，最大 1,070.17 ms。ASR 仅精确锚定第一句，该句起止误差为 260.00 ms 和 70.17 ms。另外两句因识别替换继续标为待审核。样本与逐句数据在 `.tmp/remaining/voice-alignment.json`、`alignment.wav`，参考边界来自合成拼接。

`alignment:"forced"` 将定稿文案与本机 faster-whisper 的单调词级时码做字符匹配。高覆盖且两端能定位的行可容忍部分错字、漏字和多字。短边缘替换仅在能用相邻且时间接近的 ASR 词定位时纳入。置信度由匹配覆盖率与 ASR 词概率共同确定。低置信或无法定位两端的行在相邻锚点间按字数分摊，标为 `durationWeighted`。返回 `forcedAlignment.{anchoredCueCount,fallbackCueCount}`，成功锚定时顶层 `alignment:"forced"`，否则为 `"durationWeighted"`。强制模式的 cue 提供兼容的秒字段 `start,end` 和整数毫秒字段 `startMs,endMs`，以及 `confidence,timingSource,needsReview`。默认模式继续使用原有的精确 ASR 锚定。强制模式保留 `checkAsr` 行为。缺少音频路径时只做时长分摊，`checkAsr:true` 时仍要求音频及模型。

强制模式有 ASR 结果时，`syncReview.baselineMaxErrorMs`、`baselineP95Ms` 和 cue 的 `asrBoundaryErrorsMs` 保留粗排基线偏移。偏移超过 300 ms 时记录 `baselineWarning:true`。全部 cue 均通过锚定置信度和覆盖率校验时，`maxErrorMs` 和 `p95Ms` 记录结果与 ASR 的边界差异。能唯一匹配完整台词时，另校验该 ASR 段的起止边界。只有词级锚点可用时，报告 0 ms 表示与锚点一致，人工听审仍必需。任何 cue 未锚定时 `maxErrorMs:null`、`hardThresholdExceeded:true`，需人工复核后提交审核值。可比对的 ASR 边界差超过 300 ms 时仍阻断。导出仍要求审核通过，并独立检查字幕越段、重叠及成片边界。强制模式的算法依赖 ASR 识别和词边界，词内时间按字符分摊。长停顿、词首尾漏读、发音替换和噪声仍须用人工标注样本验收，合成样本只能验证流程。

本机冒烟用 Kokoro 合成三句普通话并插入静音，以拼接的有声区间为参考边界。faster-whisper small 实测六个边界的平均绝对误差为时长分摊 666.67 ms、默认 ASR 锚定 423.75 ms、强制对齐 134.71 ms。强制对齐最大误差为 260.00 ms，三句均获得锚点。该历史样本的基线与 ASR 锚点差异在当前版本记为警告。该样本也通过 `/voices` 和 NDJSON 任务验证了四条真实声线。证据见 `.tmp/sidecar-finish/final/voice-alignment.json`。

### 冻结版辅助运行时安装

`scripts/build_sidecar.sh` 要求 PyInstaller 6.22.3，输出 `dist/docuvideo-engine/`。将整个 onedir 作为资源分发，保留可执行入口、相邻的 `_internal/` 和随工件复制的 `check_runtime.py`。在构建机另生成辅助 Python wheel，可用 `python -m pip wheel --no-deps --wheel-dir dist .`。安装机使用与架构匹配的 Python 3.12、FFmpeg/ffprobe、yt-dlp、Ollama 及 curl。将 wheel 放在当前目录，也可替换为安装包内的绝对路径。

```sh
python3.12 -m venv "$HOME/.docuvideo/runtime"
"$HOME/.docuvideo/runtime/bin/python" -m pip install './docuvideo_sidecar-0.1.0-py3-none-any.whl[runtime]'
export DOCUVIDEO_ASR_PYTHON="$HOME/.docuvideo/runtime/bin/python"
export DOCUVIDEO_PIPER_BIN="$HOME/.docuvideo/runtime/bin/piper"
"$DOCUVIDEO_ASR_PYTHON" /path/to/docuvideo-engine/check_runtime.py --json
/path/to/docuvideo-engine/docuvideo-engine
```

macOS arm64 实测安装非 editable wheel 到全新辅助 venv，从空工作目录及独立 HOME 启动冻结入口。检查脚本全部通过，该轮 HTTP/NDJSON 生成三条 WAV，默认 ASR 返回 `asrAnchored`。证据见 `.tmp/remaining/clean-host/check-runtime.json` 与 `voice-alignment.json`。

检查脚本执行五个宿主命令并验证辅助解释器能导入 ASR 与 Kokoro。PATH 未包含 Piper 时，检查脚本也会查当前 Python 和指定辅助 Python 的同目录。缺项时输出修复提示并退出 1。模型仍走统一根目录的 `models.download`。离线安装可在同系统及架构上准备 wheelhouse，再用 `pip install --no-index --find-links /path/to/wheelhouse` 安装同一 wheel 的 runtime extra。辅助环境按目标机器生成。发布仍需验证安装器传递环境变量、许可证随包分发、签名、公证及干净系统环境。
