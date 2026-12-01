import { describe, it, expect, vi, beforeEach } from 'vitest'

const rpc = vi.fn()
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({ rpc, from: () => ({ select: () => ({ ilike: () => ({ limit: async () => ({ data: [] }) }) }) }) }),
}))

const getUser = vi.fn()
const authClient: any = {
  auth: { getUser: () => getUser() },
  from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { plan_type: 'free' }, error: null }) }) }) }),
  rpc: vi.fn(async () => ({ data: { allowed: true, used: 1 }, error: null })),
}
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => authClient }))

const anthropicCreate = vi.fn()
vi.mock('@anthropic-ai/sdk', () => ({
  default: class { messages = { create: anthropicCreate } },
}))

import { devolverUso, esErrorDelServidor } from '@/lib/usage-limiter.js'
import { POST } from '@/app/api/nomenclador/clasificar/route.js'

beforeEach(() => {
  rpc.mockReset()
  anthropicCreate.mockReset()
  getUser.mockReset()
  getUser.mockResolvedValue({ data: { user: { id: 'u1' } }, error: null })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('devolverUso', () => {
  it('calls refund_usage with the mapped RPC feature', async () => {
    rpc.mockResolvedValue({ data: { refunded: true, used: 0 }, error: null })
    expect(await devolverUso('u1', 'consulta')).toBe(true)
    expect(rpc).toHaveBeenCalledWith('refund_usage', { p_user_id: 'u1', p_feature: 'queries' })
  })

  it('swallows RPC errors and returns false', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'boom' } })
    expect(await devolverUso('u1', 'simulador')).toBe(false)
  })

  it('swallows thrown exceptions', async () => {
    rpc.mockRejectedValue(new Error('network'))
    expect(await devolverUso('u1', 'simulador')).toBe(false)
  })

  it('does not call the RPC for an unknown feature', async () => {
    expect(await devolverUso('u1', 'nope' as any)).toBe(false)
    expect(rpc).not.toHaveBeenCalled()
  })
})

const req = (body: unknown) => new Request('http://x/api/nomenclador/clasificar', { method: 'POST', body: JSON.stringify(body) })

describe('POST /api/nomenclador/clasificar refunds', () => {
  it('refunds when Anthropic throws (500)', async () => {
    anthropicCreate.mockRejectedValue(new Error('anthropic down'))
    rpc.mockResolvedValue({ data: { refunded: true }, error: null })
    const res = await POST(req({ producto: 'vino', estado: 'terminado' }))
    expect(res.status).toBe(500)
    expect(rpc).toHaveBeenCalledWith('refund_usage', { p_user_id: 'u1', p_feature: 'nomenclador' })
  })

  it.each([400, 404, 413, 422])('does not refund when Anthropic rejects the request (%i)', async (status) => {
    anthropicCreate.mockRejectedValue(Object.assign(new Error('bad request'), { status }))
    const res = await POST(req({ producto: 'vino', estado: 'terminado' }))
    expect(res.status).toBe(500)
    expect(rpc).not.toHaveBeenCalled()
  })

  it.each([401, 429, 500, 529])('refunds on Anthropic server-side status %i', async (status) => {
    anthropicCreate.mockRejectedValue(Object.assign(new Error('x'), { status }))
    rpc.mockResolvedValue({ data: {}, error: null })
    await POST(req({ producto: 'vino', estado: 'terminado' }))
    expect(rpc).toHaveBeenCalledWith('refund_usage', { p_user_id: 'u1', p_feature: 'nomenclador' })
  })

  it('does not refund on validation errors (400 before reservation)', async () => {
    const res = await POST(req({ producto: 'vino' }))
    expect(res.status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
    expect(anthropicCreate).not.toHaveBeenCalled()
  })

  it('does not refund when there are simply no candidates (200)', async () => {
    anthropicCreate.mockResolvedValue({ content: [{ text: '{"partidas":[],"palabras_clave":[]}' }] })
    const res = await POST(req({ producto: 'xyz', estado: 'terminado' }))
    expect(res.status).toBe(200)
    expect(rpc).not.toHaveBeenCalled()
  })
})

describe('esErrorDelServidor', () => {
  it('classifies HTTP statuses', () => {
    for (const status of [500, 502, 529, 429, 401, 403]) expect(esErrorDelServidor({ status })).toBe(true)
    for (const status of [400, 404, 413, 422]) expect(esErrorDelServidor({ status })).toBe(false)
  })
  it('treats errors without status (network, timeout, DB, unexpected) as server-side', () => {
    expect(esErrorDelServidor(new Error('ECONNRESET'))).toBe(true)
    expect(esErrorDelServidor({ code: '57014' })).toBe(true)
    expect(esErrorDelServidor(undefined)).toBe(true)
  })
})
