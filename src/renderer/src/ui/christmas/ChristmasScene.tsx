// A small winter scene for the Christmas theme: a decorated tree with a star and gifts, a snowman and a waving Santa on
// snowy ground. Drawn in the theme's --xmas-* colours (styles/themes/christmas.css); purely decorative.

/** Ornaments on the tree: position, colour class and whether it blinks like a light. */
const ORNAMENTS: [number, number, string][] = [
  [72, 34, 'red'],
  [85, 38, 'gold'],
  [78, 25, 'blue'],
  [64, 54, 'gold'],
  [80, 52, 'red'],
  [93, 56, 'blue'],
  [71, 44, 'pink'],
  [58, 75, 'blue'],
  [72, 70, 'pink'],
  [88, 72, 'gold'],
  [100, 77, 'red'],
  [79, 62, 'blue'],
  [62, 64, 'red']
]

/** Snowflakes in the sky: x, y, size. */
const FLAKES: [number, number, number][] = [
  [18, 22, 4],
  [128, 14, 3],
  [176, 30, 3.5],
  [232, 16, 4],
  [34, 54, 2.5],
  [120, 46, 2.5],
  [108, 18, 3]
]

function Flake({ x, y, s }: { x: number; y: number; s: number }) {
  const arms = [0, 60, 120].map((a) => {
    const r = (a * Math.PI) / 180
    const dx = Math.cos(r) * s
    const dy = Math.sin(r) * s
    return `M${x - dx} ${y - dy}L${x + dx} ${y + dy}`
  })
  return <path className="xs-flake" d={arms.join('')} />
}

