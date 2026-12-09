// Stylesheets of the themes and UI styles, each its own CSS chunk, loaded the first time it is applied: the dark theme
// (styles/theme.css) and Karen's own style are always there; every other theme is in styles/themes/, the macOS and HUD
// styles in styles/macos.css and styles/hud.css. A loaded sheet stays: its rules only match while <html> carries its
// data-theme / data-ui-style, so switching back costs nothing.
import type { ThemeName, UiStyle } from '@shared/types'

type Loader = () => Promise<unknown>

const THEME_SHEETS: Partial<Record<ThemeName, Loader>> = {
  light: () => import('../styles/themes/light.css'),
  nord: () => import('../styles/themes/nord.css'),
  solarized: () => import('../styles/themes/solarized.css'),
  hud: () => import('../styles/themes/hud.css'),
  christmas: () => import('../styles/themes/christmas.css')
}

const STYLE_SHEETS: Partial<Record<UiStyle, Loader>> = {
  macos: () => import('../styles/macos.css'),
  hud: () => import('../styles/hud.css')
}

const loads = new Map<Loader, Promise<void>>()

/** Resolves once the sheet is in the document; never rejects (a failed load is retried next time, the defaults apply meanwhile). */
function load(loader: Loader | undefined): Promise<void> {
  if (!loader) return Promise.resolve()
  let p = loads.get(loader)
  if (!p) {
    p = loader().then(
      () => undefined,
      (err) => {
        loads.delete(loader)
        console.warn('Could not load a theme stylesheet', err)
      }
    )
    loads.set(loader, p)
  }
  return p
}

/** Load every theme's sheet, for the looks' previews in Preferences (each shows its theme through data-theme-preview). */
export function loadAllThemeSheets(): Promise<void> {
  return Promise.all(Object.values(THEME_SHEETS).map((l) => load(l))).then(() => undefined)
}

/** Load the sheets of a theme and a UI style (already loaded ones resolve at once). */
export function loadAppearanceSheets(theme: ThemeName, style: UiStyle): Promise<void> {
  return Promise.all([load(THEME_SHEETS[theme]), load(STYLE_SHEETS[style])]).then(() => undefined)
}
