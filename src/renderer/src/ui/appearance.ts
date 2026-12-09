// Appearance preferences (theme, accent colour, density) turned into attributes and CSS variables on <html>.
// Pure helpers apart from applyAppearance(); styles/theme.css holds the dark theme's colours, styles/themes/ the others
// (loaded on demand by ui/themeStyles.ts).
import type { Preferences, SystemAppearance, ThemeName, UiStyle } from '@shared/types'
import { loadAppearanceSheets } from './themeStyles'

/** Light or dark: picks syntax highlighting colours and how a custom accent is shaded. */
export type Scheme = 'dark' | 'light'

export const THEMES: { id: ThemeName; label: string; scheme: Scheme }[] = [
  { id: 'dark', label: 'Dark', scheme: 'dark' },
  { id: 'light', label: 'Light', scheme: 'light' },
  { id: 'nord', label: 'Nord', scheme: 'dark' },
  { id: 'solarized', label: 'Solarized Light', scheme: 'light' },
  { id: 'hud', label: 'HUD', scheme: 'dark' },
  { id: 'christmas', label: 'Christmas', scheme: 'dark' }
]

/** UI styles: Karen's own look, controls, menus and lists after native macOS apps (styles/macos.css), or a HUD (styles/hud.css); ui/themeStyles.ts loads the sheets. */
export const UI_STYLES: { id: UiStyle; label: string; hint: string }[] = [
  { id: 'default', label: 'Karen', hint: "Karen's own rounded, quiet controls." },
  { id: 'macos', label: 'macOS', hint: 'Restyles controls, menus and lists after native macOS apps.' },
  { id: 'hud', label: 'HUD', hint: 'Cut corners, monospaced labels, thin lines and a glow on what is live. Pairs best with the HUD theme.' }
]

/**
 * Looks: a theme, a UI style and a layout that go together, offered as one choice in Preferences. Theme, style and layout
 * stay separate preferences (Customize mixes them freely); a look only sets them, and `extra` turns on its effects.
 * The accent colour is not part of a look.
 */
export interface Look {
  id: string
  label: string
  hint: string
  theme: Preferences['theme']
  uiStyle: UiStyle
  islandLayout: boolean
  extra?: Partial<Preferences>
}

export const LOOKS: Look[] = [
  { id: 'karen', label: 'Karen', hint: "Karen's own controls, dark or light following the system.", theme: 'system', uiStyle: 'default', islandLayout: false },
  { id: 'dark', label: 'Dark', hint: "Karen's own controls on the dark theme.", theme: 'dark', uiStyle: 'default', islandLayout: false },
  { id: 'light', label: 'Light', hint: "Karen's own controls on the light theme.", theme: 'light', uiStyle: 'default', islandLayout: false },
  { id: 'macos', label: 'macOS', hint: 'Controls, menus and lists after native macOS apps, floating panels, dark or light following the system.', theme: 'system', uiStyle: 'macos', islandLayout: true },
  { id: 'nord', label: 'Nord', hint: 'Polar-night blues with a frost accent, floating panels.', theme: 'nord', uiStyle: 'default', islandLayout: true },
  { id: 'solarized', label: 'Solarized', hint: 'Solarized Light: warm paper tones and muted accents.', theme: 'solarized', uiStyle: 'default', islandLayout: false },
  { id: 'hud', label: 'HUD', hint: 'A heads-up display: cut corners, monospaced labels and a cyan glow on near-black.', theme: 'hud', uiStyle: 'hud', islandLayout: false },
  {
    id: 'christmas',
    label: 'Christmas',
    hint: 'Pine green and holly red, with falling snow, lights, a winter scene and Santa passing by.',
    theme: 'christmas',
    uiStyle: 'default',
    islandLayout: false,
    extra: { xmasSnow: true, xmasDecor: true }
  }
]

/** The look the preferences make up, or undefined for a combination of one's own. */
export function matchLook(prefs: Pick<Preferences, 'theme' | 'uiStyle' | 'islandLayout'>): Look | undefined {
  const style = resolveUiStyle(prefs.uiStyle)
  return LOOKS.find((l) => l.theme === prefs.theme && l.uiStyle === style && l.islandLayout === Boolean(prefs.islandLayout))
}

/** The preferences picking a look sets. */
export function lookPrefs(look: Look): Partial<Preferences> {
  return { theme: look.theme, uiStyle: look.uiStyle, islandLayout: look.islandLayout, ...look.extra }
}

/** The HUD style's effect preferences. */
export type HudPrefs = Pick<Preferences, 'hudGlow' | 'hudGrid' | 'hudScanlines' | 'hudMotion'>

const HUD_GLOWS: Preferences['hudGlow'][] = ['off', 'subtle', 'strong']

/** The UI style shown: a value saved by a newer version falls back to the default. */
export function resolveUiStyle(style: Preferences['uiStyle'] | undefined): UiStyle {
  return UI_STYLES.some((s) => s.id === style) ? style! : 'default'
}

/** `accentColor` value that follows the macOS accent colour (System Settings > Appearance). */
export const SYSTEM_ACCENT = 'system'

/** The accent colour to apply: the system's for SYSTEM_ACCENT (the theme's while it is unknown), else the preference. */
export function resolveAccent(pref: string, systemAccent: string | null): string {
  return pref === SYSTEM_ACCENT ? (systemAccent ?? '') : pref
}

/** Accent swatches offered in Preferences (any colour can be picked). */
export const ACCENT_PRESETS = ['#5e91ff', '#2aa198', '#4fbf72', '#e3a33b', '#e5534b', '#d33682', '#9b6cf0', '#88c0d0']

