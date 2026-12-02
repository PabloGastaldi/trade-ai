import { describe, it, expect } from 'vitest'
import { normalizarHistorial, MAX_HISTORIAL, MAX_CONTENT_HISTORIAL } from '@/lib/utils/historial.js'

describe('normalizarHistorial', () => {
  it('accepts missing history', () => {
    expect(normalizarHistorial(undefined)).toEqual({ ok: true, historial: [] })
  })
  it('rejects non-array and malformed entries (400)', () => {
    expect(normalizarHistorial('x').ok).toBe(false)
    expect(normalizarHistorial([{ role: 'system', content: 'x' }]).ok).toBe(false)
    expect(normalizarHistorial([{ role: 'user', content: 5 }]).ok).toBe(false)
    expect(normalizarHistorial([null]).ok).toBe(false)
  })
  it('drops empty or whitespace content', () => {
    const r: any = normalizarHistorial([{ role: 'user', content: '  ' }, { role: 'user', content: '' }])
    expect(r.historial).toEqual([])
  })
  it('starts with user, ends with assistant and merges same-role neighbours', () => {
    const r: any = normalizarHistorial([
      { role: 'assistant', content: 'a0' },
      { role: 'user', content: 'u1' },
      { role: 'user', content: 'u2' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'u3' },
    ])
    expect(r.historial).toEqual([{ role: 'user', content: 'u1\n\nu2' }, { role: 'assistant', content: 'a1' }])
  })
  it('caps entries and per-entry length', () => {
    const muchos = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'x'.repeat(MAX_CONTENT_HISTORIAL + 50) }))
    const r: any = normalizarHistorial(muchos)
    expect(r.historial.length).toBeLessThanOrEqual(MAX_HISTORIAL)
    expect(r.historial.every((m: any) => m.content.length <= MAX_CONTENT_HISTORIAL)).toBe(true)
  })
})
