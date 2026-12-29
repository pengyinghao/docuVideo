import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui'
import type { ReferenceVideo } from '@/types/app'

export function ScoreDetailDialog({
  video,
  onClose,
}: {
  video: ReferenceVideo | null
  onClose: () => void
}) {
  return (
    <Dialog open={Boolean(video)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>参考视频评分详情</DialogTitle>
          <DialogDescription>{video?.title}</DialogDescription>
        </DialogHeader>
        {video && (
          <div className="mt-4 space-y-3 text-sm">
            <div className="flex items-center justify-between rounded-xl bg-[#f4faf7] p-3.5">
              <span className="text-[#5a7280]">综合匹配评分</span>
              <span className="text-xl font-bold text-[#0e9f8a] tabular-nums">
                {video.score} 分
              </span>
            </div>
            <p className="leading-relaxed text-[#46616e]">{video.reason}</p>
          </div>
        )}
        <DialogFooter>
          <DialogClose render={<Button variant="default" />}>知道了</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function VersionRollbackDialog({
  open,
  onOpenChange,
  onRollback,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onRollback: (version: string) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>选择回滚风格版本</DialogTitle>
          <DialogDescription>
            回滚后将立即切换当前分类的解说词与镜头压缩偏好，不会删除已有成片。
          </DialogDescription>
        </DialogHeader>
        <div className="mt-4 space-y-2.5">
          {[
            { version: 'v2', date: '12-24 16:40', confidence: '88%', note: '偏重硬核机械特写，叙事节奏适中' },
            { version: 'v1', date: '12-18 11:20', confidence: '81%', note: '初始纪实解说模板' },
          ].map((item) => (
            <div
              key={item.version}
              className="flex items-center justify-between rounded-xl border border-[#ddebe4] bg-[#f8fcfb] p-3.5"
            >
              <div>
                <div className="font-semibold text-[#173342]">
                  风格档案 {item.version}{' '}
                  <span className="ml-1.5 text-xs font-normal text-[#0e9f8a]">
                    置信度 {item.confidence}
                  </span>
                </div>
                <div className="mt-0.5 text-xs text-[#617981]">
                  {item.date} · {item.note}
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  onRollback(item.version)
                  onOpenChange(false)
                }}
              >
                回滚至此
              </Button>
            </div>
          ))}
        </div>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>取消</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
