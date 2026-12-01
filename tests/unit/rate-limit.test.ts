import { describe, it, expect, afterEach, vi } from 'vitest'
import { crearLimiter, redisConfigurado, _resetRateLimitState } from '@/lib/rate-limit.js'

describe('crearLimiter (in-memory fallback)', () => {
  afterEach(() => {
    delete process.env.UPSTASH_REDIS_REST_URL
    delete process.env.UPSTASH_REDIS_REST_TOKEN
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    _resetRateLimitState()
  })

  it('uses memory without Upstash env and enforces the limit', async () => {
    expect(redisConfigurado()).toBe(false)
    const l = crearLimiter({ limite: 2, ventanaMs: 60_000, prefijo: 't' })
    expect((await l.check('ip')).permitido).toBe(true)
    expect((await l.check('ip')).permitido).toBe(true)
    const r = await l.check('ip')
    expect(r.permitido).toBe(false)
    expect(r.restante).toBe(0)
    expect((await l.check('other')).permitido).toBe(true)
  })

  it('warns only once in production when falling back', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const l = crearLimiter({ limite: 5, ventanaMs: 60_000, prefijo: 't' })
    await l.check('a'); await l.check('b'); await l.check('c')
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('does not warn outside production', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await crearLimiter({ limite: 5, ventanaMs: 60_000, prefijo: 't' }).check('a')
    expect(warn).not.toHaveBeenCalled()
  })

  it('detects Upstash configuration', () => {
    process.env.UPSTASH_REDIS_REST_URL = 'https://x.upstash.io'
    process.env.UPSTASH_REDIS_REST_TOKEN = 't'
    expect(redisConfigurado()).toBe(true)
  })
})
