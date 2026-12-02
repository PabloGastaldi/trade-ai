import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { calcularImportacion } from '@/lib/calculadora/calc-importacion'
import { estimarLogistica } from '@/lib/calculadora/estimar-logistica'
import { consumirUso, devolverUso, respuestaLimite } from '@/lib/usage-limiter'

export async function POST(request) {
  const supabaseUser = await createClient()
  const { data: { user }, error: authError } = await supabaseUser.auth.getUser()
  if (authError || !user) {
    return NextResponse.json({ error: 'No autenticado' }, { status: 401 })
  }

  let body
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Body inválido' }, { status: 400 })
  }

  const {
    ncm_code,
    valor_fob,
    flete_internacional = 0,
    seguro_internacional = null,
    pais_origen = null,
    condicion_iva = 'responsable_inscripto',
    regimen = null,
    peso_kg = null,
    modo = 'maritimo',
  } = body

  if (!ncm_code) return NextResponse.json({ error: 'ncm_code requerido' }, { status: 400 })
  if (typeof valor_fob !== 'number' || valor_fob <= 0) {
    return NextResponse.json({ error: 'valor_fob debe ser mayor a 0' }, { status: 400 })
  }

  // Atomic reserve of one plan unit (fails closed). Charged before the work runs.
  const uso = await consumirUso(supabaseUser, user.id, 'calculadora')
  if (!uso.permitido) return respuestaLimite(uso)

  try {
    const serviceClient = createServiceClient()
    const resultado = await calcularImportacion(serviceClient, {
      ncm_code,
      valor_fob,
      flete_internacional,
      seguro_internacional,
      pais_origen_iso3: pais_origen,
      condicion_iva,
      regimen,
      peso_kg,
      modo,
    })
    if (resultado.error) {
      return NextResponse.json({ ok: false, error: resultado.error }, { status: 400 })
    }

    // Logística post-CIF (gastos portuarios, despachante, flete interno, bancarios):
    // SOLO aplica al régimen general (despacho formal). El courier es puerta a puerta —
    // la tarifa del operador ya cubre el transporte y no hay despachante ni gastos portuarios.
    const esCourierRegimen = regimen === 'courier_comercial' || regimen === 'courier_personal' || regimen === 'puerta_a_puerta'
    let logistica = null
    if (resultado.valores_base && !esCourierRegimen) {
      logistica = estimarLogistica({
        fob: valor_fob,
        cif: resultado.valores_base.cif,
        peso_kg,
        modo,
      })
    }

    return NextResponse.json({ ok: true, data: { ...resultado, logistica } })
  } catch (err) {
    // calcularImportacion reports user errors via { error } (handled above as 400);
    // a throw is an unexpected server-side failure: refund the reserved unit.
    console.error('[calculadora/importacion] Error:', err?.message)
    await devolverUso(user.id, 'calculadora')
    return NextResponse.json({ ok: false, error: 'No pudimos calcular los costos. Probá de nuevo en unos minutos.' }, { status: 500 })
  }
}
