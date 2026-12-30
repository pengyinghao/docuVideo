import * as React from 'react'
import { Compass, FolderOpen, Search, Sparkles } from 'lucide-react'
import { Badge, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui'
import { SimilarVideoFinderCard } from '@/components/features/assets/SimilarVideoFinderCard'
import { CreationHistoryPanel } from '@/components/features/assets/CreationHistoryPanel'
import { SourceInputCards } from '@/components/features/assets/SourceInputCards'
import { CandidateVideoCard } from '@/components/features/assets/CandidateVideoCard'
import { CrawlTaskList } from '@/components/features/assets/CrawlTaskList'
import { collectProjectSimilarSeeds, NO_REAL_SEED_VIDEO_MSG } from '@/lib/tauriMappers'
import type {
  CreationHistoryRecord,
  SimilarSearchProgressEvent,
  SimilarSearchResult,
  StyleProfile,
} from '@/lib/tauriBindings'
import type { CandidateVideoItem, CategoryItem, CrawlTaskItem } from '@/types/app'

interface AssetsCenterPageProps {
  candidates: CandidateVideoItem[]
  similarCandidates?: CandidateVideoItem[]
  similarResult?: SimilarSearchResult | null
  similarProgress?: SimilarSearchProgressEvent | null
  isFindingSimilar?: boolean
  isUploadingSeed?: boolean
  similarError?: string | null
  similarErrorCode?: string | null
  localSeedPaths?: string[]
  styleProfiles?: StyleProfile[]
  hideCreatedVideos?: boolean
  creationHistory?: CreationHistoryRecord[]
  isLoadingHistory?: boolean
  onToggleHideCreated?: (enabled: boolean) => void | Promise<void>
  onRefreshHistory?: (search?: string) => void | Promise<void>
  onRemoveHistory?: (id: string) => void | Promise<void>
  onJumpToProject?: (projectId: string) => void
  crawlTasks: CrawlTaskItem[]
  categories?: CategoryItem[]
  isSearchingCandidates?: boolean
  isParsingUrl?: boolean
  candidateError?: string | null
  isDemoMode?: boolean
  onPickLocalSeeds?: () => void | Promise<string[] | void>
  onRemoveLocalSeed?: (filePath: string) => void
  onFindSimilar?: (params: {
    materialIds: string[]
    referencePaths: string[]
    limit: number
    queries: string[]
    hideCreated?: boolean
  }) => void | Promise<void>
  onCancelSimilar?: () => void | Promise<void>
  onResetSimilar?: () => void
  onRefreshCandidateDedup?: () => void
  onGoSettings?: () => void
  onRetrySearch?: () => void
  onSearchKeyword: (keyword: string) => void | Promise<void>
  onParseUrl: (url: string) => void | Promise<void>
  onAddCandidateToPool: (candidateId: string) => void
  onStartPoolCrawl: (id: string) => void
  onRetryCrawl: (id: string) => void
  onSendToWorkbench: (task: CrawlTaskItem) => void
  onManualUpload: (id: string) => void
  onImportLocal?: (categoryId?: string) => void
  onDiscardTask: (id: string) => void
  onRestoreTask: (id: string) => void
  onChangeCollection: (id: string, collection: string, categoryId?: string) => void
  onNotify: (msg: string) => void
}

const MAX_SEEDS = 5

export function AssetsCenterPage({
  candidates,
  similarCandidates = [],
  similarResult = null,
  similarProgress = null,
  isFindingSimilar = false,
  isUploadingSeed = false,
  similarError = null,
  similarErrorCode = null,
  localSeedPaths = [],
  styleProfiles = [],
  hideCreatedVideos = true,
  creationHistory = [],
  isLoadingHistory = false,
  onToggleHideCreated,
  onRefreshHistory,
  onRemoveHistory,
  onJumpToProject,
  crawlTasks,
  categories = [],
  isSearchingCandidates = false,
  isParsingUrl = false,
  candidateError = null,
  isDemoMode = false,
  onPickLocalSeeds,
  onRemoveLocalSeed,
  onFindSimilar,
  onCancelSimilar,
  onResetSimilar,
  onRefreshCandidateDedup,
  onGoSettings,
  onRetrySearch,
  onSearchKeyword,
  onParseUrl,
  onAddCandidateToPool,
  onStartPoolCrawl,
  onRetryCrawl,
  onSendToWorkbench,
  onManualUpload,
  onImportLocal,
  onDiscardTask,
  onRestoreTask,
  onChangeCollection,
  onNotify,
}: AssetsCenterPageProps) {
  const [activeTab, setActiveTab] = React.useState('discover')
  const [discoverMode, setDiscoverMode] = React.useState<'similar' | 'manual'>('similar')
  const [selectedSeedKeys, setSelectedSeedKeys] = React.useState<string[]>([])
  const [userEditedSelection, setUserEditedSelection] = React.useState(false)
  const [showHistoryPanel, setShowHistoryPanel] = React.useState(false)
  const lastSearchOptsRef = React.useRef<{ limit: number; queries: string[] }>({
    limit: 10,
    queries: [],
  })

  const seeds = React.useMemo(
    () => collectProjectSimilarSeeds(crawlTasks, styleProfiles, localSeedPaths),
    [crawlTasks, styleProfiles, localSeedPaths]
  )
  const usableSeeds = React.useMemo(() => seeds.filter((s) => !s.disabled), [seeds])

  // Auto-preselect ONLY real usable project seeds (up to 5) until the user manually edits selection.
  // Also prune removed/disabled keys and auto-select newly uploaded local seed videos.
  React.useEffect(() => {
    const validKeys = new Set(usableSeeds.map((s) => s.key))
    setSelectedSeedKeys((prev) => {
      const kept = prev.filter((k) => validKeys.has(k))
      if (!userEditedSelection) {
        return usableSeeds.slice(0, MAX_SEEDS).map((s) => s.key)
      }
      // Keep user selection; auto-include newly picked local seeds if under cap
      const next = [...kept]
      for (const s of usableSeeds) {
        if (s.source === 'local' && !next.includes(s.key) && next.length < MAX_SEEDS) {
          next.push(s.key)
        }
      }
      return next
    })
  }, [usableSeeds, userEditedSelection])

  const handleToggleSeed = (key: string) => {
    const target = usableSeeds.find((s) => s.key === key)
    if (!target) return
    setUserEditedSelection(true)
    setSelectedSeedKeys((prev) => {
      if (prev.includes(key)) {
        return prev.filter((k) => k !== key)
      }
      if (prev.length >= MAX_SEEDS) {
        onNotify(`每次最多选择 ${MAX_SEEDS} 条种子视频`)
        return prev
      }
      return [...prev, key]
    })
  }

  const handleSelectDefaultSeeds = () => {
    setUserEditedSelection(true)
    setSelectedSeedKeys(usableSeeds.slice(0, MAX_SEEDS).map((s) => s.key))
  }

  const handleClearSeeds = () => {
    setUserEditedSelection(true)
    setSelectedSeedKeys([])
  }

  const handlePickSeedsAndSelect = async () => {
    if (!onPickLocalSeeds) return
    const importedIds = await onPickLocalSeeds()
    if (Array.isArray(importedIds) && importedIds.length > 0) {
      setUserEditedSelection(true)
      setSelectedSeedKeys((prev) => {
        const usableSet = new Set(usableSeeds.map((s) => s.key))
        const next: string[] = []
        for (const id of importedIds) {
          const k = `mat:${id}`
          if (!next.includes(k)) next.push(k)
        }
        for (const k of prev) {
          if (usableSet.has(k) && !next.includes(k) && next.length < MAX_SEEDS) {
            next.push(k)
          }
        }
        return next.slice(0, MAX_SEEDS)
      })
    }
  }

  const handleRunSimilarSearch = (opts: {
    limit: number
    queries: string[]
    hideCreated?: boolean
  }) => {
    lastSearchOptsRef.current = { limit: opts.limit, queries: opts.queries }
    const selectedSet = new Set(selectedSeedKeys)
    const chosen = usableSeeds.filter((s) => selectedSet.has(s.key))
    const materialIds = chosen
      .filter((s) => s.source === 'material' && s.materialId)
      .map((s) => s.materialId as string)
    const referencePaths = chosen
      .filter((s) => s.source !== 'material')
      .map((s) => s.filePath)
    if (materialIds.length === 0 && referencePaths.length === 0) {
      onNotify(NO_REAL_SEED_VIDEO_MSG)
      return
    }
    if (onFindSimilar) {
      void onFindSimilar({
        materialIds,
        referencePaths,
        limit: opts.limit,
        queries: opts.queries,
        ...(opts.hideCreated !== undefined ? { hideCreated: opts.hideCreated } : {}),
      })
    }
  }

  const handleRetrySimilar = () => {
    handleRunSimilarSearch(lastSearchOptsRef.current)
  }

  const discoverCount =
    discoverMode === 'similar' ? similarCandidates.length : candidates.length

  return (
    <div className="mx-auto max-w-[1440px] space-y-5">
      <div>
        <h1 className="text-[30px] font-bold tracking-tight text-[#173342]">素材中心</h1>
        <p className="mt-1 text-sm text-[#5a7280]">
          从项目已有视频与风格参考样本出发，发现相似 YouTube 视频并推荐；仅获取画面元数据，不自动下载或抓取源站字幕/文案
        </p>
      </div>

      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v ?? 'discover')} className="space-y-4">
        <TabsList>
          <TabsTrigger value="discover" className="px-4">
            <Compass className="h-4 w-4" />
            素材发现
            <Badge variant="neutral" className="ml-1 px-1.5 py-0 text-[10px] tabular-nums">
              {discoverCount}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="pool" className="px-4">
            <FolderOpen className="h-4 w-4" />
            素材池
            <Badge variant="default" className="ml-1 px-1.5 py-0 text-[10px] tabular-nums">
              {crawlTasks.length}
            </Badge>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="discover" className="space-y-4">
          <Tabs
            value={discoverMode}
            onValueChange={(v) => setDiscoverMode(v === 'manual' ? 'manual' : 'similar')}
            className="space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <TabsList>
                <TabsTrigger value="similar" className="px-4">
                  <Sparkles className="h-4 w-4" />
                  相似视频推荐
                  <Badge variant="default" className="ml-1 px-1.5 py-0 text-[10px] tabular-nums">
                    {similarCandidates.length}
                  </Badge>
                </TabsTrigger>
                <TabsTrigger value="manual" className="px-4">
                  <Search className="h-4 w-4" />
                  手动搜索/链接
                  <Badge variant="neutral" className="ml-1 px-1.5 py-0 text-[10px] tabular-nums">
                    {candidates.length}
                  </Badge>
                </TabsTrigger>
              </TabsList>
              <span className="text-xs text-[#617981]">
                {discoverMode === 'similar'
                  ? '主推荐流程：基于项目素材与参考样本自动找相似'
                  : '次要入口：按关键词或指定 YouTube 链接手动补充'}
              </span>
            </div>

            <TabsContent value="similar" className="space-y-4">
              <SimilarVideoFinderCard
                seeds={seeds}
                selectedSeedKeys={selectedSeedKeys}
                isSearching={isFindingSimilar}
                isUploadingSeed={isUploadingSeed}
                progress={similarProgress}
                errorMessage={similarError}
                errorCode={similarErrorCode}
                hideCreatedVideos={hideCreatedVideos}
                createdHistoryCount={creationHistory.length}
                showHistoryPanel={showHistoryPanel}
                onToggleHideCreated={onToggleHideCreated}
                onToggleHistoryPanel={() => {
                  const next = !showHistoryPanel
                  setShowHistoryPanel(next)
                  if (next) void onRefreshHistory?.()
                }}
                onToggleSeed={handleToggleSeed}
                onSelectDefaultSeeds={handleSelectDefaultSeeds}
                onClearSeeds={handleClearSeeds}
                onPickLocalSeeds={handlePickSeedsAndSelect}
                onRemoveLocalSeed={onRemoveLocalSeed ?? (() => {})}
                onSearch={handleRunSimilarSearch}
                onCancel={onCancelSimilar ?? (() => {})}
                onRetry={handleRetrySimilar}
                onGoSettings={onGoSettings}
                onGoManualSearch={() => setDiscoverMode('manual')}
                onGoPool={() => setActiveTab('pool')}
              />
              {showHistoryPanel && (
                <CreationHistoryPanel
                  records={creationHistory}
                  loading={isLoadingHistory}
                  onRemove={onRemoveHistory}
                  onJumpProject={onJumpToProject}
                  onCopy={(_text, label) => onNotify(`已复制${label}`)}
                />
              )}
              <CandidateVideoCard
                mode="similar"
                candidates={similarCandidates}
                similarResult={similarResult}
                loading={isFindingSimilar}
                errorMessage={null}
                onRetry={handleRetrySimilar}
                onResetSimilar={onResetSimilar}
                onShowCreatedCandidates={() => {
                  void onToggleHideCreated?.(false)
                  handleRunSimilarSearch({
                    ...lastSearchOptsRef.current,
                    hideCreated: false,
                  })
                }}
                onRefresh={() => {
                  onRefreshCandidateDedup?.()
                  onNotify('已刷新推荐候选列表与去重状态')
                }}
                onAddToPool={onAddCandidateToPool}
                onSwitchToPool={() => setActiveTab('pool')}
              />
            </TabsContent>

            <TabsContent value="manual" className="space-y-4">
              <SourceInputCards
                onSearchKeyword={onSearchKeyword}
                onParseUrl={onParseUrl}
                searching={isSearchingCandidates}
                parsing={isParsingUrl}
                isDemoMode={isDemoMode}
              />
              <CandidateVideoCard
                mode="manual"
                candidates={candidates}
                loading={isSearchingCandidates}
                errorMessage={candidateError}
                onRetry={onRetrySearch}
                onRefresh={() => {
                  onRefreshCandidateDedup?.()
                  onNotify('已刷新候选视频列表与去重状态')
                }}
                onAddToPool={onAddCandidateToPool}
                onSwitchToPool={() => setActiveTab('pool')}
              />
            </TabsContent>
          </Tabs>
        </TabsContent>

        <TabsContent value="pool" className="space-y-4">
          <CrawlTaskList
            tasks={crawlTasks}
            categories={categories}
            onStartCrawl={onStartPoolCrawl}
            onRetry={onRetryCrawl}
            onSendToWorkbench={onSendToWorkbench}
            onManualUpload={onManualUpload}
            onImportLocal={onImportLocal}
            onDiscard={onDiscardTask}
            onRestore={onRestoreTask}
            onChangeCollection={onChangeCollection}
          />
        </TabsContent>
      </Tabs>
    </div>
  )
}
