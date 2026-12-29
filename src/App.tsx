import { TooltipProvider } from '@/components/ui'
import { AppShell } from '@/components/layout/AppShell'
import { useAppStore } from '@/hooks/useAppStore'
import { CategoriesOverviewPage } from '@/pages/CategoriesOverviewPage'
import { CategoryVideosPage } from '@/pages/CategoryVideosPage'
import { StyleTrainingPage } from '@/pages/StyleTrainingPage'
import { TrainingResultPage } from '@/pages/TrainingResultPage'
import { AssetsCenterPage } from '@/pages/AssetsCenterPage'
import { WorkbenchPage } from '@/pages/WorkbenchPage'
import { ScriptVoicePage } from '@/pages/ScriptVoicePage'
import { ExportGatePage } from '@/pages/ExportGatePage'
import { TaskCenterPage } from '@/pages/TaskCenterPage'
import { SettingsPage } from '@/pages/SettingsPage'
import { ProfilePage } from '@/pages/ProfilePage'

export function App() {
  const store = useAppStore()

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
        userProfile={store.userProfile}
        budgetUsed={store.activeProject.budgetUsed}
        budgetLimit={store.settings.episodeBudgetLimit}
        taskCount={store.batchTasks.length}
        toast={store.toast}
      >
        {store.isTauri && store.isBootstrapping && (
          <div className="mx-auto mb-3 max-w-[1440px] rounded-xl border border-[#cce9df] bg-[#f2fbf7] px-4 py-2 text-xs font-medium text-[#0b6b5c]">
            正在从本地 Rust / SQLite 核心加载项目、素材与工作台数据...
          </div>
        )}
        {store.isTauri && store.bootstrapError && (
          <div className="mx-auto mb-3 max-w-[1440px] rounded-xl border border-[#f2c6c6] bg-[#fff5f5] px-4 py-2 text-xs font-medium text-[#b33838]">
            {store.bootstrapError}（当前已保留回退展示数据，未中断界面渲染）
          </div>
        )}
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
            onCreateEpisode={store.createEpisode}
            onUpdateEpisode={store.updateEpisode}
            onDeleteEpisode={store.deleteEpisode}
            onMoveEpisodes={store.moveEpisodes}
            onBatchQueue={store.batchQueueEpisodes}
            onOpenEpisode={(ep, targetPage) => {
              store.setActiveEpisodeId(ep.id)
              store.notify(`正在打开「${ep.title}」`)
              store.setActivePage(targetPage)
            }}
          />
        )}

        {store.activePage === 'style-training' && (
          <StyleTrainingPage
            videos={store.referenceVideos}
            onToggleVideo={store.toggleReferenceVideo}
            onStartTraining={() => {
              store.notify('风格档案 v3 训练完成，置信度 92%')
              store.setActivePage('training-result')
            }}
            onApplyToProject={() => store.notify('已将风格档案 v3 应用至当前项目')}
            onRollbackVersion={(version) => store.notify(`已回滚风格档案至 ${version}`)}
          />
        )}

        {store.activePage === 'training-result' && (
          <TrainingResultPage
            onApplyToProject={() => {
              store.notify('已将风格档案 v3 应用到项目，后续创作将自动生效')
              store.setActivePage('categories')
            }}
            onRollbackV2={() => {
              store.notify('已回滚至风格档案 v2')
              store.setActivePage('style-training')
            }}
          />
        )}

        {store.activePage === 'assets' && (
          <AssetsCenterPage
            candidates={store.candidateVideos}
            crawlTasks={store.crawlTasks}
            categories={store.categories}
            onSearchKeyword={store.searchCandidates}
            onParseUrl={store.parseCandidateUrl}
            onAddCandidateToPool={store.addCandidateToPool}
            onStartPoolCrawl={store.startPoolCrawl}
            onRetryCrawl={store.retryCrawl}
            onSendToWorkbench={(task) => {
              store.markCrawlTaskUsed(task.id)
              store.notify(`已基于「${task.title}」创建解说工作台`)
              store.setActivePage('workbench')
            }}
            onManualUpload={store.manualUploadCrawl}
            onDiscardTask={store.discardCrawlTask}
            onRestoreTask={store.restoreCrawlTask}
            onChangeCollection={store.updateCrawlCollection}
            onNotify={store.notify}
          />
        )}

        {store.activePage === 'workbench' && (
          <WorkbenchPage
            projectName={store.activeProject.name}
            categoryName={store.activeCategory.name}
            defaultVoiceId={store.settings.defaultVoiceId}
            voicePresets={store.voicePresets}
            chapters={store.chapters}
            canUndo={store.canUndoEdl}
            canRedo={store.canRedoEdl}
            undoCount={store.edlUndoCount}
            redoCount={store.edlRedoCount}
            onUndo={store.undoEdl}
            onRedo={store.redoEdl}
            onToggleChapter={store.toggleChapter}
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

        {store.activePage === 'script-voice' && (
          <ScriptVoicePage
            segments={store.voiceSegments}
            onUpdateSegmentText={store.updateVoiceSegmentText}
            onRewriteSegment={store.rewriteVoiceSegment}
            onChangeTone={store.changeVoiceSegmentTone}
            onAddSegment={store.addVoiceSegment}
            onGenerateVoiceover={() => {
              store.notify('已开始一键生成高质量配音，可在任务中心追踪进度')
              store.setActivePage('tasks')
            }}
          />
        )}

        {store.activePage === 'export' && (
          <ExportGatePage
            projectName={store.activeCategory.name}
            chapters={store.chapters}
            scripts={store.workbenchScripts}
            rightsGateEnabled={store.settings.rightsGateEnabled}
            exportResolution={store.settings.exportResolution}
            exportsList={store.exportsList}
            isTauri={store.isTauri}
            onConfirmExport={store.exportPlaceholder}
            onUpdateExportMetadata={store.updateExportMetadata}
            onChangeResolution={(exportResolution) =>
              store.updateSettings({ exportResolution }, true)
            }
            onGoTasks={() => store.setActivePage('tasks')}
            onNotify={store.notify}
          />
        )}

        {store.activePage === 'tasks' && (
          <TaskCenterPage
            tasks={store.batchTasks}
            budgetUsed={store.activeProject.budgetUsed}
            budgetLimit={store.settings.episodeBudgetLimit}
            cloudApiEnabled={store.settings.cloudApiEnabled}
            onTogglePauseTask={store.togglePauseTask}
            onCancelTask={store.cancelTask}
            onRetryTask={store.retryTask}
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
            isTauri={store.isTauri}
            appInfo={store.appInfo}
            sidecarStatus={store.sidecarStatus}
            sidecarHealth={store.sidecarHealth}
            sidecarLogs={store.sidecarLogs}
            onUpdateSettings={store.updateSettings}
            onToggleLocalModel={store.toggleLocalModel}
            onClearCache={store.clearCache}
            onClearModelCache={store.clearModelCache}
            onStartSidecar={store.startSidecar}
            onStopSidecar={store.stopSidecar}
            onCheckSidecarHealth={store.checkSidecarHealth}
            onRefreshSidecarStatus={store.refreshSidecarStatus}
            onNotify={store.notify}
          />
        )}

        {store.activePage === 'profile' && (
          <ProfilePage
            profile={store.userProfile}
            projects={store.projects}
            activeProjectId={store.activeProjectId}
            categories={store.categories}
            settings={store.settings}
            isTauri={store.isTauri}
            appInfo={store.appInfo}
            onUpdateProfile={store.updateProfile}
            onSelectProject={store.selectProject}
            onToggleFavoriteProject={store.toggleFavoriteProject}
            onCreateProject={store.createProject}
            onNavigate={store.setActivePage}
            onNotify={store.notify}
          />
        )}
      </AppShell>
    </TooltipProvider>
  )
}

export default App
