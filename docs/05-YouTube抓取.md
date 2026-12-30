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
