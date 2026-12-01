import { describe, it, expect, vi } from 'vitest'
import { aplicarResetMensual, RESET_CONTADORES } from '@/lib/monthly-reset.js'

describe('aplicarResetMensual', () => {
  it('calls the apply_monthly_reset RPC without a user id and returns true when reset', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: true, error: null })
    const result = await aplicarResetMensual({ rpc } as any)
    expect(result).toBe(true)
    expect(rpc).toHaveBeenCalledWith('apply_monthly_reset')
  })

  it('returns false when the cycle is still current', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: false, error: null })
    expect(await aplicarResetMensual({ rpc } as any)).toBe(false)
  })

  it('throws on RPC error (fail closed)', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { message: 'boom' } })
    await expect(aplicarResetMensual({ rpc } as any)).rejects.toThrow('apply_monthly_reset failed')
  })

  it('RESET_CONTADORES lists every monthly counter at 0', () => {
    expect(Object.keys(RESET_CONTADORES).sort()).toEqual([
      'calcs_this_month', 'comparador_this_month', 'nomenclador_this_month',
      'operaciones_this_month', 'queries_this_month', 'simulador_this_month',
    ])
    expect(Object.values(RESET_CONTADORES).every(v => v === 0)).toBe(true)
  })
})
