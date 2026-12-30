import * as React from 'react'
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ClipboardCheck,
  RotateCcw,
  Save,
  Send,
  Star,
} from 'lucide-react'
import { Badge, Button, Card, Input } from '@/components/ui'
import {
  evaluateStylePublishEligibilityClient,
  STYLE_MANUAL_DIMENSIONS,
  STYLE_STATUS_LABELS,
} from '@/lib/tauriMappers'
import type { StyleManualScores, StyleProfile } from '@/lib/tauriBindings'

interface StyleManualReviewCardProps {
  profile: StyleProfile
  onSaveScores: (
    profileId: string,
    scores: StyleManualScores,
    reviewer: string,
    notes: string
  ) => Promise<void> | void
  onPublish: (profileId: string) => Promise<void> | void
  onArchive?: (profileId: string) => Promise<void> | void
  onRollback?: (profileId: string) => Promise<void> | void
}

export function StyleManualReviewCard({
  profile,
  onSaveScores,
  onPublish,
  onArchive,
  onRollback,
}: StyleManualReviewCardProps) {
  const [scores, setScores] = React.useState<StyleManualScores>(profile.manualScores ?? {})
  const [reviewer, setReviewer] = React.useState(profile.reviewer ?? '')
  const [notes, setNotes] = React.useState(profile.reviewNotes ?? '')
  const [saving, setSaving] = React.useState(false)
  const [acting, setActing] = React.useState(false)

  React.useEffect(() => {
    setScores(profile.manualScores ?? {})
    setReviewer(profile.reviewer ?? '')
    setNotes(profile.reviewNotes ?? '')
  }, [profile.id, profile.reviewedAt])

  const status = profile.status ?? 'draft'
  const eligibility = React.useMemo(
    () => evaluateStylePublishEligibilityClient(scores, profile),
    [scores, profile]
  )

  const handleSave = async () => {
    if (saving) return
    setSaving(true)
    try {
      await Promise.resolve(onSaveScores(profile.id, scores, reviewer.trim(), notes.trim()))
    } finally {
      setSaving(false)
    }
  }

  const handlePublish = async () => {
    if (acting || !eligibility.canPublish) return
    setActing(true)
    try {
      // Save latest edits first so server-side gate validates exact scores on screen
      await Promise.resolve(onSaveScores(profile.id, scores, reviewer.trim(), notes.trim()))
      await Promise.resolve(onPublish(profile.id))
    } finally {
      setActing(false)
    }
  }

  const handleArchive = async () => {
    if (!onArchive || acting) return
    setActing(true)
    try {
      await Promise.resolve(onArchive(profile.id))
    } finally {
      setActing(false)
    }
  }

  const handleRollback = async () => {
    if (!onRollback || acting) return
    setActing(true)
    try {
      await Promise.resolve(onRollback(profile.id))
    } finally {
      setActing(false)
    }
  }

  return (
    <Card className="space-y-4 border-[#cde4db] p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ClipboardCheck className="h-4 w-4 text-[#0e9f8a]" />
          <h2 className="text-base font-bold text-[#173342]">人工复核与发布门禁（v{profile.version}）</h2>
          <Badge
            variant={
              status === 'published' ? 'default' : status === 'archived' ? 'neutral' : 'warning'
            }
            className="text-[10px]"
          >
            {STYLE_STATUS_LABELS[status]}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
          <span className="rounded-lg bg-[#f4faf7] px-2.5 py-1 text-[#35515e]">
            均分：<strong>{eligibility.averageScore !== null ? eligibility.averageScore.toFixed(2) : '—'}</strong> / 4.0+
          </span>
          <span className="rounded-lg bg-[#f4faf7] px-2.5 py-1 text-[#35515e]">
            最低：<strong>{eligibility.minScore !== null ? eligibility.minScore.toFixed(1) : '—'}</strong> / 3+
          </span>
          <span className="rounded-lg bg-[#f4faf7] px-2.5 py-1 text-[#35515e]">
            样本：<strong>{eligibility.sampleCount}</strong> / {eligibility.minSamplesRequired}+
          </span>
        </div>
      </div>

      <p className="text-xs text-[#5a7280]">
        按规范（docs/04）：新训练结果默认保存为<strong>草稿</strong>，不会自动注入文案或配音。须至少 3 个样本（每段 30–90s）、五维人工均分 ≥ 4 且单项 ≥ 3 方可发布生效。
      </p>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-5">
        {STYLE_MANUAL_DIMENSIONS.map((dim) => {
          const val = scores[dim.key] ?? 0
          return (
            <div key={dim.key} className="space-y-1.5 rounded-xl border border-[#e3efe9] bg-[#f9fdfb] p-3">
              <div className="flex items-center justify-between text-xs font-semibold text-[#173342]">
                <span>{dim.label}</span>
                <span className="font-mono text-[#0b6b5c] tabular-nums">
                  {val >= 1 ? `${val} 分` : '未评'}
                </span>
              </div>
              <div className="flex items-center gap-1">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    onClick={() => setScores((prev) => ({ ...prev, [dim.key]: star }))}
                    aria-label={`${dim.label}评${star}分`}
                    className={`cursor-pointer rounded p-0.5 transition-colors ${
                      star <= val ? 'text-[#e09c14]' : 'text-[#cbd9d4] hover:text-[#e0c078]'
                    }`}
                  >
                    <Star className={`h-4 w-4 ${star <= val ? 'fill-current' : ''}`} />
                  </button>
                ))}
              </div>
              <p className="text-[10px] leading-snug text-[#7a929e]">{dim.hint}</p>
            </div>
          )
        })}
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor="style-reviewer" className="text-xs font-semibold text-[#46616e]">
            评审人
          </label>
          <Input
            id="style-reviewer"
            value={reviewer}
            onChange={(e) => setReviewer(e.target.value)}
            placeholder="输入评审人姓名或角色"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="style-review-notes" className="text-xs font-semibold text-[#46616e]">
            评审备注
          </label>
          <Input
            id="style-review-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="记录校对意见、样本授权情况或回退原因"
          />
        </div>
      </div>

      {eligibility.blockers.length > 0 ? (
        <div className="space-y-1 rounded-xl border border-[#f2d69f] bg-[#fffaf0] px-3.5 py-2.5 text-xs text-[#7c4d03]">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-3.5 w-3.5 text-[#c97e0a]" />
            暂不可发布（阻断原因）
          </div>
          <ul className="list-disc space-y-0.5 pl-5 text-[11px]">
            {eligibility.blockers.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="flex items-center gap-2 rounded-xl border border-[#b7e2d4] bg-[#f2fbf7] px-3.5 py-2.5 text-xs font-medium text-[#0b6b5c]">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          已满足全部发布条件，可发布此版本并立即作为当前项目唯一生效风格档案。
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-[#edf5f1] pt-3">
        <Button variant="outline" size="sm" disabled={saving || acting} onClick={() => void handleSave()}>
          <Save className="h-3.5 w-3.5" />
          {saving ? '保存中...' : '保存草稿评分'}
        </Button>

        {status !== 'published' && (
          <Button
            size="sm"
            disabled={!eligibility.canPublish || acting || saving}
            onClick={() => void handlePublish()}
          >
            <Send className="h-3.5 w-3.5" />
            发布并设为生效
          </Button>
        )}

        {status === 'archived' && profile.publishedAt && onRollback && (
          <Button
            variant="secondary"
            size="sm"
            disabled={acting}
            onClick={() => void handleRollback()}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            回滚到此已发布版本
          </Button>
        )}

        {status === 'published' && onArchive && (
          <Button
            variant="outline"
            size="sm"
            disabled={acting}
            onClick={() => void handleArchive()}
          >
            <Archive className="h-3.5 w-3.5" />
            下线归档
          </Button>
        )}
      </div>
    </Card>
  )
}
