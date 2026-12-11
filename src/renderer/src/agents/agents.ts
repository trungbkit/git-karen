// Coding agents (Claude Code, OpenCode) run in the built-in terminal: how they are started and recognised.
import type { Preferences } from '@shared/types'

export type AgentId = 'claude' | 'opencode'

export interface AgentDef {
  id: AgentId
  name: string
  /** Preference holding the command line that starts it */
  pref: 'claudeCommand' | 'opencodeCommand'
  /** Program name when the preference is empty */
  program: string
}

export const AGENTS: AgentDef[] = [
  { id: 'claude', name: 'Claude Code', pref: 'claudeCommand', program: 'claude' },
  { id: 'opencode', name: 'OpenCode', pref: 'opencodeCommand', program: 'opencode' }
]

export function agentDef(id: AgentId): AgentDef {
  return AGENTS.find((a) => a.id === id)!
}

type AgentPrefs = Pick<Preferences, AgentDef['pref']>

/** The command line typed to start the agent. */
export function agentCommandLine(prefs: AgentPrefs, id: AgentId): string {
  const def = agentDef(id)
  return prefs[def.pref]?.trim() || def.program
}

/** The program a command line runs: its first word after `VAR=value` assignments and `env`/`command`/`exec`, without its folder. */
export function programOf(line: string): string | null {
  const words = line.trim().split(/\s+/).filter(Boolean)
  let i = 0
  while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || ['env', 'command', 'exec', 'noglob'].includes(words[i]))) i++
  const word = words[i]?.replace(/^["']|["']$/g, '')
  if (!word) return null
  return word.split(/[\\/]/).pop() || null
}

/** The agent a command line typed in the terminal starts, if any (the default program or the configured one). */
export function agentForCommandLine(line: string, prefs: AgentPrefs): AgentId | null {
  const program = programOf(line)
  if (!program) return null
  const bare = program.replace(/\.(exe|cmd|bat|ps1)$/i, '')
  for (const def of AGENTS) {
    if (bare === def.program || bare === programOf(agentCommandLine(prefs, def.id))) return def.id
  }
  return null
}

/**
 * Follows what the user types into a terminal to find the command line run with Enter. Escape sequences (arrows,
 * history) make the line unknown until the next Enter or Ctrl+C/Ctrl+U.
 */
export class LineTracker {
  private line = ''
  private known = true

  /** Feed typed data; returns the command line each Enter submitted (when it is known). */
  feed(data: string): string[] {
    const submitted: string[] = []
    // a paste or an escape sequence arrives as one chunk
    // eslint-disable-next-line no-control-regex -- matches bracketed-paste markers
    if (data.includes('\x1b') && !/^\x1b\[20[01]~/.test(data)) {
      this.known = false
      return submitted
    }
    // eslint-disable-next-line no-control-regex -- strips bracketed-paste markers
    for (const ch of data.replace(/\x1b\[20[01]~/g, '')) {
      if (ch === '\r' || ch === '\n') {
        if (this.known && this.line.trim()) submitted.push(this.line)
        this.reset()
      } else if (ch === '\x03' || ch === '\x15') this.reset()
      else if (ch === '\x7f' || ch === '\b') this.line = this.line.slice(0, -1)
      else if (ch === '\t') this.known = false
      else if (ch >= ' ') this.line += ch
    }
    return submitted
  }

  private reset() {
    this.line = ''
    this.known = true
  }
}
