// Shared fetch helper for the /importar flow.
//
// Turns every failure into an ApiError with a user-facing Spanish message, so
// the UI can show a specific message near the action:
//   - 429 + limitAlcanzado -> error.limite (render <UpgradePrompt />)
//   - 401                  -> session expired
//   - network error / 5xx  -> generic "try again" message
//   - other 4xx            -> the message sent by the API
//
// The raw server detail of 5xx responses is never shown.

export const MENSAJE_GENERICO = 'No pudimos completar el paso. Probá de nuevo en unos minutos.'

export class ApiError extends Error {
  constructor(message, { status = 0, limite = null } = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    // { feature, limit, used } when the plan limit was reached, otherwise null
    this.limite = limite
  }
}

export function toApiError(err) {
  return err instanceof ApiError ? err : new ApiError(MENSAJE_GENERICO)
}

/**
 * Parses a Response. Returns the JSON body when ok, throws ApiError otherwise.
 * `body.ok === false` (calculadora contract) is also treated as an error.
 */
export async function leerRespuesta(res, fallback = MENSAJE_GENERICO) {
  const body = await res.json().catch(() => null)

  if (res.status === 429 && body?.limitAlcanzado) {
    throw new ApiError(body.error ?? 'Alcanzaste el límite de tu plan.', {
      status: 429,
      limite: { feature: body.feature, limit: body.limit, used: body.used },
    })
  }
  if (res.status === 401) {
    throw new ApiError('Tu sesión venció. Iniciá sesión de nuevo para continuar.', { status: 401 })
  }
  if (res.status >= 500) throw new ApiError(fallback, { status: res.status })
  if (!res.ok || body?.ok === false) {
    throw new ApiError(body?.error ?? fallback, { status: res.status })
  }
  return body
}

/** fetch + leerRespuesta. Network failures become the generic ApiError. */
export async function llamarApi(url, options, fallback) {
  let res
  try {
    res = await fetch(url, options)
  } catch {
    throw new ApiError(fallback ?? MENSAJE_GENERICO)
  }
  return leerRespuesta(res, fallback)
}
