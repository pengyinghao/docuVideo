import * as React from 'react'
import {
  Activity,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  History,
  Info,
  Sparkles,
} from 'lucide-react'
import { Badge, Button, Card } from '@/components/ui'
import { StyleRadarChart } from '@/components/charts'
import { PageBanner } from '@/components/shared/PageBanner'
import { mapStyleProfileToRadar } from '@/lib/tauriMappers'
import type { StyleProfile } from '@/lib/tauriBindings'

interface TrainingResultPageProps {
  profile: StyleProfile | null
  styleProfiles: StyleProfile[]
  onSelectProfile: (profile: StyleProfile) => void
  onBackToTraining: () => void
  onApplyToProject: () => void
}

function fmtSec(val: unknown): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '—'
  return `${val.toFixed(1)} s`
}

function fmtPct(val: unknown): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '—'
  return `${Math.round(val * 100)}%`
}

function fmtNum(val: unknown, suffix = ''): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '—'
  return `${Number.isInteger(val) ? val : val.toFixed(2)}${suffix}`
}

export function TrainingResultPage({
  profile,
  styleProfiles,
  onSelectProfile,
  onBackToTraining,
  onApplyToProject,
}: TrainingResultPageProps) {
  const [showHistory, setShowHistory] = React.useState(false)

  const activeProfile = React.useMemo(
    () => styleProfiles.find((p) => p.status === 'published') ?? styleProfiles[0] ?? null,
    [styleProfiles]
  )
  const displayProfile = profile ?? activeProfile
  const archivedProfiles = React.useMemo(
    () =>
      styleProfiles
        .filter((p) => p.id !== activeProfile?.id)
        .sort((a, b) => b.version - a.version),
    [styleProfiles, activeProfile?.id]
  )

  const previousProfile = React.useMemo(() => {
    if (!displayProfile) return null
    return styleProfiles.find((p) => p.version < displayProfile.version) ?? null
  }, [displayProfile, styleProfiles])

  const radarData = React.useMemo(() => {
    if (!displayProfile) return []
    return mapStyleProfileToRadar(displayProfile, previousProfile)
  }, [displayProfile, previousProfile])

  if (!displayProfile) {
    return (
      <div className="mx-auto max-w-[1440px] space-y-5">
        <Card className="flex flex-col items-center justify-center gap-3 py-16 text-center">
          <Sparkles className="h-10 w-10 text-[#8fb4a7]" />
          <h1 className="text-xl font-bold text-[#173342]">暂无风格训练结果</h1>
          <p className="max-w-md text-sm text-[#5a7280]">
            请先前往「风格训练」页面选择 1–50 条训练参考视频并运行分析，完成后自动生效为当前项目风格档案。
          </p>
          <Button onClick={onBackToTraining}>
            <ArrowLeft className="h-4 w-4" />
            前往选择参考视频
          </Button>
        </Card>
      </div>
    )
  }

  const isViewingActive = !activeProfile || displayProfile.id === activeProfile.id
  const confidencePct = Math.round(Math.max(0, Math.min(1, displayProfile.confidence)) * 100)
  const isAsr = displayProfile.engine.includes('faster-whisper')
  const features = displayProfile.features ?? {}
  const videos = Array.isArray(features.videos) ? features.videos : []
  const sampleStats = features.sampleTextStats

  return (
    <div className="mx-auto max-w-[1440px] space-y-5">
      <PageBanner className="px-6 py-5">
        <div className="flex items-center gap-4">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--primary)] text-white shadow-[0_8px_20px_rgba(10,124,107,0.28)]">
            <CheckCircle2 className="h-7 w-7" />
          </span>
          <div>
            <h1 className="flex flex-wrap items-baseline gap-2 text-[28px] font-bold tracking-tight text-[#173342]">
              <span>{isViewingActive ? '当前生效风格' : '历史风格档案'}</span>
              <span className="font-normal text-[#6f8994]">|</span>
              <span>v{displayProfile.version}</span>
              <span className="text-lg font-medium text-[#3c5663]">置信度</span>
              <span className="text-[32px] font-bold text-[var(--primary)] tabular-nums">
                {confidencePct}%
              </span>
            </h1>
            <p className="mt-1 text-sm text-[#46616e]">
              基于 {displayProfile.sourceVideos.length} 条训练参考视频分析 · {displayProfile.createdAt}
              {isViewingActive && ' · 无需人工评分，后续文案与配音自动应用'}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant={isViewingActive ? 'default' : 'neutral'}
            className="px-3 py-1 text-xs"
          >
            {isViewingActive ? '已自动生效' : '历史版本'}
          </Badge>
          <Badge variant={isAsr ? 'default' : 'warning'} className="gap-1 px-3 py-1 text-xs">
            <Cpu className="h-3.5 w-3.5" />
            {isAsr ? '启发式 + faster-whisper ASR' : 'FFmpeg 离线启发式'}
          </Badge>
          {displayProfile.fallbackCodes.length > 0 && (
            <Badge variant="neutral" className="text-[11px]">
              回退：{displayProfile.fallbackCodes.join(', ')}
            </Badge>
          )}
        </div>
      </PageBanner>

      {!isViewingActive && activeProfile && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#cde4db] bg-[#f4fbf8] px-4 py-2.5 text-xs text-[#35515e]">
          <span>
            正在查看历史归档版本 <strong>v{displayProfile.version}</strong>；当前实际生效的是最新版本{' '}
            <strong>v{activeProfile.version}</strong>。
          </span>
          <Button size="sm" variant="outline" onClick={() => onSelectProfile(activeProfile)}>
            切回当前生效 (v{activeProfile.version})
          </Button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Card 1: Scores & Radar */}
        <Card className="p-5 lg:col-span-4">
          <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-[#173342]">
            <Sparkles className="h-4 w-4 text-[#0e9f8a]" />
            维度得分（0–100）
          </h2>
          <StyleRadarChart data={radarData} />
          <div className="mt-3 space-y-2 border-t border-[#edf5f1] pt-3 text-xs">
            {radarData.map((d) => (
              <div
                key={d.label}
                className="flex items-center justify-between rounded-lg bg-[#f6fcf9] px-3 py-2"
              >
                <span className="font-medium text-[#46616e]">{d.label}</span>
                <span className="font-bold text-[#173342] tabular-nums">
                  {d.available ? `${d.current} 分` : '无数据（缺失）'}
                  {previousProfile && d.available && (
                    <span className="ml-2 text-[10px] font-normal text-[#617981]">
                      上版 {d.previous}
                    </span>
                  )}
                </span>
              </div>
            ))}
          </div>
        </Card>

        {/* Card 2: Extracted features */}
        <Card className="p-5 lg:col-span-4">
          <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-[#173342]">
            <Activity className="h-4 w-4 text-[#0e9f8a]" />
            提取特征摘要
          </h2>
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <div className="rounded-xl bg-[#f6fcf9] p-3">
              <div className="text-[#617981]">总时长</div>
              <div className="mt-0.5 text-base font-bold text-[#173342] tabular-nums">
                {fmtSec(features.durationSec)}
              </div>
            </div>
            <div className="rounded-xl bg-[#f6fcf9] p-3">
              <div className="text-[#617981]">切点 / 镜头数</div>
              <div className="mt-0.5 text-base font-bold text-[#173342] tabular-nums">
                {fmtNum(features.cutCount)} / {fmtNum(features.shotCount)}
              </div>
            </div>
            <div className="rounded-xl bg-[#f6fcf9] p-3">
              <div className="text-[#617981]">平均镜头时长</div>
              <div className="mt-0.5 text-base font-bold text-[#173342] tabular-nums">
                {fmtSec(features.avgShotDurationSec)}
              </div>
            </div>
            <div className="rounded-xl bg-[#f6fcf9] p-3">
              <div className="text-[#617981]">音频活跃 / 静音比</div>
              <div className="mt-0.5 text-base font-bold text-[#173342] tabular-nums">
                {fmtPct(features.activeAudioRatio)} / {fmtPct(features.silenceRatio)}
              </div>
            </div>
            <div className="rounded-xl bg-[#f6fcf9] p-3">
              <div className="text-[#617981]">口播字速（字/秒）</div>
              <div className="mt-0.5 text-base font-bold text-[#173342] tabular-nums">
                {fmtNum(features.speechCharsPerSec, ' 字/s')}
              </div>
            </div>
            <div className="rounded-xl bg-[#f6fcf9] p-3">
              <div className="text-[#617981]">语音覆盖率</div>
              <div className="mt-0.5 text-base font-bold text-[#173342] tabular-nums">
                {fmtPct(features.speechCoverageRatio)}
              </div>
            </div>
          </div>

          {sampleStats && (
            <div className="mt-3 rounded-xl border border-[#dcece5] bg-[#fbfefd] p-3 text-xs">
              <div className="font-semibold text-[#173342]">解说样本文本统计</div>
              <div className="mt-1 flex flex-wrap gap-3 text-[#5a7280] tabular-nums">
                <span>总字数：{sampleStats.charCount}</span>
                <span>句数：{sampleStats.sentenceCount}</span>
                <span>平均句长：{fmtNum(sampleStats.avgSentenceChars, ' 字')}</span>
              </div>
            </div>
          )}

          {videos.length > 0 && (
            <div className="mt-3 space-y-1.5 border-t border-[#edf5f1] pt-3">
              <div className="text-xs font-semibold text-[#173342]">逐片分析明细</div>
              <div className="max-h-40 space-y-1.5 overflow-y-auto">
                {videos.map((v, idx) => (
                  <div
                    key={v.path ?? idx}
                    className="rounded-lg border border-[#e5f1eb] bg-white px-2.5 py-2 text-[11px]"
                  >
                    <div className="truncate font-medium text-[#173342]">
                      #{idx + 1} {(v.path ?? '').split(/[\\/]/).pop() || '参考视频'}
                    </div>
                    <div className="mt-0.5 flex flex-wrap gap-2 text-[#5a7280] tabular-nums">
                      <span>{fmtSec(v.durationSec)}</span>
                      <span>切点 {fmtNum(v.cutCount)}</span>
                      <span>均长 {fmtSec(v.avgShotDurationSec)}</span>
                      <span>{v.hasAudioTrack ? `字速 ${fmtNum(v.speechCharsPerSec)}` : '无音轨'}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>

        {/* Card 3: Notes & collapsible archived history */}
        <Card className="flex flex-col justify-between p-5 lg:col-span-4">
          <div className="space-y-3">
            <h2 className="flex items-center gap-2 text-base font-bold text-[#173342]">
              <Info className="h-4 w-4 text-[#0e9f8a]" />
              引擎说明与自动生效状态
            </h2>
            <div className="rounded-xl border border-[#b7e2d4] bg-[#f2fbf7] p-3 text-xs leading-relaxed text-[#0b6b5c]">
              新训练完成的风格档案会自动覆盖旧版本并立即生效，无需人工星级评分或发布审批。
            </div>
            {displayProfile.notes.length > 0 ? (
              <ul className="space-y-2 text-xs leading-relaxed text-[#46616e]">
                {displayProfile.notes.map((note) => (
                  <li key={note} className="rounded-xl bg-[#f4faf7] p-3">
                    {note}
                  </li>
                ))}
              </ul>
            ) : (
              <div className="text-xs text-[#7a929e]">暂无额外说明。</div>
            )}
          </div>

          {archivedProfiles.length > 0 && (
            <div className="mt-4 space-y-2 border-t border-[#edf5f1] pt-3">
              <button
                type="button"
                onClick={() => setShowHistory((v) => !v)}
                className="flex min-h-[32px] w-full cursor-pointer items-center justify-between text-[12.5px] font-semibold text-[#46616e] hover:text-[#173342]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <History className="h-3.5 w-3.5 text-[#0e9f8a]" />
                  历史版本（{archivedProfiles.length}）
                </span>
                {showHistory ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </button>
              {showHistory && (
                <div className="max-h-40 space-y-1.5 overflow-y-auto pt-1">
                  {archivedProfiles.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onSelectProfile(p)}
                      className={`flex w-full cursor-pointer items-center justify-between rounded-xl border px-3 py-2 text-left text-xs ${
                        p.id === displayProfile.id
                          ? 'border-[#0e9f8a] bg-[#edf9f4]'
                          : 'border-[#e3efe9] bg-[#f9fdfb] hover:border-[#b7dfd2]'
                      }`}
                    >
                      <span className="flex items-center gap-1.5 font-semibold text-[#173342]">
                        v{p.version}
                        <Badge variant="neutral" className="px-1.5 py-0 text-[9px]">
                          历史
                        </Badge>
                      </span>
                      <span className="font-mono text-[#0b6b5c] tabular-nums">
                        {Math.round(p.confidence * 100)}%
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </Card>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
        <Button
          variant="pill"
          size="default"
          onClick={onApplyToProject}
          className="min-w-[160px]"
        >
          <CheckCircle2 className="h-4 w-4" />
          返回分类总览
        </Button>
        <Button variant="pillOutline" size="default" onClick={onBackToTraining} className="min-w-[144px]">
          <ArrowLeft className="h-4 w-4" />
          返回重新训练
        </Button>
      </div>
    </div>
  )
}
