# 05 YouTube抓取

> 文档性质：两份分享对话可读取内容的专题整理稿，不是已恢复的 v2.6 完整原稿。未能取得的原始契约均标记待确认；“验收关注”是由可见需求归纳的核对点，非原 AT 编号。
> 状态：v2.7 修订稿（2026-12-29）

粘贴链接（P0）或输入关键词（P1）即动态解析当前 YouTube 内容，体验与粘贴抖音链接发起即时抓取类似。候选确认加入素材池后自动检查，并实时尝试获取视频画面，无需人工逐次执行抓取。候选以缩略图、频道、时长、清晰度及权利提示协助筛选。标题、描述如必须留档，仅限检索、去重和权利证明，限制在发现/证据域。分析仅接收画面、时间码和本地素材 ID，禁止取源字幕、文案、独立音频流。

加入素材池后，核验权利与允许的获取路径再取视频流；容器如含音轨，仅保留画面进入主流程。登录、限额、受限或未知路径转等待上传或等待证据；有权本地文件可走上传。记录传输范围和源资源校验标识，只有源未变化且路径支持续传时续传，完成后校验指纹、时长和可解码性。平台要求以适用条款核实。[YouTube 服务条款](https://www.youtube.com/t/terms)

发现和素材池的页面、状态及失败转移见[06](06-素材中心.md)、[21](21-抓取健壮性与平台适配.md)。

## 来源
- [A：修正稿摘要 (1)](https://chatgpt.com/share/6b33af14-5280-83ea-a991-d8b1e7ddc07b)
- [B：v2.1补充规范](https://chatgpt.com/share/6b33af5e-3d68-83ea-9022-74bca36ab976)

### 2026-12-30 需求纠偏：素材发现=从项目视频找相似 YouTube 视频
- **主流程（素材发现默认）**：以项目内已有视频为种子（素材池 ready/used 且含本地文件的素材 + 风格训练参考视频 + 可选新上传本地视频，1–5 条）→ 本机 VLM 理解画面/主题生成中英文搜索词（模型不可用走离线 ASR 中文关键词/画面亮度启发式并标低置信；无语义信息且无自定义词时返回 `NEEDS_QUERIES` 要求用户补关键词）→ yt-dlp 召回候选（每 query 多取、汇总去重、排除已做过）→ 相似度重排（VLM 批量 4 候选/批打 0–100 分 + 理由；启发式仅兜底/补充）→ 推荐候选（相似度/理由/命中词/seedIndex/method/confidence，权利 unknown），可一键加入素材池。
- **次要入口**：关键词搜索、粘贴链接解析保留为手动补充，不再作为默认主流程。
- **已做过过滤**：`ingest.findSimilar`/`ingest.search` 接受 `excludeIds`/`excludeUrls`（制作历史），过滤在排序/缩略图前并适度扩召回；Rust 同时兜底过滤/标记。
- sidecar 任务 `ingest.findSimilar` payload `{referencePath|referencePaths(1–5), limit(默认10上限20), queries≤8, useModel, allowFallback, excludeIds, excludeUrls}`；结果 `{seeds, reference, queries, candidates, method(vlm|heuristic|mixed), usedFallback, notes, timingsMs, excludedIds, excludedCount}`。
- 真实联调（Downloads 拖拉机维修视频 + 本机 Qwen3-VL 2B + 真实 YouTube 搜索）：修复后 `method:vlm`、3 中文 3 英文 query（如「修理拖拉机发动机」/`repairing a tractor engine`）、前 5 条相关性明显（5/5 标题命中车辆机械主题，评分 72–91，86.98s；修复前 heuristic 25 分以下/无相关）。限制：前 5 条 4 条复用相同模型理由；离线 heuristic 召回质量有限；真实云端/模型版本差异需复核。


## 播放、自动推荐与重排优化（2026-12-30 三次反馈）
- **YouTube 候选播放**：engine 新增 `POST /preview`（loopback + `X-Internal-Token`，JSON `{url?/videoId?, maxHeight?}`）→ yt-dlp 解析**带音轨单文件渐进式 MP4** googlevideo 直链并校验 https+googlevideo 主机；内存 LRU 缓存 ≤64 条/4 分钟；默认客户端失败/无渐进格式自动回退 `--extractor-args youtube:player_client=android`（共享 30s 预算）；429→`INGEST_RATE_LIMITED`，不可用→`INGEST_UNAVAILABLE`，网络→`INGEST_NETWORK`。Rust 命令 `resolve_candidate_preview(videoId?, sourceUrl?, maxHeight?)`（30s 超时，合法 11 位 videoId 时只传 videoId）；`open_external_url` 仅允许 http/https；CSP `media-src` 放行 `https:`。真实 `dQw4w9WgXcQ` 已验证返回 googlevideo 格式 18（360p MP4），Range 请求 HTTP 206 / video/mp4。
- **自动推荐**：任意本地视频导入项目完成（批次防抖）后自动按项目全部真实视频触发一次相似推荐；切到推荐 Tab 时按项目真实视频签名自动触发（同签名已有结果不重复发起，并发防重；手动「重新推荐」可强制刷新）；删除素材后若仍有真实视频自动重跑，否则清空旧结果。空/演示/无真实视频不触发；状态文案为「已导入 N 条到项目，正在自动分析并寻找相似视频…」。
- **VLM 重排防超时**：每批最多 4 张种子图 + 1 张候选拼图（缩略图长边 ≤384，contact sheet）；查询首轮 ≤45s、单批重排 ≤35s，按 165s 预算动态规划；预算不足/批次超时保留已完成评分，剩余候选在允许回退时用低置信度启发式，不再整批 `INFERENCE_TIMEOUT`。真实 `docuvideo-qwen3-vl:2b` 4 种子 10 候选三批 23.24/22.58/20.69s 全部获得模型评分。
- 全量 sidecar pytest **255 passed / 1 skipped**。


## 外语过滤与本地代理播放（2026-12-30 四次反馈）
- `ingest.findSimilar` / `ingest.search` 新增 `excludeChinese`（默认 true；Rust 默认传 true）：查询仅发送 ASCII 英文（VLM prompt 强制 English-only；启发式/ASR 回退过滤中文 query）；结果按标题/频道/uploader 过滤中文（含汉字且无日文假名视为中文；英文标题+中文频道也剔除；韩文/西里尔/带假名日文保留）；提高 ytsearch 召回填补 limit；返回 `excludedChineseCount` 与 notes。真实端到端（4 参考视频 + 真实 yt-dlp + 本机 qwen3-vl:2b）5 条英文查询、10 条候选全部外语、全部 `vlm`/`medium` 评分，耗时 113.4s。
- `POST /preview` 除 `streamUrl` 外返回 `proxyUrl = http://127.0.0.1:<port>/preview/stream/<32hex>`；新增 `GET/HEAD /preview/stream/<id>` 本地 Range 流代理（无需 header token，凭不可预测 streamId；仅回环 Host；只转发内存注册的 https googlevideo 地址；透传 Range/200/206/Content-Range/Content-Length/Accept-Ranges；分块流式、客户端断开即关闭上游；缓存 4 分钟/LRU≤64）。真实 `txqiwrbYGrs` 经代理两个 Range 均返回 206/video/mp4（bytes 0-1023、4096-5119），HEAD 206。
- 前端 `pickPreviewStreamUrls` 优先回环 `proxyUrl`，失败自动回退 HTTPS 直链一次，再失败显示浏览器打开兜底；Rust `validate_preview_proxy_url` 严格校验 proxyUrl；CSP `media-src` 增加 `http://127.0.0.1:* http://localhost:*`。

## 10 分钟最小时长过滤与 WKWebView 代理播放修复（2026-12-30 五次反馈）
- **外语长视频 ≥10 分钟过滤**：`ingest.findSimilar` 与 `ingest.search` 默认启用 `minDurationSec=600`（后端/Rust/前端全链路透传），自动剔除不足 10 分钟或时长未知的短视频，返回 `excludedShortCount` 与 `minDurationSec` 并在界面展示「时长 ≥10 分钟」标识与过滤统计，便于后续二次裁剪与解说。
- **macOS WKWebView 内嵌播放修复**：
  - `sidecar/pyproject.toml` 升级 `yt-dlp[default]>=2026.12.12`（含 `yt-dlp-ejs` 解决 YouTube JS challenge），`config.py` 优先使用当前 venv 同目录的 `yt-dlp`（不沿符号链接穿透到全局旧版）。
  - `preview.py` 本地代理切换为共享连接池 `requests.Session`（遵循系统/环境代理，修复此前 `ProxyHandler({})` 绕过本地代理导致超时），补齐 HTTP/1.1、`OPTIONS` 预检、单次上游 Range 分块 ≤1 MiB 流式转发、`wfile.flush()` 即时输出及 `ETag`/`Last-Modified` 透传。
  - 真机 macOS `WKWebView` 实测通过：用户截图视频 `8bimTYWMAE0`（`readyState=4`，2.27s 起播）及两条 ≥10 分钟外语长视频 `ZBKl60-Q064`、`FqpljYRnG8g` 均可流畅播放。
