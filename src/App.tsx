import * as React from 'react'
import { AlertTriangle, Download, X } from 'lucide-react'
import { Button, TooltipProvider } from '@/components/ui'
import { AppShell } from '@/components/layout/AppShell'
import { DesktopRequiredScreen } from '@/components/layout/DesktopRequiredScreen'
import { useAppStore } from '@/hooks/useAppStore'

const CategoriesOverviewPage = React.lazy(() =>
  import('@/pages/CategoriesOverviewPage').then((m) => ({ default: m.CategoriesOverviewPage }))
)
const CategoryVideosPage = React.lazy(() =>
  import('@/pages/CategoryVideosPage').then((m) => ({ default: m.CategoryVideosPage }))
)
const StyleTrainingPage = React.lazy(() =>
  import('@/pages/StyleTrainingPage').then((m) => ({ default: m.StyleTrainingPage }))
)
const TrainingResultPage = React.lazy(() =>
  import('@/pages/TrainingResultPage').then((m) => ({ default: m.TrainingResultPage }))
)
const WorkbenchPage = React.lazy(() =>
  import('@/pages/WorkbenchPage').then((m) => ({ default: m.WorkbenchPage }))
)
const ExportGatePage = React.lazy(() =>
  import('@/pages/ExportGatePage').then((m) => ({ default: m.ExportGatePage }))
)
const TaskCenterPage = React.lazy(() =>
  import('@/pages/TaskCenterPage').then((m) => ({ default: m.TaskCenterPage }))
)
const SettingsPage = React.lazy(() =>
  import('@/pages/SettingsPage').then((m) => ({ default: m.SettingsPage }))
)

function PageFallback() {
  return (
    <div className="mx-auto max-w-[1440px] rounded-2xl border border-[#e0efe8] bg-white/80 px-5 py-8 text-center text-xs font-medium text-[#617981]">
      正在加载页面...
    </div>
  )
}

