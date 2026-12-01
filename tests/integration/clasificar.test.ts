import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@anthropic-ai/sdk', () => ({ default: vi.fn() }))
vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn(() => ({})) }))

import { POST } from '@/app/api/nomenclador/clasificar/route.js'
import { createClient } from '@/lib/supabase/server'

const req = (body: unknown) =>
  new Request('http://localhost/api/nomenclador/clasificar', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

function authed(rpcResult: any = { data: { allowed: true, used: 1 }, error: null }) {
  const chain: any = {
    select: vi.fn(() => chain), eq: vi.fn(() => chain),
    single: vi.fn().mockResolvedValue({ data: { plan_type: 'free' }, error: null }),
  }
  return {
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: 'u1' } }, error: null }) },
    from: vi.fn(() => chain),
    rpc: vi.fn().mockResolvedValue(rpcResult),
  }
}

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })

describe('POST /api/nomenclador/clasificar', () => {
  it('returns 401 when unauthenticated', async () => {
    vi.mocked(createClient).mockResolvedValue({
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: null }) },
    } as any)
    const res = await POST(req({ producto: 'vino', estado: 'terminado' }))
    expect(res.status).toBe(401)
  })

  it('returns 400 when a field exceeds 500 characters', async () => {
    vi.mocked(createClient).mockResolvedValue(authed() as any)
    const res = await POST(req({ producto: 'a'.repeat(501), estado: 'terminado' }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('producto')
  })

  it('returns 400 when detalles exceeds 500 characters', async () => {
    vi.mocked(createClient).mockResolvedValue(authed() as any)
    const res = await POST(req({ producto: 'vino', estado: 'terminado', detalles: 'x'.repeat(501) }))
    expect(res.status).toBe(400)
  })

  it('returns 429 with limitAlcanzado when the plan limit is reached', async () => {
    vi.mocked(createClient).mockResolvedValue(authed({ data: { allowed: false, used: 10 }, error: null }) as any)
    const res = await POST(req({ producto: 'vino', estado: 'terminado' }))
    expect(res.status).toBe(429)
    expect((await res.json()).limitAlcanzado).toBe(true)
  })

  it('returns 503 when metering fails (fail closed)', async () => {
    vi.mocked(createClient).mockResolvedValue(authed({ data: null, error: { message: 'down' } }) as any)
    const res = await POST(req({ producto: 'vino', estado: 'terminado' }))
    expect(res.status).toBe(503)
  })
})
