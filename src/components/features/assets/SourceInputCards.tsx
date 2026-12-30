import * as React from 'react'
import { Info, Link2, Loader2, Search, Youtube } from 'lucide-react'
import { Button, Card, Input } from '@/components/ui'

interface SourceInputCardsProps {
  onSearchKeyword: (keyword: string) => void | Promise<void>
  onParseUrl: (url: string) => void | Promise<void>
  searching?: boolean
  parsing?: boolean
  isDemoMode?: boolean
}

export function SourceInputCards({
  onSearchKeyword,
  onParseUrl,
  searching = false,
  parsing = false,
  isDemoMode = false,
}: SourceInputCardsProps) {
  const [keyword, setKeyword] = React.useState('')
  const [youtubeUrl, setYoutubeUrl] = React.useState('')

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault()
    if (keyword.trim() && !searching) {
      void onSearchKeyword(keyword.trim())
    }
  }

  const handleParse = (e: React.FormEvent) => {
    e.preventDefault()
    if (youtubeUrl.trim() && !parsing) {
      void onParseUrl(youtubeUrl.trim())
      setYoutubeUrl('')
    }
  }

  return (
    <div className="space-y-2.5">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="p-4">
          <div className="mb-2.5 flex items-center justify-between gap-2 text-sm font-semibold text-[#173342]">
            <span className="inline-flex items-center gap-2">
              <Youtube className="h-4 w-4 text-[#e53935]" />
              <span>关键词搜索 YouTube</span>
            </span>
            {isDemoMode && (
              <span className="rounded-full bg-[#fff4e0] px-2 py-0.5 text-[10px] font-medium text-[#b45309]">
                浏览器演示数据
              </span>
            )}
          </div>
          <form onSubmit={handleSearch} className="flex gap-2">
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="输入英文关键词发现 ≥10 分钟长视频，如：heavy truck engine rebuild"
              prefix={<Search />}
              allowClear
              disabled={searching}
              className="flex-1"
            />
            <Button type="submit" className="px-4" disabled={searching || !keyword.trim()}>
              {searching ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Search className="h-3.5 w-3.5" />
              )}
              {searching ? '搜索中' : '搜索'}
            </Button>
          </form>
        </Card>

        <Card className="p-4">
          <div className="mb-2.5 flex items-center gap-2 text-sm font-semibold text-[#173342]">
            <Link2 className="h-4 w-4 text-[#0e9f8a]" />
            <span>粘贴 YouTube 链接（仅抓视频画面）</span>
          </div>
          <form onSubmit={handleParse} className="flex gap-2">
            <Input
              value={youtubeUrl}
              onChange={(e) => setYoutubeUrl(e.target.value)}
              placeholder="粘贴 YouTube 视频 URL，解析后进入候选区"
              prefix={<Link2 />}
              allowClear
              disabled={parsing}
              className="flex-1"
            />
            <Button type="submit" className="px-5" disabled={parsing || !youtubeUrl.trim()}>
              {parsing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {parsing ? '解析中' : '解析'}
            </Button>
          </form>
        </Card>
      </div>

      <div className="flex items-center gap-2 rounded-xl border border-[#d6ebe2] bg-[#f4fbf8] px-3.5 py-2 text-xs text-[#46616e]">
        <Info className="h-3.5 w-3.5 shrink-0 text-[#0e9f8a]" />
        <span>
          此为手动补充入口；主流程请在「相似视频推荐」中基于训练参考视频自动发现。默认仅返回外语且时长 ≥10 分钟的长视频（自动排除中文频道/标题与短视频）；仅获取画面元数据，不下载视频、不抓取源站字幕/文案。
        </span>
      </div>
    </div>
  )
}
