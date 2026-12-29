import * as React from 'react'
import { Compass, FolderOpen } from 'lucide-react'
import { Badge, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui'
import { SourceInputCards } from '@/components/features/assets/SourceInputCards'
import { CandidateVideoCard } from '@/components/features/assets/CandidateVideoCard'
import { CrawlTaskList } from '@/components/features/assets/CrawlTaskList'
import type { CandidateVideoItem, CategoryItem, CrawlTaskItem } from '@/types/app'

interface AssetsCenterPageProps {
  candidates: CandidateVideoItem[]
  crawlTasks: CrawlTaskItem[]
  categories?: CategoryItem[]
  isSearchingCandidates?: boolean
  isParsingUrl?: boolean
  candidateError?: string | null
  isDemoMode?: boolean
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

export function AssetsCenterPage({
  candidates,
  crawlTasks,
  categories = [],
  isSearchingCandidates = false,
  isParsingUrl = false,
  candidateError = null,
  isDemoMode = false,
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

  return (
    <div className="mx-auto max-w-[1440px] space-y-5">
      <div>
        <h1 className="text-[30px] font-bold tracking-tight text-[#173342]">素材中心</h1>
        <p className="mt-1 text-sm text-[#5a7280]">
          发现并筛选 YouTube 长视频，仅获取纯视频画面加入素材池，不抓取源站字幕/文案
        </p>
      </div>

      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v ?? 'discover')} className="space-y-4">
        <TabsList>
          <TabsTrigger value="discover" className="px-4">
            <Compass className="h-4 w-4" />
            素材发现
            <Badge variant="neutral" className="ml-1 px-1.5 py-0 text-[10px] tabular-nums">
              {candidates.length}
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
          <SourceInputCards
            onSearchKeyword={onSearchKeyword}
            onParseUrl={onParseUrl}
            searching={isSearchingCandidates}
            parsing={isParsingUrl}
            isDemoMode={isDemoMode}
          />
          <CandidateVideoCard
            candidates={candidates}
            loading={isSearchingCandidates}
            errorMessage={candidateError}
            onRetry={onRetrySearch}
            onRefresh={() => onNotify('已刷新候选视频列表与去重状态')}
            onAddToPool={onAddCandidateToPool}
            onSwitchToPool={() => setActiveTab('pool')}
          />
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
