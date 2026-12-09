// Decorations of the seasonal themes, loaded only while such a theme is shown: today the Christmas theme's falling snow
// and sleigh (over the window) and its winter scene (in the left panel and on the welcome screen). Lights, the snow on the
// status bar and other small touches are CSS in styles/themes/christmas.css, keyed on data-xmas-decor.
import { lazy, Suspense } from 'react'
import { useStore } from '../state/store'

const ChristmasDecor = lazy(() => import('./christmas/ChristmasDecor'))
const ChristmasScene = lazy(() => import('./christmas/ChristmasScene'))

const useChristmas = () => useStore((s) => s.prefs.theme === 'christmas')

/** Falling snow and Santa's sleigh, when the Christmas theme is on with its snow. */
export function SeasonalOverlay() {
  const on = useStore((s) => s.prefs.theme === 'christmas' && s.prefs.xmasSnow !== false)
  if (!on) return null
  return (
    <Suspense fallback={null}>
      <ChristmasDecor />
    </Suspense>
  )
}

/** The winter scene, when the Christmas theme is on with its decorations. */
export function SeasonalScene({ className }: { className?: string }) {
  const christmas = useChristmas()
  const decor = useStore((s) => s.prefs.xmasDecor !== false)
  if (!christmas || !decor) return null
  return (
    <Suspense fallback={null}>
      <ChristmasScene className={className} />
    </Suspense>
  )
}
