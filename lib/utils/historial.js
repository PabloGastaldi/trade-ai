// lib/utils/historial.js
//
// Validates and normalizes the chat `historial` sent by the client BEFORE any
// quota is consumed. Anthropic rejects empty content, a first assistant turn
// and (depending on the version) consecutive turns of the same role; a request
// the model rejects must be a 400 for the caller, never a refunded 5xx.

export const MAX_HISTORIAL = 10
export const MAX_CONTENT_HISTORIAL = 4000

/**
 * @param {unknown} raw
 * @returns {{ ok: true, historial: Array<{role: 'user'|'assistant', content: string}> } | { ok: false, error: string }}
 */
export function normalizarHistorial(raw) {
  if (raw === undefined || raw === null) return { ok: true, historial: [] }
  if (!Array.isArray(raw)) return { ok: false, error: 'El historial no es válido.' }

  const limpio = []
  for (const m of raw) {
    if (!m || typeof m !== 'object' || typeof m.content !== 'string' || !['user', 'assistant'].includes(m.role)) {
      return { ok: false, error: 'El historial no es válido.' }
    }
    const content = m.content.trim().slice(0, MAX_CONTENT_HISTORIAL)
    if (!content) continue // empty turns are dropped
    const ultimo = limpio[limpio.length - 1]
    if (ultimo && ultimo.role === m.role) ultimo.content += `\n\n${content}` // merge same-role neighbours
    else limpio.push({ role: m.role, content })
  }

  let historial = limpio.slice(-MAX_HISTORIAL)
  while (historial.length > 0 && historial[0].role !== 'user') historial = historial.slice(1) // must start with user
  if (historial.length > 0 && historial[historial.length - 1].role === 'user') historial = historial.slice(0, -1) // the new question follows
  return { ok: true, historial }
}
