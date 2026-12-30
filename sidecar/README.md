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
| `DOCUVIDEO_ASR_PYTHON` | ASR 和 TTS 辅助运行时的 Python 路径，开发模式默认当前解释器。冻结版设置为独立 venv 的 Python |
| `DOCUVIDEO_ASR_PERSISTENT`、`DOCUVIDEO_PIPER_PERSISTENT`、`DOCUVIDEO_KOKORO_PERSISTENT` | 默认 `1`，各自设为 `0` 可使用单次进程 |
| `DOCUVIDEO_STYLE_CONCURRENCY` | 每个风格任务同时预处理的视频数，默认 `2`，可设为 `1`。同一 ASR 模型逐条推理 |
| `DOCUVIDEO_VLM_CONCURRENCY` | 本地视觉窗口并发数，默认 `1`，可设为 `2`。在引擎和桥中设置相同的值，并给支持并行的 Ollama 配置 `OLLAMA_NUM_PARALLEL=2` |
| `DOCUVIDEO_SIMILAR_THUMB_CONCURRENCY` | 素材发现的缩略图拉取及解码并发，默认 `2`，可设为 `1`。视觉模型按批串行调用 |
| `DOCUVIDEO_VLM_FRAME_EDGE` | VLM JPEG 最长边，默认 320，可设 64–960。按原纵横比缩放，尺寸对齐偶数 |
| `DOCUVIDEO_WORK_DIR` | 运行目录，默认启动目录下 `.tmp`。同卷暂存使用 `<work>/tmp/task-*`，跨卷暂存使用产物同卷目录，以便原子发布 |
| `DOCUVIDEO_CACHE_MAX_MIB`、`DOCUVIDEO_CACHE_RETENTION_DAYS` | 本地推理缓存合计默认 256 MiB，最近使用后保留 7 天。任一设为 0 停用 |
| `DOCUVIDEO_TASK_SCRATCH_RETENTION_HOURS` | 启动清理的暂存保留时长，默认 24 小时。清理只扫描 `<work>/tmp/task-*`，跳过活动目录和符号链接 |
| `DOCUVIDEO_PROCESS_STALL_SECONDS` | 流式命令无输出阈值，默认 120 秒，设为 0 关闭。FFmpeg 导出和风格分析使用进度行，yt-dlp 使用下载进度 |
| `DOCUVIDEO_EXIT_ON_PARENT_EXIT` | 默认开启。引擎和桥每 5 秒检查启动父进程，父进程退出后取消活动工作并退出。托管者主动脱离父进程时可设为 0 |
| `DOCUVIDEO_INGEST_MAX_BYTES` | 单次远程图片流下载的文件和续传目录上限，默认 8 GiB |
| `DOCUVIDEO_OLLAMA_KEEP_ALIVE` | bridge 向本机 Ollama 传入的模型驻留时间，默认 `90s` |

## Rust HTTP 契约

安装后提供 Rust 默认查找的 `docuvideo-engine` 命令，开发联调可将 sidecar 可执行路径设为 `sidecar/.venv/bin/docuvideo-engine`。服务仅监听 `127.0.0.1`。请求使用 camelCase。除健康检查和具有临时访问凭据的预览流外均须发送 `X-Internal-Token`，缺少配置或凭据错误返回 HTTP 401。请求体使用 `Content-Type: application/json`。Rust 启动 sidecar 时，应设置 `DOCUVIDEO_ALLOWED_ROOTS` 为允许访问的媒体库、项目、导出及任务临时目录，任务调用者传入这些目录下的绝对路径。sidecar 在受理和执行时解析并校验 `path,sourcePath,dest,outPath,outputDir,audioPath,referencePath,referencePaths[],render.narrationPath,render.bgmPath,videoPaths[]`，越出允许根返回 `PATH_FORBIDDEN`。Rust 管理这些目录的写权限及项目归属，并校验文件权利和声线授权。关联 ID（`taskId,projectId,materialId,exportId`）若传入，须符合 `[A-Za-z0-9_-]{1,128}`。队列、历史及待补发回调保存在内存，重启恢复由 Rust 负责。

| 路径 | 返回 |
|---|---|
| `GET /health` | `service:"docuvideo-engine",version,ffmpegOk,models,cloud`。依次执行 FFmpeg 和 ffprobe 的 `-version`。 `models` 含 `vlm,llm,asr,tts`，各为 `{configured,available,model,modelId,installed,status,downloadRequired}`（模型未知时 `model:null`）。VLM/LLM 根据本机桥报告的安装及能力检查主模型和回退模型。ASR 检查权重及 Python 运行时，Piper 检查可执行文件和合成资源。Piper 可用时 TTS 状态报告 Piper，否则在 Kokoro 预置可用时报告 `kokoro-zh`。各声线的状态见 `/voices`。自定义 TTS 桥缺少可探测的模型状态，返回已配置但可用性未确认（`available:false`） |
| `GET /models[?verify=1]` | 模型目录、剩余空间、已安装文件占用及模型状态（含本机 Ollama 自动发现标签），见下文 |
| `GET /models/online[?role=&query=&memoryGb=]` | 联网发现推荐模型（合并 Ollama 官方库精选与 HuggingFace Hub 实时搜索，结合本机内存标注适配等级与安装状态） |
| `POST /models/compare` | 双模型顺序单槽真机对比（支持 `vlm` 抽视频帧或 `llm` 文本输入；模型 A 跑完以 `keep_alive:"0"` 释放后再跑模型 B，返回双侧耗时与输出） |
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

### YouTube 候选预览

`POST /preview` 只接受无 `Origin` 请求头、loopback Host 和有效 `X-Internal-Token` 的 JSON 请求。传入 `url` 或 `videoId`。URL 须指向单个 HTTPS YouTube 视频，视频 ID 须为 11 位，两个字段同时提供时须一致。可选的整数 `maxHeight` 为 60–1080，默认 720。选择顺序为限高 MP4、限高任意封装、无高度限制 MP4、无高度限制任意封装。

成功响应包含 `videoId`、`streamUrl` 和 `proxyUrl`，并可包含 `durationSec`、`formatId`、`height`、`ext`、`expiresInSec`。yt-dlp 只解析包含音轨和视频轨的单文件 HTTPS 流。直链 `streamUrl` 限于 HTTPS googlevideo.com 子域。签名链接可过期。按视频 ID 和限高缓存最多 64 条、最长 240 秒，并尊重链接声明的更早过期时间。每引擎最多并行解析三条，等待与解析共用 30 秒预算。默认提取无法取得渐进式流时，在同一预算内依次尝试 Android 与 Android VR 客户端。各次均校验 HTTPS 和音视频轨，可回退到格式 18。

