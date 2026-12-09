// Moving decorations of the Christmas theme, over the whole window and under every dialog and menu: falling snow (a
// canvas, about 30 frames a second, paused while the window is hidden) and Santa's sleigh crossing the top now and
// then. Nothing is drawn when the system asks to reduce motion. Loaded only while the theme is on (ui/seasonal.tsx).
import { useEffect, useRef, useState } from 'react'

interface Flake {
  x: number
  y: number
  r: number
  vy: number
  sway: number
  phase: number
  rot: number
  vr: number
  alpha: number
  crystal: boolean
}

const FRAME_MS = 1000 / 30
/** Window area (px²) per flake, and the most flakes at once. */
const AREA_PER_FLAKE = 9000
const MAX_FLAKES = 170

function makeFlake(w: number, h: number, top: boolean): Flake {
  const crystal = Math.random() < 0.13
  const r = crystal ? 3.5 + Math.random() * 2.5 : 0.7 + Math.random() * 1.8
  return {
    x: Math.random() * w,
    y: top ? -10 - Math.random() * 40 : Math.random() * h,
    r,
    vy: 14 + r * 7 + Math.random() * 10,
    sway: 6 + Math.random() * 18,
    phase: Math.random() * Math.PI * 2,
    rot: Math.random() * Math.PI,
    vr: (Math.random() - 0.5) * 0.8,
    alpha: crystal ? 0.55 + Math.random() * 0.3 : 0.3 + Math.random() * 0.55,
    crystal
  }
}

function drawCrystal(ctx: CanvasRenderingContext2D, f: Flake, x: number) {
  ctx.save()
  ctx.translate(x, f.y)
  ctx.rotate(f.rot)
  ctx.beginPath()
  for (let i = 0; i < 6; i++) {
    ctx.moveTo(0, 0)
    ctx.lineTo(f.r, 0)
    ctx.moveTo(f.r * 0.55, 0)
    ctx.lineTo(f.r * 0.8, f.r * 0.25)
    ctx.moveTo(f.r * 0.55, 0)
    ctx.lineTo(f.r * 0.8, -f.r * 0.25)
    ctx.rotate(Math.PI / 3)
  }
  ctx.stroke()
  ctx.restore()
}

function Snowfall() {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const color = getComputedStyle(document.documentElement).getPropertyValue('--xmas-snow').trim() || '#ffffff'
    let w = 0
    let h = 0
    let flakes: Flake[] = []

    const resize = () => {
      w = window.innerWidth
      h = window.innerHeight
      const dpr = window.devicePixelRatio || 1
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const want = Math.min(MAX_FLAKES, Math.round((w * h) / AREA_PER_FLAKE))
      if (flakes.length > want) flakes = flakes.slice(0, want)
      while (flakes.length < want) flakes.push(makeFlake(w, h, false))
    }

    let raf = 0
    let last = 0
    let time = 0
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      if (now - last < FRAME_MS) return
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      time += dt
      ctx.clearRect(0, 0, w, h)
      ctx.fillStyle = color
      ctx.strokeStyle = color
      ctx.lineWidth = 1
      ctx.lineCap = 'round'
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i]
        f.y += f.vy * dt
        f.rot += f.vr * dt
        if (f.y > h + 10) {
          flakes[i] = makeFlake(w, h, true)
          continue
        }
        const x = f.x + Math.sin(time * 0.6 + f.phase) * f.sway
        ctx.globalAlpha = f.alpha
        if (f.crystal) drawCrystal(ctx, f, x)
        else {
          ctx.beginPath()
          ctx.arc(x, f.y, f.r, 0, Math.PI * 2)
          ctx.fill()
        }
      }
      ctx.globalAlpha = 1
    }

    const start = () => {
      cancelAnimationFrame(raf)
      if (document.hidden) return
      last = performance.now()
      raf = requestAnimationFrame(frame)
    }

    resize()
    start()
    window.addEventListener('resize', resize)
    document.addEventListener('visibilitychange', start)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', resize)
      document.removeEventListener('visibilitychange', start)
    }
  }, [])

  return <canvas ref={ref} className="xmas-snowfall" aria-hidden="true" />
}

/** Santa in his sleigh behind two reindeer, flying left; styles/themes/christmas.css moves it across now and then. */
export function Sleigh() {
  return (
    <div className="xmas-sleigh" aria-hidden="true">
      <svg viewBox="0 0 132 40" width="132" height="40">
        <path className="xs-rein" d="M16 15 Q40 22 52 15 Q76 22 94 22" />
        {[0, 34].map((dx) => (
          <g key={dx} className="xs-deer" transform={`translate(${dx} 0)`}>
            <path className="xs-antler" d="M11 9 L8 3 M9.4 6 L6 5 M13 9 L14 3 M13.6 5.6 L17 4.4" />
            <path className="xs-leg" d="M17 18 L13 25 M19 18 L18 26 M28 18 L31 25 M30 18 L34 24" />
            <ellipse className="xs-fur" cx="24" cy="15.5" rx="8.5" ry="4" />
            <path className="xs-fur" d="M17 14 L12 9.5 L14.5 8 L19 12 Z" />
            <ellipse className="xs-fur" cx="11.5" cy="10" rx="3.6" ry="2.6" />
            <circle className={dx === 0 ? 'xs-nose' : 'xs-ink'} cx="8.2" cy="10.4" r={dx === 0 ? 1.4 : 0.9} />
          </g>
        ))}
        <path className="xs-runner" d="M84 33 H118 Q125 33 125 27" />
        <path className="xs-runner" d="M92 29 V33 M114 29 V33" />
        <path className="xs-sack" d="M110 16 Q106 8 112 5 Q119 4 120 11 Q121 18 114 19 Z" />
        <circle className="xs-skin" cx="101" cy="11" r="3.6" />
        <ellipse className="xs-snow" cx="100" cy="14.5" rx="3.4" ry="3.2" />
        <path className="xs-red" d="M97.5 9.5 Q99 3 104 4.5 Q107 5.5 108 10 Z" />
        <circle className="xs-snow" cx="108" cy="10" r="1.4" />
        <path className="xs-red" d="M88 28 Q86 18 94 18 H106 Q108 18 108 15 V12 H114 V22 Q114 29 106 29 H90 Z" />
        <path className="xs-buckle-line" d="M90 25 H110" />
      </svg>
    </div>
  )
}

/** The moving decorations, unless the system asks to reduce motion. */
export default function ChristmasDecor() {
  const [reduce, setReduce] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const on = () => setReduce(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  if (reduce) return null
  return (
    <>
      <Snowfall />
      <Sleigh />
    </>
  )
}
