import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  evaluateStylePublishEligibilityClient,
  formatAppError,
  formatBytes,
  formatExportResolutionLabel,
  formatSpeedLabel,
  formatYtQualityLabel,
  getBatchItemAvailableActions,
  isModelMissingError,
  mapApprovalStateLabel,
  mapBatchItemStatusLabel,
  mapBatchStageLabel,
  mapChaptersToSnapshotInputs,
  mapEpisodeFromRust,
  mapMaterialFromRust,
  mapModelItemFromRust,
  mapProjectFromRust,
  mapSegmentsFromRust,
  mapSettingsFromRust,
  mapSettingsToRust,
  mapStyleProfileToRadar,
  mapTaskFromRust,
  mapYoutubeCandidateToItem,
  materialStatusToFrontend,
  materialStatusToRust,
  normalizeExportEncoder,
  normalizeExportQualityPreset,
  normalizeYtQuality,
  EXPORT_QUALITY_PRESET_MAP,
  parseClockDurationSec,
  parseExportResolutionValue,
  parseSpeedString,
  parseYtQualityValue,
  reasonTypeToFrontend,
  reasonTypeToRust,
} from './tauriMappers.ts'
import type {
  Episode,
  Material,
  RustAppSettings,
  ScriptLine,
  TaskRecord,
  WorkbenchSegment,
} from './tauriBindings.ts'
import type { AppSettings } from '../types/app.ts'

describe('tauriMappers enum conversions', () => {
  it('maps waiting_upload <-> waiting-upload bidirectionally', () => {
    assert.equal(materialStatusToFrontend('waiting_upload'), 'waiting-upload')
    assert.equal(materialStatusToRust('waiting-upload'), 'waiting_upload')
    assert.equal(materialStatusToFrontend('ready'), 'ready')
    assert.equal(materialStatusToRust('crawling'), 'crawling')
  })

  it('maps no_info <-> noInfo bidirectionally', () => {
    assert.equal(reasonTypeToFrontend('no_info'), 'noInfo')
    assert.equal(reasonTypeToRust('noInfo'), 'no_info')
    assert.equal(reasonTypeToFrontend('filler'), 'filler')
    assert.equal(reasonTypeToRust('slow'), 'slow')
  })

  it('parses and formats durations and speed labels', () => {
    assert.equal(parseClockDurationSec('20:00'), 1200)
    assert.equal(parseClockDurationSec('01:04'), 64)
    assert.equal(parseClockDurationSec('01:02:03'), 3723)
    assert.equal(parseSpeedString('1.15×（紧凑）'), 1.15)
    assert.equal(formatSpeedLabel(1.0), '1.0×（正常）')
    assert.equal(formatSpeedLabel(0.9), '0.9×（舒缓）')
    assert.equal(formatSpeedLabel(1.25), '1.25×（快节奏）')
    assert.equal(parseYtQualityValue('4K 超清'), '4k')
    assert.equal(formatYtQualityLabel('4k'), '4K 超清')
    assert.deepEqual(parseExportResolutionValue('1080 × 1920（竖屏裁切 9:16）'), {
      resolution: '1080x1920',
      vertical: true,
    })
    assert.equal(formatExportResolutionLabel('3840x2160'), '3840 × 2160（4K 横屏）')
  })
})

