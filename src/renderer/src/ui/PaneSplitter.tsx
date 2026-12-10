// Draggable divider between two parts of a view: horizontal (axis 'y', changes a height) or vertical (axis 'x',
// changes a width). While dragging, `onResize` writes the size straight to the DOM (no React render per mousemove);
// `onCommit` keeps it once the mouse is released. The app's main columns use Splitter.tsx instead.
import { useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react'

interface Props {
  label: string
  /** 'y': a horizontal divider, dragged up and down; 'x': a vertical one, dragged left and right */
  axis?: 'x' | 'y'
  /** +1 when dragging down (or right) makes the thing bigger, -1 when dragging up (or left) does */
  grows: 1 | -1
  /** Its size now, in px */
  size: (splitter: HTMLElement) => number
  /** The sizes it may take, in px */
  limits: (splitter: HTMLElement) => [min: number, max: number]
  onResize: (px: number, splitter: HTMLElement) => void
  onCommit: (px: number, splitter: HTMLElement) => void
  /** Double-click: back to the default size */
  onReset: () => void
}

export function PaneSplitter({ label, axis = 'y', grows, size, limits, onResize, onCommit, onReset }: Props) {
  const clamp = (el: HTMLElement, px: number) => {
    const [min, max] = limits(el)
    return Math.round(Math.min(Math.max(min, max), Math.max(min, px)))
  }
  const bodyClass = axis === 'y' ? 'resizing-row' : 'resizing-col'

  const startResize = (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget
    const from = axis === 'y' ? e.clientY : e.clientX
    const start = size(el)
    let latest = start
    const move = (ev: globalThis.MouseEvent) => {
      latest = clamp(el, start + ((axis === 'y' ? ev.clientY : ev.clientX) - from) * grows)
      onResize(latest, el)
    }
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      document.body.classList.remove(bodyClass)
      el.classList.remove('active')
      if (latest !== start) onCommit(latest, el)
    }
    document.body.classList.add(bodyClass)
    el.classList.add('active')
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  const [less, more] = axis === 'y' ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== less && e.key !== more) return
    e.preventDefault()
    const el = e.currentTarget
    const next = clamp(el, size(el) + (e.shiftKey ? 64 : 16) * (e.key === more ? 1 : -1) * grows)
    onResize(next, el)
    onCommit(next, el)
  }

  return (
    <div
      className={`pane-splitter ${axis}`}
      role="separator"
      aria-orientation={axis === 'y' ? 'horizontal' : 'vertical'}
      aria-label={label}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onMouseDown={startResize}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
    />
  )
}

/** A size or ratio kept in localStorage between sessions; null until the user picks one. */
export function useStoredSize(key: string, valid: (v: number) => boolean): [number | null, (v: number | null) => void] {
  const [value, setValue] = useState<number | null>(() => {
    try {
      const raw = localStorage.getItem(key)
      const v = raw === null ? NaN : Number(raw)
      return Number.isFinite(v) && valid(v) ? v : null
    } catch {
      return null
    }
  })
  const set = (v: number | null) => {
    setValue(v)
    try {
      if (v === null) localStorage.removeItem(key)
      else localStorage.setItem(key, String(v))
    } catch {
      // not kept
    }
  }
  return [value, set]
}

/**
 * Two grid tracks sharing a length, the first taking `ratio` of it: CSS variables `--{name}-a` and `--{name}-b`.
 * Whole-number fr factors, so rounding never leaves them summing below 1 (which would leave part of the space empty).
 */
export function shareVars(name: string, ratio: number): CSSProperties {
  const a = Math.round(Math.min(1, Math.max(0, ratio)) * 1000)
  return { [`--${name}-a`]: `${a}fr`, [`--${name}-b`]: `${1000 - a}fr` } as CSSProperties
}

/** Writes shareVars onto an element while dragging. */
export function applyShare(el: HTMLElement, name: string, ratio: number) {
  for (const [k, v] of Object.entries(shareVars(name, ratio))) el.style.setProperty(k, String(v))
}

/** A ratio rounded for storage. */
export const ratioOf = (px: number, total: number) => (total > 0 ? Math.round((px / total) * 1000) / 1000 : 0.5)
