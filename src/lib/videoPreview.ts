import { formatAppError } from './tauriMappers.ts'

export type VideoPreviewTarget =
  | {
      kind: 'local'
      title: string
      filePath?: string | null
      durationLabel?: string
      thumbnail?: string
      subtitle?: string
      isDemo?: boolean
    }
  | {
      kind: 'youtube'
      title: string
      videoId?: string
      sourceUrl: string
      durationLabel?: string
      thumbnail?: string
      subtitle?: string
    }

/**
 * Extracts a clean YouTube video ID from a candidate id (`yt-xxxx`) or watch/short URL.
 */
export function extractYoutubeVideoId(
  sourceUrl?: string | null,
  candidateId?: string | null
): string | undefined {
  const rawId = (candidateId ?? '').trim()
  if (rawId) {
    const stripped = rawId.startsWith('yt-') ? rawId.slice(3) : rawId
    if (/^[A-Za-z0-9_-]{6,20}$/.test(stripped)) {
      return stripped
    }
  }
  const url = (sourceUrl ?? '').trim()
  if (!url) return undefined
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.toLowerCase()
    if (host.includes('youtu.be')) {
      const seg = parsed.pathname.split('/').filter(Boolean)[0]
      if (seg && /^[A-Za-z0-9_-]{6,20}$/.test(seg)) return seg
    }
    const v = parsed.searchParams.get('v')
    if (v && /^[A-Za-z0-9_-]{6,20}$/.test(v)) return v
    const parts = parsed.pathname.split('/').filter(Boolean)
    if (parts.length >= 2 && (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live')) {
      if (/^[A-Za-z0-9_-]{6,20}$/.test(parts[1])) return parts[1]
    }
  } catch {
    // ignore malformed URL
  }
  return undefined
}

/**
 * Checks whether a URL is a strict local sidecar Range streaming proxy URL:
 * `http://127.0.0.1:<port>/preview/stream/<hex>`.
 */
export function isLoopbackPreviewProxyUrl(url?: string | null): boolean {
  const trimmed = (url ?? '').trim()
  if (!trimmed) return false
  const m = trimmed.match(/^http:\/\/127\.0\.0\.1:(\d{1,5})\/preview\/stream\/([0-9a-fA-F]{1,128})$/)
  if (!m) return false
  const port = Number(m[1])
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

/**
 * Checks whether a URL/path is safe to assign to `<video src>`.
 * Allows HTTPS direct streams, loopback sidecar proxy streams, blob/asset URLs, and `/demo/`.
 * Rejects arbitrary external plain `http://` URLs and dangerous schemes.
 */
export function isPlayableStreamUrl(url?: string | null): boolean {
  const trimmed = (url ?? '').trim()
  if (!trimmed) return false
  if (/^(https:|blob:|asset:)/i.test(trimmed)) return true
  if (isLoopbackPreviewProxyUrl(trimmed)) return true
  if (trimmed.startsWith('/demo/')) return true
  return false
}

export interface PreviewPlaybackChoice {
  primaryUrl: string
  primaryKind: 'proxy' | 'direct'
  fallbackUrl: string | null
}

/**
 * Chooses the preferred playback URL from a `/preview` result.
 * Prefers the local loopback Range proxy (`proxyUrl`) when valid, falling back to `streamUrl` (HTTPS).
 */
export function pickPreviewStreamUrls(preview: {
  proxyUrl?: string | null
  streamUrl?: string | null
}): PreviewPlaybackChoice | null {
  const proxy = (preview.proxyUrl ?? '').trim()
  const direct = (preview.streamUrl ?? '').trim()
  const proxyValid = Boolean(proxy) && isLoopbackPreviewProxyUrl(proxy)
  const directValid = Boolean(direct) && /^https:\/\//i.test(direct)

  if (proxyValid) {
    return {
      primaryUrl: proxy,
      primaryKind: 'proxy',
      fallbackUrl: directValid ? direct : null,
    }
  }
  if (directValid) {
    return {
      primaryUrl: direct,
      primaryKind: 'direct',
      fallbackUrl: null,
    }
  }
  return null
}

/**
 * Checks whether a local video file path is present and usable for preview.
 */
export function validateLocalPreviewPath(filePath?: string | null): {
  ok: boolean
  reason?: string
} {
  const trimmed = (filePath ?? '').trim()
  if (!trimmed) {
    return { ok: false, reason: '未关联本地视频文件，无法播放' }
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return { ok: true }
  }
  if (trimmed.startsWith('/demo/')) {
    return { ok: true }
  }
  const normalized = trimmed.replace(/\\/g, '/')
  if (normalized.split('/').includes('..')) {
    return { ok: false, reason: '视频文件路径包含非法跳转，已禁止播放' }
  }
  const isAbs = trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed)
  if (!isAbs) {
    return { ok: false, reason: '视频文件路径不可用（非本地绝对路径）' }
  }
  return { ok: true }
}

/**
 * Converts playback or preview resolution errors into concise Chinese messages.
 */
export function formatVideoPlaybackError(
  err: unknown,
  kind: 'local' | 'youtube'
): string {
  if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
    return formatAppError(err, kind === 'youtube' ? '无法解析 YouTube 播放流' : '本地视频播放失败')
  }
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim()
  }
  if (typeof err === 'string' && err.trim()) {
    return err.trim()
  }
  return kind === 'youtube'
    ? '视频流解析失败或已过期，可点击重试或在浏览器打开'
    : '无法解码或读取该本地视频文件，请确认文件未被移动且格式受支持'
}

/**
 * Stable deterministic signature for the project's usable real videos.
 * Used to avoid redundant auto similar-search runs when switching tabs or re-mounting.
 */
export function computeProjectSeedsSignature(
  seeds: ReadonlyArray<{
    materialId?: string
    filePath: string
    duration?: string
  }>
): string {
  const normalized = seeds
    .map((s) => {
      const fp = s.filePath.trim()
      const id = (s.materialId ?? '').trim()
      const dur = (s.duration ?? '').trim()
      return `${id}|${fp}|${dur}`
    })
    .filter((entry) => entry !== '||')
    .sort()
  return normalized.join(';;')
}

/**
 * Guard deciding whether switching to the Discover tab should automatically trigger similar search.
 */
export function shouldAutoTriggerSimilarSearch(args: {
  isTauri: boolean
  isSearching: boolean
  isUploading: boolean
  usableSeedCount: number
  currentSignature: string
  lastAttemptedSignature: string | null
  lastSucceededSignature: string | null
  hasResults: boolean
}): boolean {
  if (!args.isTauri) return false
  if (args.isSearching || args.isUploading) return false
  if (args.usableSeedCount <= 0 || !args.currentSignature) return false
  // Already succeeded for this exact set of real videos with cached results
  if (args.hasResults && args.lastSucceededSignature === args.currentSignature) {
    return false
  }
  // Avoid hammering on repeated mounts/tab switches after the same signature was already triggered
  if (args.lastAttemptedSignature === args.currentSignature) {
    return false
  }
  return true
}
