import { describe, expect, it } from 'vitest'
import { DEFAULT_ADVANCED, describeAdvanced, folderError, isPartial, loadAdvanced, parseFolders, saveAdvanced, toCloneOptions, type CloneAdvanced } from './cloneOptions'

const adv = (a: Partial<CloneAdvanced>): CloneAdvanced => ({ ...DEFAULT_ADVANCED, ...a })

describe('parseFolders', () => {
  it('trims, drops blanks, "./", trailing slashes and repeats', () => {
    expect(parseFolders(' src/ \n\n./docs\r\nsrc\npackages/app//\n')).toEqual(['src', 'docs', 'packages/app'])
    expect(parseFolders('')).toEqual([])
  })
})

describe('folderError', () => {
  it('accepts nested folders', () => {
    expect(folderError('packages/app')).toBeNull()
    expect(folderError('a b/c')).toBeNull()
  })
  it('rejects paths outside the repository and option-like names', () => {
    for (const bad of ['/etc', 'C:/x', '-x', 'a/../b', '..', 'a//b', 'a\\b', 'a\nb']) expect(folderError(bad), bad).not.toBeNull()
  })
})

describe('toCloneOptions', () => {
  it('is empty for a full clone', () => {
    expect(toCloneOptions(DEFAULT_ADVANCED)).toEqual({ opts: {}, error: null })
    expect(isPartial(DEFAULT_ADVANCED)).toBe(false)
  })

  it('maps each option', () => {
    expect(toCloneOptions(adv({ history: 'depth', depth: ' 50 ' })).opts).toEqual({ depth: 50 })
    expect(toCloneOptions(adv({ history: 'since', since: '2024-02-29' })).opts).toEqual({ shallowSince: '2024-02-29' })
    expect(toCloneOptions(adv({ singleBranch: true, branch: ' dev ' })).opts).toEqual({ singleBranch: true, branch: 'dev' })
    expect(toCloneOptions(adv({ folders: 'src\ndocs/', blobless: true })).opts).toEqual({ sparse: ['src', 'docs'], blobless: true })
    // the fields of an unselected history mode are ignored
    expect(toCloneOptions(adv({ history: 'full', depth: 'x', since: 'y' })).opts).toEqual({})
  })

  it('reports the first problem', () => {
    expect(toCloneOptions(adv({ history: 'depth', depth: '0' })).error).toMatch(/1 to 1,000,000/)
    expect(toCloneOptions(adv({ history: 'depth', depth: '2.5' })).error).toMatch(/whole number/)
    expect(toCloneOptions(adv({ history: 'since', since: '2023-02-29' })).error).toMatch(/YYYY-MM-DD/)
    expect(toCloneOptions(adv({ branch: '-f' })).error).toMatch(/not a valid branch/)
    expect(toCloneOptions(adv({ folders: 'ok\n../up' })).error).toMatch(/^Folders: “\.\.\/up”/)
  })
})

describe('describeAdvanced', () => {
  it('summarises the partial options', () => {
    expect(describeAdvanced(DEFAULT_ADVANCED)).toBe('')
    expect(describeAdvanced(adv({ history: 'depth', depth: '1', singleBranch: true }))).toBe('Last 1 commit · default branch only')
    expect(describeAdvanced(adv({ history: 'since', since: '2024-01-01', branch: 'dev', folders: 'src\ndocs' }))).toBe(
      'History since 2024-01-01 · check out dev · folders: src, docs'
    )
    expect(describeAdvanced(adv({ blobless: true }))).toBe('File contents on demand')
  })
})

describe('loadAdvanced / saveAdvanced', () => {
  const memory = () => {
    const m = new Map<string, string>()
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }
  }

  it('keeps the habits but not the branch and folders', () => {
    const s = memory()
    saveAdvanced(adv({ history: 'depth', depth: '10', singleBranch: true, branch: 'dev', folders: 'src', blobless: true }), s)
    expect(loadAdvanced(s)).toEqual(adv({ history: 'depth', depth: '10', singleBranch: true, blobless: true }))
  })

  it('falls back to the defaults on missing or bad data', () => {
    expect(loadAdvanced(memory())).toEqual(DEFAULT_ADVANCED)
    const s = memory()
    s.setItem('karen.cloneAdvanced', '{not json')
    expect(loadAdvanced(s)).toEqual(DEFAULT_ADVANCED)
    s.setItem('karen.cloneAdvanced', JSON.stringify({ history: 'weird', depth: 5, singleBranch: 'yes' }))
    expect(loadAdvanced(s)).toEqual(DEFAULT_ADVANCED)
  })
})
