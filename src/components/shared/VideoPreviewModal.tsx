import * as React from 'react'
import { AlertTriangle, Clock, ExternalLink, Film, Loader2, RotateCcw } from 'lucide-react'
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui'
import { resolveMediaSrc } from '@/lib/media'
import { tauriApi } from '@/lib/tauriBridge'
import { formatDurationMmSs } from '@/lib/tauriMappers'
import {
  formatVideoPlaybackError,
  pickPreviewStreamUrls,
  validateLocalPreviewPath,
  type VideoPreviewTarget,
} from '@/lib/videoPreview'

interface VideoPreviewModalProps {
  target: VideoPreviewTarget | null
  onClose: () => void
  onNotify?: (msg: string, tone?: 'success' | 'info' | 'error') => void
}

export function VideoPreviewModal({ target, onClose, onNotify }: VideoPreviewModalProps) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null)
  const [resolvedUrl, setResolvedUrl] = React.useState<string>('')
  const [activeSourceKind, setActiveSourceKind] = React.useState<'local' | 'proxy' | 'direct'>('local')
  const [fallbackUrl, setFallbackUrl] = React.useState<string | null>(null)
  const [triedFallback, setTriedFallback] = React.useState(false)
  const [resolvedDurationLabel, setResolvedDurationLabel] = React.useState<string | null>(null)
  const [resolvedQualityLabel, setResolvedQualityLabel] = React.useState<string | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = React.useState(0)

  const releaseVideo = React.useCallback(() => {
    const el = videoRef.current
    if (!el) return
    try {
      el.pause()
      el.removeAttribute('src')
      el.load()
    } catch {
      // ignore teardown errors
    }
  }, [])

  React.useEffect(() => {
    if (!target) {
      releaseVideo()
      setResolvedUrl('')
      setFallbackUrl(null)
      setTriedFallback(false)
      setActiveSourceKind('local')
      setResolvedDurationLabel(null)
      setResolvedQualityLabel(null)
      setLoading(false)
      setErrorMessage(null)
      return
    }

    let cancelled = false
    setResolvedUrl('')
    setFallbackUrl(null)
    setTriedFallback(false)
    setResolvedDurationLabel(target.durationLabel ?? null)
    setResolvedQualityLabel(null)
    setErrorMessage(null)

    if (target.kind === 'local') {
      const check = validateLocalPreviewPath(target.filePath)
      if (!check.ok || !target.filePath) {
        setLoading(false)
        setErrorMessage(check.reason ?? '未关联本地视频文件，无法播放')
        return
      }
      const nextSrc = resolveMediaSrc(target.filePath)
      if (!nextSrc) {
        setLoading(false)
        setErrorMessage('无法解析本地视频播放地址')
        return
      }
      setActiveSourceKind('local')
      setLoading(false)
      setResolvedUrl(nextSrc)
      return () => {
        cancelled = true
        releaseVideo()
      }
    }

    // YouTube candidate: resolve local loopback proxy URL + fallback HTTPS stream via Rust -> sidecar POST /preview
    setLoading(true)
    tauriApi
      .resolveCandidatePreview({
        videoId: target.videoId,
        sourceUrl: target.sourceUrl,
        maxHeight: 720,
      })
      .then((res) => {
        if (cancelled) return
        const choice = pickPreviewStreamUrls(res)
        if (!choice) {
          setErrorMessage('预览服务返回了无效的视频流地址（仅允许本地代理流或 HTTPS 直链）')
          setLoading(false)
          return
        }
        setActiveSourceKind(choice.primaryKind)
        setFallbackUrl(choice.fallbackUrl)
        setTriedFallback(false)
        setResolvedUrl(choice.primaryUrl)
        if (typeof res.durationSec === 'number' && Number.isFinite(res.durationSec) && res.durationSec > 0) {
          setResolvedDurationLabel(formatDurationMmSs(res.durationSec))
        }
        if (res.height) {
          setResolvedQualityLabel(`${res.height}p${res.ext ? ` · ${res.ext.toUpperCase()}` : ''}`)
        }
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        setErrorMessage(formatVideoPlaybackError(err, 'youtube'))
        setLoading(false)
      })

    return () => {
      cancelled = true
      releaseVideo()
    }
  }, [target, reloadNonce, releaseVideo])

  const handleOpenExternal = async () => {
    if (!target || target.kind !== 'youtube') return
    try {
      await tauriApi.openExternalUrl(target.sourceUrl)
    } catch (err) {
      onNotify?.(formatVideoPlaybackError(err, 'youtube'), 'error')
    }
  }

  const handleVideoElementError = () => {
    if (!target) return
    // If local proxy stream fails once and a direct HTTPS URL exists, automatically fall back once.
    if (target.kind === 'youtube' && activeSourceKind === 'proxy' && fallbackUrl && !triedFallback) {
      setTriedFallback(true)
      setActiveSourceKind('direct')
      setLoading(true)
      setResolvedUrl(fallbackUrl)
      return
    }
    const mediaErr = videoRef.current?.error
    const sourceLabel =
      activeSourceKind === 'proxy'
        ? '本地代理流'
        : activeSourceKind === 'direct'
          ? triedFallback
            ? '本地代理流与 HTTPS 直链均'
            : 'HTTPS 直链'
          : '本地视频'
    if (mediaErr) {
      const codeHint =
        mediaErr.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
          ? '浏览器/WebView 不支持该视频编码或地址不可访问'
          : mediaErr.code === MediaError.MEDIA_ERR_NETWORK
            ? '网络读取视频流失败或直链已过期'
            : mediaErr.code === MediaError.MEDIA_ERR_DECODE
              ? '视频解码失败，文件可能损坏或编码不受支持'
              : '视频播放出错'
      setErrorMessage(
        target.kind === 'youtube'
          ? `${sourceLabel}播放失败：${codeHint}，可重试或在浏览器打开`
          : codeHint
      )
    } else {
      setErrorMessage(
        target.kind === 'youtube'
          ? `${sourceLabel}加载失败，可点击重试或在浏览器打开`
          : '无法播放该本地视频文件，请确认文件存在且编码受支持'
      )
    }
    setLoading(false)
  }

  const posterSrc =
    target?.thumbnail && target.thumbnail.trim() ? resolveMediaSrc(target.thumbnail) : undefined

  return (
    <Dialog
      open={Boolean(target)}
      onOpenChange={(open) => {
        if (!open) {
          releaseVideo()
          onClose()
        }
      }}
    >
      <DialogContent className="max-w-4xl overflow-hidden p-5">
        <DialogHeader className="pr-8">
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle className="flex min-w-0 items-center gap-2 text-base font-bold text-[#173342]">
              <Film className="h-4 w-4 shrink-0 text-[#0a7c6b]" />
              <span className="truncate">{target?.title ?? '视频预览'}</span>
            </DialogTitle>
            {target && (
              <Badge variant={target.kind === 'youtube' ? 'info' : 'default'} className="text-[10px]">
                {target.kind === 'youtube' ? 'YouTube 在线预览' : '本地项目视频'}
              </Badge>
            )}
            {resolvedQualityLabel && (
              <Badge variant="neutral" className="text-[10px] tabular-nums">
                {resolvedQualityLabel}
              </Badge>
            )}
            {target?.kind === 'local' && target.isDemo && (
              <Badge variant="warning" className="text-[10px]">
                示例素材
              </Badge>
            )}
          </div>
          <DialogDescription className="flex flex-wrap items-center gap-3 text-xs text-[#617981]">
            {resolvedDurationLabel && (
              <span className="inline-flex items-center gap-1 tabular-nums">
                <Clock className="h-3 w-3" />
                {resolvedDurationLabel}
              </span>
            )}
            {target?.subtitle && <span className="truncate">{target.subtitle}</span>}
          </DialogDescription>
        </DialogHeader>

        <div className="relative mt-3 aspect-video w-full overflow-hidden rounded-2xl bg-[#0f2029]">
          {loading && !errorMessage && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-[#0f2029]/90 px-6 text-center text-white">
              <Loader2 className="h-7 w-7 animate-spin text-[#34d1b8]" />
              <div className="text-sm font-medium">正在解析视频流…</div>
              <div className="text-[11px] text-white/65">
                {target?.kind === 'youtube' ? '通过本地引擎获取带音轨播放直链（通常需 2–8 秒）' : '正在加载本地视频'}
              </div>
            </div>
          )}

          {errorMessage && (
            <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-[#0f2029]/95 px-6 text-center text-white">
              <AlertTriangle className="h-8 w-8 text-[#f2b84b]" />
              <div className="max-w-lg text-sm font-medium leading-relaxed">{errorMessage}</div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {target?.kind === 'youtube' && (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setReloadNonce((n) => n + 1)}
                      className="border-white/25 bg-white/10 text-white hover:bg-white/20 hover:text-white"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      重试解析
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void handleOpenExternal()}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      在浏览器打开
                    </Button>
                  </>
                )}
              </div>
            </div>
          )}

          {resolvedUrl && !errorMessage && (
            <video
              key={resolvedUrl}
              ref={videoRef}
              src={resolvedUrl}
              poster={posterSrc}
              controls
              autoPlay
              playsInline
              preload="auto"
              onLoadedData={() => setLoading(false)}
              onError={handleVideoElementError}
              className="h-full w-full bg-black object-contain"
            />
          )}
        </div>

        {target?.kind === 'youtube' && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[#617981]">
            <span className="truncate">{target.sourceUrl}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleOpenExternal()}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              在浏览器打开
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
