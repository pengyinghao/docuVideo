export function EmotionCurve() {
  return (
    <svg viewBox="0 0 260 56" className="h-14 w-full overflow-visible">
      <defs>
        <linearGradient id="emotionFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#0e9f8a" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#0e9f8a" stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <path
        d="M 6 38 C 40 34, 62 20, 96 24 C 132 28, 152 36, 186 22 C 212 12, 234 14, 254 16 L 254 52 L 6 52 Z"
        fill="url(#emotionFill)"
      />
      <path
        d="M 6 38 C 40 34, 62 20, 96 24 C 132 28, 152 36, 186 22 C 212 12, 234 14, 254 16"
        fill="none"
        stroke="#0e9f8a"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      {[
        { x: 6, y: 38 },
        { x: 96, y: 24 },
        { x: 186, y: 22 },
        { x: 254, y: 16 },
      ].map((pt, idx) => (
        <circle
          key={idx}
          cx={pt.x}
          cy={pt.y}
          r="3.5"
          fill="#ffffff"
          stroke="#0e9f8a"
          strokeWidth="2"
        />
      ))}
    </svg>
  )
}
