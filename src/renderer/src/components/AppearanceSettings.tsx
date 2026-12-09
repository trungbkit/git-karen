// Preferences > Interface: the looks (a theme, a UI style and a layout that go together, ui/appearance.ts LOOKS) as one
// gallery, the picked look's effects, and Customize to mix theme, layout and style freely. Each preview is drawn in its
// own theme's colours: the theme files also apply to an element carrying data-theme-preview.
import { useEffect, useState } from 'react'
import type { Preferences, ThemeName, UiStyle } from '@shared/types'
import { LOOKS, lookPrefs, matchLook, resolveUiStyle, THEMES, UI_STYLES, type Look } from '../ui/appearance'
import { loadAllThemeSheets } from '../ui/themeStyles'

/** Shown on the app as soon as they are picked; Save keeps them, closing the dialog otherwise puts the saved ones back. */
export type LiveKey = 'islandLayout' | 'uiStyle' | 'hudGlow' | 'hudGrid' | 'hudScanlines' | 'hudMotion' | 'xmasSnow' | 'xmasDecor' | 'theme' | 'accentColor'

type SetLive = <K extends LiveKey>(key: K, value: Preferences[K]) => void

/** A small window: tabs, toolbar, the left panel's rows, graph rows and a details column, then the status bar. */
function Preview({ theme, style, island }: { theme?: ThemeName; style: UiStyle; island: boolean }) {
  return (
    <span className={`layout-preview look-preview style-${style}${island ? ' island' : ''}`} data-theme-preview={theme}>
      <i className="lp-bar">
        <i className="lp-dots" />
      </i>
      <i className="lp-bar" />
      <span className="lp-cols">
        <i>
          <b />
          <b />
          <b />
        </i>
        <i>
          <s />
          <s />
          <s />
          <s />
        </i>
        <i />
      </span>
      <i className="lp-bar" />
    </span>
  )
}

/** A look's preview; one following the system shows its dark and light themes split on a diagonal. */
function LookPreview({ look }: { look: Look }) {
  if (look.theme !== 'system') return <Preview theme={look.theme} style={look.uiStyle} island={look.islandLayout} />
  return (
    <span className="look-split">
      <Preview theme="dark" style={look.uiStyle} island={look.islandLayout} />
      <Preview theme="light" style={look.uiStyle} island={look.islandLayout} />
    </span>
  )
}

