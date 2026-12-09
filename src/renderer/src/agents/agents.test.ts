import { describe, expect, it } from 'vitest'
import { ActivityTracker, ECHO_MS, MIN_WORK_MS, QUIET_MS, RESIZE_MS } from './activity'
import { agentCommandLine, agentForCommandLine, LineTracker, programOf } from './agents'

const prefs = { claudeCommand: '', opencodeCommand: '' }

describe('agent command lines', () => {
  it('falls back to the program name', () => {
    expect(agentCommandLine(prefs, 'claude')).toBe('claude')
    expect(agentCommandLine({ ...prefs, opencodeCommand: '  opencode --model x ' }, 'opencode')).toBe('opencode --model x')
  })

  it('finds the program after assignments and env', () => {
    expect(programOf('claude --continue')).toBe('claude')
    expect(programOf('FOO=1 BAR=2 env ~/.claude/local/claude')).toBe('claude')
    expect(programOf('"C:\\tools\\opencode.exe" run')).toBe('opencode.exe')
    expect(programOf('   ')).toBeNull()
  })

  it('recognises typed agents, including a configured wrapper', () => {
    expect(agentForCommandLine('claude', prefs)).toBe('claude')
    expect(agentForCommandLine('npx opencode', prefs)).toBeNull()
    expect(agentForCommandLine('opencode.cmd', prefs)).toBe('opencode')
    expect(agentForCommandLine('cc --resume', { ...prefs, claudeCommand: 'cc' })).toBe('claude')
    expect(agentForCommandLine('git status', prefs)).toBeNull()
  })
})

describe('LineTracker', () => {
  it('returns the lines submitted with Enter, honouring backspace and Ctrl+U', () => {
    const t = new LineTracker()
    expect(t.feed('clx')).toEqual([])
    expect(t.feed('\x7faude\r')).toEqual(['claude'])
    expect(t.feed('rm -rf\x15ls\r')).toEqual(['ls'])
  })

  it('forgets a line edited with escape sequences or completed with Tab', () => {
    const t = new LineTracker()
    t.feed('cla')
    t.feed('\x1b[A')
    expect(t.feed('\r')).toEqual([])
    expect(t.feed('cla\tx\r')).toEqual([])
    expect(t.feed('opencode\r')).toEqual(['opencode'])
  })

  it('reads bracketed pastes', () => {
    expect(new LineTracker().feed('\x1b[200~claude\x1b[201~\r')).toEqual(['claude'])
  })
})

describe('ActivityTracker', () => {
  /** Screen changes every 500 ms from `from` until `to` */
  const spin = (t: ActivityTracker, from: number, to: number) => {
    const out: (string | null)[] = []
    for (let now = from; now <= to; now += 500) out.push(t.change(now))
    return out.filter(Boolean)
  }

  it('turns working after a sustained change and asks for attention once still', () => {
    const t = new ActivityTracker()
    t.input(0)
    expect(spin(t, ECHO_MS, ECHO_MS + MIN_WORK_MS)).toEqual(['working'])
    const last = 20_000
    spin(t, ECHO_MS + MIN_WORK_MS, last)
    t.change(last)
    expect(t.tick(last + QUIET_MS - 1)).toBeNull()
    expect(t.tick(last + QUIET_MS)).toBe('attention')
    expect(t.seen()).toBe('idle')
  })

  it('ignores short redraws, echo and resizes', () => {
    const t = new ActivityTracker()
    expect(spin(t, 0, MIN_WORK_MS - 500)).toEqual([])
    expect(t.tick(MIN_WORK_MS + QUIET_MS + 1)).toBeNull()
    // a gap longer than QUIET_MS starts over
    expect(spin(t, 20_000, 20_000 + MIN_WORK_MS - 500)).toEqual([])
    t.input(30_000)
    expect(t.change(30_000 + ECHO_MS - 1)).toBeNull()
    t.resize(40_000)
    expect(spin(t, 40_000, 40_000 + RESIZE_MS - 1)).toEqual([])
    expect(t.activity).toBe('idle')
  })

  it('takes a bell as a question at once, but not right after a keystroke', () => {
    const t = new ActivityTracker()
    t.input(1000)
    expect(t.signal(1000 + ECHO_MS - 1)).toBeNull()
    expect(t.signal(5000)).toBe('attention')
    expect(t.input(6000)).toBe('idle')
  })

  it('keeps working while the user types a queued message', () => {
    const t = new ActivityTracker()
    spin(t, 0, MIN_WORK_MS)
    expect(t.activity).toBe('working')
    expect(t.input(MIN_WORK_MS + 100)).toBeNull()
    expect(t.activity).toBe('working')
  })
})