内嵌播放器使用 `proxyUrl`，格式为 `http://127.0.0.1:<实际端口>/preview/stream/<32 位十六进制随机 ID>`。URL 即临时访问凭据，仅对当前引擎有效，与上面的缓存共用过期和淘汰规则。支持 HTTP/1.1、`GET`、`HEAD`、`OPTIONS` 和单个 `Range: bytes=…`，要求 Host 为 `127.0.0.1` 或 `localhost`。播放器请求可带 Origin，无需 `X-Internal-Token`。引擎使用共享连接池 `requests.Session` 请求已登记的签名直链，禁用重定向，遵循系统/环境代理（适配本机代理环境下的 YouTube 访问），并按单次 ≤1 MiB 分块向上游发起 Range 转发与即时 `flush`，提升 macOS `WKWebView` 起播稳定性。流式传输保留 200/206 与上游可用的 Content-Type、Content-Range、Content-Length、Accept-Ranges、ETag、Last-Modified。客户端断开后停止转发并关闭上游。未知或过期 ID 返回 404，上游请求失败返回 502（资源不存在时返回 404）。开发与打包环境优先使用当前 venv 同目录的 `yt-dlp`（需 `yt-dlp[default]>=2026.12.12` 含 `yt-dlp-ejs`）。

无效请求返回 `BAD_REQUEST`。平台限流返回 HTTP 429 `INGEST_RATE_LIMITED`，登录限制、视频不可用或没有渐进格式返回 `INGEST_UNAVAILABLE`，网络超时返回 `INGEST_NETWORK`。这是同步路由，客户端断开连接或引擎退出时取消仍在执行的解析。

### 任务类型与 payload

| `kind` | 参数及产物 |
|---|---|
| `models.download`、`models.pull`、`models.verify`、`models.delete` | `{modelId}`（`models.pull` 为 `{tag}`，向本机 Ollama 流式拉取自定义标签并写入 `<modelsRoot>/ollama`，`models.delete` 同时支持清单 ID 与 `ollama:<tag>`），返回模型状态或带错误码的终态。下载阶段为 `download`、`verify`、`import` |
| `media.probe` | `path`，返回 `duration,width,height,fps,frameRate,hasAudio,hasVideo,codec,audioCodec,videoStreamIndex,timeBase,nominalFrameRate,frameCount,videoDuration` |
| `media.thumbnails` | `path,times,outputDir`，可选 `width,imageFormat`，新目录内生成帧，返回与输入顺序一致的 `[{time,path}]`（1–1000 个时间点） |
| `media.peaks` | `{path,buckets}`，终态返回 `{peaks:[...]}`，无音轨返回 `{peaks:[]}` |
| `edl.preview` | `sourceDuration,segments` 或 Rust `originalDurationSec,clips`，可选 `fullFidelity,sourceTimes,outputTimes`，返回摘要、连续 `clips` 和双向 seek 查询结果 |
| `ingest.parse` | `url`，返回白名单中的候选元数据 |
| `ingest.search` | `query`，可选 `limit,projectId,excludeIds,excludeUrls,excludeChinese,minDurationSec`（默认 `minDurationSec=600`，过滤不足 10 分钟或时长未知视频），返回 `{candidates,excludedChineseCount,excludedShortCount,minDurationSec,notes}` |
| `ingest.findSimilar` | `referencePath` 或 `referencePaths`，可选 `limit,queries,useModel,allowFallback,excludeIds,excludeUrls,excludeChinese,minDurationSec`（默认 `minDurationSec=600`），返回项目种子摘要、搜索词和相似 YouTube 长视频候选 |
| `ingest.download` | `url,dest,rights`，`dest` 使用新 `.mkv` 路径，可选 `materialId,knownSourceIds,knownFingerprints,knownRawFingerprints,resumeIdentity,quality,manualFallback,maxConcurrency` |
| `ingest.importLocal` | `path,dest,rights`，可选 `materialId,knownFingerprints`，校验并复制本地文件 |
| `pipeline.style` | `videoPaths`（1–50 条），可选 `sampleText,useModel,useVisualModel,allowFallback,sceneThreshold,silenceDb,silenceMinSec,speechSampleSec,fullAsr`，返回 `{styleProfile:{...}}` |
| `pipeline.segment` | `path`，可选 `materialId,sampleInterval,useModel,maxModelSegments,allowFallback`，返回新建议修订，状态初始均为 `keep` |
| `pipeline.script` | `segment,planConfirmed`，可选 `styleProfile,authorizedNotes,draft,charsPerSec,pauseSec,useModel,allowFallback,allowCloudFallback,useCloud`，返回段级候选、规则提示及字速预算 |
| `pipeline.voice`、`pipeline.voiceRegenerate` | `segment:{id,text,confirmed,locked?,availableSec?},voiceId,outPath`，可选 `params,fallbackVoiceId,voiceRightsApproved`。每次生成仅写本段新 WAV/MP3 路径 |
| `pipeline.naturalness` | `path`，可选 `text`，返回静音比例、响度范围、削波、估计字速与试听提示 |
| `pipeline.subtitle` | `text,confirmed` 与 `audioPath` 或 `audioDuration`，可选 `outputStart,clipDuration` 或 `edl,sourceStart`，可选 `checkAsr,alignment`。返回 `cues,srt,asrCues,syncReview` |
| `export` | `sourcePath,edl,outputDir,project,collection,episode,revision,editPlanVersion,source,rights,quality,planConfirmed,budgetApproved,cues`，可选 `exportId,render`，返回包路径、文件清单和元数据 |

`media.peaks` 可作为 WKWebView 波形兜底。提交鉴权的 `POST /tasks` 后，从完成事件的 `result.peaks` 读取结果。`path` 是允许根目录下的绝对本地路径，受理和 worker 执行时均解析路径，越出允许根的路径及符号链接返回 `PATH_FORBIDDEN`。`buckets` 接受 1–100000 的整数。对第一条音轨按单声道 8 kHz PCM 顺序分桶，每桶返回绝对振幅峰值除以 32768，范围 0–1，保留最多五位小数。音轨存在时返回请求的桶数，无样本的桶为 0。返回字段只有 `peaks`，媒体时长可取 `media.probe` 的 `duration`，桶覆盖解码后的音轨。sidecar 每次请求重新解码音轨，波形结果无缓存。媒体探测结果可按文件版本复用。Apple M4、FFmpeg 9.1 下对 5 分钟合成 WAV 请求 200 桶，连续五次耗时 237–265 ms，中位数 243 ms，包含探测、解码和分桶。基准数据见 `.tmp/optimize2/peaks-benchmark.json`。

EDL 段为 `{id,srcIn,srcOut,order,status}`。按 `order` 排列 `keep/pending`，`removed/deleted/delete` 表示确认删减。Rust `EdlDocument` 使用 `originalDurationSec` 和 `clips[].{segmentId,order,srcInSec,srcOutSec}`。支持 `srcIn/srcOut` 简写。全部 clips 均省略 `order` 时按数组顺序，全部提供时按唯一非负整数排序，允许跳号。示例 `clips:[{srcIn:4,srcOut:8,order:1},{srcIn:0,srcOut:4,order:2}]` 的成片先播放 4–8 秒，然后播放 0–4 秒。源区间单独校验无重叠、无越界且 `srcIn < srcOut`。预览的 `timelineIn/timelineOut`（兼容别名 `outputIn/outputOut`）、成片时长和双向映射均由时间线重算。时间为秒，按微秒取整并用半开区间，落在删除段或最终边界时返回 `null`。未覆盖源区间计入删减。 `fullFidelity:true` 恢复整段源时间线。

