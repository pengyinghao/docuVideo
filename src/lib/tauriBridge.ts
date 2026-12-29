import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import {
  EVENT_SIDECAR_LOG,
  EVENT_TASK_PROGRESS,
  type AddMaterialInput,
  type AppInfo,
  type BackupRecord,
  type BudgetState,
  type Category,
  type CreateCategoryInput,
  type CreateEpisodeInput,
  type CreateProjectInput,
  type DeviceInfo,
  type EditSummary,
  type EdlDocument,
  type Episode,
  type ExportPlaceholderResult,
  type ExportRecord,
  type Material,
  type MaterialStatus,
  type Project,
  type PublishMetadataInput,
  type QueueEpisodesInput,
  type QueueState,
  type RestoreBackupResult,
  type RetryCrawlResult,
  type RustAppSettings,
  type ScriptLine,
  type SecretInfo,
  type SegmentSnapshotInput,
  type SegmentStatus,
  type SidecarHealth,
  type SidecarLogEvent,
  type SidecarStatusInfo,
  type SplitSegmentResult,
  type TaskProgressEvent,
  type TaskRecord,
  type TaskStatus,
  type TauriCommands,
  type UpdateCategoryInput,
  type UpdateEpisodeInput,
  type UpdateExportMetadataInput,
  type UpdateMaterialMetadataInput,
  type UpdateMaterialStatusInput,
  type VoicePreset,
  type WorkbenchSummary,
} from './tauriBindings'

/**
 * Safely detects whether the frontend is running inside a Tauri v2 WebView.
 * Returns `false` in plain browser Vite dev / preview mode.
 */
export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false
  try {
    if (isTauri()) return true
  } catch {
    // ignore
  }
  return '__TAURI_INTERNALS__' in window
}

/**
 * Strongly-typed wrapper around Tauri's `invoke`.
 * Command names and parameter shapes match `src-tauri/src/commands.rs`.
 */
export async function tauriInvoke<K extends keyof TauriCommands>(
  cmd: K,
  args?: TauriCommands[K]['args']
): Promise<TauriCommands[K]['result']> {
  return invoke<TauriCommands[K]['result']>(cmd, args as Record<string, unknown> | undefined)
}