describe('tauriMappers entity conversions', () => {
  it('formats Rust AppError nicely', () => {
    const msg = formatAppError(
      { code: 'RIGHTS_BLOCKED', message: 'unknown rights' },
      '导出失败'
    )
    assert.ok(msg.includes('导出失败'))
    assert.ok(msg.includes('被权利门禁拦截'))
    assert.ok(msg.includes('unknown rights'))

    const budgetMsg = formatAppError(
      { code: 'BUDGET_BLOCKED', message: 'budget exceeded' },
      '入队失败'
    )
    assert.ok(budgetMsg.includes('超出预算上限'))
  })

  it('maps Rust Project to ProjectAccount', () => {
    const out = mapProjectFromRust({
      id: 'proj-batie',
      name: '巴铁维修号',
      groupName: 'favorite',
      avatar: '/images/truck-banner.webp',
      isFavorite: true,
      budgetUsed: 1.24,
      budgetLimit: 1.5,
      createdAt: '',
      updatedAt: '',
    })
    assert.equal(out.group, 'favorite')
    assert.equal(out.budgetUsed, 1.24)
  })

  it('maps Rust Material with waiting_upload status and metadata', () => {
    const mat: Material = {
      id: 'mat-batie-29',
      projectId: 'proj-batie',
      categoryId: 'cat-truck',
      episodeId: null,
      sourceUrl: 'https://www.youtube.com/watch?v=demo',
      title: '印度洋深海渔船检修实拍',
      durationSec: 1330,
      thumbnail: '/images/cat-docu.webp',
      status: 'waiting_upload',
      progress: 0,
      errorMessage: '触发风控，等待手动上传',
      rightsStatus: 'unknown',
      fingerprint: null,
      filePath: null,
      metadata: { collection: '巴铁维修', viewsLabel: '15.8万 播放', videoOnly: true },
      createdAt: '',
      updatedAt: '',
    }
    const out = mapMaterialFromRust(mat)
    assert.equal(out.status, 'waiting-upload')
    assert.equal(out.duration, '22:10')
    assert.equal(out.collection, '巴铁维修')
    assert.equal(out.categoryId, 'cat-truck')
    assert.equal(out.viewsLabel, '15.8万 播放')
  })

  it('maps Rust Episode with cover and publish metadata', () => {
    const ep: Episode = {
      id: 'ep-27',
      projectId: 'proj-batie',
      categoryId: 'cat-truck',
      episodeNumber: 27,
      numberLabel: '第27集',
      title: '第27集 断轴重卡轮毂大修',
      description: '重型卡车轮毂大修实录',
      status: 'crawling',
      duration: '01:04',
      publishedAt: '--',
      metricLabel: '--',
      metricTrend: 'flat',
      sparkline: [22, 26, 30],
      thumbnail: '/demo/frames/ch-1.jpg',
      materialId: 'mat-batie-27',
      coverPath: '/images/ep-26.webp',
      publishTitle: '断轴重卡山路抢修',
      publishTags: ['巴铁维修', '第27集'],
      aiDisclosure: true,
      aiDisclosureText: '含 AI 辅助解说配音',
      publishStatus: 'ready',
      createdAt: '',
      updatedAt: '',
    }
    const out = mapEpisodeFromRust(ep)
    assert.equal(out.categoryId, 'cat-truck')
    assert.equal(out.materialId, 'mat-batie-27')
    assert.equal(out.coverPath, '/images/ep-26.webp')
    assert.equal(out.publishTitle, '断轴重卡山路抢修')
    assert.equal(out.publishTags?.length, 2)
    assert.equal(out.aiDisclosure, true)
    assert.equal(out.publishStatus, 'ready')
  })

  it('maps Rust WorkbenchSegments + Scripts and computes timelineStart tightly', () => {
    const segs: WorkbenchSegment[] = [
      {
        id: 'ch-1',
        projectId: 'proj-batie',
        materialId: 'mat-batie-27',
        idx: 1,
        timelineOrder: 1,
        track: 'video',
        title: '开场悬念钩子',
        startSec: 0,
        endSec: 8,
        srcInSec: 0,
        srcOutSec: 8,
        timeRange: '00:00-00:08',
        durationSec: 8,
        thumbnail: '/demo/frames/ch-1.jpg',
        audioSrc: '/demo/narration/ch-1.m4a',
        sceneSummary: '断轴检查',
        reasonType: 'keep',
        reason: '留存价值高',
        confidence: 96,
        estimatedSavedSec: 0,
        aiSuggestedDelete: false,
        isKept: true,
        status: 'keep',
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'ch-2',
        projectId: 'proj-batie',
        materialId: 'mat-batie-27',
        idx: 2,
        timelineOrder: 2,
        track: 'video',
        title: '围观空镜',
        startSec: 8,
        endSec: 16,
        srcInSec: 8,
        srcOutSec: 16,
        timeRange: '00:08-00:16',
        durationSec: 8,
        thumbnail: '/demo/frames/ch-2.jpg',
        audioSrc: '/demo/narration/ch-2.m4a',
        sceneSummary: '空镜',
        reasonType: 'no_info',
        reason: '无信息',
        confidence: 91,
        estimatedSavedSec: 8,
        aiSuggestedDelete: true,
        isKept: false,
        status: 'delete',
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'ch-3',
        projectId: 'proj-batie',
        materialId: 'mat-batie-27',
        idx: 3,
        timelineOrder: 3,
        track: 'video',
        title: '轮毂拆解',
        startSec: 16,
        endSec: 26,
        srcInSec: 16,
        srcOutSec: 26,
        timeRange: '00:16-00:26',
        durationSec: 10,
        thumbnail: '/demo/frames/ch-3.jpg',
        audioSrc: '/demo/narration/ch-3.m4a',
        sceneSummary: '喷枪加热',
        reasonType: 'keep',
        reason: '核心步骤',
        confidence: 95,
        estimatedSavedSec: 0,
        aiSuggestedDelete: false,
        isKept: true,
        status: 'keep',
        createdAt: '',
        updatedAt: '',
      },
    ]
    const scripts: ScriptLine[] = [
      {
        id: 'ws-1',
        segmentId: 'ch-1',
        idx: 1,
        text: '首先，重卡断轴了。',
        timeRange: '00:00 - 00:08',
        charCount: 9,
        targetSec: 8,
        originalityScore: 93,
        deAiFlags: ['首先'],
        createdAt: '',
        updatedAt: '',
      },
    ]

    const chapters = mapSegmentsFromRust(segs, scripts)
    assert.equal(chapters.length, 3)
    assert.equal(chapters[0].timelineStart, 0)
    assert.equal(chapters[0].scriptText, '首先，重卡断轴了。')
    assert.equal(chapters[0].audioSrc, '/demo/narration/ch-1.m4a')
    assert.equal(chapters[1].reasonType, 'noInfo')
    assert.equal(chapters[1].status, 'delete')
    assert.equal(chapters[2].timelineStart, 8) // Packed tightly after ch-1!

    // Round-trip back to snapshot inputs
    const snap = mapChaptersToSnapshotInputs(chapters)
    assert.equal(snap[1].reasonType, 'no_info')
    assert.equal(snap[2].timelineOrder, 3)
    assert.equal(snap[0].srcInSec, 0)
    assert.equal(snap[0].srcOutSec, 8)
  })

  it('maps Rust TaskRecord and Settings round-trip', () => {
    const task: TaskRecord = {
      id: 'task-27',
      projectId: 'proj-batie',
      materialId: 'mat-batie-27',
      kind: 'analyze',
      status: 'running',
      stage: '画面分析',
      progress: 68,
      modelUsed: 'Qwen2.5-VL',
      errorCode: null,
      errorMessage: null,
      attempt: 1,
      idempotencyKey: null,
      startedAt: null,
      finishedAt: null,
      payload: { episodeLabel: '第27集', projectLabel: '巴铁硬核维修', memoryGb: 6.8 },
      createdAt: '',
      updatedAt: '',
    }
    const mappedTask = mapTaskFromRust(task)
    assert.equal(mappedTask.status, 'vision')
    assert.equal(mappedTask.episodeLabel, '第27集')
    assert.equal(mappedTask.memoryGb, 6.8)

    const rustSettings: RustAppSettings = {
      localInferenceUrl: 'http://127.0.0.1:11435',
      localServicePort: 11435,
      models: [
        {
          id: 'mdl-vlm',
          name: 'Qwen2.5-VL',
          role: 'VLM',
          framework: 'MLX',
          quantization: '4-bit',
          sizeGb: 4.8,
          memoryGb: 6.8,
          status: 'ready',
          purpose: '视觉理解',
        },
      ],
      cloudApiEnabled: false,
      defaultVoicePresetId: 'voice-docu-male',
      defaultVoiceSpeed: 1.0,
      defaultPauseLevel: 55,
      defaultEmotionLevel: 60,
      outputDir: '~/Movies/docuVideo/exports',
      cacheDir: '~/Library/Caches/com.docuvideo.desktop',
      sidecarBinaryPath: null,
      ffmpegBinaryPath: null,
      maxHeavyConcurrency: 1,
      rightsGateEnabled: true,
      episodeBudgetLimit: 1.5,
      monthlyBudgetLimit: 50,
    }
    const baseUi: AppSettings = {
      voiceProfile: '',
      voiceSpeed: '1.0×（正常）',
      defaultVoiceId: 'voice-docu-male',
      defaultPauseLevel: 55,
      defaultEmotionLevel: 60,
      episodeBudgetLimit: 1.5,
      monthlyBudgetLimit: 50,
      monthlyBudgetUsed: 12.3,
      apiConfigured: true,
      cloudApiEnabled: false,
      deviceProfile: 'Apple M3',
      localServiceRunning: false,
      localServicePort: 11435,
      localModels: [],
      ytQuality: '1080p（推荐）',
      ytConcurrency: '1 路（推荐）',
      ytManualFallback: true,
      exportResolution: '1920 × 1080（跟随源视频 16:9）',
      rightsGateEnabled: true,
      cacheGb: 2.8,
      cachePercent: 12,
      modelCacheGb: 0,
    }
    const uiSettings = mapSettingsFromRust(rustSettings, baseUi, { sidecarRunning: true })
    assert.equal(uiSettings.localServiceRunning, true)
    assert.equal(uiSettings.modelCacheGb, 4.8)
    const back = mapSettingsToRust({ ...uiSettings, voiceSpeed: '1.15×（紧凑）' }, rustSettings)
    assert.equal(back.defaultVoiceSpeed, 1.15)
  })

  it('maps ModelItem, formats byte sizes, and detects MODEL_MISSING errors', () => {
    assert.equal(formatBytes(0), '0 B')
    assert.equal(formatBytes(512), '512 B')
    assert.equal(formatBytes(1536), '1.50 KB')
    assert.equal(formatBytes(1_900_000_000), '1.77 GB')

    assert.equal(isModelMissingError({ code: 'MODEL_MISSING', message: 'missing vlm' }), true)
    assert.equal(isModelMissingError({ code: 'RIGHTS_BLOCKED', message: 'blocked' }), false)

    const mapped = mapModelItemFromRust({
      id: 'qwen3-vl-2b',
      role: 'vlm',
      name: 'Qwen3-VL 2B Instruct',
      description: '视觉理解模型',
      required: true,
      license: 'Apache-2.0',
      source: 'Qwen/Qwen3-VL-2B-Instruct-GGUF',
      version: 'Q4_K_M',
      totalBytes: 1_900_000_000,
      installed: false,
      status: 'missing',
      installedBytes: 0,
      files: [],
      ollamaModel: 'docuvideo-qwen3-vl:2b',
    })
    assert.equal(mapped.role, 'VLM')
    assert.equal(mapped.framework, 'Ollama')
    assert.equal(mapped.required, true)
    assert.equal(mapped.ollamaModel, 'docuvideo-qwen3-vl:2b')
    assert.equal(mapped.status, 'missing')
    assert.equal(mapped.sizeGb, 1.9)
  })

  it('maps IN-03 YouTube candidates with dedup check and NEW-03 style radar with null speechPacing', () => {
    const cand = mapYoutubeCandidateToItem(
      {
        id: 'dQw4w9WgXcQ',
        title: 'Heavy Truck Repair',
        durationSec: 605,
        thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
        uploader: 'Field Docs',
        webpageUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        rightsStatus: 'unknown',
      },
      new Set(['https://www.youtube.com/watch?v=dQw4w9WgXcQ'])
    )
    assert.equal(cand.duration, '10:05')
    assert.equal(cand.rightsStatus, 'unknown')
    assert.equal(cand.addedToPool, true)
    assert.equal(cand.isDemo, false)

    const radar = mapStyleProfileToRadar({
      id: 'style-1',
      projectId: 'proj-1',
      version: 1,
      scores: { pacing: 72, shotPacing: 72, speechPacing: null, audioStyle: 60 },
      features: {},
      confidence: 0.55,
      engine: 'ffmpeg-heuristic',
      notes: ['启发式分析'],
      fallbackCodes: ['MODEL_MISSING'],
      sourceVideos: [],
      createdAt: '',
    })
    assert.equal(radar.length, 4)
    const speech = radar.find((r) => r.label === '口播节奏')
    assert.equal(speech?.available, false)
    assert.equal(speech?.current, 0)
    const shot = radar.find((r) => r.label === '镜头节奏')
    assert.equal(shot?.available, true)
    assert.equal(shot?.current, 72)

    const errMsg = formatAppError(
      { code: 'INGEST_RATE_LIMITED', message: '429 too many requests' },
      '搜索失败'
    )
    assert.ok(errMsg.includes('频率受限'))
  })

  it('maps export loudnessNorm/bgmDucking/encoder and active model IDs round-trip', () => {
    assert.equal(normalizeExportEncoder('h264_videotoolbox'), 'h264_videotoolbox')
    assert.equal(normalizeExportEncoder('libx264'), 'libx264')
    assert.equal(normalizeExportEncoder('unknown_codec'), 'libx264')

    const rustSettings: RustAppSettings = {
      localInferenceUrl: 'http://127.0.0.1:8766',
      localServicePort: 8765,
      models: [],
      cloudApiEnabled: false,
      defaultVoicePresetId: 'voice-docu-male',
      defaultVoiceSpeed: 1.0,
      defaultPauseLevel: 55,
      defaultEmotionLevel: 60,
      outputDir: '~/Movies/docuVideo/exports',
      cacheDir: '~/Library/Caches/com.docuvideo.desktop',
      sidecarBinaryPath: null,
      ffmpegBinaryPath: null,
      maxHeavyConcurrency: 1,
      rightsGateEnabled: true,
      episodeBudgetLimit: 1.5,
      monthlyBudgetLimit: 50,
      exportLoudnessNorm: false,
      exportBgmDucking: true,
      exportEncoder: 'h264_videotoolbox',
      activeVlmModelId: 'qwen3-vl-4b',
      activeLlmModelId: 'qwen3-4b',
      activeAsrModelId: 'faster-whisper-large-v3-turbo',
    }
    const baseUi: AppSettings = {
      voiceProfile: '',
      voiceSpeed: '1.0×（正常）',
      defaultVoiceId: 'voice-docu-male',
      defaultPauseLevel: 55,
      defaultEmotionLevel: 60,
      episodeBudgetLimit: 1.5,
      monthlyBudgetLimit: 50,
      monthlyBudgetUsed: 0,
      apiConfigured: false,
      cloudApiEnabled: false,
      deviceProfile: 'Apple Silicon',
      localServiceRunning: true,
      localServicePort: 8765,
      localModels: [],
      ytQuality: '1080p（推荐）',
      ytConcurrency: '1 路（本地单槽约束）',
      ytManualFallback: true,
      exportResolution: '1920 × 1080（跟随源视频 16:9）',
      rightsGateEnabled: true,
      cacheGb: 0,
      cachePercent: 0,
      modelCacheGb: 0,
    }

    const ui = mapSettingsFromRust(rustSettings, baseUi)
    assert.equal(ui.exportLoudnessNorm, false)
    assert.equal(ui.exportBgmDucking, true)
    assert.equal(ui.exportEncoder, 'h264_videotoolbox')
    assert.equal(ui.activeVlmModelId, 'qwen3-vl-4b')
    assert.equal(ui.activeLlmModelId, 'qwen3-4b')
    assert.equal(ui.activeAsrModelId, 'faster-whisper-large-v3-turbo')

    const back = mapSettingsToRust(
      {
        ...ui,
        exportLoudnessNorm: true,
        exportBgmDucking: false,
        exportEncoder: 'libx264',
        activeVlmModelId: 'qwen3-vl-2b',
      },
      rustSettings
    )
    assert.equal(back.exportLoudnessNorm, true)
    assert.equal(back.exportBgmDucking, false)
    assert.equal(back.exportEncoder, 'libx264')
    assert.equal(back.activeVlmModelId, 'qwen3-vl-2b')
    assert.equal(back.activeLlmModelId, 'qwen3-4b')
    assert.equal(back.activeAsrModelId, 'faster-whisper-large-v3-turbo')

    const mappedOptional = mapModelItemFromRust({
      id: 'qwen3-vl-4b',
      role: 'vlm',
      name: 'Qwen3-VL 4B',
      description: '增强视觉模型',
      required: false,
      license: 'Apache-2.0',
      source: 'test',
      version: 'v1',
      totalBytes: 3_000_000_000,
      installed: true,
      status: 'installed',
      installedBytes: 3_000_000_000,
      files: [],
      ollamaModel: 'docuvideo-qwen3-vl:4b',
      active: true,
    })
    assert.equal(mappedOptional.required, false)
    assert.equal(mappedOptional.active, true)
    assert.equal(mappedOptional.ollamaModel, 'docuvideo-qwen3-vl:4b')
  })

  it('normalizes YouTube quality canonical values and maps export quality preset & retention days', () => {
    assert.equal(normalizeYtQuality('1080p'), '1080p')
    assert.equal(normalizeYtQuality('1080p（推荐）'), '1080p')
    assert.equal(normalizeYtQuality('4K 超清'), '4k')
    assert.equal(normalizeYtQuality('2160p'), '4k')
    assert.equal(normalizeYtQuality('720p 省流'), '720p')
    assert.equal(normalizeYtQuality('best'), 'best')
    assert.equal(normalizeYtQuality('最高画质'), 'best')
    assert.equal(normalizeYtQuality('invalid'), '1080p')
    assert.equal(formatYtQualityLabel('4k'), '4K 超清')
    assert.equal(parseYtQualityValue('720p 省流'), '720p')

    assert.equal(normalizeExportQualityPreset('fast'), 'fast')
    assert.equal(normalizeExportQualityPreset('high'), 'high')
    assert.equal(normalizeExportQualityPreset('unknown'), 'balanced')
    assert.equal(EXPORT_QUALITY_PRESET_MAP.balanced.preset, 'fast')
    assert.equal(EXPORT_QUALITY_PRESET_MAP.balanced.crf, 20)
    assert.equal(EXPORT_QUALITY_PRESET_MAP.fast.preset, 'veryfast')
    assert.equal(EXPORT_QUALITY_PRESET_MAP.fast.crf, 23)
    assert.equal(EXPORT_QUALITY_PRESET_MAP.high.preset, 'medium')
    assert.equal(EXPORT_QUALITY_PRESET_MAP.high.crf, 18)

    const rustSettings = {
      localInferenceUrl: 'http://127.0.0.1:8766',
      localServicePort: 8765,
      models: [],
      cloudApiEnabled: false,
      defaultVoicePresetId: 'voice-docu-male',
      defaultVoiceSpeed: 1,
      defaultPauseLevel: 55,
      defaultEmotionLevel: 60,
      outputDir: '~/Movies/docuVideo/exports',
      cacheDir: '~/Library/Caches/com.docuvideo.desktop',
      sidecarBinaryPath: null,
      ffmpegBinaryPath: null,
      maxHeavyConcurrency: 1,
      ytQuality: '4K 超清',
      exportQualityPreset: 'high' as const,
      dataRetentionDays: 90,
      rightsGateEnabled: true,
      episodeBudgetLimit: 1.5,
      monthlyBudgetLimit: 50,
    }
    const baseUi: AppSettings = {
      voiceProfile: '',
      voiceSpeed: '1.0×（正常）',
      defaultVoiceId: 'voice-docu-male',
      defaultPauseLevel: 55,
      defaultEmotionLevel: 60,
      episodeBudgetLimit: 1.5,
      monthlyBudgetLimit: 50,
      monthlyBudgetUsed: 0,
      apiConfigured: false,
      cloudApiEnabled: false,
      deviceProfile: 'Apple Silicon',
      localServiceRunning: true,
      localServicePort: 8765,
      localModels: [],
      ytQuality: '1080p',
      ytConcurrency: '1 路（本地单槽约束）',
      ytManualFallback: true,
      exportResolution: '1920 × 1080（跟随源视频 16:9）',
      rightsGateEnabled: true,
      cacheGb: 0,
      cachePercent: 0,
      modelCacheGb: 0,
    }

    const ui = mapSettingsFromRust(rustSettings, baseUi)
    assert.equal(ui.ytQuality, '4k')
    assert.equal(ui.exportQualityPreset, 'high')
    assert.equal(ui.dataRetentionDays, 90)

    const back = mapSettingsToRust(
      { ...ui, ytQuality: '720p 省流', exportQualityPreset: 'fast', dataRetentionDays: 0 },
      rustSettings
    )
    assert.equal(back.ytQuality, '720p')
    assert.equal(back.exportQualityPreset, 'fast')
    assert.equal(back.dataRetentionDays, 0)
  })

  it('round-trips fullFidelity setting cleanly', () => {
    const baseRust = {
      localInferenceUrl: 'http://127.0.0.1:8766',
      localServicePort: 8765,
      models: [],
      cloudApiEnabled: false,
      defaultVoicePresetId: 'voice-docu-male',
      defaultVoiceSpeed: 1,
      defaultPauseLevel: 50,
      defaultEmotionLevel: 50,
      outputDir: '~/Movies/DocuVideo',
      cacheDir: '~/Caches/DocuVideo',
      sidecarBinaryPath: null,
      ffmpegBinaryPath: null,
      maxHeavyConcurrency: 1,
      ytQuality: '1080p',
      ytManualFallback: true,
      exportResolution: '1920x1080',
      rightsGateEnabled: true,
      episodeBudgetLimit: 1.5,
      monthlyBudgetLimit: 50,
      fullFidelity: true,
    }
    const baseUi: AppSettings = {
      voiceProfile: '',
      voiceSpeed: '1.0×（正常）',
      defaultVoiceId: 'voice-docu-male',
      defaultPauseLevel: 50,
      defaultEmotionLevel: 50,
      episodeBudgetLimit: 1.5,
      monthlyBudgetLimit: 50,
      monthlyBudgetUsed: 0,
      apiConfigured: false,
      cloudApiEnabled: false,
      deviceProfile: 'Apple Silicon',
      localServiceRunning: true,
      localServicePort: 8765,
      localModels: [],
      ytQuality: '1080p',
      ytConcurrency: '1 路（本地单槽约束）',
      ytManualFallback: true,
      exportResolution: '1920 × 1080（跟随源视频 16:9）',
      rightsGateEnabled: true,
      cacheGb: 0,
      cachePercent: 0,
      modelCacheGb: 0,
    }
    const ui = mapSettingsFromRust(baseRust, baseUi)
    assert.equal(ui.fullFidelity, true)
    const back = mapSettingsToRust({ ...ui, fullFidelity: false }, baseRust)
    assert.equal(back.fullFidelity, false)
  })

  it('keeps empty media fields blank instead of falling back to static demo images', () => {
    const proj = mapProjectFromRust({
      id: 'proj-empty',
      name: 'Empty',
      groupName: 'recent',
      avatar: '',
      isFavorite: false,
      budgetUsed: 0,
      budgetLimit: 1.5,
      createdAt: '',
      updatedAt: '',
    })
    assert.equal(proj.avatar, '')

    const ep = mapEpisodeFromRust({
      id: 'ep-empty',
      projectId: 'proj-empty',
      categoryId: 'cat-empty',
      episodeNumber: 1,
      numberLabel: '第1集',
      title: 'Empty',
      description: '',
      status: 'pending',
      duration: '00:00',
      publishedAt: '',
      metricLabel: '',
      metricTrend: 'flat',
      sparkline: [],
      thumbnail: '',
      materialId: null,
      coverPath: '',
      publishTitle: '',
      publishTags: [],
      aiDisclosure: false,
      aiDisclosureText: '',
      publishStatus: 'draft',
      createdAt: '',
      updatedAt: '',
    })
    assert.equal(ep.thumbnail, '')

    const mat = mapMaterialFromRust({
      id: 'mat-empty',
      projectId: 'proj-empty',
      categoryId: null,
      episodeId: null,
      sourceUrl: '',
      title: 'Empty',
      durationSec: 0,
      thumbnail: '',
      status: 'ready',
      progress: 100,
      errorMessage: null,
      rightsStatus: 'unknown',
      fingerprint: null,
      filePath: null,
      metadata: {},
      createdAt: '',
      updatedAt: '',
    })
    assert.equal(mat.thumbnail, '')

    const segs = mapSegmentsFromRust([
      {
        id: 'seg-empty',
        projectId: 'proj-empty',
        materialId: 'mat-empty',
        idx: 1,
        timelineOrder: 1,
        track: 'video',
        title: 'S1',
        startSec: 0,
        endSec: 5,
        srcInSec: 0,
        srcOutSec: 5,
        timeRange: '00:00-00:05',
        durationSec: 5,
        thumbnail: '',
        audioSrc: '',
        sceneSummary: '',
        reasonType: 'keep',
        reason: '',
        confidence: 90,
        estimatedSavedSec: 0,
        aiSuggestedDelete: false,
        isKept: true,
        status: 'keep',
        createdAt: '',
        updatedAt: '',
      },
    ])
    assert.equal(segs[0].thumbnail, '')

    const task = mapTaskFromRust({
      id: 'task-empty',
      projectId: 'proj-empty',
      materialId: null,
      kind: 'analyze',
      status: 'queued',
      stage: '排队',
      progress: 0,
      modelUsed: null,
      errorCode: null,
      errorMessage: null,
      attempt: 0,
      idempotencyKey: null,
      startedAt: null,
      finishedAt: null,
      payload: {},
      createdAt: '',
      updatedAt: '',
    })
    assert.equal(task.thumbnail, '')

    const cand = mapYoutubeCandidateToItem(
      {
        id: 'vid-empty',
        title: 'No Thumb',
        durationSec: null,
        thumbnail: '',
        uploader: null,
        webpageUrl: 'https://www.youtube.com/watch?v=vid-empty',
        rightsStatus: 'unknown',
      },
      new Set()
    )
    assert.equal(cand.thumbnail, '')
  })

  it('round-trips exportBurnSubtitles setting cleanly (default false)', () => {
    const baseRust: RustAppSettings = {
      localInferenceUrl: 'http://127.0.0.1:8766',
      localServicePort: 8765,
      models: [],
      cloudApiEnabled: false,
      defaultVoicePresetId: 'voice-docu-male',
      defaultVoiceSpeed: 1,
      defaultPauseLevel: 50,
      defaultEmotionLevel: 50,
      outputDir: '~/Movies/DocuVideo',
      cacheDir: '~/Caches/DocuVideo',
      sidecarBinaryPath: null,
      ffmpegBinaryPath: null,
      maxHeavyConcurrency: 1,
      ytQuality: '1080p',
      ytManualFallback: true,
      exportResolution: '1920x1080',
      rightsGateEnabled: true,
      episodeBudgetLimit: 1.5,
      monthlyBudgetLimit: 50,
      exportBurnSubtitles: false,
    }
    const baseUi: AppSettings = {
      voiceProfile: '',
      voiceSpeed: '1.0×（正常）',
      defaultVoiceId: 'voice-docu-male',
      defaultPauseLevel: 50,
      defaultEmotionLevel: 50,
      episodeBudgetLimit: 1.5,
      monthlyBudgetLimit: 50,
      monthlyBudgetUsed: 0,
      apiConfigured: false,
      cloudApiEnabled: false,
      deviceProfile: 'Apple Silicon',
      localServiceRunning: true,
      localServicePort: 8765,
      localModels: [],
      ytQuality: '1080p',
      ytConcurrency: '1 路（本地单槽约束）',
      ytManualFallback: true,
      exportResolution: '1920 × 1080（跟随源视频 16:9）',
      rightsGateEnabled: true,
      cacheGb: 0,
      cachePercent: 0,
      modelCacheGb: 0,
    }
    const uiDefault = mapSettingsFromRust(baseRust, baseUi)
    assert.equal(uiDefault.exportBurnSubtitles, false)
    const backTrue = mapSettingsToRust({ ...uiDefault, exportBurnSubtitles: true }, baseRust)
    assert.equal(backTrue.exportBurnSubtitles, true)
    const uiTrue = mapSettingsFromRust(backTrue, baseUi)
    assert.equal(uiTrue.exportBurnSubtitles, true)
  })

  it('maps batch orchestration stages, statuses, approval states, and available actions', () => {
    assert.equal(mapBatchStageLabel('awaiting-cut-approval'), '待审批删减')
    assert.equal(mapBatchStageLabel('awaiting-script-approval'), '待审批文案')
    assert.equal(mapBatchStageLabel('done'), '已完成')
    assert.equal(mapBatchItemStatusLabel('awaiting_approval'), '待人工审批')
    assert.equal(mapApprovalStateLabel('awaiting_cut'), '待确认删减方案')
    assert.equal(mapApprovalStateLabel('awaiting_script'), '待确认解说文案')

    const baseItem = {
      id: 'bi-1',
      batchId: 'batch-1',
      projectId: 'proj-1',
      categoryId: 'cat-1',
      episodeId: 'ep-1',
      episodeLabel: 'E01',
      episodeTitle: 'Title',
      materialId: 'mat-1',
      lastTaskId: 't-1',
      cacheKey: null,
      cacheHit: false,
      errorMessage: null,
      cutApprovedAt: null,
      scriptApprovedAt: null,
      requiresScriptApproval: true,
      estimatedCost: 0,
      createdAt: '',
      updatedAt: '',
    }
    const cutActions = getBatchItemAvailableActions({
      ...baseItem,
      currentStage: 'awaiting-cut-approval',
      status: 'awaiting_approval',
    })
    assert.equal(cutActions.canApproveCut, true)
    assert.equal(cutActions.canApproveScript, false)
    assert.equal(cutActions.canPause, false)
    assert.equal(cutActions.canSkip, true)

    const failedActions = getBatchItemAvailableActions({
      ...baseItem,
      currentStage: 'voice',
      status: 'failed',
    })
    assert.equal(failedActions.canRetry, true)
    assert.equal(failedActions.canApproveCut, false)
    assert.equal(failedActions.canCancel, true)

    const doneActions = getBatchItemAvailableActions({
      ...baseItem,
      currentStage: 'done',
      status: 'completed',
    })
    assert.equal(doneActions.canRetry, false)
    assert.equal(doneActions.canSkip, false)
    assert.equal(doneActions.canCancel, false)
  })

  it('evaluates style profile publish eligibility strictly matching docs/04', () => {
    const baseProfile = {
      id: 'style-1',
      projectId: 'proj-1',
      version: 1,
      status: 'draft' as const,
      scores: {},
      features: {
        videos: [
          { durationSec: 40 },
          { durationSec: 55 },
          { durationSec: 75 },
        ],
      },
      confidence: 0.8,
      engine: 'ffmpeg-heuristic',
      notes: [],
      fallbackCodes: [],
      sourceVideos: ['a.mp4', 'b.mp4', 'c.mp4'],
      sampleCount: 3,
      createdAt: '',
    }

    // Passing case (avg = 4.2, min = 3)
    const ok = evaluateStylePublishEligibilityClient(
      { pacing: 5, narration: 4, subtitle: 4, cover: 5, editing: 3 },
      baseProfile
    )
    assert.equal(ok.canPublish, true)
    assert.equal(ok.averageScore, 4.2)
    assert.equal(ok.minScore, 3)
    assert.equal(ok.blockers.length, 0)

    // Min < 3 blocks even when avg = 4.2
    const minLow = evaluateStylePublishEligibilityClient(
      { pacing: 5, narration: 5, subtitle: 5, cover: 4, editing: 2 },
      baseProfile
    )
    assert.equal(minLow.canPublish, false)
    assert.ok(minLow.blockers.some((b) => b.includes('≥ 3')))

    // Avg < 4 blocks
    const avgLow = evaluateStylePublishEligibilityClient(
      { pacing: 4, narration: 4, subtitle: 4, cover: 4, editing: 3 },
      baseProfile
    )
    assert.equal(avgLow.canPublish, false)
    assert.ok(avgLow.blockers.some((b) => b.includes('≥ 4.0')))

    // Insufficient sample count (< 3) blocks
    const fewSamples = evaluateStylePublishEligibilityClient(
      { pacing: 5, narration: 5, subtitle: 5, cover: 5, editing: 5 },
      { ...baseProfile, sampleCount: 2, sourceVideos: ['a.mp4', 'b.mp4'] }
    )
    assert.equal(fewSamples.canPublish, false)
    assert.ok(fewSamples.blockers.some((b) => b.includes('样本数量不足')))

    // Sample duration outside 30-90s blocks
    const shortDur = evaluateStylePublishEligibilityClient(
      { pacing: 5, narration: 5, subtitle: 5, cover: 5, editing: 5 },
      {
        ...baseProfile,
        features: {
          videos: [{ durationSec: 12 }, { durationSec: 45 }, { durationSec: 60 }],
        },
      }
    )
    assert.equal(shortDur.canPublish, false)
    assert.ok(shortDur.blockers.some((b) => b.includes('30–90s')))
  })
})