`ingest.search` 接收去除首尾空白后 1–200 个可打印字符，`limit` 为 1–20 的整数，默认 10。yt-dlp 在 30 秒内进行 YouTube flat 搜索，只输出候选字段。每项为 `{id,title,durationSec,thumbnail,uploader,webpageUrl,rightsStatus}`，缺少标题、时长或频道时对应字段为 `null`，缩略图可用标准 YouTube 缩略图地址回填。无匹配时 `candidates` 为空数组，权利状态始终为 `"unknown"`。发现阶段不下载视频或字幕，也不创建素材。只读取 flat 搜索随附的描述和标签用于筛选。本任务通过 NDJSON 终态及任务完成回调返回结果。参数错误为 `BAD_REQUEST`，平台或传输失败为 `INGEST_NETWORK`（含超时）、`INGEST_RATE_LIMITED`、`INGEST_UNAVAILABLE` 或 `INGEST_FAILED`，本机工具缺失为 `YTDLP_NOT_FOUND`。

`ingest.search` 和 `ingest.findSimilar` 都可以传入项目或全局制作历史。使用 `excludeIds` 传 11 字符的 YouTube video ID 数组，或使用 `excludeUrls` 传 HTTPS 视频 URL 数组。两者可同时提供，URL 归一化为 ID 后取并集。过滤在排序和缩略图请求前完成。每条检索最多额外召回 20 条，尽量补足返回数量。排除列表非空时，`excludedIds` 与 `excludedCount` 只报告本次召回中实际命中的唯一 ID。发送完整制作历史与保存记录由 Rust 负责。

`excludeChinese` 是可选布尔值，两个搜索任务均默认为 `true`。标题、频道、上传者，以及可用的描述和每个标签均单独检查。有汉字且无日文假名的字段会排除整条视频。单独含假名的日文、韩文、西里尔文字和拉丁文字可保留。启用时手动搜索拒绝中文关键词，相似推荐只发送含英文字母的 ASCII 查询，每条查询至少召回 25 条元数据再过滤。传入 `false` 可搜索并保留中文结果。响应中的 `excludedChineseCount` 统计本次实际因语言过滤而跳过的唯一 ID，`notes` 同步说明数量。

### 用项目视频发现 YouTube 素材

调用鉴权的 `POST /tasks`，从 NDJSON 完成事件读取推荐结果。下例以两条项目视频为种子。单条上传视频可以直接用 `referencePath`。

```json
{
  "kind": "ingest.findSimilar",
  "payload": {
    "referencePaths": ["/project/media/river.mp4", "/project/media/valley.mp4"],
    "limit": 10,
    "queries": ["river valley documentary"],
    "useModel": true,
    "excludeChinese": true,
    "allowFallback": true,
    "excludeIds": ["ABCDEFGHIJK"]
  }
}
```

- `referencePaths` 接受 1–50 条允许根目录内的本地视频绝对路径，后缀为 MP4、MKV、MOV、WebM、M4V 或 AVI，大小写均可。单条仍可使用 `referencePath`；同时提供两个字段时，它必须匹配第一条路径。路径越界返回 `PATH_FORBIDDEN`，空列表、超出数量上限或后缀不符返回 `BAD_REQUEST`。缺失、不可读、无法解码或抽样超时的种子会跳过；没有可用种子时返回 `BAD_REQUEST`，并在错误详情中附上 `skippedSeeds`。
- `limit` 接受 1–20，默认 10。`queries` 最多附加 8 条，每条去掉首尾空白后须为 1–200 个可打印字符。用户可省略该字段，由种子画面或音频生成检索词。
- `useModel` 与 `allowFallback` 默认均为 `true`。本机 VLM 首轮查看最多 4 张图，默认生成 4–6 条 ASCII 英文视觉查询，并丢弃调用方或模型提供的非 ASCII 查询。关闭语言过滤时生成至多 6 条中英文查询。种子超过 4 条时，沿输入顺序均匀选取 4 条。关闭语言过滤时，格式异常、超时或缺少一种语言会触发至多一次重试，使用最多 2 张种子代表图，并保留已获得的有效查询。关闭 VLM 或推理不可用时，最多均匀选取 6 条含音频的种子，用本机 faster-whisper 提取重复关键词。每条最多取 20 秒音频，大列表每条最多 5 秒，音频总量不超过 60 秒。长视频分三处采样。启用语言过滤时只提取 ASCII 英文词。缺少可靠词时沿用调用方关键词，或使用通用英文画面查询。关闭语言过滤且仍无可用词时返回 `NEEDS_QUERIES`。查询推理失败后仍尝试本机视觉重排。`useModel:false` 需要允许回退。`allowFallback:false` 仅返回模型实际评估的候选，可能少于 `limit`。
- 1–5 条种子每条最多抽 3 帧。超过 5 条时，最多并行处理 4 条，每条尝试抽取 1 张长边不超过 256 像素的画面。所有有效种子的颜色直方图及视频时长都用于启发式排序。每条查询保留至多 10 个或 `limit` 个候选，取较大值，按召回顺序交错去重后最多 30 条进入重排。候选图只请求固定 `https://i.ytimg.com` 地址，不跟随跳转。每张图限制 512 KiB、4 秒下载和 4 秒解码。视觉模型最多重排 4 批，每批最多发送 4 张均匀选取的种子图（长边最多 320 像素）和 1 张候选拼图。拼图最多 384×384 像素，最多容纳 4 个候选，每格最长边 192 像素，候选按从左到右、从上到下排列。重排最多评估 `limit` 两倍或一批容量中的较大值，先取得足够填入 `limit` 的模型评分，其间保留各批返回的有效评分。缩略图缺失时可用其余证据给出低置信度评分。
- `analyze`、`search`、`rerank` 报告进度，`timingsMs` 记录各阶段耗时。任务运行上限约 165 秒。种子画面抽样最多 40 秒，与音频提取和转写合计最多 60 秒。视觉查询首轮最多 45 秒，双语重试最多 25 秒。视觉重排按剩余时间和待评估批次数分配预算，每批最多 50 秒。单批失败会记录原因，预算允许时继续下一批，保留已经取得的模型评分。每条 YouTube 检索最多 12 秒，候选缩略图阶段最多 30 秒，各阶段会为后续阶段预留时间。支持 `POST /tasks/{id}/cancel`。搜索全失败时沿用平台错误码，部分召回失败且仍有候选时在 `notes` 留下说明。任务超时返回 `PROCESS_TIMEOUT`。

