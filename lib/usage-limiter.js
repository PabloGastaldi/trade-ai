// lib/usage-limiter.js
//
// Atomic metering of plan-limited features.
//
// consumirUso() reserves one unit via the consume_usage RPC (SECURITY DEFINER,
// bound to auth.uid()). The reset-if-due, the limit check and the increment
// happen in a single UPDATE, so there is no check-then-act race and a client
// that aborts mid-request cannot avoid being charged. The unit is NOT refunded
// if the operation later fails (simplicity over refunds).
//
// The plan limit comes from plans-config.js on the server. Calling the RPC
// directly with another limit can only increment the caller's own counter.
//
// Fails closed: if the plan or the RPC cannot be read, usage is denied (503).

import { NextResponse } from 'next/server'
import { getPlanConfig } from './plans-config'

// feature -> consume_usage feature key and plans-config limit key
const FEATURE_MAP = {
  consulta:    { rpcFeature: 'queries',     limitKey: 'consulta' },
  simulador:   { rpcFeature: 'simulador',   limitKey: 'simulador' },
  comparador:  { rpcFeature: 'comparador',  limitKey: 'comparador' },
  nomenclador: { rpcFeature: 'nomenclador', limitKey: 'nomenclador' },
  operaciones: { rpcFeature: 'operaciones', limitKey: 'operaciones' },
  calculadora: { rpcFeature: 'calculadora', limitKey: 'calculadora' },
}

const ERROR_VERIFICACION = {
  permitido: false,
  errorTecnico: true,
  motivo: 'No pudimos verificar tu uso en este momento. Intentá de nuevo en unos minutos.',
}

/**
 * Atomically consumes one unit of a feature.
 *
 * @param {object} supabase — client with the user's session
 * @param {string} userId
 * @param {'consulta'|'simulador'|'comparador'|'nomenclador'|'operaciones'|'calculadora'} feature
 * @returns {Promise<{ permitido: boolean, usado?: number, limite?: number|null, motivo?: string, limitAlcanzado?: boolean, errorTecnico?: boolean }>}
 */
export async function consumirUso(supabase, userId, feature) {
  const info = FEATURE_MAP[feature]
  if (!info) {
    console.error('[usage-limiter] unknown feature:', feature)
    return ERROR_VERIFICACION
  }

  try {
    const { data: perfil, error: perfilError } = await supabase
      .from('users_profile')
      .select('plan_type')
      .eq('id', userId)
      .single()

    if (perfilError || !perfil) {
      console.error('[usage-limiter] profile read failed:', perfilError?.message)
      return ERROR_VERIFICACION
    }

    const planId = perfil.plan_type ?? 'free'
    const limits = getPlanConfig(planId).limits[info.limitKey]
    const limite = limits?.monthly ?? null

    const { data, error } = await supabase.rpc('consume_usage', {
      p_feature: info.rpcFeature,
      p_limit: limite, // null = unlimited
    })

    if (error || !data || typeof data.allowed !== 'boolean') {
      console.error('[usage-limiter] consume_usage failed:', error?.message)
      return ERROR_VERIFICACION
    }

    if (!data.allowed) {
      const planLabel = planId === 'free' ? 'gratuito' : planId
      return {
        permitido: false,
        usado: data.used,
        limite,
        limitAlcanzado: true,
        motivo: `Alcanzaste el límite de ${limite} ${limits?.label ?? feature} del plan ${planLabel}. Actualizá tu plan para continuar.`,
      }
    }

    return { permitido: true, usado: data.used, limite }
  } catch (err) {
    console.error('[usage-limiter] exception:', err?.message)
    return ERROR_VERIFICACION
  }
}

/**
 * Builds the standard denial response for a consumirUso() result.
 * 429 + limitAlcanzado when the plan limit is reached; 503 on technical error.
 */
export function respuestaLimite(resultado) {
  if (resultado.errorTecnico) {
    return NextResponse.json({ error: resultado.motivo }, { status: 503 })
  }
  return NextResponse.json(
    { error: resultado.motivo, limitAlcanzado: true },
    { status: 429 }
  )
}
