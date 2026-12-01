import { describe, it, expect } from 'vitest'
import { calcularImportacion } from '@/lib/calculadora/calc-importacion.js'

// Minimal thenable query-builder stub: every builder method returns the chain,
// and awaiting it (or .single()) resolves to the table's canned result.
function makeSupabase(arancel: Record<string, number | null>) {
  const results: Record<string, any> = {
    ncm: {
      data: {
        codigo_ncm: '85171300000',
        descripcion: 'Teléfonos inteligentes',
        aranceles_importacion: { aec: 10, die: 10, dii: 0, te: 3, iva: 21, ...arancel },
      },
      error: null,
    },
    country_codes: { data: { name_es: 'China' }, error: null },
    acuerdos_importacion: { data: [], error: null },
  }
  return {
    from: (table: string) => {
      const res = results[table]
      const chain: any = {
        then: (ok: any, ko: any) => Promise.resolve(res).then(ok, ko),
      }
      for (const m of ['select', 'eq', 'ilike', 'order', 'limit']) chain[m] = () => chain
      chain.single = () => Promise.resolve(res)
      return chain
    },
  } as any
}

const params = {
  ncm_code: '85171300000',
  valor_fob: 1000,
  flete_internacional: 0,
  seguro_internacional: 0,
  pais_origen_iso3: 'CHN',
  condicion_iva: 'responsable_inscripto',
  regimen: 'general',
}

async function desglose(arancel: Record<string, number | null>) {
  const r: any = await calcularImportacion(makeSupabase(arancel), { ...params, flete_internacional: 100 })
  return r.resultado.desglose
}

describe('calcularImportacion — iva_ad / gan / iibb', () => {
  it('applies the default rates (20 / 6 / 2.5) when the DB value is NULL', async () => {
    const d = await desglose({ iva_ad: null, gan: null, iibb: null })
    expect(d.iva_adicional.alicuota).toBe(20)
    expect(d.percepcion_ganancias.alicuota).toBe(6)
    expect(d.ingresos_brutos.alicuota).toBe(2.5)
    expect(d.iva_adicional.monto).toBeGreaterThan(0)
  })

  it('honours a real 0 from the DB (nothing charged)', async () => {
    const d = await desglose({ iva_ad: 0, gan: 0, iibb: 0 })
    expect(d.iva_adicional.monto).toBe(0)
    expect(d.percepcion_ganancias.monto).toBe(0)
    expect(d.ingresos_brutos.monto).toBe(0)
  })

  it('uses explicit non-zero DB values', async () => {
    const d = await desglose({ iva_ad: 10, gan: 3, iibb: 1 })
    expect(d.iva_adicional.alicuota).toBe(10)
    expect(d.percepcion_ganancias.alicuota).toBe(3)
    expect(d.ingresos_brutos.alicuota).toBe(1)
  })
})