结果的 `reference` 包含有效种子的总 `durationSec`、`seedCount`，可含 `topics` 和 `visualStyleNotes`。单种子还会在 `reference.sampleFrames` 返回抽帧时间。`seeds` 按输入顺序列出有效种子，`references` 为兼容字段。每条含 `path,durationSec,sampleFrames`，抽帧记录只有 `time`。被跳过的路径和错误码位于 `skippedSeeds`（每条含 `path,code`）。候选保留 `ingest.search` 白名单字段，增加以下字段，优先返回模型评分的候选，两组内部按相似度降序排列：

| 字段 | 含义 |
|---|---|
| `similarity` | 0–100 的排序分。启发式最多 50 分，使用缩略图颜色直方图、时长比、查询命中和标题词重合 |
| `similarityReason` | 视觉模型比较理由或启发式证据摘要 |
| `matchedQueries` | 实际召回此候选的查询 |
| `seedIndex` | 候选最接近的参考种子在 `seeds` 中的零基位置 |
| `method`、`confidence` | 候选为 `vlm` / `medium` 或 `heuristic` / `low`。顶层 `method` 可为 `mixed`，`usedFallback` 标记使用降级分析或评分 |

`queries`、`notes`、候选及排除统计与种子摘要一起返回。推荐仅提供入池所需的元数据，`rightsStatus` 为 `unknown`，后续抓取仍须符合权利审核要求。任务不下载候选视频、字幕或源文案。

参考视频、抽帧和音频只在本机处理。此任务只调用 loopback VLM，即使启用了云推理也不会将参考媒体发给云模型。抽帧和音频使用任务暂存区，结束后清理。ASR 原文不写入缓存、结果或创作文案。发送给 YouTube 的内容包括搜索词，其中可能包含参考视频里识别出的主题词或重复语音关键词。候选缩略图请求只包含候选 ID。

抓取、导入和导出接收由 Rust 核验的快照 `rights:{status,evidenceRef,scopeApproved,validNow}`。状态只允许 `authorized,owned,licensed,cc`（大小写不敏感），需要非空字符串证据引用，以及 `scopeApproved:true,validNow:true`。 `unknown` 会阻断，平台下载另需 `platformPathApproved:true`。导出在 `meta.json` 保存权限快照与 `rightsSnapshotSha256`，摘要覆盖 `rights`、存在的关联 ID 和 `editPlanVersion`，供追溯 Rust 审核输入。

下载返回 `rawFingerprint`（原始字节 SHA-256）、`publishedFingerprint`（发布 MKV SHA-256）和 `fingerprint`（等于发布指纹）。物料回调原样携带这些字段，`metadata.rawFingerprint` 可用于保留旧抓取指纹。本地导入原样复制文件，`rawFingerprint`、`publishedFingerprint` 和 `fingerprint` 都等于复制文件的字节 SHA-256，`metadata` 中的两种指纹同样相等。去重仍按发布指纹。 `knownFingerprints` 用于发布指纹，`knownRawFingerprints` 用于下载原始指纹。Rust 在落库时按项目复查发布指纹和来源 ID。yt-dlp 下载限 HTTPS video-only，发布仅保留视频流。

`ingest.download.quality` 接受 `720p`、`1080p`、`4k`、`best` 和设置页的中文清晰度标签，缺省为 `best`。有目标时优先选择高度不超过目标（720、1080 或 2160）的最高分辨率 HTTPS video-only 格式，无匹配则选择最高可用的 HTTPS video-only 格式。不支持的值返回 `BAD_REQUEST`。限体积 smoke 测试保留原有最低画质选择。

`manualFallback:true` 将下载环节失败的物料结果设为 `waiting_upload`，`false` 设为 `failed`。缺省时保留原有错误分类行为。任务本身仍报告失败，对齐 Rust 终态处理所需的错误码发生变化时，`error.detail.causeCode` 保留原始错误码，`error.detail.materialStatus` 记录物料状态。请求参数错误、取消、重复素材及本地目标状态错误按原有行为处理。`maxConcurrency` 接受正整数，布尔值及其他类型返回 `BAD_REQUEST`。本地任务依然使用单槽。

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

- 完全保真在 `edl.preview` 传顶层 `fullFidelity:true`，在 `export` 传 `edl.fullFidelity:true`。恢复从源起点到末尾的单个连续片段，覆盖删减、重排和分段变速。以 1 倍速、关闭竖屏时，成片保持源时长和完整构图，视频仍会重编码。全局 `edl.speed` / `render.speed` 仍生效，时间线长度为源时长除以全局速度。竖屏仍居中裁切，获准的 BGM 仍循环混音。预览若要与采用 `render.speed` 的导出时长一致，须传同值的顶层 `speed`。
- 完全保真切换后，调用方须按恢复后的时间线提交字幕与旁白。在外挂和烧录模式下均写出 `zh-Hans.srt`，`metadata.quality.subtitleReadability` 使用同一组映射后的 cues。启用烧录时，渲染也使用该 SRT。字幕同步审批、响度归一化和权利门禁照常执行。

- 画面使用全片统一的恒定帧率网格。优先选合理的源标称帧率（整数或常见的 NTSC 分数），异常标称率按平均帧率选最接近的 24/25/30/50/60 fps。每段按源半开区间取帧，累积成片边界四舍五入到输出帧，最终帧数为 `round(outputDuration * fps)`。采样相位继承成片网格，普通接缝不补尾帧。慢放或 VFR 缺帧时可保持已有画面；若源音轨长于视频轨，保留超出视频轨的源尾部时沿用最后一帧。发布前验证 MP4 帧率、帧数和视频轨时长，容器时长与 EDL 偏差须在一帧以内。 `meta.json` 中 `outputDuration` 为 EDL 时长，`renderedDuration` 为容器时长，`render.fps/frameRate/frameCount/videoDuration` 记录实际画面参数。
- 内部画面接缝采用硬切，保留用户选定的跳切，不混叠画面或插黑。 `fadeSec` 仅控制全片首尾。经批准的原声在内部接缝两侧各做最多 5 ms 的淡化，短段限制为段长的一半。按片段变速而需拆分的旁白也应用该淡化。成片时码下的连续旁白和 BGM 不随画面切开，BGM 的首尾淡化仍由 `bgmFadeSec` 控制。

