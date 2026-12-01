// lib/monthly-reset.js
//
// Monthly usage counter reset. The logic lives in the database
// (RPC apply_monthly_reset, see supabase/migrations/20261201000000_lock_users_profile.sql)
// because users can no longer write protected users_profile columns directly.
//
// The RPC is bound to auth.uid(): it takes no user id. consume_usage() already
// applies the reset internally, so this wrapper is only needed for callers that
// want to reset without consuming.
//
// Semantics (unchanged): no reset date -> anchor cycle at now + 1 month;
// expired cycle -> zero all counters and advance to the next strictly-future
// boundary; current cycle -> no-op. The cycle is anchored on queries_reset_date.

// Every monthly counter is reset together (kept in sync with the SQL function).
export const RESET_CONTADORES = {
  queries_this_month:     0,
  calcs_this_month:       0,
  simulador_this_month:   0,
  comparador_this_month:  0,
  nomenclador_this_month: 0,
  operaciones_this_month: 0,
}

/**
 * Applies the monthly reset if due.
 * Throws on RPC error so callers fail closed.
 *
 * @param {object} supabase — client with the user's session
 * @returns {Promise<boolean>} true if counters were reset/initialised
 */
export async function aplicarResetMensual(supabase) {
  const { data, error } = await supabase.rpc('apply_monthly_reset')
  if (error) throw new Error(`apply_monthly_reset failed: ${error.message}`)
  return data === true
}
