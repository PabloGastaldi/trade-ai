// ─────────────────────────────────────────────────────────────
// RATE LIMITER — pluggable
//
// crearLimiter() devuelve un limiter con `check(key)` ASYNC:
//  - Si UPSTASH_REDIS_REST_URL y UPSTASH_REDIS_REST_TOKEN están definidas,
//    usa Upstash Redis (ventana fija compartida entre instancias serverless).
//  - Si no, cae a RateLimiter en memoria (por instancia: NO es una defensa real
//    en serverless) y loguea un warning una sola vez en producción.
//    Si Redis falla en runtime también cae a memoria (fail-soft, con log).
//
// RateLimiter (en memoria) sigue exportado y es síncrono.
//
// Cada entrada: { count: number, resetAt: number (epoch ms) }
// ─────────────────────────────────────────────────────────────

import { Ratelimit } from '@upstash/ratelimit'
import { Redis } from '@upstash/redis'

export class RateLimiter {
  /**
   * @param {object} opciones
   * @param {number} opciones.limite    - Máximo de requests permitidos por ventana
   * @param {number} opciones.ventanaMs - Duración de la ventana en milisegundos
   */
  constructor({ limite, ventanaMs }) {
    this.limite    = limite
    this.ventanaMs = ventanaMs
    this._mapa     = new Map() // key → { count, resetAt }
    this._limpiezaEn = Date.now() + ventanaMs * 5 // limpiar cada 5 ventanas
  }

  /**
   * Verifica si la key dada está dentro del límite.
   * @param {string} key - Identificador (IP, userId, etc.)
   * @returns {{ permitido: boolean, restante: number, resetAt: number }}
   */
  check(key) {
    const ahora = Date.now()

    // Limpieza periódica para evitar crecimiento infinito del Map
    if (ahora > this._limpiezaEn) {
      this._limpiar(ahora)
      this._limpiezaEn = ahora + this.ventanaMs * 5
    }

    const entrada = this._mapa.get(key)

    if (!entrada || ahora > entrada.resetAt) {
      this._mapa.set(key, { count: 1, resetAt: ahora + this.ventanaMs })
      return { permitido: true, restante: this.limite - 1, resetAt: ahora + this.ventanaMs }
    }

    if (entrada.count >= this.limite) {
      return { permitido: false, restante: 0, resetAt: entrada.resetAt }
    }

    entrada.count++
    return { permitido: true, restante: this.limite - entrada.count, resetAt: entrada.resetAt }
  }

  // Elimina entradas expiradas
  _limpiar(ahora) {
    for (const [key, entrada] of this._mapa) {
      if (ahora > entrada.resetAt) this._mapa.delete(key)
    }
  }
}

/**
 * Extrae la IP real del cliente desde los headers del request.
 * Vercel y la mayoría de proxies envían x-forwarded-for.
 *
 * @param {Request} request
 * @returns {string}
 */
export function getClientIp(request) {
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    'unknown'
  )
}

// ─────────────────────────────────────────────────────────────
// Pluggable limiter
// ─────────────────────────────────────────────────────────────

let _redis = null
let _avisoMemoriaEmitido = false

export function redisConfigurado() {
  return Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN)
}

function getRedis() {
  if (!_redis) {
    _redis = new Redis({
      url:   process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN,
    })
  }
  return _redis
}

// Test helper: reset module-level state.
export function _resetRateLimitState() {
  _redis = null
  _avisoMemoriaEmitido = false
}

/**
 * @param {object} opciones
 * @param {number} opciones.limite
 * @param {number} opciones.ventanaMs
 * @param {string} opciones.prefijo — namespace para las keys en Redis
 * @returns {{ check: (key: string) => Promise<{ permitido: boolean, restante: number, resetAt: number }> }}
 */
export function crearLimiter({ limite, ventanaMs, prefijo }) {
  const memoria = new RateLimiter({ limite, ventanaMs })
  let upstash = null

  function getUpstash() {
    if (!upstash) {
      upstash = new Ratelimit({
        redis:   getRedis(),
        limiter: Ratelimit.fixedWindow(limite, `${Math.round(ventanaMs / 1000)} s`),
        prefix:  `rl:${prefijo}`,
        timeout: 1000,
      })
    }
    return upstash
  }

  return {
    async check(key) {
      if (!redisConfigurado()) {
        if (process.env.NODE_ENV === 'production' && !_avisoMemoriaEmitido) {
          _avisoMemoriaEmitido = true
          console.warn('[rate-limit] UPSTASH_REDIS_REST_URL/TOKEN no configuradas — usando rate limit en memoria (no efectivo entre instancias serverless)')
        }
        return memoria.check(key)
      }

      try {
        const r = await getUpstash().limit(key)
        return { permitido: r.success, restante: r.remaining, resetAt: r.reset }
      } catch (err) {
        console.error('[rate-limit] Upstash error, usando memoria:', err?.message)
        return memoria.check(key)
      }
    },
  }
}