- `edl.preview` 接受顶层 `speed` 及 `segments[].speed` 或 `clips[].speed`，有限数值范围 0.5–2，默认 1。导出全局速度也可传 `render.speed`，优先级是片段速度、`edl.speed`、`render.speed`、默认值。完全保真使用全局速度覆盖整段。每个输出 clip 含 `speed`，输出边界与双向映射按速度重算。`removedDuration` 和 `compressionRatio` 只度量源区间删减，慢放可使成片长于源片。
- `render.timing` 默认为 `"output"`，表示 `cues` 和 `render.narrationPath` 已使用变速后的成片时码。`"beforeSpeed"` 表示两者基于按 EDL 顺序拼接、各段 1 倍速的时间线。sidecar 逐段映射字幕，逐段以 `atempo` 变速解说，重新校验成片字幕范围和重叠。原声获准且音量大于 0 时独立跟随该片段变速。调用方提交最终时间线的字幕同步审核快照。`pipeline.subtitle` 使用含速度的 `edl` 与 `sourceStart` 时，将原速输入音频时长和 ASR 时码换算为成片时码。
- `render.vertical:true` 等比缩放并居中裁切为 1080×1920，输出方形像素。宿主 FFmpeg 需支持 `scale.reset_sar`，验证版本为 9.1。
- `render.bgmPath` 为允许根内的本地音频绝对路径，须提供 `rights.bgmApproved:true`，随原有权利快照一起审核。短配乐循环至成片长度。`render.bgmVolume` 范围 0–1，默认 0.15，`render.bgmFadeSec` 范围 0–成片时长的一半，默认 0，首尾对称淡变。配乐与解说和获准原声音量相加并限峰，默认以解说为主。 `metadata.bgm` 与包内 `meta.json` 记录 `{path,volume,fadeSec,rights}`。有变速时 `metadata.clips` 记录实际映射。
- 非法速度、布尔值、时码模式、音量和淡变参数返回 `BAD_REQUEST`。配乐未授权返回 `RIGHTS_BLOCKED`，文件缺失返回 `NOT_FOUND`，非音频素材返回 `INVALID_MEDIA` 或媒体探测的 `PROCESS_FAILED`，路径越界由 HTTP 403 `PATH_FORBIDDEN` 阻断。字幕越段、重叠或审核未通过仍返回 `QUALITY_BLOCKED`。

- `render.loudnessNorm` 默认为 `true`。FFmpeg 先测量最终混音，再用 EBU R128 `loudnorm` 输出至约 −14 LUFS，真峰值目标为 −1.5 dBTP，为 AAC 留出余量。第二遍优先线性调整，需要限峰或降低响度范围时由 FFmpeg 使用动态模式。静音或太短的混音可能测不出有限值，此时使用单遍滤镜。无输出音轨时跳过。 `metadata.render.loudnessNorm` 记录开关、应用状态、目标、模式和可用的输入测量值。
- `render.bgmDucking` 默认为 `true`，可传布尔值或对象。对象字段为 `enabled`、线性振幅阈值 `threshold`（默认 0.025）、压缩 `ratio`（默认 8）、`attackMs`（默认 20）和 `releaseMs`（默认 250）。以重定时后的旁白驱动配乐侧链压缩，配置和应用状态记入 `metadata.render.bgmDucking`。
- `render.encoder` 接受 `libx264`（默认）或 `h264_videotoolbox`。硬件编码或成片帧网格校验失败时重试软件编码。 `metadata.render.encoder` 记录 `requested,used,fallbackCode`，参数无效时返回 `BAD_REQUEST`。

#### 参考视频风格分析

`pipeline.style` 接收 1–50 个有权分析的本地视频绝对路径，可选 `sampleText`（最多 20,000 字符）。空列表、超限和不支持的视频后缀返回 `BAD_REQUEST`，路径越权返回 `PATH_FORBIDDEN`。缺失、无视频或解码失败的参考片会跳过，`styleProfile.features.skippedVideos` 按输入顺序返回各条的 `path,code`，`analyzedVideoCount` 记录其余参与汇总的条数。全部失败时，错误的 `detail.skippedVideos` 提供逐条原因。单条请求保留该文件的错误码，多条请求返回 `BAD_REQUEST`。

`useModel` 和 `allowFallback` 均默认为 `true`。本机 faster-whisper 权重缺失、推理不可用或内存不足时允许回退。显式 `allowFallback:false` 会返回相应错误。`useModel:false` 直接使用 FFmpeg。无音轨或未检测到可分析音频时跳过 ASR。

1–6 条请求沿用逐片分析。`speechSampleSec` 默认每片最多 45 秒，支持 1–3600 秒。超过预算时按时间均匀分区，从有音频活动的分区选取保留上下文的窗口。`speechSampleSec:0` 或 `fullAsr:true` 可请求全量转写。单次 ASR 对 PCM WAV 的执行时限为 `max(240, PCM 时长 × 1.5)` 秒，其余输入使用 240 秒。持久工作进程的排队时间独立于该执行时限。

7–50 条请求逐片测量首帧颜色、切镜、时长和音频活动。长于 12 秒的参考片用首、中、尾三个各 4 秒的窗口测量切镜。`sceneSampledSec` 为切镜样本时长（片级和汇总），`cutCount` 和 `shotCount` 对应这些窗口内的切点及镜头片段，切镜节奏和平均镜头时长按检测窗口时长计算。模型阶段分别按输入顺序均匀选取最多 6 条不同参考片供 VLM 判读和最多 6 条有音频活动的不同参考片供 ASR。ASR 的 60 秒总预算按入选片平分，仍受每片 `speechSampleSec` 限制，批量模式下全量请求也受总预算限制。`sampledSpeechCount` 是完成转写的参考片数。其余片的视听启发式统计仍参与汇总。`notes` 记录抽样和跳过情况。

批量分析的媒体并发默认为 2，可配为 1。媒体阶段最多 60 秒，每片最多 12 秒。整项分析的截止时间为 120 秒。媒体阶段超时的参考片在 `skippedVideos` 中标记为 `PROCESS_TIMEOUT`，允许回退时模型阶段超时会保留已完成的证据。

- `styleProfile.engine` 为 `ffmpeg-heuristic` 或 `ffmpeg-heuristic+faster-whisper`，`confidence` 是 0–1 的启发式置信度，`fallbackCodes` 和 `notes` 说明分析限制。
- `scores.{pacing,speechPacing,shotPacing,audioStyle}` 为 0–100 的强度指标。镜头节奏以每秒 1 个切点为满刻度，口播节奏以有声区间每秒 8 字为满刻度，综合节奏平均可用项，音频风格当前反映音频活动占比。缺少口播估计时 `speechPacing:null`。
- `features` 含 `durationSec,cutCount,shotCount,avgShotDurationSec,activeAudioRatio,silenceRatio,speechCharsPerSec,speechRatio,speechCoverageRatio,unclassifiedActiveAudioRatio,sceneThreshold,videos`。切点阈值 `sceneThreshold` 默认 0.30（范围 0–1）。音频活动检测阈值 `silenceDb` 默认 −40 dB（范围 −90 至 −1），`silenceMinSec` 默认 0.25 秒（范围 0.01–10 秒）。 `videos[]` 含按输入顺序排列的各片时长、切点、镜头数和平均镜头时长，以及 `hasAudioTrack,activeAudioSec,speechSec,speechCharCount,speechCharsPerSec,speechDetected,speechEngine`。总体镜头均长按镜头数加权，音频比率按相应有效时长加权，字速按 ASR 语音区间加权。`speechSampledSec`（片级和汇总）是实际送入且成功转写的 PCM 秒数，`speechSampleRatio` 是该时长除以对应视频总时长。`speechCoverageRatio` 的分母是全体参考片总时长，分子为成功转写的采样秒数加上整片已判定静音的参考片时长。`speechRatio` 的分子是采样中识别出的语音秒数，分母是该覆盖时长。`videos[].speechSec` 和 `speechCharCount` 为实际样本统计值。`unclassifiedActiveAudioRatio` 包含未送入 ASR 的活跃音频。环境声、音乐和解说角色的占比为 `null`。保留旧版 `subtitles` 和 `visualStyle` 的 `missing` 哨兵字段，新增结果见 `styleDimensions`。
- `sampleTextStats` 含 `charCount,sentenceCount,avgSentenceChars`，仅用于样本长度统计。返回结果及回调不含样本文本、ASR 原文和原始媒体。此任务复用任务队列、鉴权、NDJSON、取消和状态回调。

