import { CheckCircle2, GripVertical, Sparkles } from 'lucide-react'
import {
    Button,
    Input,
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui'
import type { VoiceoverSegment } from '@/types/app'

interface CopySegmentRowProps {
    segment: VoiceoverSegment
    isEditing: boolean
    onStartEdit: () => void
    onEndEdit: () => void
    onUpdateText: (text: string) => void
    onRewrite: () => void
    onChangeTone: (tone: string) => void
}

export function CopySegmentRow({
    segment,
    isEditing,
    onStartEdit,
    onEndEdit,
    onUpdateText,
    onRewrite,
    onChangeTone,
}: CopySegmentRowProps) {
    return (
        <div className="flex flex-wrap items-center gap-3 py-3 lg:flex-nowrap">
            <span className="w-4 shrink-0 text-center text-xs font-semibold text-[#7a929e] tabular-nums">
                {segment.index}
            </span>

            <div className="relative h-[56px] w-[96px] shrink-0 overflow-hidden rounded-xl bg-[#e8f3ee] ring-1 ring-[#ddebe4]">
                <img loading="lazy" decoding="async" src={segment.thumbnail} alt={segment.text} className="h-full w-full object-cover" />
                <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white tabular-nums">
                    {segment.timeRange}
                </span>
            </div>

            <div className="min-w-0 flex-1">
                {isEditing ? (
                    <Input
                        value={segment.text}
                        onChange={(e) => onUpdateText(e.target.value)}
                        onBlur={onEndEdit}
                        onKeyDown={(e) => e.key === 'Enter' && onEndEdit()}
                        className="h-8 text-sm font-medium"
                        autoFocus
                    />
                ) : (
                    <button
                        type="button"
                        onClick={onStartEdit}
                        className="block w-full cursor-text truncate text-left text-[14px] font-semibold text-[#173342] hover:text-[#0b6b5c]"
                        title="点击直接编辑文案"
                    >
                        {segment.text}
                    </button>
                )}
                <div className="mt-1 flex items-center gap-2.5 text-xs text-[#7a929e] tabular-nums">
                    <span>
                        共 {segment.text.length} 字 · 预计 {segment.durationSec.toFixed(1)} 秒
                    </span>
                    <span className="inline-flex items-center gap-1 font-medium text-[#0e9f8a]">
                        <CheckCircle2 className="h-3 w-3" />
                        原创性通过
                    </span>
                </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
                <Button variant="secondary" onClick={onRewrite} className="px-3 text-xs">
                    <Sparkles className="h-3.5 w-3.5" />
                    一键重写
                </Button>

                <Select value={segment.tone} onValueChange={(v) => onChangeTone(v ?? segment.tone)}>
                    <SelectTrigger className="min-w-[96px] text-xs">
                        <SelectValue>{segment.tone}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="温暖治愈">温暖治愈</SelectItem>
                        <SelectItem value="轻松舒缓">轻松舒缓</SelectItem>
                        <SelectItem value="娓娓道来">娓娓道来</SelectItem>
                        <SelectItem value="昂扬鼓舞">昂扬鼓舞</SelectItem>
                        <SelectItem value="幽默风趣">幽默风趣</SelectItem>
                    </SelectContent>
                </Select>

                <GripVertical className="h-4 w-4 text-[#a9c2b8]" />
            </div>
        </div>
    )
}
