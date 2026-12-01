import { describe, it, expect, afterEach } from 'vitest'
import { cronAutorizado } from '@/lib/cron-auth.js'

const req = (auth?: string) =>
  new Request('http://localhost/api/cron/bcr', { headers: auth ? { authorization: auth } : {} })

describe('cronAutorizado', () => {
  const original = process.env.CRON_SECRET
  afterEach(() => {
    if (original === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = original
  })

  it('accepts the correct Bearer token', () => {
    process.env.CRON_SECRET = 's3cret'
    expect(cronAutorizado(req('Bearer s3cret'))).toBe(true)
  })
  it('rejects a missing header', () => {
    process.env.CRON_SECRET = 's3cret'
    expect(cronAutorizado(req())).toBe(false)
  })
  it('rejects a wrong token (same and different length)', () => {
    process.env.CRON_SECRET = 's3cret'
    expect(cronAutorizado(req('Bearer s3creX'))).toBe(false)
    expect(cronAutorizado(req('Bearer nope'))).toBe(false)
  })
  it('rejects legacy headers', () => {
    process.env.CRON_SECRET = 's3cret'
    const r = new Request('http://localhost', { headers: { 'x-vercel-cron': '1', 'x-debug-cron': 'true' } })
    expect(cronAutorizado(r)).toBe(false)
  })
  it('fails closed when CRON_SECRET is unset, even with "Bearer undefined"', () => {
    delete process.env.CRON_SECRET
    expect(cronAutorizado(req('Bearer undefined'))).toBe(false)
    expect(cronAutorizado(req('Bearer '))).toBe(false)
  })
})
