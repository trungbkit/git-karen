import { describe, expect, it } from 'vitest'
import { agentSummary, repoAgentState, type AgentSession } from './summary'

const session = (key: string, patch: Partial<AgentSession> = {}): AgentSession => ({
  key,
  repo: '/a',
  agent: 'claude',
  exited: false,
  activity: 'idle',
  ...patch
})

describe('agentSummary', () => {
  it('lists running agents with their repository name and agent name', () => {
    const sessions = [
      session('1', { activity: 'working' }),
      session('2', { agent: undefined }),
      session('3', { exited: true }),
      session('4', { repo: '/b', agent: 'opencode', label: 'fix-login', activity: 'attention' })
    ]
    expect(agentSummary(sessions, (r) => r.slice(1).toUpperCase())).toEqual([
      { key: '1', repo: '/a', repoName: 'A', agent: 'Claude Code', activity: 'working' },
      { key: '4', repo: '/b', repoName: 'B', agent: 'OpenCode', label: 'fix-login', activity: 'attention' }
    ])
  })

  it('is empty without agents', () => {
    expect(agentSummary([session('1', { agent: undefined })], (r) => r)).toEqual([])
  })
})

describe('repoAgentState', () => {
  it('prefers an agent waiting for the user over one working', () => {
    const sessions = [session('1', { activity: 'working' }), session('2', { activity: 'attention' }), session('3', { repo: '/b', activity: 'working' })]
    expect(repoAgentState(sessions, '/a')).toBe('attention')
    expect(repoAgentState(sessions, '/b')).toBe('working')
  })

  it('ignores idle, exited and non-agent sessions', () => {
    const sessions = [session('1'), session('2', { exited: true, activity: 'attention' }), session('3', { agent: undefined, activity: 'working' })]
    expect(repoAgentState(sessions, '/a')).toBeNull()
    expect(repoAgentState(sessions, '/c')).toBeNull()
  })
})
