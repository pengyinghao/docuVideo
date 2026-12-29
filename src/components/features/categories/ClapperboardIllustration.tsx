export function ClapperboardIllustration() {
  return (
    <svg
      viewBox="0 0 180 110"
      className="hidden h-24 w-40 shrink-0 select-none md:block"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="clapBody" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#9de2d0" />
          <stop offset="100%" stopColor="#65ccb4" />
        </linearGradient>
      </defs>
      <ellipse cx="90" cy="96" rx="74" ry="12" fill="#d3efe6" opacity="0.7" />
      <g transform="translate(40, 12) rotate(-7)">
        <rect x="6" y="24" width="96" height="62" rx="12" fill="url(#clapBody)" />
        <rect x="6" y="8" width="96" height="18" rx="6" fill="#7ad3be" />
        <path d="M22 8 L34 8 L26 26 L14 26 Z" fill="#ffffff" opacity="0.65" />
        <path d="M48 8 L60 8 L52 26 L40 26 Z" fill="#ffffff" opacity="0.65" />
        <path d="M74 8 L86 8 L78 26 L66 26 Z" fill="#ffffff" opacity="0.65" />
        <polygon points="48,43 48,69 69,56" fill="#ffffff" opacity="0.92" />
      </g>
      <circle cx="144" cy="72" r="22" fill="#ffffff" opacity="0.92" />
      <polygon points="139,63 139,81 154,72" fill="#5ec4ab" />
    </svg>
  )
}
