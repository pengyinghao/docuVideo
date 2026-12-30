import type { AppSettings } from '@/types/app'

/**
 * Neutral empty initial settings used strictly before Tauri `get_settings` resolves.
 * Contains no fake device profiles, mock models, or hardcoded voice descriptions.
 */
export function createDefaultSettings(): AppSettings {
  return {
    voiceProfile: '',
    voiceSpeed: '1.0×（正常）',
    defaultVoiceId: '',
    defaultPauseLevel: 50,
    defaultEmotionLevel: 50,
    episodeBudgetLimit: 1.5,
    monthlyBudgetLimit: 50,
    monthlyBudgetUsed: 0,
    apiConfigured: false,
    cloudApiEnabled: false,
    cloudApiBaseUrl: '',
    cloudApiModel: '',
    deviceProfile: '',
    localServiceRunning: false,
    localServicePort: 8765,
    modelsRoot: '',
    localModels: [],
    ytQuality: '1080p',
    ytConcurrency: '1 路（本地单槽约束）',
    ytManualFallback: true,
    exportResolution: '1920 × 1080（跟随源视频 16:9）',
    exportBurnSubtitles: false,
    fullFidelity: false,
    exportLoudnessNorm: true,
    exportBgmDucking: true,
    exportEncoder: 'libx264',
    exportQualityPreset: 'balanced',
    dataRetentionDays: 30,
    activeVlmModelId: '',
    activeLlmModelId: '',
    activeAsrModelId: '',
    rightsGateEnabled: true,
    maxHeavyConcurrency: 1,
    cacheGb: 0,
    cachePercent: 0,
    modelCacheGb: 0,
    showCodexQuota: true,
    showGeminiQuota: true,
  }
}
