import { describe, expect, it } from 'vitest'
import { accentVars, LOOKS, lookPrefs, matchLook, THEMES, UI_STYLES, fontStack, hudDataset, parseHex, resolveAccent, resolveTheme, resolveUiStyle, rowHeight, schemeOf, SYSTEM_ACCENT, textOn } from './appearance'

describe('themes', () => {
  it('follows the system setting for "system" and keeps a chosen theme', () => {
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
    expect(resolveTheme('nord', false)).toBe('nord')
    expect(resolveTheme('solarized', true)).toBe('solarized')
    expect(resolveTheme('hud', false)).toBe('hud')
    expect(resolveTheme('christmas', false)).toBe('christmas')
    // a value saved by a newer version falls back to dark
    expect(resolveTheme('unknown' as never, true)).toBe('dark')
  })

  it('knows which themes are light', () => {
    expect([schemeOf('dark'), schemeOf('light'), schemeOf('nord'), schemeOf('solarized'), schemeOf('hud'), schemeOf('christmas')]).toEqual(['dark', 'light', 'dark', 'light', 'dark', 'dark'])
  })
})

describe('looks', () => {
  it('are made of known themes and styles, each combination once', () => {
    for (const l of LOOKS) {
      expect(l.theme === 'system' || THEMES.some((t) => t.id === l.theme)).toBe(true)
      expect(UI_STYLES.some((s) => s.id === l.uiStyle)).toBe(true)
    }
    const combos = LOOKS.map((l) => `${l.theme}/${l.uiStyle}/${l.islandLayout}`)
    expect(new Set(combos).size).toBe(combos.length)
    expect(new Set(LOOKS.map((l) => l.id)).size).toBe(LOOKS.length)
  })

  it('finds the look the preferences make up', () => {
    for (const l of LOOKS) expect(matchLook({ ...lookPrefs(l) } as never)?.id).toBe(l.id)
    expect(matchLook({ theme: 'nord', uiStyle: 'hud', islandLayout: false })).toBeUndefined()
    // a style saved by a newer version counts as the default style
    expect(matchLook({ theme: 'dark', uiStyle: 'future' as never, islandLayout: false })?.id).toBe('dark')
  })

  it('turns the Christmas effects on with its look', () => {
    expect(lookPrefs(LOOKS.find((l) => l.id === 'christmas')!)).toMatchObject({ theme: 'christmas', xmasSnow: true, xmasDecor: true })
  })
})

describe('accent colour', () => {
  it('parses short and long hex colours', () => {
    expect(parseHex('#5e91ff')).toEqual([0x5e, 0x91, 0xff])
    expect(parseHex('#FA0')).toEqual([0xff, 0xaa, 0x00])
    expect(parseHex('fa0')).toEqual([0xff, 0xaa, 0x00])
    expect(parseHex('')).toBeNull()
    expect(parseHex('red')).toBeNull()
    expect(parseHex('#12345')).toBeNull()
  })

  it('picks readable text for a solid fill', () => {
    expect(textOn('#5e91ff')).toBe('#ffffff')
    expect(textOn('#1a1a1a')).toBe('#ffffff')
    expect(textOn('#f2ca33')).not.toBe('#ffffff')
    expect(textOn('#88c0d0')).not.toBe('#ffffff')
  })

  it('derives the accent variables, or none for the theme accent', () => {
    expect(accentVars('', 'dark')).toEqual({})
    expect(accentVars('not a colour', 'dark')).toEqual({})
    const dark = accentVars('#E5534B', 'dark')
    expect(dark['--accent']).toBe('#e5534b')
    expect(dark['--on-accent']).toBe('#ffffff')
    expect(dark['--bg-selected']).toBe('color-mix(in srgb, #e5534b 22%, transparent)')
    expect(dark['--text-accent']).toContain('white')
    const light = accentVars('#e5534b', 'light')
    expect(light['--bg-selected']).toBe('color-mix(in srgb, #e5534b 14%, transparent)')
    expect(light['--text-accent']).toContain('black')
  })
})

describe('density', () => {
  it('sets the row height', () => {
    expect(rowHeight('comfortable')).toBe(28)
    expect(rowHeight('compact')).toBe(24)
    expect(rowHeight('bogus' as never)).toBe(28)
  })
})

describe('fontStack', () => {
  it('puts a custom family first, strips CSS-breaking characters and keeps the built-in stack for empty input', () => {
    expect(fontStack('', 'monospace')).toBe('monospace')
    expect(fontStack(' Inter ', 'sans-serif')).toBe('"Inter", sans-serif')
    expect(fontStack('Evil"; color: red', 'sans-serif')).toBe('"Evil color: red", sans-serif')
  })
})

describe('ui style', () => {
  it('keeps a known style and falls back to the default', () => {
    expect(resolveUiStyle('macos')).toBe('macos')
    expect(resolveUiStyle('hud')).toBe('hud')
    expect(resolveUiStyle('default')).toBe('default')
    expect(resolveUiStyle(undefined)).toBe('default')
    expect(resolveUiStyle('windows' as never)).toBe('default')
  })
})

describe('hud effects', () => {
  it('turns the HUD preferences into data attributes, defaults for missing or unknown values', () => {
    expect(hudDataset({ hudGlow: 'strong', hudGrid: false, hudScanlines: true, hudMotion: false })).toEqual({
      hudGlow: 'strong',
      hudGrid: 'false',
      hudScanlines: 'true',
      hudMotion: 'false'
    })
    expect(hudDataset({})).toEqual({ hudGlow: 'subtle', hudGrid: 'true', hudScanlines: 'false', hudMotion: 'true' })
    expect(hudDataset({ hudGlow: 'blinding' as never }).hudGlow).toBe('subtle')
  })
})

describe('system accent', () => {
  it('follows the system colour, the theme while it is unknown, and leaves other choices alone', () => {
    expect(resolveAccent(SYSTEM_ACCENT, '#007aff')).toBe('#007aff')
    expect(resolveAccent(SYSTEM_ACCENT, null)).toBe('')
    expect(resolveAccent('#e5534b', '#007aff')).toBe('#e5534b')
    expect(resolveAccent('', '#007aff')).toBe('')
  })
})
