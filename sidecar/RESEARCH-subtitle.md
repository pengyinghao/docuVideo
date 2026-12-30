# 普通话字幕对齐验证

在 Apple M4（Mac16,1、24 GiB）上，本机分句 TTS 基准的平均边界误差从旧强制对齐的 **146.22 ms** 降为 **14.73 ms**，P95 从 **650.00 ms** 降为 **8.83 ms**。共比较 256 条 cue、512 个边界，最大误差 **720.00 ms**，仍有 26 条回退。该精度适用于此基准的干净旁白和可观测停顿。

## 候选比较

| 方案 | 平均 / 中位 / P95 / 最大误差（ms） | ASR 锚定 | 部署与限制 |
| --- | --- | --- | --- |
| C · 按字数分摊全时长 | 334.87 / 342.72 / 677.12 / 1034.64 | 0 / 256 | 无模型。停顿、首尾静音和实际发音时长造成局部偏移，不均匀的语速会累积误差。 |
| 旧默认 · faster-whisper + 精确块 | 211.68 / 140.00 / 650.00 / 1051.25 | 131 / 256 | 字面、边界及连续性条件严格。同音、漏字、语气词、缩写及数字读法差异容易打断锚点。 |
| 旧强制 · faster-whisper + 短替换 | 146.22 / 60.00 / 650.00 / 980.00 | 213 / 256 | 最多救回两个等长替换。遇到部分重叠的词时码会丢掉整个词，词内线性插值无法直接定位声学起止。 |
| A · 拼音加权单调 DP | 122.19 / 60.00 / 550.00 / 980.00 | 230 / 256 | 复用 CPU INT8 faster-whisper small，本机权重 483,546,902 B。拼音增加同音锚定，停顿附近的时码仍受 ASR 影响。 |
| **A + FFmpeg 局部静音细化** | **14.73 / 1.13 / 8.83 / 720.00** | **230 / 256** | 最终方案。匹配后局部静音细化。默认和强制模式时码一致。 |
| B · MMS / wav2vec2 CTC | 未下载、未实测 | — | MMS 默认权重文件 1.26 GB，CC-BY-NC 4.0。M4 24 GiB 理论上能做短段 CPU 推理，峰值内存、耗时和中文精度未验证。部署还需 PyTorch 或 ONNX 运行时、中文转写及文本清洗。模型的非商业限制阻碍发布默认使用，TorchAudio 相关接口存在维护迁移成本。 |
| stable-ts / WhisperX | 未实测 | — | stable-ts 提供 Whisper 对齐和静音抑制。WhisperX 增加语言专用声学对齐模型。均需另行验收中文权重、模型许可、ARM64 安装及冻结包开销。 |

