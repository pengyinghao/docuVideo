import * as React from 'react'

interface DocuVideoLogoProps {
  className?: string
}

/**
 * Bespoke DocuVideo brand mark redesigned from the app icon geometry:
 * a vertical rounded stem + split-curve "D" bowl + luminous aqua-mint
 * center timeline/cut bar, set on a deep slate-teal squircle tailored
 * for DocuVideo's light mint workspace.
 */
export function DocuVideoLogo({ className }: DocuVideoLogoProps) {
  const uid = React.useId().replace(/:/g, '')
  const bgId = `dv-bg-${uid}`
  const borderId = `dv-border-${uid}`
  const sheenId = `dv-sheen-${uid}`
  const accentId = `dv-accent-${uid}`

  return (
    <svg
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={bgId} x1="4" y1="2" x2="36" y2="38" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1A424F" />
          <stop offset="55%" stopColor="#10665E" />
          <stop offset="100%" stopColor="#0A8575" />
        </linearGradient>
        <linearGradient id={borderId} x1="0" y1="0" x2="40" y2="40" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#07443C" stopOpacity="0.22" />
        </linearGradient>
        <radialGradient id={sheenId} cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(12 7) rotate(52) scale(26 20)">
          <stop offset="0%" stopColor="#5CF5DF" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#5CF5DF" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={accentId} x1="17" y1="20" x2="26.5" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#5CFCE6" />
          <stop offset="100%" stopColor="#20D8C3" />
        </linearGradient>
      </defs>

      {/* Rounded squircle container */}
      <rect x="0.5" y="0.5" width="39" height="39" rx="10.5" fill={`url(#${bgId})`} />
      <rect x="0.5" y="0.5" width="39" height="39" rx="10.5" fill={`url(#${sheenId})`} />
      <rect x="0.5" y="0.5" width="39" height="39" rx="10.5" stroke={`url(#${borderId})`} strokeWidth="1" />

      {/* Left vertical stem of the geometric D */}
      <rect x="10.4" y="10" width="4.2" height="20" rx="2.1" fill="#FFFFFF" />

      {/* Right split-curve bowl of the D (top & bottom arcs with clean center channel) */}
      <path
        d="M17.2 10H21.2A8.2 8.2 0 0 1 29.4 18.2H25.2A4 4 0 0 0 21.2 14.2H17.2V10Z"
        fill="#FFFFFF"
        fillOpacity="0.96"
      />
      <path
        d="M17.2 30H21.2A8.2 8.2 0 0 0 29.4 21.8H25.2A4 4 0 0 1 21.2 25.8H17.2V30Z"
        fill="#FFFFFF"
        fillOpacity="0.96"
      />

      {/* Luminous aqua-mint center timeline/cut capsule */}
      <rect x="17.2" y="18.1" width="8.6" height="3.8" rx="1.9" fill={`url(#${accentId})`} />
    </svg>
  )
}
