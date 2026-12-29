import { isTauriRuntime } from './tauriBridge'

/**
 * Returns true when the current runtime appears to be macOS.
 */
export function isMacOs(): boolean {
  if (typeof navigator === 'undefined') return false
  const uaDataPlatform = (
    navigator as Navigator & { userAgentData?: { platform?: string } }
  ).userAgentData?.platform
  const platform = uaDataPlatform ?? navigator.platform ?? navigator.userAgent ?? ''
  return /mac/i.test(platform)
}

/**
 * Returns true when running inside the Tauri desktop shell on macOS,
 * where Overlay title bar traffic lights sit over the top-left window corner.
 */
export function isMacTauriWindow(): boolean {
  return isTauriRuntime() && isMacOs()
}