/** Row height (px) of the graph and file lists per density; the left panel uses 4px less. */
export const DENSITY: Record<Preferences['density'], number> = { comfortable: 28, compact: 24 }

export function rowHeight(density: Preferences['density']): number {
  return DENSITY[density] ?? DENSITY.comfortable
}

/** The theme shown: 'system' follows the OS dark/light setting. */
export function resolveTheme(theme: Preferences['theme'], systemDark: boolean): ThemeName {
  if (theme === 'system') return systemDark ? 'dark' : 'light'
  return THEMES.some((t) => t.id === theme) ? theme : 'dark'
}

export function schemeOf(theme: ThemeName): Scheme {
  return THEMES.find((t) => t.id === theme)?.scheme ?? 'dark'
}

/** `#rgb` / `#rrggbb` as [r, g, b] (0-255), or null. */
export function parseHex(color: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())
  if (!m) return null
  const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1]
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]
}

/** WCAG relative luminance (0 = black, 1 = white). */
function luminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

const DARK_TEXT = '#14161b'

/**
 * Text on a solid fill of `color`: white while it keeps a 3:1 contrast (WCAG for UI components and bold text, and
 * what buttons on mid-tone accents usually use), near-black on light colours.
 */
export function textOn(color: string): string {
  const rgb = parseHex(color)
  if (!rgb) return '#ffffff'
  return 1.05 / (luminance(rgb) + 0.05) >= 3 ? '#ffffff' : DARK_TEXT
}

/** Variables a custom accent overrides; empty when the colour is unset or invalid (the theme's accent applies). */
export function accentVars(color: string, scheme: Scheme): Record<string, string> {
  const rgb = parseHex(color)
  if (!rgb) return {}
  const c = `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`
  const dark = scheme === 'dark'
  return {
    '--accent': c,
    '--on-accent': textOn(c),
    '--text-accent': dark ? `color-mix(in srgb, ${c} 72%, white)` : `color-mix(in srgb, ${c} 86%, black)`,
    '--bg-selected': `color-mix(in srgb, ${c} ${dark ? 22 : 14}%, transparent)`,
    '--bg-selected-strong': `color-mix(in srgb, ${c} ${dark ? 38 : 26}%, transparent)`,
    '--term-cursor': c
  }
}

const ACCENT_KEYS = Object.keys(accentVars('#000', 'dark'))

/** CSS font stack: the user's family (quotes and other CSS-breaking characters removed) ahead of the built-in stack; empty keeps the built-in one. */
export function fontStack(family: string, builtIn: string): string {
  const name = family.replace(/["'\\;{}<>]/g, '').trim()
  return name ? `"${name}", ${builtIn}` : builtIn
}

let applying = 0

/**
 * Apply theme, accent, density and UI style to <html>, with the OS settings: `systemDark` (`prefers-color-scheme`),
 * and the accent colour and accessibility options of `system` (styles key on data-contrast and data-reduce-transparency).
 * Loads the theme's and the style's stylesheets first, so the switch shows at once and code reading the tokens when
 * data-theme changes (terminals, the window background) sees the new ones. Resolves to false when a later call
 * overtook this one, which then applied nothing.
 */
export async function applyAppearance(
  prefs: Pick<Preferences, 'theme' | 'accentColor' | 'density' | 'uiStyle'> & Partial<HudPrefs> & Partial<Pick<Preferences, 'xmasDecor'>>,
  systemDark: boolean,
  system?: SystemAppearance
): Promise<boolean> {
  const call = ++applying
  const theme = resolveTheme(prefs.theme, systemDark)
  const uiStyle = resolveUiStyle(prefs.uiStyle)
  await loadAppearanceSheets(theme, uiStyle)
  if (call !== applying) return false
  const root = document.documentElement
  const scheme = schemeOf(theme)
  root.dataset.theme = theme
  root.dataset.scheme = scheme
  root.dataset.density = prefs.density
  root.dataset.uiStyle = uiStyle
  Object.assign(root.dataset, hudDataset(prefs))
  root.dataset.xmasDecor = String(prefs.xmasDecor ?? true)
  root.dataset.contrast = system?.increaseContrast ? 'more' : 'normal'
  root.dataset.reduceTransparency = String(Boolean(system?.reduceTransparency))
  root.style.setProperty('--row-h', `${rowHeight(prefs.density)}px`)
  const vars = accentVars(resolveAccent(prefs.accentColor, system?.accentColor ?? null), scheme)
  for (const key of ACCENT_KEYS) {
    if (vars[key]) root.style.setProperty(key, vars[key])
    else root.style.removeProperty(key)
  }
  return true
}

/** The data-hud-* attributes styles/hud.css keys on; values a newer version saved fall back to the defaults. */
export function hudDataset(prefs: Partial<HudPrefs>): Record<'hudGlow' | 'hudGrid' | 'hudScanlines' | 'hudMotion', string> {
  return {
    hudGlow: HUD_GLOWS.includes(prefs.hudGlow!) ? prefs.hudGlow! : 'subtle',
    hudGrid: String(prefs.hudGrid ?? true),
    hudScanlines: String(prefs.hudScanlines ?? false),
    hudMotion: String(prefs.hudMotion ?? true)
  }
}

/** 'smooth', or 'auto' when the system asks for reduced motion (CSS scroll-behavior does not reach scrollTo calls). */
export function scrollBehavior(): ScrollBehavior {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
}
