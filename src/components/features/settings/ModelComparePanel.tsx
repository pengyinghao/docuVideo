import * as React from 'react'
import {
  ArrowLeftRight,
  Check,
  Clock,
  Loader2,
  Play,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { Badge, Button, Card, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui'
import {
  assessModelHardwareFit,
  inferModelTier,
  isModelReadyStatus,
  modelDiskBytes,
  type ActiveModelByRole,
} from '@/lib/modelDiscovery'
import type { ModelCompareResult } from '@/lib/tauriBindings'
import { formatBytes } from '@/lib/tauriMappers'
import type { LocalModelItem } from '@/types/app'

interface ReferenceVideoOption {
  id: string
  title: string
  filePath: string
}

interface ModelComparePanelProps {
  models: LocalModelItem[]
  activeByRole: ActiveModelByRole
  totalMemoryGb?: number | null
  referenceVideos?: ReferenceVideoOption[]
  comparing?: boolean
  compareResult?: ModelCompareResult | null
  onCompare?: (params: {
    role: 'vlm' | 'llm'
    modelA: string
    modelB: string
    samplePath?: string | null
    sampleText?: string | null
  }) => void | Promise<void>
  onSwitchAndUninstallOld?: (
    switchTargets: Array<{ role: 'vlm' | 'llm' | 'asr'; modelId: string }>,
    oldModelIds: string[]
  ) => void
  onSelectActiveModel?: (role: 'vlm' | 'llm' | 'asr', modelId: string) => void
  onDeleteModel?: (modelId: string) => void
  onGoDiscover?: () => void
}

const DEFAULT_LLM_SAMPLE =
  '画面：修车师傅在露天车间拆下重型卡车断裂的后桥轴头，用氧焊加热并敲出卡死的轴承，油污满手但动作利落。'

export function ModelComparePanel({
  models,
  activeByRole,
  totalMemoryGb,
  referenceVideos = [],
  comparing = false,
  compareResult = null,
  onCompare,
  onSwitchAndUninstallOld,
  onSelectActiveModel,
  onDeleteModel,
  onGoDiscover,
}: ModelComparePanelProps) {
  const [role, setRole] = React.useState<'vlm' | 'llm'>('vlm')
  const [samplePath, setSamplePath] = React.useState<string>('')
  const [sampleText, setSampleText] = React.useState<string>(DEFAULT_LLM_SAMPLE)

  const installedForRole = React.useMemo(
    () =>
      models.filter(
        (m) =>
          m.role === role.toUpperCase() &&
          isModelReadyStatus(m.status) &&
          Boolean(m.ollamaModel)
      ),
    [models, role]
  )

  const activeId = role === 'vlm' ? activeByRole.VLM : activeByRole.LLM
  const defaultModelA = React.useMemo(() => {
    return (
      installedForRole.find((m) => m.id === activeId || m.active)?.id ??
      installedForRole[0]?.id ??
      ''
    )
  }, [installedForRole, activeId])

  const defaultModelB = React.useMemo(() => {
    return installedForRole.find((m) => m.id !== defaultModelA)?.id ?? ''
  }, [installedForRole, defaultModelA])

  const [modelAId, setModelAId] = React.useState<string>(defaultModelA)
  const [modelBId, setModelBId] = React.useState<string>(defaultModelB)

  React.useEffect(() => {
    if (!installedForRole.some((m) => m.id === modelAId)) {
      setModelAId(defaultModelA)
    }
  }, [installedForRole, modelAId, defaultModelA])

  React.useEffect(() => {
    if (!installedForRole.some((m) => m.id === modelBId) || modelBId === modelAId) {
      setModelBId(installedForRole.find((m) => m.id !== modelAId)?.id ?? '')
    }
  }, [installedForRole, modelBId, modelAId])

  React.useEffect(() => {
    if (!samplePath && referenceVideos.length > 0) {
      setSamplePath(referenceVideos[0].filePath)
    }
  }, [referenceVideos, samplePath])

  const modelA = installedForRole.find((m) => m.id === modelAId) ?? null
  const modelB = installedForRole.find((m) => m.id === modelBId) ?? null
  const fitA = modelA ? assessModelHardwareFit(modelA, totalMemoryGb) : null
  const fitB = modelB ? assessModelHardwareFit(modelB, totalMemoryGb) : null
  const hasTwoModels = Boolean(modelA && modelB && modelA.id !== modelB.id)
  const isModelBActive = Boolean(modelB && (modelB.active || modelB.id === activeId))

  const activeResult =
    compareResult &&
    compareResult.role === role &&
    modelA &&
    modelB &&
    compareResult.modelA.modelId === modelA.id &&
    compareResult.modelB.modelId === modelB.id
      ? compareResult
      : null

  return (
    <Card className="space-y-3.5 border-[#d6ebe2] bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <ArrowLeftRight className="h-4 w-4 text-[#0e9f8a]" />
          <h3 className="text-sm font-bold text-[#173342]">双模型并排对比与真机试跑</h3>
          <Badge variant="neutral" className="px-2 py-0 text-[10px]">
            满意再切换 · 随时回退
          </Badge>
        </div>

        <div className="inline-flex items-center gap-1 rounded-lg bg-[#f1f8f5] p-1">
          {(['vlm', 'llm'] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRole(r)}
              className={`h-[28px] cursor-pointer rounded-md px-3 text-[12px] font-medium transition-colors ${
                role === r
                  ? 'bg-white text-[#0c6658] shadow-xs'
                  : 'text-[#55727d] hover:text-[#173342]'
              }`}
            >
              {r === 'vlm' ? 'VLM 画面理解' : 'LLM 文案润色'}
            </button>
          ))}
        </div>
      </div>

      {!hasTwoModels ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-[#cde2d8] bg-[#f8fcfa] px-4 py-4 text-xs text-[#55727d]">
          <div className="space-y-0.5">
            <div className="font-semibold text-[#173342]">
              当前 {role === 'vlm' ? 'VLM 画面理解' : 'LLM 文案润色'} 已安装 {installedForRole.length} 个模型
            </div>
            <div>
              下载或拉取第二个模型后，即可在此并排对比参数、真实画面理解效果与耗时，满意再一键替换并卸载旧版。
            </div>
          </div>
          {onGoDiscover && (
            <Button size="sm" variant="secondary" onClick={onGoDiscover}>
              <Sparkles className="h-3.5 w-3.5" />
              去联网发现与拉取
            </Button>
          )}
        </div>
      ) : (
        <>
          {/* Model A vs Model B selectors */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="space-y-2 rounded-xl border border-[#dfede7] bg-[#f8fcfa] p-3">
              <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[#46616e]">
                <span>模型 A（对比基准）</span>
                {modelA && (modelA.active || modelA.id === activeId) && (
                  <Badge variant="default" className="px-1.5 py-0 text-[10px]">
                    当前主力
                  </Badge>
                )}
              </div>
              <Select value={modelAId} onValueChange={(v) => { if (v) setModelAId(v) }}>
                <SelectTrigger size="small" className="bg-white">
                  <SelectValue placeholder="选择模型 A">
                    {modelA?.name ?? '选择模型 A'}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {installedForRole.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {modelA && fitA && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#5a7280] tabular-nums">
                  <span>体积：{formatBytes(modelDiskBytes(modelA))}</span>
                  <span>档位：T{inferModelTier(modelA)}</span>
                  <Badge
                    variant={fitA.level === 'recommended' ? 'default' : fitA.level === 'heavy' ? 'warning' : 'danger'}
                    className="px-1.5 py-0 text-[10px]"
                  >
                    {fitA.label}
                  </Badge>
                </div>
              )}
            </div>

            <div className="space-y-2 rounded-xl border border-[#c6e7dc] bg-[#f3fbf8] p-3">
              <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[#0b6b5c]">
                <span>模型 B（候选替换）</span>
                {isModelBActive && (
                  <Badge variant="default" className="px-1.5 py-0 text-[10px]">
                    当前主力
                  </Badge>
                )}
              </div>
              <Select value={modelBId} onValueChange={(v) => { if (v) setModelBId(v) }}>
                <SelectTrigger size="small" className="bg-white">
                  <SelectValue placeholder="选择模型 B">
                    {modelB?.name ?? '选择模型 B'}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {installedForRole
                    .filter((m) => m.id !== modelAId)
                    .map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              {modelB && fitB && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#5a7280] tabular-nums">
                  <span>体积：{formatBytes(modelDiskBytes(modelB))}</span>
                  <span>档位：T{inferModelTier(modelB)}</span>
                  <Badge
                    variant={fitB.level === 'recommended' ? 'default' : fitB.level === 'heavy' ? 'warning' : 'danger'}
                    className="px-1.5 py-0 text-[10px]"
                  >
                    {fitB.label}
                  </Badge>
                </div>
              )}
            </div>
          </div>

          {/* Sample selector + Run live comparison */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#e6f0ec] bg-[#fafdfc] p-2.5">
            {role === 'vlm' ? (
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="shrink-0 text-xs font-medium text-[#46616e]">试跑画面样本：</span>
                {referenceVideos.length > 0 ? (
                  <Select value={samplePath || '__builtin__'} onValueChange={(v) => setSamplePath(!v || v === '__builtin__' ? '' : v)}>
                    <SelectTrigger size="small" className="max-w-[360px] bg-white">
                      <SelectValue placeholder="选择项目参考视频帧">
                        {referenceVideos.find((v) => v.filePath === samplePath)?.title ?? '内置标准测试画面'}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {referenceVideos.map((v) => (
                        <SelectItem key={v.id} value={v.filePath}>
                          {v.title}
                        </SelectItem>
                      ))}
                      <SelectItem value="__builtin__">内置标准测试画面</SelectItem>
                    </SelectContent>
                  </Select>
                ) : (
                  <span className="text-xs text-[#617981]">将使用内置测试画面（上传参考视频后可抽真实帧对比）</span>
                )}
              </div>
            ) : (
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="shrink-0 text-xs font-medium text-[#46616e]">试跑文案输入：</span>
                <Input
                  value={sampleText}
                  onChange={(e) => setSampleText(e.target.value)}
                  size="small"
                  className="flex-1 bg-white"
                  placeholder="输入一段画面描述，对比两个模型的中文解说风格"
                />
              </div>
            )}
            <Button
              size="sm"
              disabled={comparing || !modelA || !modelB}
              onClick={() => {
                if (!modelA || !modelB) return
                void onCompare?.({
                  role,
                  modelA: modelA.id,
                  modelB: modelB.id,
                  samplePath: role === 'vlm' ? samplePath || null : null,
                  sampleText: role === 'llm' ? sampleText : null,
                })
              }}
            >
              {comparing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              {comparing ? '正在依次真机试跑…' : '真机试跑对比'}
            </Button>
          </div>

          {/* Live side-by-side output */}
          {activeResult && (
            <div className="space-y-2">
              <div className="text-[11px] text-[#5a7280]">
                试跑样本：{activeResult.sampleLabel}（按顺序单槽运行，避免两模型同时占内存）
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {[activeResult.modelA, activeResult.modelB].map((side, idx) => (
                  <div
                    key={side.modelId}
                    className={`space-y-1.5 rounded-xl border p-3 text-xs ${
                      idx === 1 ? 'border-[#bfe3d6] bg-[#f4fcf9]' : 'border-[#e2ece8] bg-[#fafdfc]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-bold text-[#173342]">{side.name}</span>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-white px-2 py-0.5 text-[11px] font-semibold text-[#0b6b5c] tabular-nums ring-1 ring-[#dcece5]">
                        <Clock className="h-3 w-3" />
                        {(side.elapsedMs / 1000).toFixed(2)}s
                      </span>
                    </div>
                    {side.error ? (
                      <div className="rounded-lg bg-[#fff2f2] p-2 text-[11px] text-[#b33838]">
                        运行失败：{side.error}
                      </div>
                    ) : (
                      <div className="max-h-44 overflow-y-auto whitespace-pre-wrap rounded-lg bg-white p-2.5 text-[12px] leading-relaxed text-[#253f4b] ring-1 ring-[#e8f0ed]">
                        {side.output || '（无输出）'}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Decision bar: replace & uninstall old / replace keep old / keep current & remove B */}
          {modelA && modelB && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#ebf3ef] pt-2.5">
              <span className="text-[11px] text-[#5a7280]">
                满意再切换，可随时切回或清理旧版
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {!isModelBActive ? (
                  <>
                    <Button
                      size="sm"
                      variant={inferModelTier(modelB) >= inferModelTier(modelA) ? 'default' : 'outline'}
                      onClick={() =>
                        onSwitchAndUninstallOld?.(
                          [{ role, modelId: modelB.id }],
                          [modelA.id]
                        )
                      }
                    >
                      <Check className="h-3.5 w-3.5" />
                      换用模型 B 并卸载 A（省 {formatBytes(modelDiskBytes(modelA))}）
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => onSelectActiveModel?.(role, modelB.id)}
                    >
                      仅切换（保留 A）
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-[#a04133] hover:bg-[#fff1ef] hover:text-[#b33838]"
                      onClick={() => onDeleteModel?.(modelB.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      不替换，卸载 B
                    </Button>
                  </>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-[#a04133] hover:bg-[#fff1ef]"
                    onClick={() => onDeleteModel?.(modelA.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    卸载旧版 A（省 {formatBytes(modelDiskBytes(modelA))}）
                  </Button>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </Card>
  )
}
