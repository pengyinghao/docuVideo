import * as React from 'react'
import {
  Activity,
  ArrowLeft,
  CheckCircle2,
  Cpu,
  History,
  Info,
  Sparkles,
} from 'lucide-react'
import { Badge, Button, Card } from '@/components/ui'
import { StyleRadarChart } from '@/components/charts'
import { PageBanner } from '@/components/shared/PageBanner'
import { StyleManualReviewCard } from '@/components/features/style/StyleManualReviewCard'
import { mapStyleProfileToRadar, STYLE_STATUS_LABELS } from '@/lib/tauriMappers'
import type { StyleManualScores, StyleProfile } from '@/lib/tauriBindings'

interface TrainingResultPageProps {
  profile: StyleProfile | null
  styleProfiles: StyleProfile[]
  onSelectProfile: (profile: StyleProfile) => void
  onSaveScores?: (
    profileId: string,
    scores: StyleManualScores,
    reviewer: string,
    notes: string
  ) => Promise<void> | void
  onPublishProfile?: (profileId: string) => Promise<void> | void
  onArchiveProfile?: (profileId: string) => Promise<void> | void
  onRollbackProfile?: (profileId: string) => Promise<void> | void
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
  onSaveScores,
  onPublishProfile,
  onArchiveProfile,
  onRollbackProfile,
  onBackToTraining,
  onApplyToProject,
}: TrainingResultPageProps) {
  const previousProfile = React.useMemo(() => {
    if (!profile) return null
    return styleProfiles.find((p) => p.version < profile.version) ?? null
  }, [profile, styleProfiles])

  const radarData = React.useMemo(() => {
    if (!profile) return []
    return mapStyleProfileToRadar(profile, previousProfile)
  }, [profile, previousProfile])

  if (!profile) {
    return (
      <div className="mx-auto max-w-[1440px] space-y-5">
        <Card className="flex flex-col items-center justify-center gap-3 py-16 text-center">
          <Sparkles className="h-10 w-10 text-[#8fb4a7]" />
          <h1 className="text-xl font-bold text-[#173342]">暂无风格训练结果</h1>
          <p className="max-w-md text-sm text-[#5a7280]">
            请先前往「风格训练」页面选择 1–10 条本地参考视频并运行分析，结果将自动保存至 SQLite 并支持版本回溯。
          </p>
          <Button onClick={onBackToTraining}>
            <ArrowLeft className="h-4 w-4" />
            前往选择参考视频
          </Button>
        </Card>
      </div>
    )
  }

  const confidencePct = Math.round(Math.max(0, Math.min(1, profile.confidence)) * 100)
  const isAsr = profile.engine.includes('faster-whisper')
  const features = profile.features ?? {}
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
              <span>训练结果</span>
              <span className="font-normal text-[#6f8994]">|</span>
              <span>风格档案 v{profile.version}</span>
              <span className="text-lg font-medium text-[#3c5663]">置信度</span>
              <span className="text-[32px] font-bold text-[var(--primary)] tabular-nums">
                {confidencePct}%
              </span>
            </h1>
            <p className="mt-1 text-sm text-[#46616e]">
              基于 {profile.sourceVideos.length} 条参考视频真实分析 · {profile.createdAt}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant={
              (profile.status ?? 'draft') === 'published'
                ? 'default'
                : (profile.status ?? 'draft') === 'archived'
                  ? 'neutral'
                  : 'warning'
            }
            className="px-3 py-1 text-xs"
          >
            {STYLE_STATUS_LABELS[profile.status ?? 'draft']}
          </Badge>
          <Badge variant={isAsr ? 'default' : 'warning'} className="gap-1 px-3 py-1 text-xs">
            <Cpu className="h-3.5 w-3.5" />
            {isAsr ? '启发式 + faster-whisper ASR' : 'FFmpeg 离线启发式'}
          </Badge>
          {profile.fallbackCodes.length > 0 && (
            <Badge variant="neutral" className="text-[11px]">
              回退：{profile.fallbackCodes.join(', ')}
            </Badge>
          )}
        </div>
      </PageBanner>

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

        {/* Card 3: Notes & Version history */}
        <Card className="flex flex-col justify-between p-5 lg:col-span-4">
          <div className="space-y-3">
            <h2 className="flex items-center gap-2 text-base font-bold text-[#173342]">
              <Info className="h-4 w-4 text-[#0e9f8a]" />
              引擎说明与限制
            </h2>
            {profile.notes.length > 0 ? (
              <ul className="space-y-2 text-xs leading-relaxed text-[#46616e]">
                {profile.notes.map((note) => (
                  <li key={note} className="rounded-xl bg-[#f4faf7] p-3">
                    {note}
                  </li>
                ))}
              </ul>
            ) : (
              <div className="text-xs text-[#7a929e]">暂无额外说明。</div>
            )}
          </div>

          <div className="mt-4 space-y-2 border-t border-[#edf5f1] pt-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#173342]">
              <History className="h-3.5 w-3.5 text-[#0e9f8a]" />
              风格档案历史（SQLite）
            </div>
            <div className="max-h-40 space-y-1.5 overflow-y-auto">
              {styleProfiles.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onSelectProfile(p)}
                  className={`flex w-full cursor-pointer items-center justify-between rounded-xl border px-3 py-2 text-left text-xs ${
                    p.id === profile.id
                      ? 'border-[#0e9f8a] bg-[#edf9f4]'
                      : 'border-[#e3efe9] bg-[#f9fdfb] hover:border-[#b7dfd2]'
                  }`}
                >
                  <span className="flex items-center gap-1.5 font-semibold text-[#173342]">
                    v{p.version}
                    <Badge
                      variant={
                        (p.status ?? 'draft') === 'published'
                          ? 'default'
                          : (p.status ?? 'draft') === 'archived'
                            ? 'neutral'
                            : 'warning'
                      }
                      className="px-1.5 py-0 text-[9px]"
                    >
                      {p.status === 'published'
                        ? '已发布'
                        : p.status === 'archived'
                          ? '归档'
                          : '草稿'}
                    </Badge>
                  </span>
                  <span className="font-mono text-[#0b6b5c] tabular-nums">
                    {Math.round(p.confidence * 100)}%
                  </span>
                </button>
              ))}
            </div>
          </div>
        </Card>
      </div>

      {onSaveScores && onPublishProfile && (
        <StyleManualReviewCard
          profile={profile}
          onSaveScores={onSaveScores}
          onPublish={onPublishProfile}
          onArchive={onArchiveProfile}
          onRollback={onRollbackProfile}
        />
      )}

      <div className="flex flex-wrap items-center justify-center gap-4 pt-2">
        <Button
          variant="pill"
          size="lg"
          onClick={onApplyToProject}
          className="min-w-[180px]"
        >
          <CheckCircle2 className="h-4 w-4" />
          返回分类总览
        </Button>
        <Button variant="pillOutline" size="lg" onClick={onBackToTraining} className="min-w-[160px]">
          <ArrowLeft className="h-4 w-4" />
          返回重新训练
        </Button>
      </div>
    </div>
  )
}
