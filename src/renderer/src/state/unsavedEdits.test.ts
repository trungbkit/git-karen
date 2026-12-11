import { describe, expect, it, vi } from 'vitest'
import { leaveCheck, setUnsavedGuard } from './unsavedEdits'

const editing = { kind: 'files', path: 'a.ts' } as const

describe('leaveCheck', () => {
  it('lets every view through without unsaved edits', () => {
    setUnsavedGuard(null)
    expect(leaveCheck('/r', { kind: 'graph' })).toBeNull()
  })

  it('asks before leaving the file being edited, and only in its repo', async () => {
    const confirmLeave = vi.fn(async () => false)
    setUnsavedGuard({ repo: '/r', keeps: (v) => v.kind === 'files' && v.path === 'a.ts', confirmLeave })
    expect(leaveCheck('/r', editing)).toBeNull()
    expect(leaveCheck('/other', { kind: 'graph' })).toBeNull()
    await expect(leaveCheck('/r', { kind: 'graph' })).resolves.toBe(false)
    // closing the tab (no next view) asks too
    await expect(leaveCheck('/r')).resolves.toBe(false)
    expect(confirmLeave).toHaveBeenCalledTimes(2)
  })

  it('drops the guard once the user agrees to discard', async () => {
    setUnsavedGuard({ repo: '/r', keeps: () => false, confirmLeave: async () => true })
    await expect(leaveCheck('/r', { kind: 'graph' })).resolves.toBe(true)
    expect(leaveCheck('/r', { kind: 'graph' })).toBeNull()
  })
})