当回环推理桥和 VLM 已配置且 `useModel:true` 时，`useVisualModel`（默认 `true`）允许每条入选参考片调用一次本机视觉模型。首帧作封面替代帧，另外取视频约 25%、50%、75% 处的帧，长边最多 320 像素。视觉路径串行运行，暂未缓存。可传 `useVisualModel:false` 仅保留 ASR 和 FFmpeg；未配置 VLM 时直接输出可计算的离线证据。视觉推理只走回环配置，不调用云模型。

新增 `styleProfile.features.styleDimensions`，五维均附 `engine/source/confidence`。置信度为启发式或模型自评。片级结果在 `features.videos[].styleDimensions`，包括 VLM 版本、请求抽帧时间及回退错误码。

| 字段 | 证据和限制 |
| --- | --- |
| `subtitleStyle` | `position/lines/contrast/emphasis` 由 VLM 判读。汇总需要该值获得过半入选视觉样本支持，未知为 `null`。 |
| `coverStyle` | `textDensity/composition` 由 VLM 判读，另有 `semanticConfidence`。`colorTone` 提供 32×32 首帧的 RGB 均值、亮度、亮度标准差和平均饱和度。像素统计来自 FFmpeg 解码后的颜色，支持首帧分析，封面原图和 HDR 亮度/色彩外观另需复核。 |
| `editingStyle` | 切点划分的镜头时长分布（含均值、中位数）、直方图、短于 1 秒的镜头占比。首尾约 2 秒内的近黑亮度渐变标记为淡入、淡出候选，另带 `fadeConfidence`。 |
| `narrationStyle` | ASR cue 内按标点统计句长片段，输出 cue 字速分布及总体标准差。只计算同一抽样窗口内相邻语音区间之间 ≥0.25 秒的间隔，片级最多返回 20 个源视频时码示例。`emotion/perspective` 留空。 |
| `audioStyle` | 活跃音频占比和检测来源。解说、音乐、环境声占比留空，原因见 `note`。 |

`sampleCount` 按解析后的不同文件路径计数，`sampleSufficient` 是至少 3 个样本的数量提示。`shortSampleIndices` 和 `longSampleIndices` 为源时长短于 30 秒或长于 90 秒的输入下标。时长、可辨口播和授权均需人工核对。五维原始证据用于人工打 1–5 分，发布需人工复核均分 ≥4 且各维 ≥3。发布状态由宿主管理。

#### 导出字幕可读性

`export` 在 `metadata.quality.subtitleReadability` 和包内 `meta.json` 记录成片 SRT 的软提示。检查变速映射后的毫秒区间和实际折行，提示短于 600 ms、超过 12 字/秒或超过两行。状态为 `needsReview`、`pass` 或无 cue 时的 `notEvaluated`。提示按 cue 给出下标、时码、行数和原因码，是否继续由人工复核。字幕越段、重叠和同步硬门槛仍按导出校验执行。

#### 风格约束与文案

`pipeline.script` 可接收 `styleProfile` 的 `scores,features,notes` 和可选文本描述（`description` 或 `styleDescription`，另支持 `tone,emotion,sentenceStyle`），并继续传递 `authorizedNotes`。显式 `charsPerSec` 优先，否则将 `features.speechCharsPerSec` 限制至 2–6 字/秒，无有效语速时使用 3.5。字数预算同时扣除 `pauseSec`。模型提示和有风格档案时的 `styleGuidance` 包含风格数据和规则，原有结构校验、占位和 `inferenceSource` 字段继续适用。

进阶任务复用宿主 yt-dlp、FFmpeg/ffprobe 和现有可选 faster-whisper 运行时。未新增 Python 依赖。

### 错误

HTTP 路由错误和任务事件错误使用 `{"code":"MODEL_MISSING","message":"Local model has not been configured"}`，可带 `detail`。受理后的业务错误随任务终态返回。

- 契约与状态：`BAD_REQUEST`、`UNAUTHORIZED`、`PATH_FORBIDDEN`、`QUEUE_FULL`、`INVALID_TRANSITION`、`NOT_FOUND`、`NOT_IMPLEMENTED`、`CANCELLED`。
- 模型：`MODEL_MISSING`、`MODEL_NOT_FOUND`、`MODEL_DOWNLOAD_FAILED`、`CHECKSUM_MISMATCH`、`MODEL_IN_USE`、`MEMORY_INSUFFICIENT`、`INFERENCE_UNAVAILABLE`、`CLOUD_RATE_LIMITED`（云端限流且重试不可用或耗尽）。
- 工具与媒体：`FFMPEG_NOT_FOUND`、`YTDLP_NOT_FOUND`、`INVALID_MEDIA`、`PROCESS_FAILED`、`PROCESS_TIMEOUT`（总运行时）、`PROCESS_STALLED`（无进度）、`DISK_FULL`、`IO_ERROR`、`INTERNAL`。Rust 启动阶段处理 `SIDECAR_NOT_FOUND`。
- 抓取：`DUPLICATE_ASSET`、`INGEST_NETWORK`、`INGEST_LOGIN_REQUIRED`、`INGEST_UNAVAILABLE`、`INGEST_RATE_LIMITED`、`INGEST_SIZE_LIMIT`、`INGEST_FAILED`。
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

`docuvideo_sidecar/models_manifest.json` 定义 11 款官方受管模型（四个必需基础模型、可选 Kokoro 中文预置及六款按需安装的增强/高阶模型）。条目字段为 `id,role,name,description,required,source,license,version,files,totalBytes,minMemoryGb,recommendedMemoryGb,tier`，Ollama 条目另有 `ollamaModel`。下载文件字段为 `path,url,sizeBytes,sha256`，路径相对于模型根目录。归档资源可带 `outputs`，为每个允许解包的成员记录 `member,path,sizeBytes,sha256`。`scripts/model-sha256.txt` 是用 `.venv/bin/python -m docuvideo_sidecar.models checksums` 生成的校验索引。Huayan 的许可待核实。