export default function ChristmasScene({ className }: { className?: string }) {
  return (
    <div className={`xmas-scene ${className ?? ''}`} aria-hidden="true">
      <svg viewBox="0 0 240 100" preserveAspectRatio="xMidYMax meet">
        {FLAKES.map(([x, y, s], i) => (
          <Flake key={i} x={x} y={y} s={s} />
        ))}

        {/* snowy ground, running on past the picture so it fills a wider box */}
        <path className="xs-snow-shade" d="M-400 87 H0 Q34 80 66 85 Q102 90 140 84 Q178 78 208 85 Q226 88 240 86 H640 V100 H-400 Z" />
        <path className="xs-snow" d="M-400 90 H0 Q40 84 76 88 Q110 92 146 87 Q186 82 214 88 Q230 90 240 89 H640 V100 H-400 Z" />

        {/* tree */}
        <rect className="xs-trunk" x="73" y="80" width="10" height="9" rx="1" />
        <polygon className="xs-tree-3" points="44,83 112,83 78,46" />
        <polygon className="xs-tree-2" points="52,63 104,63 78,30" />
        <polygon className="xs-tree-1" points="60,43 96,43 78,16" />
        <path className="xs-tree-snow" d="M44 83 Q52 80 60 83 Q70 80 78 83 Q88 80 96 83 Q104 80 112 83" />
        <path className="xs-tree-snow" d="M52 63 Q60 60 66 63 Q72 60 78 63 Q86 60 92 63 Q98 60 104 63" />
        <path className="xs-tree-snow" d="M60 43 Q66 40 72 43 Q78 40 84 43 Q90 40 96 43" />
        <path className="xs-garland" d="M66 36 Q78 41 90 33" />
        <path className="xs-garland" d="M58 56 Q78 63 98 52" />
        <path className="xs-garland" d="M52 76 Q78 84 106 73" />
        {ORNAMENTS.map(([x, y, c], i) => (
          <circle key={i} className={`xs-ornament xs-${c}`} cx={x} cy={y} r="2.6" style={{ animationDelay: `${(i % 4) * 0.4}s` }} />
        ))}
        <polygon
          className="xs-star"
          points="78,5 79.8,10.6 85.7,10.6 81,14 82.7,19.6 78,16.2 73.3,19.6 75,14 70.3,10.6 76.2,10.6"
        />

        {/* gifts */}
        <rect className="xs-gold" x="38" y="78" width="15" height="11" rx="1" />
        <rect className="xs-red" x="44.5" y="78" width="2" height="11" />
        <rect className="xs-red" x="38" y="82.5" width="15" height="2" />
        <path className="xs-bow-red" d="M45.5 78 q-5 -5 -5 -1 q0 2 5 1 q5 1 5 -1 q0 -4 -5 1" />

        <rect className="xs-red" x="92" y="76" width="17" height="13" rx="1" />
        <rect className="xs-gold" x="99.5" y="76" width="2" height="13" />
        <rect className="xs-gold" x="92" y="81" width="17" height="2" />
        <path className="xs-bow-gold" d="M100.5 76 q-6 -6 -6 -1 q0 2 6 1 q6 1 6 -1 q0 -5 -6 1" />

        <rect className="xs-blue" x="110" y="81" width="12" height="8" rx="1" />
        <rect className="xs-snow" x="115" y="81" width="2" height="8" />
        <rect className="xs-snow" x="110" y="84" width="12" height="2" />

        {/* snowman */}
        <path className="xs-stick" d="M142 59 L131 51 M134.5 53.5 L132 49 M158 59 L169 52 M166 54 L169 49.5" />
        <circle className="xs-snow" cx="150" cy="79" r="11" />
        <circle className="xs-snow" cx="150" cy="61" r="8" />
        <circle className="xs-snow" cx="150" cy="47" r="6" />
        <circle className="xs-ink" cx="147.8" cy="45.6" r="0.9" />
        <circle className="xs-ink" cx="152.2" cy="45.6" r="0.9" />
        <polygon className="xs-carrot" points="150,47 157,48.4 150,49.4" />
        <path className="xs-mouth" d="M147.6 50.4 Q150 52 152.4 50.4" />
        <circle className="xs-ink" cx="150" cy="58.5" r="1" />
        <circle className="xs-ink" cx="150" cy="63" r="1" />
        <circle className="xs-ink" cx="150" cy="75" r="1.1" />
        <rect className="xs-red" x="143.5" y="52" width="13" height="3.2" rx="1.6" />
        <rect className="xs-red" x="152" y="53" width="3.2" height="9" rx="1.2" />
        <rect className="xs-ink" x="142.5" y="40" width="15" height="2.2" rx="1" />
        <rect className="xs-ink" x="145" y="31" width="10" height="9.5" rx="1" />
        <rect className="xs-red" x="145" y="37" width="10" height="2" />

        {/* Santa */}
        <g className="xs-wave">
          <path className="xs-sleeve" d="M215 67 L224 55" />
          <circle className="xs-mitten" cx="225" cy="53" r="2.8" />
        </g>
        <path className="xs-sleeve" d="M195 67 L190 77" />
        <circle className="xs-mitten" cx="189.5" cy="78.5" r="2.8" />
        <rect className="xs-ink" x="193" y="86" width="9" height="5" rx="2" />
        <rect className="xs-ink" x="208" y="86" width="9" height="5" rx="2" />
        <path className="xs-red" d="M192 88 Q191 63 205 60 Q219 63 218 88 Z" />
        <rect className="xs-snow" x="203.5" y="62" width="3" height="24" />
        <rect className="xs-snow" x="191.5" y="85" width="27" height="3.5" rx="1.7" />
        <rect className="xs-ink" x="192" y="75" width="26" height="4" />
        <rect className="xs-buckle" x="202" y="74.6" width="6" height="4.8" rx="0.6" />
        <circle className="xs-skin" cx="205" cy="50" r="7" />
        <path className="xs-snow" d="M197.5 50 Q197 64 205 67 Q213 64 212.5 50 Q209 56 205 56 Q201 56 197.5 50 Z" />
        <path className="xs-snow-shade" d="M200 54.5 Q202.5 51.5 205 53.6 Q207.5 51.5 210 54.5 Q207 56 205 55 Q203 56 200 54.5 Z" />
        <circle className="xs-cheek" cx="205" cy="52" r="1.5" />
        <circle className="xs-ink" cx="202.4" cy="48.4" r="0.9" />
        <circle className="xs-ink" cx="207.6" cy="48.4" r="0.9" />
        <path className="xs-red" d="M197.5 45 Q199 33 209 34 Q217 35 221 42 L215 45 Z" />
        <rect className="xs-snow" x="196.5" y="43" width="18" height="4" rx="2" />
        <circle className="xs-snow" cx="221" cy="42" r="2.6" />
      </svg>
    </div>
  )
}
