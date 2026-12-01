import { describe, it, expect, vi, beforeEach } from 'vitest'
import { consumirUso, respuestaLimite } from '@/lib/usage-limiter.js'

function makeSupabase({ plan = 'free', perfilError = null as any, rpcResult = null as any } = {}) {
  const single = vi.fn().mockResolvedValue(
    perfilError ? { data: null, error: perfilError } : { data: { plan_type: plan }, error: null }
  )
  const chain: any = { select: vi.fn(() => chain), eq: vi.fn(() => chain), single }
  const rpc = vi.fn().mockResolvedValue(rpcResult)
  return { supabase: { from: vi.fn(() => chain), rpc } as any, rpc }
}

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })

describe('consumirUso', () => {
  it('allows and passes the plan limit from plans-config (free simulador = 10)', async () => {
    const { supabase, rpc } = makeSupabase({ rpcResult: { data: { allowed: true, used: 3 }, error: null } })
    const r = await consumirUso(supabase, 'u1', 'simulador')
    expect(r).toMatchObject({ permitido: true, usado: 3, limite: 10 })
    expect(rpc).toHaveBeenCalledWith('consume_usage', { p_feature: 'simulador', p_limit: 10 })
  })

  it('maps consulta to the queries feature', async () => {
    const { supabase, rpc } = makeSupabase({ plan: 'pro', rpcResult: { data: { allowed: true, used: 1 }, error: null } })
    await consumirUso(supabase, 'u1', 'consulta')
    expect(rpc).toHaveBeenCalledWith('consume_usage', { p_feature: 'queries', p_limit: 100 })
  })

  it('passes null limit for unlimited plans', async () => {
    const { supabase, rpc } = makeSupabase({ plan: 'pro', rpcResult: { data: { allowed: true, used: 1 }, error: null } })
    await consumirUso(supabase, 'u1', 'simulador')
    expect(rpc).toHaveBeenCalledWith('consume_usage', { p_feature: 'simulador', p_limit: null })
  })

  it('denies with limitAlcanzado when the RPC says not allowed', async () => {
    const { supabase } = makeSupabase({ rpcResult: { data: { allowed: false, used: 10 }, error: null } })
    const r = await consumirUso(supabase, 'u1', 'simulador')
    expect(r.permitido).toBe(false)
    expect(r.limitAlcanzado).toBe(true)
    expect((await respuestaLimite(r).json()).limitAlcanzado).toBe(true)
    expect(respuestaLimite(r).status).toBe(429)
  })

  it('fails closed (503) on RPC error', async () => {
    const { supabase } = makeSupabase({ rpcResult: { data: null, error: { message: 'down' } } })
    const r = await consumirUso(supabase, 'u1', 'simulador')
    expect(r.permitido).toBe(false)
    expect(r.errorTecnico).toBe(true)
    expect(respuestaLimite(r).status).toBe(503)
  })

  it('fails closed when the profile cannot be read', async () => {
    const { supabase, rpc } = makeSupabase({ perfilError: { message: 'nope' } })
    const r = await consumirUso(supabase, 'u1', 'simulador')
    expect(r.permitido).toBe(false)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('fails closed on a malformed RPC payload', async () => {
    const { supabase } = makeSupabase({ rpcResult: { data: null, error: null } })
    expect((await consumirUso(supabase, 'u1', 'simulador')).permitido).toBe(false)
  })

  it('fails closed on unknown feature', async () => {
    const { supabase } = makeSupabase()
    expect((await consumirUso(supabase, 'u1', 'hack')).permitido).toBe(false)
  })
})
