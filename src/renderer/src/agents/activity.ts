// Whether a coding agent in a terminal is working or waiting for the user, from what it draws. Agents animate a
// spinner and a timer while they work and leave the screen still while they wait for input, so a screen whose text
// keeps changing (not just bytes arriving: blinking cursors redraw the same text) means working, and a still one after
// that means it finished its turn or asks something. A bell or a notification escape sequence says the same at once.

export type Activity = 'idle' | 'working' | 'attention'

/** Screen changes this soon after a keystroke or a resize are echo and redraw, not the agent working */
export const ECHO_MS = 600
export const RESIZE_MS = 1200
/** The screen changing for this long (without a quiet gap) counts as working */
export const MIN_WORK_MS = 2500
/** A working agent whose screen stays still this long is done or waiting */
export const QUIET_MS = 4000

export class ActivityTracker {
  activity: Activity = 'idle'
  private lastInput = -Infinity
  private lastResize = -Infinity
  private lastChange = -Infinity
  private burstStart: number | null = null

  /** The user typed something. Answering an agent that waited means it was seen. */
  input(now: number): Activity | null {
    this.lastInput = now
    if (this.activity !== 'working') this.burstStart = null
    return this.set(this.activity === 'attention' ? 'idle' : this.activity)
  }

  resize(now: number) {
    this.lastResize = now
  }

  /** The text on screen changed. */
  change(now: number): Activity | null {
    if (now - this.lastInput < ECHO_MS || now - this.lastResize < RESIZE_MS) return null
    if (this.activity === 'working') {
      this.lastChange = now
      return null
    }
    if (this.burstStart === null || now - this.lastChange > QUIET_MS) this.burstStart = now
    this.lastChange = now
    return now - this.burstStart >= MIN_WORK_MS ? this.set('working') : null
  }

  /** A bell or a notification sequence from the program (a bell right after a keystroke is the shell's, e.g. on Tab). */
  signal(now: number): Activity | null {
    if (now - this.lastInput < ECHO_MS) return null
    this.burstStart = null
    return this.set('attention')
  }

  /** Called about once a second. */
  tick(now: number): Activity | null {
    if (this.activity === 'working' && now - this.lastChange >= QUIET_MS) {
      this.burstStart = null
      return this.set('attention')
    }
    if (this.burstStart !== null && now - this.lastChange > QUIET_MS) this.burstStart = null
    return null
  }

  /** The user looked at the terminal. */
  seen(): Activity | null {
    return this.activity === 'attention' ? this.set('idle') : null
  }

  private set(next: Activity): Activity | null {
    if (next === this.activity) return null
    this.activity = next
    return next
  }
}