export const tauriApi = {
  // App & Device
  getAppInfo: (): Promise<AppInfo> => tauriInvoke('get_app_info'),
  detectDevice: (): Promise<DeviceInfo> => tauriInvoke('detect_device'),

  // Projects & Categories
  listProjects: (): Promise<Project[]> => tauriInvoke('list_projects'),
  createProject: (input: CreateProjectInput): Promise<Project> =>
    tauriInvoke('create_project', { input }),
  toggleProjectFavorite: (projectId: string): Promise<Project> =>
    tauriInvoke('toggle_project_favorite', { projectId }),
  listCategories: (projectId?: string): Promise<Category[]> =>
    tauriInvoke('list_categories', projectId ? { projectId } : {}),
  createCategory: (input: CreateCategoryInput): Promise<Category> =>
    tauriInvoke('create_category', { input }),
  updateCategory: (input: UpdateCategoryInput): Promise<Category> =>
    tauriInvoke('update_category', { input }),
  deleteCategory: (categoryId: string): Promise<void> =>
    tauriInvoke('delete_category', { categoryId }),

  // Episodes & Batch Production
  listEpisodes: (categoryId?: string, projectId?: string): Promise<Episode[]> =>
    tauriInvoke('list_episodes', {
      ...(categoryId ? { categoryId } : {}),
      ...(projectId ? { projectId } : {}),
    }),
  getEpisode: (episodeId: string): Promise<Episode> =>
    tauriInvoke('get_episode', { episodeId }),
  createEpisode: (input: CreateEpisodeInput): Promise<Episode> =>
    tauriInvoke('create_episode', { input }),
  updateEpisode: (input: UpdateEpisodeInput): Promise<Episode> =>
    tauriInvoke('update_episode', { input }),
  deleteEpisode: (episodeId: string): Promise<void> =>
    tauriInvoke('delete_episode', { episodeId }),
  queueEpisodes: (input: QueueEpisodesInput): Promise<TaskRecord[]> =>
    tauriInvoke('queue_episodes', { input }),

  // Materials
  listMaterials: (projectId?: string, status?: MaterialStatus): Promise<Material[]> =>
    tauriInvoke('list_materials', {
      ...(projectId ? { projectId } : {}),
      ...(status ? { status } : {}),
    }),
  addMaterialToPool: (input: AddMaterialInput): Promise<Material> =>
    tauriInvoke('add_material_to_pool', { input }),
  updateMaterialStatus: (input: UpdateMaterialStatusInput): Promise<Material> =>
    tauriInvoke('update_material_status', { input }),
  updateMaterialMetadata: (input: UpdateMaterialMetadataInput): Promise<Material> =>
    tauriInvoke('update_material_metadata', { input }),
  retryCrawl: (materialId: string): Promise<RetryCrawlResult> =>
    tauriInvoke('retry_crawl', { materialId }),

  // Workbench & Dynamic EDL
  listWorkbenchSegments: (materialId: string): Promise<WorkbenchSummary> =>
    tauriInvoke('list_workbench_segments', { materialId }),
  setSegmentStatus: (segmentId: string, status: SegmentStatus): Promise<WorkbenchSummary> =>
    tauriInvoke('set_segment_status', { segmentId, status }),
  deleteSegment: (segmentId: string): Promise<WorkbenchSummary> =>
    tauriInvoke('delete_segment', { segmentId }),
  restoreSegment: (segmentId: string): Promise<WorkbenchSummary> =>
    tauriInvoke('restore_segment', { segmentId }),
  trimSegment: (
    segmentId: string,
    srcInSec: number,
    srcOutSec: number
  ): Promise<WorkbenchSummary> =>
    tauriInvoke('trim_segment', { segmentId, srcInSec, srcOutSec }),
  splitSegment: (segmentId: string, atSec: number): Promise<SplitSegmentResult> =>
    tauriInvoke('split_segment', { segmentId, atSec }),
  reorderSegments: (orderedIds: string[]): Promise<WorkbenchSummary> =>
    tauriInvoke('reorder_segments', { orderedIds }),
  adoptAllDeletionSuggestions: (materialId: string): Promise<WorkbenchSummary> =>
    tauriInvoke('adopt_all_deletion_suggestions', { materialId }),
  restoreAllSegments: (materialId: string): Promise<WorkbenchSummary> =>
    tauriInvoke('restore_all_segments', { materialId }),
  restoreWorkbenchSnapshot: (
    materialId: string,
    segments: SegmentSnapshotInput[]
  ): Promise<WorkbenchSummary> =>
    tauriInvoke('restore_workbench_snapshot', { materialId, segments }),
  getEditSummary: (materialId: string): Promise<EditSummary> =>
    tauriInvoke('get_edit_summary', { materialId }),
  buildEdl: (materialId: string): Promise<EdlDocument> =>
    tauriInvoke('build_edl', { materialId }),

  // Scripts & Voices
  listScripts: (materialId: string): Promise<ScriptLine[]> =>
    tauriInvoke('list_scripts', { materialId }),
  updateScript: (scriptId: string, text: string): Promise<ScriptLine> =>
    tauriInvoke('update_script', { scriptId, text }),
  upsertScriptForSegment: (segmentId: string, text: string): Promise<ScriptLine> =>
    tauriInvoke('upsert_script_for_segment', { segmentId, text }),
  listVoicePresets: (): Promise<VoicePreset[]> => tauriInvoke('list_voice_presets'),

  // Settings
  getSettings: (): Promise<RustAppSettings> => tauriInvoke('get_settings'),
  updateSettings: (settings: RustAppSettings): Promise<RustAppSettings> =>
    tauriInvoke('update_settings', { settings }),

  // Tasks
  listTasks: (projectId?: string, status?: TaskStatus): Promise<TaskRecord[]> =>
    tauriInvoke('list_tasks', {
      ...(projectId ? { projectId } : {}),
      ...(status ? { status } : {}),
    }),
  pauseTask: (taskId: string): Promise<TaskRecord> => tauriInvoke('pause_task', { taskId }),
  resumeTask: (taskId: string): Promise<TaskRecord> => tauriInvoke('resume_task', { taskId }),
  cancelTask: (taskId: string): Promise<TaskRecord> => tauriInvoke('cancel_task', { taskId }),
  retryTask: (taskId: string): Promise<TaskRecord> => tauriInvoke('retry_task', { taskId }),
  dispatchNextTask: (): Promise<TaskRecord | null> => tauriInvoke('dispatch_next_task'),
  getQueueState: (): Promise<QueueState> => tauriInvoke('get_queue_state'),
  getBudgetState: (projectId: string): Promise<BudgetState> =>
    tauriInvoke('get_budget_state', { projectId }),

  // Backups & Restore (RS-04)
  createBackup: (note?: string, destDir?: string): Promise<BackupRecord> =>
    tauriInvoke('create_backup', {
      ...(note ? { note } : {}),
      ...(destDir ? { destDir } : {}),
    }),
  listBackups: (): Promise<BackupRecord[]> => tauriInvoke('list_backups'),
  restoreBackup: (backupId: string): Promise<RestoreBackupResult> =>
    tauriInvoke('restore_backup', { backupId }),
  deleteBackup: (backupId: string): Promise<void> =>
    tauriInvoke('delete_backup', { backupId }),

  // OS Keychain Secrets (RS-06) — masked presence only, never plaintext
  setSecret: (key: string, value: string): Promise<SecretInfo> =>
    tauriInvoke('set_secret', { key, value }),
  getSecret: (key: string): Promise<SecretInfo> => tauriInvoke('get_secret', { key }),
  deleteSecret: (key: string): Promise<void> => tauriInvoke('delete_secret', { key }),
  listSecretKeys: (): Promise<SecretInfo[]> => tauriInvoke('list_secret_keys'),

  // Exports
  listExports: (projectId?: string): Promise<ExportRecord[]> =>
    tauriInvoke('list_exports', projectId ? { projectId } : {}),
  exportPackagePlaceholder: (
    projectId: string,
    materialId: string,
    outputDir?: string,
    publishMeta?: PublishMetadataInput
  ): Promise<ExportPlaceholderResult> =>
    tauriInvoke('export_package_placeholder', {
      projectId,
      materialId,
      ...(outputDir ? { outputDir } : {}),
      ...(publishMeta ? { publishMeta } : {}),
    }),
  updateExportMetadata: (input: UpdateExportMetadataInput): Promise<ExportRecord> =>
    tauriInvoke('update_export_metadata', { input }),

  // Sidecar Supervision
  getSidecarStatus: (name?: string): Promise<SidecarStatusInfo> =>
    tauriInvoke('get_sidecar_status', name ? { name } : {}),
  startSidecar: (name?: string, args?: string[]): Promise<SidecarStatusInfo> =>
    tauriInvoke('start_sidecar', {
      ...(name ? { name } : {}),
      ...(args ? { args } : {}),
    }),
  stopSidecar: (name?: string): Promise<SidecarStatusInfo> =>
    tauriInvoke('stop_sidecar', name ? { name } : {}),
  checkSidecarHealth: (): Promise<SidecarHealth> => tauriInvoke('check_sidecar_health'),

  // Event Subscriptions
  onTaskProgress: (handler: (event: TaskProgressEvent) => void): Promise<UnlistenFn> =>
    listen<TaskProgressEvent>(EVENT_TASK_PROGRESS, (evt) => handler(evt.payload)),
  onSidecarLog: (handler: (event: SidecarLogEvent) => void): Promise<UnlistenFn> =>
    listen<SidecarLogEvent>(EVENT_SIDECAR_LOG, (evt) => handler(evt.payload)),
}
