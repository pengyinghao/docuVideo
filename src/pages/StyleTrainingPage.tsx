import * as React from 'react'
import {
  AlertTriangle,
  Check,
  Download,
  FileVideo,
  History,
  Lightbulb,
  Loader2,
  Play,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { Badge, Button, Card, Progress } from '@/components/ui'
import { ConfidenceRing, StyleRadarChart } from '@/components/charts'
import { PageBanner } from '@/components/shared/PageBanner'
import { mapStyleProfileToRadar, STYLE_STATUS_LABELS } from '@/lib/tauriMappers'
import type { StyleProfile, StyleProgressEvent } from '@/lib/tauriBindings'
import type { ReferenceVideo } from '@/types/app'

interface StyleTrainingPageProps {
  projectName: string
  isTauri: boolean
  selectedVideoPaths: string[]
  referenceVideos: ReferenceVideo[]
  latestProfile: StyleProfile | null
  styleProfiles: StyleProfile[]
  isTraining: boolean
  trainingProgress: StyleProgressEvent | null
  trainingError: string | null
  trainingErrorCode?: string | null
  onPickReferenceVideos: () => Promise<void>
  onRemoveVideoPath: (path: string) => void
  onToggleVideo: (id: string, included: boolean) => void
  onStartTraining: (sampleText: string) => Promise<void>
  onViewLatestResult: () => void
  onSelectHistoryProfile: (profile: StyleProfile) => void
  onGoSettings: () => void
  onApplyToProject: () => void
}

function engineBadgeLabel(engine: string): string {
  if (engine.includes('faster-whisper')) return '启发式 + faster-whisper ASR'
  return 'FFmpeg 离线启发式'
}

export function StyleTrainingPage({
  projectName,
  isTauri,
  selectedVideoPaths,
  referenceVideos,
  latestProfile,
  styleProfiles,
  isTraining,
  trainingProgress,
  trainingError,
  trainingErrorCode,
  onPickReferenceVideos,
  onRemoveVideoPath,
  onToggleVideo,
  onStartTraining,
  onViewLatestResult,
  onSelectHistoryProfile,
  onGoSettings,
  onApplyToProject: _onApplyToProject,
}: StyleTrainingPageProps) {
  const [sampleText, setSampleText] = React.useState('')

  const previousProfile = React.useMemo(() => {
    if (!latestProfile) return null
    return styleProfiles.find((p) => p.version < latestProfile.version) ?? null
  }, [latestProfile, styleProfiles])

  const radarData = React.useMemo(() => {
    if (!latestProfile) return null
    return mapStyleProfileToRadar(latestProfile, previousProfile)
  }, [latestProfile, previousProfile])

  const confidencePct = latestProfile
    ? Math.round(Math.max(0, Math.min(1, latestProfile.confidence)) * 100)
    : 0

  const canStart = isTauri
    ? selectedVideoPaths.length > 0 && !isTraining
    : referenceVideos.some((v) => v.included) && !isTraining

  return (
    <div className="mx-auto max-w-[1440px] space-y-5">
      <PageBanner className="justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-[28px] font-bold tracking-tight text-[#173342]">
              {projectName} <span className="mx-1.5 font-normal text-[#8aa3ad]">|</span> 风格分析训练
            </h1>
            {latestProfile ? (
              <>
                <Badge variant="default" className="text-xs tabular-nums">
                  v{latestProfile.version}
                </Badge>
                <Badge
                  variant={
                    (latestProfile.status ?? 'draft') === 'published'
                      ? 'default'
                      : (latestProfile.status ?? 'draft') === 'archived'
                        ? 'neutral'
                        : 'warning'
                  }
                  className="text-xs"
                >
                  {STYLE_STATUS_LABELS[latestProfile.status ?? 'draft']}
                </Badge>
              </>
            ) : (
              <Badge variant="neutral" className="text-xs">
                尚未训练
              </Badge>
            )}
            {isTauri ? null : (
              <Badge variant="warning" className="text-[10px]">
                需桌面环境运行
              </Badge>
            )}
          </div>
          <p className="mt-1.5 text-sm text-[#5a7280]">
            从本地选择 1–10 条参考视频，调用 sidecar `pipeline.style` 提取镜头节奏、口播速度与音频活跃度特征
          </p>
        </div>
        {latestProfile && (
          <Button variant="outline" size="sm" onClick={onViewLatestResult}>
            查看最新报告 (v{latestProfile.version})
          </Button>
        )}
      </PageBanner>

      {trainingError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#f2c6c6] bg-[#fff5f5] px-4 py-3 text-xs text-[#b33838]"
        >
          <div className="flex min-w-0 items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{trainingError}</span>
          </div>
          {trainingErrorCode === 'MODEL_MISSING' && (
            <Button size="sm" onClick={onGoSettings}>
              <Download className="h-3.5 w-3.5" />
              前往下载模型
            </Button>
          )}
        </div>
      )}

      {isTraining && (
        <Card className="space-y-2 border-[#b7e2d4] bg-[#f4fbf8] p-4">
          <div className="flex items-center justify-between text-xs font-semibold text-[#173342]">
            <span className="inline-flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin text-[#0e9f8a]" />
              {trainingProgress?.message || '正在分析参考视频风格特征…'}
            </span>
            <span className="tabular-nums text-[#0b6b5c]">
              {trainingProgress?.progress ?? 5}%
            </span>
          </div>
          <Progress value={trainingProgress?.progress ?? 5} trackClassName="h-2" />
        </Card>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Reference video picker */}
        <Card className="flex flex-col p-5 lg:col-span-4">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-base font-bold text-[#173342]">
              <FileVideo className="h-4 w-4 text-[#0a7c6b]" />
              <span>参考视频样本</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-[var(--ink-subtle)] tabular-nums">
                {isTauri ? `${selectedVideoPaths.length}/10` : `${referenceVideos.length} 条`}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void onPickReferenceVideos()}
                disabled={isTraining}
              >
                <Plus className="h-3.5 w-3.5" />
                选择本地视频
              </Button>
            </div>
          </div>

          {isTauri ? (
            selectedVideoPaths.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[#cde2d8] bg-[#f8fcfa] px-4 py-10 text-center">
                <FileVideo className="h-8 w-8 text-[#8fb4a7]" />
                <div className="text-sm font-semibold text-[#173342]">尚未选择参考视频</div>
                <p className="text-xs text-[#617981]">
                  点击右上角「选择本地视频」，将通过系统原生对话框选取并复制到应用受控目录进行分析。
                </p>
              </div>
            ) : (
              <div className="flex flex-1 flex-col gap-2.5">
                {selectedVideoPaths.map((p) => {
                  const fileName = p.split(/[\\/]/).pop() || p
                  return (
                    <div
                      key={p}
                      className="flex items-center justify-between gap-2 rounded-xl border border-[#e3efe9] bg-[#f9fdfb] px-3 py-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-[#173342]" title={fileName}>
                          {fileName}
                        </div>
                        <div className="truncate font-mono text-[10px] text-[#7a929e]" title={p}>
                          {p}
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 w-7 shrink-0 p-0 text-[#b33838]"
                        onClick={() => onRemoveVideoPath(p)}
                        disabled={isTraining}
                        aria-label={`移除 ${fileName}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  )
                })}
              </div>
            )
          ) : (
            <div className="flex flex-1 flex-col gap-2.5">
              {referenceVideos.map((v) => (
                <label
                  key={v.id}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-[#e3efe9] bg-[#f9fdfb] px-3 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-[#173342]">{v.title}</div>
                    <div className="text-[10px] text-[#7a929e]">{v.duration}</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={v.included}
                    onChange={(e) => onToggleVideo(v.id, e.target.checked)}
                    className="h-4 w-4 accent-[#0e9f8a]"
                  />
                </label>
              ))}
            </div>
          )}

          <div className="mt-4 space-y-1.5 border-t border-[#edf5f1] pt-3.5">
            <label
              htmlFor="style-sample-text"
              className="text-xs font-semibold text-[#46616e]"
            >
              可选解说样本文本（仅统计句长，不会回传原文）
            </label>
            <textarea
              id="style-sample-text"
              value={sampleText}
              onChange={(e) => setSampleText(e.target.value)}
              maxLength={20000}
              rows={3}
              placeholder="粘贴 1 段代表性的解说文稿，可统计平均句长与字数..."
              className="w-full rounded-xl border border-[#d6e7df] bg-white px-3 py-2 text-xs text-[#173342] outline-none focus:border-[#0e9f8a]"
            />
          </div>
        </Card>

        {/* Middle: Real radar profile */}
        <Card className="flex flex-col p-5 lg:col-span-4">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-2 text-base font-bold text-[#173342]">
              <Sparkles className="h-4 w-4 text-[#0e9f8a]" />
              <span>风格维度雷达</span>
            </div>
            {latestProfile && (
              <Badge variant="info" className="text-[10px]">
                {engineBadgeLabel(latestProfile.engine)}
              </Badge>
            )}
          </div>

          {radarData ? (
            <>
              <div className="my-2 flex flex-1 items-center justify-center">
                <StyleRadarChart data={radarData} />
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 border-t border-[#edf5f1] pt-3 text-xs">
                {radarData.map((d) => (
                  <div
                    key={d.label}
                    className="flex items-center justify-between rounded-lg bg-[#f6fcf9] px-2.5 py-1.5"
                  >
                    <span className="text-[#5a7280]">{d.label}</span>
                    <span className="font-semibold text-[#173342] tabular-nums">
                      {d.available ? `${d.current} 分` : '缺失'}
                    </span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[#cde2d8] bg-[#f8fcfa] px-4 py-12 text-center">
              <Sparkles className="h-7 w-7 text-[#8fb4a7]" />
              <div className="text-sm font-semibold text-[#173342]">暂无风格分析档案</div>
              <p className="text-xs text-[#617981]">
                选择参考视频并点击「开始训练」，分析完成后将在此展示真实维度得分。
              </p>
            </div>
          )}
        </Card>

        {/* Right: Confidence + History versions */}
        <Card className="flex flex-col justify-between p-5 lg:col-span-4">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="text-base font-bold text-[#173342]">当前风格档案</div>
              {latestProfile && (
                <Badge
                  variant={
                    (latestProfile.status ?? 'draft') === 'published'
                      ? 'default'
                      : (latestProfile.status ?? 'draft') === 'archived'
                        ? 'neutral'
                        : 'warning'
                  }
                  className="text-[10px]"
                >
                  {STYLE_STATUS_LABELS[latestProfile.status ?? 'draft']}
                </Badge>
              )}
            </div>

            {latestProfile ? (
              <>
                <div className="flex items-center justify-around rounded-2xl bg-[#f6fcf9] px-4 py-5">
                  <ConfidenceRing value={confidencePct} size={112} />
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-[#617981]">档案版本</div>
                    <div className="text-3xl font-bold tracking-tight text-[#173342]">
                      v{latestProfile.version}
                    </div>
                    <div className="text-[11px] text-[#5a7280]">
                      分析视频 {latestProfile.sourceVideos.length} 条
                    </div>
                  </div>
                </div>

                {latestProfile.notes.length > 0 && (
                  <ul className="space-y-1.5 text-xs text-[#46616e]">
                    {latestProfile.notes.slice(0, 3).map((note) => (
                      <li key={note} className="rounded-lg bg-[#f4faf7] px-2.5 py-1.5">
                        {note}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              <div className="rounded-2xl bg-[#f6fcf9] p-5 text-center text-xs text-[#617981]">
                完成首次训练后将在此显示置信度、分析引擎与说明。
              </div>
            )}
          </div>

          <div className="mt-5 space-y-2 border-t border-[#edf5f1] pt-4">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#173342]">
              <History className="h-3.5 w-3.5 text-[#0e9f8a]" />
              历史版本（{styleProfiles.length}）
            </div>
            {styleProfiles.length === 0 ? (
              <div className="text-xs text-[#7a929e]">暂无历史版本</div>
            ) : (
              <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
                {styleProfiles.map((prof) => (
                  <button
                    key={prof.id}
                    type="button"
                    onClick={() => onSelectHistoryProfile(prof)}
                    className={`flex w-full cursor-pointer items-center justify-between rounded-xl border px-3 py-2 text-left text-xs transition-colors ${
                      latestProfile?.id === prof.id
                        ? 'border-[#0e9f8a] bg-[#edf9f4]'
                        : 'border-[#e3efe9] bg-[#f9fdfb] hover:border-[#b7dfd2]'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-[#173342]">v{prof.version}</span>
                      <Badge
                        variant={
                          (prof.status ?? 'draft') === 'published'
                            ? 'default'
                            : (prof.status ?? 'draft') === 'archived'
                              ? 'neutral'
                              : 'warning'
                        }
                        className="px-1.5 py-0 text-[9px]"
                      >
                        {prof.status === 'published'
                          ? '已发布'
                          : prof.status === 'archived'
                            ? '归档'
                            : '草稿'}
                      </Badge>
                    </div>
                    <span className="font-mono text-[11px] font-semibold text-[#0b6b5c] tabular-nums">
                      {Math.round(prof.confidence * 100)}%
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </Card>
      </div>

      <Card className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div className="flex items-center gap-2 text-sm text-[#5a7280]">
          <Lightbulb className="h-4 w-4 text-[#0e9f8a]" />
          <span>支持离线 FFmpeg 启发式回退；若本机已安装 faster-whisper，将自动补充口播字速分析</span>
        </div>
        <div className="flex items-center gap-3">
          <Button
            size="lg"
            onClick={() => void onStartTraining(sampleText)}
            disabled={!canStart}
            className="min-w-[144px]"
          >
            {isTraining ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Play className="h-4 w-4 fill-current" />
            )}
            {isTraining ? '分析中...' : '开始训练'}
          </Button>
          <Button
            variant="secondary"
            size="lg"
            onClick={onViewLatestResult}
            disabled={!latestProfile}
            className="min-w-[144px]"
          >
            <Check className="h-4 w-4" />
            {(latestProfile?.status ?? 'draft') === 'published' ? '查看已发布版本' : '人工评分并发布'}
          </Button>
        </div>
      </Card>
    </div>
  )
}