export function App() {
  const store = useAppStore()

  if (!store.isTauri) {
    return <DesktopRequiredScreen />
  }

  return (
    <TooltipProvider>
      <AppShell
        activePage={store.activePage}
        onNavigate={store.setActivePage}
        projects={store.projects}
        activeProject={store.activeProject}
        onSelectProject={store.selectProject}
        onCreateProject={store.createProject}
        categories={store.categories}
        activeCategory={store.activeCategory}
        onSelectCategory={store.selectCategory}
        activeEpisodeLabel={store.activeEpisode?.numberLabel}
        selectedStyleVersion={
          store.styleProfiles.find((p) => p.status === 'published')?.version ??
          store.activeProject?.styleVersion ??
          0
        }
        taskCount={store.batchTasks.length}
        tasks={store.batchTasks}
        showCodexQuota={store.settings.showCodexQuota ?? true}
        showGeminiQuota={store.settings.showGeminiQuota ?? true}
        cliQuotas={store.cliQuotas}
        quotasLoading={store.quotasLoading}
        onRefreshQuotas={() => void store.refreshCliQuotas(true)}
        isTauri={store.isTauri}
        toast={store.toast}
      >
        {store.isTauri && store.isBootstrapping && (
          <div className="mx-auto mb-3 max-w-[1440px] rounded-xl border border-[#cce9df] bg-[#f2fbf7] px-4 py-2 text-xs font-medium text-[#0b6b5c]">
            正在从本地 Rust / SQLite 核心加载项目、素材与工作台数据...
          </div>
        )}
        {store.isTauri && store.bootstrapError && (
          <div className="mx-auto mb-3 max-w-[1440px] rounded-xl border border-[#f2c6c6] bg-[#fff5f5] px-4 py-2 text-xs font-medium text-[#b33838]">
            {store.bootstrapError}
          </div>
        )}
        {store.isTauri &&
          store.modelStatus &&
          !store.modelStatus.allRequiredReady &&
          !store.modelBannerDismissed &&
          store.activePage !== 'settings' && (
            <div
              role="alert"
              className="mx-auto mb-3 flex max-w-[1440px] flex-wrap items-center justify-between gap-3 rounded-xl border border-[#f2d69f] bg-[#fffaf0] px-4 py-2.5 text-xs text-[#7c4d03]"
            >
              <div className="flex min-w-0 items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-[#c97e0a]" />
                <span className="font-semibold">
                  本地模型未就绪（{store.modelStatus.requiredInstalled}/{store.modelStatus.requiredTotal} 已安装）：
                </span>
                <span className="truncate">
                  缺少 {store.modelStatus.missingRequiredNames.join('、')}，无法运行画面分析、文案与配音等 AI 功能
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  size="sm"
                  onClick={() => store.setActivePage('settings')}
                >
                  <Download className="h-3 w-3" />
                  前往下载
                </Button>
                <button
                  type="button"
                  onClick={() => store.setModelBannerDismissed(true)}
                  className="inline-flex h-[30px] w-[30px] cursor-pointer items-center justify-center rounded-[7px] text-[#8f6015] hover:bg-[#f7e7c5]"
                  aria-label="暂时关闭模型提醒"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}
        <React.Suspense fallback={<PageFallback />}>
        {store.activePage === 'categories' && (
          <CategoriesOverviewPage
            categories={store.categories}
            isLoading={store.isProjectLoading}
            errorMessage={store.projectError}
            onRetry={store.retryLoadProjectData}
            onEnterCategory={store.enterCategory}
            onCreateCategory={store.createCategory}
            onUpdateCategory={store.updateCategory}
            onDeleteCategory={store.deleteCategory}
          />
        )}

        {store.activePage === 'category-videos' && (
          <CategoryVideosPage
            category={store.activeCategory}
            categories={store.categories}
            episodes={store.categoryEpisodes}
            batchItems={store.batchItems.filter(
              (item) => !store.activeCategory || item.categoryId === store.activeCategory.id
            )}
            batchSummary={store.batchSummary}
            onRefreshBatchItems={() => void store.refreshBatchItems()}
            onApproveBatchCutPlan={store.approveBatchCutPlan}
            onApproveBatchScript={store.approveBatchScript}
            onPauseBatchItem={store.pauseBatchItem}
            onContinueBatchItem={store.continueBatchEpisode}
            onRetryBatchItem={store.retryBatchItem}
            onSkipBatchItem={store.skipBatchItem}
            onCancelBatchItem={store.cancelBatchItem}
            onCreateEpisode={store.createEpisode}
            onUpdateEpisode={store.updateEpisode}
            onDeleteEpisode={store.deleteEpisode}
            onMoveEpisodes={store.moveEpisodes}
            onPreviewBatchQueue={store.previewBatchQueueEpisodes}
            onBatchQueue={store.batchQueueEpisodes}
            onOpenEpisode={(ep, targetPage) => {
              store.setActiveEpisodeId(ep.id)
              store.notify(`正在打开「${ep.title}」`)
              store.setActivePage(targetPage)
            }}
          />
        )}

        {(store.activePage === 'style-training' || store.activePage === 'assets') && (
          <StyleTrainingPage
            projectName={store.activeProject?.name ?? '未选择项目'}
            isTauri={store.isTauri}
            activeTab={store.styleHubTab}
            onTabChange={store.setStyleHubTab}
            selectedVideoPaths={store.selectedRefVideoPaths}
            referenceVideos={store.referenceVideos}
            latestProfile={store.selectedStyleProfile}
            styleProfiles={store.styleProfiles}
            isTraining={store.isStyleTraining}
            trainingProgress={store.styleProgress}
            trainingError={store.styleError}
            trainingErrorCode={store.styleErrorCode}
            onPickReferenceVideos={store.pickReferenceVideos}
            onRemoveVideoPath={store.removeReferenceVideoPath}
            onToggleVideo={store.toggleReferenceVideo}
            onStartTraining={async (sampleText, overridePaths) => {
              const ok = await store.runStyleTraining(sampleText, overridePaths)
              if (ok) store.setActivePage('training-result')
            }}
            onViewLatestResult={() => {
              const active =
                store.styleProfiles.find((p) => p.status === 'published') ??
                store.styleProfiles[0] ??
                null
              if (active) store.setSelectedStyleProfile(active)
              store.setActivePage('training-result')
            }}
            onSelectHistoryProfile={(prof) => {
              store.setSelectedStyleProfile(prof)
              store.setActivePage('training-result')
            }}
            onGoSettings={() => store.setActivePage('settings')}
            onApplyToProject={() => {
              if (store.selectedStyleProfile) {
                store.notify(`已将风格档案 v${store.selectedStyleProfile.version} 应用至当前项目`)
              }
            }}
            candidates={store.candidateVideos}
            similarCandidates={store.similarCandidates}
            similarResult={store.similarResult}
            similarProgress={store.similarProgress}
            isFindingSimilar={store.isFindingSimilar}
            isUploadingSeed={store.isUploadingSeed}
            similarError={store.similarError}
            similarErrorCode={store.similarErrorCode}
            localSeedPaths={store.localSeedPaths}
            hideCreatedVideos={store.hideCreatedVideos}
            creationHistory={store.creationHistory}
            isLoadingHistory={store.isLoadingHistory}
            onToggleHideCreated={store.toggleHideCreatedVideos}
            onRefreshHistory={store.refreshCreationHistory}
            onRemoveHistory={store.removeCreationHistoryItem}
            onJumpToProject={(projectId) => {
              store.selectProject(projectId)
              store.setActivePage('categories')
            }}
            crawlTasks={store.crawlTasks}
            categories={store.categories}
            isSearchingCandidates={store.isSearchingCandidates}
            isParsingUrl={store.isParsingUrl}
            candidateError={store.candidateError}
            isDemoMode={!store.isTauri}
            onPickLocalSeeds={store.pickLocalSeedVideos}
            onRemoveLocalSeed={store.removeLocalSeedVideo}
            onFindSimilar={store.findSimilarYoutube}
            onCancelSimilar={store.cancelSimilarYoutube}
            onResetSimilar={store.resetSimilarResults}
            onRefreshCandidateDedup={store.refreshCandidateDedup}
            onRetrySearch={store.retryLastSearch}
            onSearchKeyword={store.searchCandidates}
            onParseUrl={store.parseCandidateUrl}
            onAddCandidateToPool={store.addCandidateToPool}
            onStartPoolCrawl={store.startPoolCrawl}
            onRetryCrawl={store.retryCrawl}
            onSendToWorkbench={(task) => {
              void store.openWorkbenchMaterial(task.id)
            }}
            onManualUpload={store.manualUploadCrawl}
            onImportLocal={store.importNewLocalMaterial}
            onDiscardTask={store.discardCrawlTask}
            onRestoreTask={store.restoreCrawlTask}
            onGetMaterialRelatedCounts={store.getMaterialRelatedCounts}
            onDeleteMaterial={store.deleteMaterial}
            onChangeCollection={store.updateCrawlCollection}
            onNotify={store.notify}
          />
        )}

        {store.activePage === 'training-result' && (
          <TrainingResultPage
            profile={store.selectedStyleProfile}
            styleProfiles={store.styleProfiles}
            onSelectProfile={store.setSelectedStyleProfile}
            onBackToTraining={() => store.setActivePage('style-training', 'videos')}
            onApplyToProject={() => {
              store.setActivePage('categories')
            }}
          />
        )}

        {store.activePage === 'workbench' && (
          <WorkbenchPage
            projectName={store.activeProject?.name ?? '未选择项目'}
            categoryName={store.activeCategory?.name ?? '未选择分类'}
            episodeTitle={store.activeEpisode?.title ?? store.activeMaterial?.title}
            thumbnail={
              store.activeMaterial?.thumbnail ||
              store.activeEpisode?.thumbnail ||
              undefined
            }
            materialId={store.activeMaterial?.id}
            videoSrc={store.activeMaterial?.filePath || undefined}
            sourceDurationSec={store.activeMaterial?.durationSec || undefined}
            isDemoMedia={
              Boolean(store.activeMaterial?.filePath) &&
              store.activeMaterial!.filePath!.startsWith('/demo/')
            }
            workbenchMaterials={store.workbenchMaterials}
            addablePoolMaterials={store.addablePoolMaterials}
            isWorkbenchLoading={store.isWorkbenchLoading}
            workbenchLoadError={store.workbenchLoadError}
            analyzeError={store.activeWorkbenchAnalyzeError}
            analyzeProgress={
              store.batchTasks.find(
                (t) =>
                  t.materialId === store.activeMaterialId &&
                  t.stage === 'vision' &&
                  (t.status === 'vision' || t.status === 'queued')
              )?.progress ?? null
            }
            onSelectMaterial={(id) => void store.openWorkbenchMaterial(id)}
            onAddMaterials={store.addMaterialsToWorkbench}
            onGetMaterialRelatedCounts={store.getMaterialRelatedCounts}
            onDeleteMaterial={store.deleteMaterial}
            onGoPool={() => store.setActivePage('style-training', 'pool')}
            styleVersion={
              store.styleProfiles.find((p) => p.status === 'published')?.version ??
              store.activeProject?.styleVersion
            }
            defaultVoiceId={store.settings.defaultVoiceId}
            defaultVoiceSpeed={store.settings.voiceSpeed ? parseFloat(store.settings.voiceSpeed) || 1.0 : 1.0}
            defaultPauseLevel={store.settings.defaultPauseLevel}
            defaultEmotionLevel={store.settings.defaultEmotionLevel}
            voicePresets={store.voicePresets}
            chapters={store.chapters}
            canUndo={store.canUndoEdl}
            canRedo={store.canRedoEdl}
            undoCount={store.edlUndoCount}
            redoCount={store.edlRedoCount}
            isTauri={store.isTauri}
            modelStatus={store.modelStatus}
            fullFidelity={store.settings.fullFidelity ?? false}
            onToggleFullFidelity={(fullFidelity) => {
              store.updateSettings({ fullFidelity }, true)
              store.notify(
                fullFidelity
                  ? '已开启完全保真模式：保留全部源画面，原编辑方案已安全保留'
                  : '已关闭完全保真模式：已恢复原编辑方案'
              )
            }}
            onGoSettings={() => store.setActivePage('settings')}
            onGenerateScriptCandidates={store.generateScriptCandidatesForSegment}
            onGenerateSegmentVoice={store.generateSegmentVoiceTask}
            onReanalyze={store.triggerWorkbenchAnalyze}
            isAnalyzing={store.batchTasks.some(
              (t) =>
                t.materialId === store.activeMaterialId &&
                t.stage === 'vision' &&
                (t.status === 'vision' || t.status === 'queued')
            )}
            onUndo={store.undoEdl}
            onRedo={store.redoEdl}
            onToggleChapter={store.toggleChapter}
            onChangeChapterSpeed={store.updateChapterSpeed}
            onApplyAllCuts={store.applyAllCutSuggestions}
            onRestoreAllChapters={store.restoreAllChapters}
            onSplitAtTimeline={store.splitChapterAtPlayhead}
            onTrimPreview={store.previewTrimChapter}
            onTrimCommit={store.commitTrimChapter}
            onReorderChapters={store.reorderChapters}
            onMoveChapterStep={store.moveChapterStep}
            onUpdateChapterScript={store.updateChapterScript}
            onChangeDefaultVoice={(defaultVoiceId) =>
              store.updateSettings({ defaultVoiceId }, true)
            }
            onGoExport={() => store.setActivePage('export')}
            onNotify={store.notify}
          />
        )}

        {store.activePage === 'export' && (
          <ExportGatePage
            projectName={store.activeProject?.name ?? '未选择项目'}
            collectionName={store.activeCategory?.name}
            episodeLabel={store.activeEpisode?.numberLabel}
            episodeTitle={store.activeEpisode?.title}
            fallbackThumbnail={
              store.activeMaterial?.thumbnail ||
              store.activeEpisode?.thumbnail ||
              undefined
            }
            materialRightsStatus={store.activeMaterialRightsStatus}
            chapters={store.chapters}
            scripts={store.workbenchScripts}
            rightsGateEnabled={store.settings.rightsGateEnabled}
            exportResolution={store.settings.exportResolution}
            exportSpeed={store.settings.exportSpeed ?? 1.0}
            exportVertical={store.settings.exportVertical ?? false}
            exportBurnSubtitles={store.settings.exportBurnSubtitles ?? false}
            fullFidelity={store.settings.fullFidelity ?? false}
            sourceDurationSec={store.activeMaterial?.durationSec || undefined}
            bgmPath={store.settings.bgmPath ?? ''}
            bgmVolume={store.settings.bgmVolume ?? 0.15}
            bgmFadeSec={store.settings.bgmFadeSec ?? 0}
            bgmApproved={store.settings.bgmApproved ?? false}
            exportLoudnessNorm={store.settings.exportLoudnessNorm ?? true}
            exportBgmDucking={store.settings.exportBgmDucking ?? true}
            exportEncoder={store.settings.exportEncoder ?? 'libx264'}
            exportQualityPreset={store.settings.exportQualityPreset ?? 'balanced'}
            exportsList={store.exportsList}
            exportQuality={store.exportQuality}
            budgetSummary={store.budgetSummary}
            batchTasks={store.batchTasks}
            isTauri={store.isTauri}
            onRefreshQuality={() => void store.refreshExportQuality()}
            onRunSubtitleCheck={store.runExportSubtitleCheck}
            onPickFile={store.pickNativeFile}
            onUpdateExportOptions={(patch) => store.updateSettings(patch, true)}
            onConfirmExport={store.exportPlaceholder}
            onUpdateExportMetadata={store.updateExportMetadata}
            onChangeResolution={(exportResolution) =>
              store.updateSettings({ exportResolution }, true)
            }
            onGoTasks={() => store.setActivePage('tasks')}
            onGoAssets={() => store.setActivePage('style-training', 'pool')}
            onGoWorkbench={() => store.setActivePage('workbench')}
            onGoSettings={() => store.setActivePage('settings')}
            onNotify={store.notify}
          />
        )}

        {store.activePage === 'tasks' && (
          <TaskCenterPage
            tasks={store.batchTasks}
            budgetUsed={store.budgetSummary?.monthlyUsed ?? store.activeProject?.budgetUsed ?? 0}
            budgetLimit={store.budgetSummary?.monthlyBudgetLimit ?? store.settings.monthlyBudgetLimit}
            cloudApiEnabled={store.settings.cloudApiEnabled}
            modelStatus={store.isTauri ? store.modelStatus : null}
            sidecarHealthy={store.sidecarHealth?.healthy ?? null}
            onGoSettings={() => store.setActivePage('settings')}
            onTogglePauseTask={store.togglePauseTask}
            onCancelTask={store.cancelTask}
            onRetryTask={store.retryTask}
            onDeleteTask={store.deleteTask}
            onClearTaskHistory={store.clearTaskHistory}
            onViewTaskResult={(task) => {
              store.notify(`查看「${task.episodeLabel}」导出结果`)
              store.setActivePage('export')
            }}
          />
        )}

        {store.activePage === 'settings' && (
          <SettingsPage
            settings={store.settings}
            voicePresets={store.voicePresets}
            models={store.models}
            modelsDirInfo={store.modelsDirInfo}
            modelStatus={store.modelStatus}
            modelProgressMap={store.modelProgressMap}
            sidecarAvailable={store.sidecarAvailable}
            modelsMessage={store.modelsMessage}
            modelsLoading={store.modelsLoading}
            downloadingAll={store.downloadingAll}
            upgradingRecommended={store.upgradingRecommended}
            isTauri={store.isTauri}
            appInfo={store.appInfo}
            deviceInfo={store.deviceInfo}
            referenceVideos={store.crawlTasks
              .filter((t) => Boolean(t.filePath && t.filePath.trim()))
              .sort((a, b) => (a.role === 'reference' ? -1 : b.role === 'reference' ? 1 : 0))
              .map((t) => ({ id: t.id, title: t.title, filePath: t.filePath! }))}
            recentlyInstalledModelIds={store.recentlyInstalledModelIds}
            onlineModels={store.onlineModels}
            onlineLoading={store.onlineLoading}
            pullingTag={store.pullingTag}
            comparingModels={store.comparingModels}
            compareResult={store.compareResult}
            sidecarStatus={store.sidecarStatus}
            sidecarHealth={store.sidecarHealth}
            sidecarLogs={store.sidecarLogs}
            quotasLoading={store.quotasLoading}
            onRefreshQuotas={() => void store.refreshCliQuotas(true)}
            onUpdateSettings={store.updateSettings}
            onVoicePresetsLoaded={store.setVoicePresets}
            onRefreshModels={() => void store.refreshModels()}
            onDownloadModel={(id) => void store.downloadModel(id)}
            onDownloadAllMissing={() => void store.downloadAllMissingModels()}
            onUpgradeRecommended={(ids) => void store.upgradeRecommendedModels(ids)}
            onCancelModelDownload={(id) => void store.cancelModelDownload(id)}
            onVerifyModel={(id) => void store.verifyModel(id)}
            onDeleteModel={(id) => void store.deleteModel(id)}
            onDeleteModelsBatch={(ids) => void store.deleteModelsBatch(ids)}
            onSelectActiveModel={(role, id) => void store.selectActiveModel(role, id)}
            onSwitchAndUninstallOld={(targets, oldIds) =>
              void store.switchModelAndUninstallOld(targets, oldIds)
            }
            onDismissRecentlyInstalledModels={store.dismissRecentlyInstalledModels}
            onFetchOnlineModels={(params) => void store.fetchOnlineModels(params)}
            onPullOllamaModel={(tag) => void store.pullOllamaModel(tag)}
            onCompareModels={(params) => void store.compareLocalModels(params)}
            onOpenModelsDir={() => void store.openModelsDir()}
            onChangeModelsDir={store.changeModelsDir}
            onOpenExternalUrl={(url) => void store.openExternalUrl(url)}
            onClearCache={store.clearCache}
            onClearModelCache={store.clearModelCache}
            onStartSidecar={store.startSidecar}
            onStopSidecar={store.stopSidecar}
            onCheckSidecarHealth={store.checkSidecarHealth}
            onRefreshSidecarStatus={store.refreshSidecarStatus}
            onNotify={store.notify}
          />
        )}
        </React.Suspense>
      </AppShell>
    </TooltipProvider>
  )
}

export default App