| 可选模型 ID | 文件及下载大小 | 固定版本及上游声明 |
|---|---|---|
| `qwen3-vl-4b` | Q4_K_M + F16 mmproj，共 3,333,462,976 字节 | Apache-2.0，[Unsloth 固定版本](https://huggingface.co/unsloth/Qwen3-VL-4B-Instruct-GGUF/tree/00c00da0690c4b14b5539b02c4ea5d7c9102b35e) |
| `qwen3-vl-8b` | Q4_K_M + F16 mmproj，共 6,186,815,904 字节 | Apache-2.0，Unsloth 固定版本（`docuvideo-qwen3-vl:8b`，建议 24 GB 内存） |
| `qwen3-4b` | Q4_K_M，共 2,497,280,256 字节 | Apache-2.0，[Qwen 固定版本](https://huggingface.co/Qwen/Qwen3-4B-GGUF/tree/bc640142c66e1fdd12af0bd68f40445458f3869b) |
| `qwen3-8b` | Q4_K_M，共 5,027,783,488 字节 | Apache-2.0，Qwen 固定版本（`docuvideo-qwen3:8b`，建议 24 GB 内存） |
| `qwen3-14b` | Q4_K_M，共 9,001,752,960 字节 | Apache-2.0，Qwen 固定版本（`docuvideo-qwen3:14b`，24 GB 单槽可跑 / 建议 32 GB） |
| `faster-whisper-large-v3-turbo` | CTranslate2 权重、配置、tokenizer、`vocabulary.json` 与预处理配置，共 1,621,665,983 字节 | MIT，[Mobius Labs 固定版本模型卡](https://huggingface.co/mobiuslabsgmbh/faster-whisper-large-v3-turbo/blob/0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf/README.md) |

此外，`GET /models` 会自动扫描本机 Ollama 存储中的自定义标签（返回 `id:"ollama:<tag>"`、`discovered:true`），`GET /models/online` 提供 Ollama 精选库与 HuggingFace Hub 实时发现，`models.pull` 支持流式拉取任意 Ollama/HF GGUF 标签到 `<modelsRoot>/ollama`，`POST /models/compare` 支持两个已安装模型在同一样本上按顺序单槽真机对比（模型 A 完成后传 `keep_alive:"0"` 释放内存再跑模型 B）。

用户按需用 `models.download` 或 `scripts/download_models.sh download MODEL_ID` 安装。默认仍用 Qwen3-VL 2B、Qwen3 1.7B 及 Faster Whisper Small。选择 4B 后设置 `DOCUVIDEO_VLM_MODEL=docuvideo-qwen3-vl:4b` 或 `DOCUVIDEO_LLM_MODEL=docuvideo-qwen3:4b`。桥按实际标签和模型能力提供健康状态，推理优先尝试选定标签，默认分别回退 2B、1.7B。选择 Turbo 后设置 `DOCUVIDEO_WHISPER_PATH=<modelsRoot>/asr/faster-whisper-large-v3-turbo`。托管 ASR 在文件齐全且辅助运行时可用时报告可用。

固定 revision 的模型卡和 Hugging Face tree 元数据已核对。大文件 SHA-256 来自 LFS 元数据，普通 Git 文件从固定版本读取并计算。逐文件的 SHA-256、字节数及来源见 `.tmp/optimize2/verified-models.json` 和仓库校验索引。上游许可声明已核实，发布时仍需落实适用的许可与通知随包分发。三款大模型的完整下载、真实推理、显存或内存峰值和速度待目标机器验收。VLM 需实测目标 Ollama 版本能导入分离的 GGUF 与 mmproj，并成功完成首个图像请求。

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

`pipeline.segment` 按 `sampleInterval:1` 秒启发式扫描全片，保留候选边界。默认按候选段顺序分成最多 8 组，每组选择最长段，等长时优先选中间段。每次推理输入 1–3 张关键帧。其余段保留待复核的启发式建议。显式 `maxModelSegments` 可设 1–100，0 表示全量，`useModel:false` 仅用启发式。

146.03 秒本地拖拉机维修样本，Apple M4 / 24 GiB，本机 Qwen3-VL 2B、Ollama 0.40.26，同一秒级扫描得到 61 个候选段。表中的最大间隔取相邻模型段中心及片头、片尾之间的最大差值。

| 模型预算 | 冷载总耗时 | 实际模型建议 | 模型覆盖时长 | 最大间隔 |
|---|---:|---:|---:|---:|
| 6（原默认） | 86.95 s | 6 | 32 s | 39 s |
| 8 | 120.19 s | 8 | 38 s | 29 s |
| 10 | 140.01 s | 10 | 44 s | 24 s |

沿用 6 段跑完后的驻留模型及部分相同提示缓存，10 段耗时 77.71 s。各档共用的关键帧建议大体一致。8 段增补了抽取旧部件、协作操作和安装环件的画面，减少首段至第二条模型建议的空档。人工抽查发现部分 `repeat` 建议涉及连续维修的新动作，67–72 秒描述也有截断和细节待核；全部建议仍以 `status:keep` 返回。该样本用于覆盖与时延取舍，建议质量仍待多片盲评。旧记录的 53 次 / 403.74 s 来自不同扫描结果，证据见 `.tmp/optimize/vlm-*.json` 和对应关键帧。

bridge 默认已传 `keep_alive:90s`。实测 `OLLAMA_MAX_LOADED_MODELS=1` 时，VLM → LLM → VLM 的驻留列表依次只含当前模型，返回 VLM 仍需重新加载。同机设为 2 时，LLM 首次调用后两模型同时驻留，返回 VLM 的单帧请求由 6.75 s 降到 2.51 s。Rust 可在内存足够的设备保留该配置。Rust 直接启动的 Ollama 由 Rust 管理退出和子进程回收。

### 定稿字幕对齐与推理复用

字幕使用本机 faster-whisper、拼音加权的全局单调匹配和 FFmpeg 近邻静音。局部恢复要求部分文本证据、相邻的可靠锚点与唯一候选停顿窗，恢复得到的 `partialAnchor` 仍要求人工复核。无法定位的 cue 继续使用 `durationWeighted`。正文和断行位置分开保存，自动分段每行最多 18 个全宽列、每 cue 最多两行。显示时长按 SRT 的毫秒值计算。低于 0.6 秒或超过 12 字/秒标记 `displayWarning`，提交过快的文案仍需编辑或留出更多时间。

复跑固定的 ASR 结果与声学参考，覆盖 4 声线 × 4 语速和 60 秒重复口播。误差统计使用 cue 的开始与结束边界。

| 样本 | 平均误差（ms） | P95（ms） | 最大误差（ms） | 未锚定 |
|---|---:|---:|---:|---:|
| 256 cues 全矩阵 | 14.73 → 11.60 | 8.83 → 7.54 | 720.00 → 720.00 | 26 → 5 |
| Piper 64 cues | 36.38 → 23.89 | 210.54 → 170.92 | 652.92 → 652.92 | 12 → 1 |
| 重复口播 28 cues | 39.09 → 16.69 | 238.13 → 129.75 | 608.54 → 159.13 | 6 → 1 |

ASR 由可终止的模型子进程执行。服务在 `<work>/cache/inference/` 持久复用如下结果，适用于共享同一工作目录的任务、集数与引擎进程。

| 缓存内容 | 键输入 |
|---|---|
| ASR 词时码 | 音频字节 SHA-256、模型目录和文件版本、运行时版本、解码选项（包括上下文重置） |
| 字幕对齐 | 音频 SHA-256、原文 SHA-256、ASR 词时码 SHA-256、速度/时长/偏移/片段限制、强制对齐模式 |
| Piper / Kokoro 原始 WAV | 声线 ID、应用发音规则后的文案、影响原始合成的参数、模型资源 SHA-256、运行时版本、原始格式 |

声音的最终音高和 WAV/MP3 转换在命中后照常执行，各任务仍发布独立产物。导出使用已审批的 cues。缓存按命名空间和算法版本分键，校验内容摘要；损坏、过期或版本变化导致重新计算。单目录文件锁保护多进程读写及清理，写入先暂存并同步到磁盘，再原子替换。清理在启动和写入时执行，对最近最少使用的条目优先回收，默认总量 256 MiB、最多 2048 条、最近使用后保留 7 天。扫描跳过暂存文件及符号链接。前次异常退出遗留的发布暂存由下一次持锁写入替换。启用 INFO 日志可看到 `Inference disk cache hit: asr|alignment|piper|kokoro`，任务返回结构保持原样。`DiskCache.cleanup()` 返回 `entries`、`bytes` 和本次 `removed`。同键的并发冷请求可能分别推理，发布和淘汰仍受锁保护。权重、正式导出、权利证据和现有媒体缓存均由各自逻辑管理。

实际本机模型、三次独立引擎进程的同内容跨集运行，缓存目录初始为空。第 1 集首次执行 → 第 2/3 集首次执行分别为 Piper 1.79 s → 0.27–0.29 s，Kokoro 2.85 s → 0.25 s，字幕 2.40 s → 0.061–0.062 s。单进程重复字幕为 0.9–1.3 ms。每集输出音频和 SRT 的对应摘要一致。脚本、逐集耗时和命中日志见 `.tmp/optimize5/`。

此前同进程优化的历史基准中，短音频和 60 秒音频包含媒体探测、ASR、对齐和 SRT，配音为相同两句的三次重复中位数。

| 重复请求 | 优化前 | 优化后 |
|---|---:|---:|
| 短音频字幕 | 1.737 s | 0.064 s |
| 60 秒音频字幕 | 9.915 s | 0.071 s |
| Piper 合成 | 1.244 s | 0.069 s |
| Kokoro 合成 | 2.920 s | 0.070 s |

同一次进程的两次 SRT 相同。短、长音频的首次字幕在优化后分别为 1.861 s、10.633 s。该轮累计测得引擎峰值 RSS 97.75 → 97.92 MiB，子进程峰值 RSS 1,133.03 → 1,124.61 MiB，缓存上限不计入该小样本实测的瞬时峰值。

### 本机任务清理与云端隐私

带流式进度的命令遇到停滞会终止进程组；总时限和主动取消也会终止进程组。FFmpeg 重复输出相同时码不会重置看门狗。导出遇到停滞会丢弃未发布的成片并在原总时限内重试一次，再次停滞返回 `PROCESS_STALLED`。导出使用单滤镜线程，特定混音烧录路径限制源视频解码线程，编码保留独立线程。暂存目录在正常成功、失败及取消的退出路径自动回收。启动回收覆盖同卷工作暂存；跨卷硬崩溃遗留的产物旁目录需由对应存储管理者回收。网络中断和取消可保留用于恢复的下载检查点；恢复前复核来源、格式、当前资源验证器和记录，信息缺失或变化时重新下载。模型下载前检查剩余空间，支持 Range、摘要发布和活动推理共享锁。`scripts/check_model_manifest.py` 检查版本、来源、许可字段与文件声明，Huayan 的数据集许可仍待核实。

云端请求仅包含指定模型、系统指令和任务所需素材。文案请求携带画面简述、授权备注、草稿及字数预算，视觉请求携带本段时码和采样 JPEG。sidecar 的云端传输在内存中构造请求，日志和临时文件不记录云端请求正文或密钥。模型供应商的处理和保留策略以其实际配置为准。成功响应可带 `cloudUsage`，沿用供应商返回的 `prompt_tokens`、`completion_tokens`、`total_tokens`，视觉结果同时报告逐段及任务合计。缺失字段省略，任务合计只包含每条成功云端推理都上报的字段。HTTP 429 在总体时限内遵守 `Retry-After`，最多重试两次。上游仍可能对请求计费，sidecar 返回 token 用量，金额由实际账单确认。

本轮使用既有运行时和 Python 标准库。执行 `.venv/bin/pytest -q` 可验证 stall/总时限/取消、父进程退出、环境脱敏、Range 中断续传、读写互斥、字幕显示、缓存失效与云端回环桩。原始基准及测试日志保存在 `.tmp/optimize/`。

### 常驻模型与批量媒体处理

每个引擎进程分别按需启动一个 CPU ASR、Piper 和 Kokoro 子进程。字幕与风格分析共享同一 ASR 权重，解码选项按请求传入。Kokoro 的三个 speaker 共享模型，声线 ID 按请求传入。与辅助 Python 同一运行时目录的 Piper Python 入口复用已加载的声线，独立运行时和自定义 CLI 仍走单次合成。模型文件或受支持 venv 的运行时版本更新会使原有 worker 和缓存项失效。空闲五分钟退出，切换模型时释放旧进程。主动取消会先请求在段或句边界停止，原生推理超过一秒未返回时终止进程组。超时终止同一进程组，崩溃的请求最多自动重试一次。

Small ASR 实测驻留约 0.8–0.9 GiB，Huayan 和 Kokoro 各约 0.5 GiB。三者近期都使用时，RSS 合计约 1.9 GiB，另有任务暂存、FFmpeg、引擎和 Ollama 占用。大模型和更长音频的峰值另计。风格分析最多两个 FFmpeg 预处理单元，ASR 仍使用一个模型实例。关闭 ASR 驻留时，有 ASR 的风格任务使用串行处理。

VLM 的场景采样和 JPEG 输出在短片上共享一次 FFmpeg 解码，最多预生成 300 张候选图，只读取入选关键帧。JPEG 使用固定量化值以匹配旧单帧路径。更长的输入按最多 32 个窗口一批抽帧。低帧率、PTS 跳变和批量解码失败时可逐点重试。云端及带云回退路由的窗口保持串行。更大的 JPEG 可提供更多画面细节，也会提高模型处理时间和内存占用。320 像素保留现有输入尺寸，调高需按素材检验。

导出默认使用 libx264 的 `fast` preset 和 CRF 20。调用方可用 `render.preset` 和 `render.crf` 覆盖，CRF 接受 0–51。较低的 CRF 通常提升重编码画质并增大文件。硬件编码按既有策略使用码率，回退到 libx264 时使用同一 preset 和 CRF。导出结果记录 libx264 的生效值。基准与验证日志见 `.tmp/optimize3/`。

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
