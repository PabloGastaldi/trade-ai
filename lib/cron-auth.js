// lib/cron-auth.js
//
// Authorizes Vercel Cron requests. When CRON_SECRET is set in the project,
// Vercel sends `Authorization: Bearer <CRON_SECRET>` on every cron invocation.
// Fails closed: if CRON_SECRET is unset, nothing is authorized (also in dev).

import { timingSafeEqual } from 'node:crypto'

export function cronAutorizado(request) {
  const secret = process.env.CRON_SECRET
  if (!secret) return false

  const header = request.headers.get('authorization') ?? ''
  const esperado = Buffer.from(`Bearer ${secret}`)
  const recibido = Buffer.from(header)

  // timingSafeEqual requires equal lengths; a length mismatch is rejected up front.
  if (recibido.length !== esperado.length) return false
  return timingSafeEqual(recibido, esperado)
}
