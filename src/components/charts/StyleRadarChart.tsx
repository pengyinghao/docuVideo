export interface RadarPoint {
  label: string
  current: number
  previous: number
}

export function StyleRadarChart({ data }: { data: RadarPoint[] }) {
  const size = 276
  const cx = size / 2
  const cy = size / 2 + 4
  const radius = 84
  const levels = [0.25, 0.5, 0.75, 1]

  const getPoint = (index: number, ratio: number) => {
    const angle = (Math.PI * 2 * index) / data.length - Math.PI / 2
    return {
      x: cx + Math.cos(angle) * radius * ratio,
      y: cy + Math.sin(angle) * radius * ratio,
    }
  }

  const polygonPoints = (values: number[]) =>
    values
      .map((v, i) => {
        const pt = getPoint(i, v / 100)
        return `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`
      })
      .join(' ')

  return (
    <svg viewBox={`0 0 ${size} ${size}`} className="mx-auto w-full max-w-[290px] overflow-visible">
      {levels.map((lvl) => (
        <polygon
          key={lvl}
          points={data
            .map((_, i) => {
              const p = getPoint(i, lvl)
              return `${p.x.toFixed(1)},${p.y.toFixed(1)}`
            })
            .join(' ')}
          fill="none"
          stroke="#d7e8e0"
          strokeWidth="1"
        />
      ))}

      {data.map((_, i) => {
        const p = getPoint(i, 1)
        return <line key={i} x1={cx} y1={cy} x2={p.x} y2={p.y} stroke="#e1efe8" strokeWidth="1" />
      })}

      <polygon
        points={polygonPoints(data.map((d) => d.previous))}
        fill="rgba(159, 216, 201, 0.25)"
        stroke="#8bcbb9"
        strokeWidth="1.5"
        strokeDasharray="4 3"
      />

      <polygon
        points={polygonPoints(data.map((d) => d.current))}
        fill="rgba(14, 159, 138, 0.28)"
        stroke="#0e9f8a"
        strokeWidth="2.2"
      />

      {data.map((d, i) => {
        const pt = getPoint(i, d.current / 100)
        return (
          <circle
            key={d.label}
            cx={pt.x}
            cy={pt.y}
            r="3.5"
            fill="#0e9f8a"
            stroke="#ffffff"
            strokeWidth="1.5"
          />
        )
      })}

      {data.map((d, i) => {
        const pt = getPoint(i, 1.28)
        return (
          <g key={d.label}>
            <text
              x={pt.x}
              y={pt.y - 4}
              textAnchor="middle"
              className="fill-[#173342] text-[12px] font-semibold"
            >
              {d.label}
            </text>
            <text
              x={pt.x}
              y={pt.y + 12}
              textAnchor="middle"
              className="fill-[#5a7280] text-[11px] font-medium tabular-nums"
            >
              ({d.current})
            </text>
          </g>
        )
      })}
    </svg>
  )
}