所有实测行均为 **0 / 256** 越界、重叠、倒退、非正时长。[faster-whisper](https://github.com/SYSTRAN/faster-whisper/tree/v1.2.1) · [MMS 模型与许可](https://huggingface.co/MahmoudAshraf/mms-300m-1130-forced-aligner/blob/main/model.safetensors) · [CTC forced aligner](https://github.com/MahmoudAshraf97/ctc-forced-aligner) · [TorchAudio 迁移说明](https://docs.pytorch.org/audio/stable/tutorials/forced_alignment_for_multilingual_data_tutorial.html) · [stable-ts](https://github.com/jianfch/stable-ts#alignment) · [WhisperX](https://github.com/m-bain/whisperX)

## 样本和度量

- 使用已安装的 Piper Huayan 与 Kokoro zf_001、zm_009、zm_010。每条声线实际以 0.9、1.0、1.15、1.3 倍合成 16 个短语，覆盖中文标点、混合长短句、年份、AI / GPS / USB。
- 单短语 WAV 重采样为 24 kHz，按 10 ms RMS 的 -42 dBFS 阈值取首尾参考窗。按样本帧拼接短语，首尾各留 370/610 ms，句间插入 120–650 ms 静音。参考边界来自逐短语合成后的帧偏移。生产测量使用整段文件，由 FFmpeg 峰值静音过滤器和 ASR 重新检测。
- 各算法共用同一份整段 ASR 缓存以隔离匹配改动。回退 cue 计入误差，P95 取 nearest rank，最大值保留全部离群点。逐句重合成改变了连读和停顿分布，干净的静音会增加局部修正收益。参考精度约为一个 10 ms 窗，报告保留小数便于复核聚合结果。

| 声线 | 平均 / 中位 / P95 / 最大（ms） | ASR 锚定 |
| --- | --- | --- |
| Piper Huayan | 36.38 / 2.27 / 210.54 / 652.92 | 52 / 64 |
| Kokoro zf_001 | 8.57 / 0.79 / 6.42 / 720.00 | 60 / 64 |
| Kokoro zm_009 | 1.47 / 0.75 / 5.00 / 7.54 | 60 / 64 |
| Kokoro zm_010 | 12.49 / 1.27 / 7.29 / 690.00 | 58 / 64 |

历史三句 Kokoro 样本复跑得到 0.00 ms 平均/最大误差，旧强制为 134.71 / 260.00 ms。该样本有 1 秒干净句间隔且以相同峰值阈值制作参考，0 表示与该参考一致。四声线主基准另用独立 RMS 参考测量。

**60 秒压力样本**以 Piper 旁白重复拼接并截取。旧 ASR 上下文设置单次耗时 47.90 秒、12 / 28 句得到锚定。字幕专用设置禁用 Whisper 上一窗口文本续写后，单次完整流水线 10.36 秒、22 / 28 句得到锚定。基于另一轮该设置的缓存，60 秒参考误差为平均 39.09 ms、P95 238.13 ms、最大 608.54 ms，6 条回退触发复核。计时包含本地进程启动和模型加载。旧计时与其他基准并行，不能据此估计加速比。主矩阵共用 ASR 缓存以隔离算法，另用新字幕专用设置重跑 1.0 倍 Piper 和 Kokoro zf_001，平均为 53.28 / 30.14 ms，P95 为 245.83 / 170.00 ms。矩阵对齐后处理单次中位约 0.17 秒。

## 运行时行为和边界

- 匹配支持 NFKC、大小写、常见中文数字与阿拉伯数字归一化。拼音交集提供近似字符证据，插入、漏读及错字分别计入代价。英文和缩写支持大小写、全半角和分隔符归一化。中文音译、混读以及跨 ASR 词的复杂数词会降低覆盖率。对 ASR 词排序，仅在重叠且疑似同词重复时去重，修剪部分重叠的时间。
- 唯一六字符片段的单调链为固定带宽 DP 定位。每个 cue 用词概率、文字覆盖、局部时长和边缘证据筛选。回退限制在相邻锚点之间。FFmpeg 在 -40 dBFS、至少 85 ms 的静音区间里细化句界，首尾静音单独处理。较大的单侧修正需要对侧锚点支持。四声线矩阵上，将对侧确认容差从 120 ms 放宽到 200 ms 可把平均误差降至 11.38 ms、最大降至 652.92 ms。当前采用 120 ms，待连续口播人工标注验证后再放宽，避免把词中停顿当作句间停顿。
- cue 优先按标点断开，长句按词界和显示宽度分段，约 18 汉字宽一行，最多两行。原文保存在 text，lineBreak 供 SRT 使用。0.56–0.60 秒的临界 cue 可在已识别的静音内补足至 0.60 秒。更短或超过约每秒 12 个字母/数字/汉字提示 displayWarning。重新断句无法消除整体语速过快造成的阅读负担。
- 所有模式返回 startMs/endMs、start/end、confidence/timingSource/needsReview。保留 forced、默认模式以及禁用或缺少 ASR 的回退契约。syncReview 的基线差只提示。缺锚或低置信返回未验证的误差 null，可对比的 ASR 段边界偏差超过 300 ms 时标记硬门禁。segmentComparisonCount 为 0 时，完整锚定得到的 0 ms 表示内部锚点一致。导出独立校验跨段、成片越界、重叠和人工确认的同步值。变速前字幕经重排的 EDL 转成成片时码，竖屏只改变画面几何。
- 新依赖 pypinyin 0.56.0（MIT），通用 wheel 约 855 kB，本机展开约 3.6 MiB。无新模型。PyInstaller 成品包含词典 JSON 及 MIT 许可文件。华言训练数据权利按模型卡标为待核。[pypinyin PyPI](https://pypi.org/project/pypinyin/0.56.0/) · [Huayan 模型卡](https://huggingface.co/rhasspy/piper-voices/blob/b35e8d70c72a6e090b48d2886a80bce91d8a9593/zh/zh_CN/huayan/medium/MODEL_CARD)

**验收边界**。有人声的配乐、强口音、弱辅音、词中停顿和无停顿连读会使边界不清晰。建议 docs/27 的 PY-05 保持「待验收」，补记算法与冻结版落地、四声线基准以及 60 秒压力样本，人工标注的真实旁白和混音成片继续作为验收依据。

## 证据与复跑

从 sidecar/ 执行。脚本使用忽略目录中已有的本机模型和 WAV，命令不下载模型。legacy.py 与 bff435f 中的 sidecar/docuvideo_sidecar/pipeline/subtitle.py 的 SHA-256 相同。

    .venv/bin/python -B .tmp/subtitle-research/benchmark.py
    .venv/bin/python -B .tmp/subtitle-research/extra.py
    .venv/bin/python -B .tmp/subtitle-research/asr_trials.py
    .venv/bin/python -B .tmp/subtitle-research/long_precision.py
    DOCUVIDEO_TEST_SUBTITLE_MATRIX=1 .venv/bin/python -B -m pytest -q
    sh scripts/build_sidecar.sh
    .venv/bin/python -B .tmp/subtitle-research/frozen_smoke.py

| .tmp/subtitle-research/ 产物 | 证据 |
| --- | --- |
| results.json | 16 组逐边界误差、ASR 数据与各模式统计 |
| extra.json | 历史样本、新 ASR 设置两声线及 60 秒时延 |
| long-precision.json | 60 秒压力样本精度及复核状态 |
| frozen-smoke.json | 冻结版通过 HTTP/NDJSON 完成真实 ASR，三句均锚定，原文同音字保留 |
| pytest-retry.log、pytest-matrix.log、build-final.log | 最终标准测试、真实基准回归和 PyInstaller 构建日志 |

标准全量回归 130 通过、1 个需本机模型的基准用例默认跳过。启用模型基准后，最终字幕专项 6 通过。此前全量启用基准的一轮 131 通过。另一次重跑的 media 导出在 FFmpeg 调度等待中停滞，终止该 FFmpeg 子进程后重试标准全量通过。采样记录见 ffmpeg-stall.sample，未确认停滞根因。