export function AppearanceSettings({ draft, setLive }: { draft: Preferences; setLive: SetLive }) {
  const look = matchLook(draft)
  const style = resolveUiStyle(draft.uiStyle)
  const [customize, setCustomize] = useState(() => !look)

  useEffect(() => {
    void loadAllThemeSheets()
  }, [])

  const pick = (l: Look) => {
    for (const [key, value] of Object.entries(lookPrefs(l))) setLive(key as LiveKey, value as never)
  }

  const themeLabel = draft.theme === 'system' ? 'Match system' : (THEMES.find((t) => t.id === draft.theme)?.label ?? draft.theme)
  const styleLabel = UI_STYLES.find((s) => s.id === style)?.label

  return (
    <>
      <div className="field">
        <span className="field-label" id="look-label">
          Appearance
        </span>
        <div className="look-options" role="group" aria-labelledby="look-label">
          {LOOKS.map((l) => {
            const on = look?.id === l.id
            return (
              <button key={l.id} type="button" className={`layout-option look-option${on ? ' selected' : ''}`} aria-pressed={on} title={l.hint} onClick={() => pick(l)}>
                <LookPreview look={l} />
                {l.label}
              </button>
            )
          })}
        </div>
        <span className="hint">
          {look ? look.hint : `Your own mix: ${themeLabel} theme, ${styleLabel} style, ${draft.islandLayout ? 'Island' : 'Classic'} layout.`}
        </span>
      </div>

      {draft.theme === 'christmas' && (
        <div className="field hud-effects">
          <span className="field-label">Christmas effects</span>
          <label className="check">
            <input type="checkbox" checked={draft.xmasSnow} onChange={(e) => setLive('xmasSnow', e.target.checked)} />
            Falling snow, and Santa&apos;s sleigh crossing the top of the window now and then
          </label>
          <label className="check">
            <input type="checkbox" checked={draft.xmasDecor} onChange={(e) => setLive('xmasDecor', e.target.checked)} />
            Decorations: lights on the toolbar, snow on the status bar, a winter scene in the sidebar, a star on HEAD
          </label>
          <span className="hint">Snow and other motion stop when the system asks to reduce motion.</span>
        </div>
      )}

      {style === 'hud' && (
        <div className="field hud-effects">
          {(draft.theme !== 'hud' || draft.accentColor !== '') && (
            <div className="hud-pair">
              <span>The HUD style is drawn for the HUD theme: a near-black blue ground with a cyan signal accent.</span>
              <button
                type="button"
                className="btn small primary"
                onClick={() => {
                  setLive('theme', 'hud')
                  setLive('accentColor', '')
                }}
              >
                Use HUD colors
              </button>
            </div>
          )}
          <span className="field-label" id="hud-glow-label">
            HUD effects
          </span>
          <div className="hud-effects-row">
            <span>Glow</span>
            <div className="seg" role="group" aria-labelledby="hud-glow-label">
              {(['off', 'subtle', 'strong'] as const).map((g) => (
                <button key={g} type="button" className={draft.hudGlow === g ? 'on' : ''} aria-pressed={draft.hudGlow === g} onClick={() => setLive('hudGlow', g)}>
                  {g[0].toUpperCase() + g.slice(1)}
                </button>
              ))}
            </div>
          </div>
          <label className="check">
            <input type="checkbox" checked={draft.hudGrid} onChange={(e) => setLive('hudGrid', e.target.checked)} />
            Grid behind the graph and panels
          </label>
          <label className="check">
            <input type="checkbox" checked={draft.hudScanlines} onChange={(e) => setLive('hudScanlines', e.target.checked)} />
            Scanlines over the window
          </label>
          <label className="check">
            <input type="checkbox" checked={draft.hudMotion} onChange={(e) => setLive('hudMotion', e.target.checked)} />
            Motion: a sweep on the selected commit, HEAD&apos;s label breathing
          </label>
          <span className="hint">Glow marks only what is live: HEAD, focus and running work. Motion also stops when the system asks to reduce motion.</span>
        </div>
      )}

      <details className="look-customize" open={customize} onToggle={(e) => setCustomize(e.currentTarget.open)}>
        <summary>Customize theme, layout and UI style</summary>
        <div className="look-customize-body">
          <div className="field">
            <label htmlFor="pref-theme">Theme</label>
            <select id="pref-theme" value={draft.theme} onChange={(e) => setLive('theme', e.target.value as Preferences['theme'])}>
              <option value="system">Match system (Dark / Light)</option>
              {THEMES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
            {draft.theme === 'system' && <span className="hint">Dark or Light, following the system setting as it changes.</span>}
          </div>
          <div className="field">
            <span className="field-label" id="layout-label">
              Layout
            </span>
            <div className="layout-options" role="group" aria-labelledby="layout-label">
              {([false, true] as const).map((island) => (
                <button key={String(island)} type="button" className={`layout-option${draft.islandLayout === island ? ' selected' : ''}`} aria-pressed={draft.islandLayout === island} onClick={() => setLive('islandLayout', island)}>
                  <span className={`layout-preview${island ? ' island' : ''}`}>
                    <i className="lp-bar" />
                    <i className="lp-bar" />
                    <span className="lp-cols">
                      <i />
                      <i />
                      <i />
                    </span>
                    <i className="lp-bar" />
                  </span>
                  {island ? 'Island' : 'Classic'}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <span className="field-label" id="ui-style-label">
              UI style
            </span>
            <div className="layout-options" role="group" aria-labelledby="ui-style-label">
              {UI_STYLES.map((s) => {
                const on = style === s.id
                return (
                  <button key={s.id} type="button" className={`layout-option${on ? ' selected' : ''}`} aria-pressed={on} onClick={() => setLive('uiStyle', s.id)}>
                    <Preview style={s.id} island={false} />
                    {s.label}
                  </button>
                )
              })}
            </div>
            <span className="hint">{UI_STYLES.find((s) => s.id === style)?.hint} Works with any theme and layout.</span>
          </div>
        </div>
      </details>
    </>
  )
}
