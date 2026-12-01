'use client'

import { useState, useRef, useEffect } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { MessageCircle, Send, X, Loader2 } from 'lucide-react'
import UpgradePrompt from '@/components/ui/UpgradePrompt'
import { ApiError, MENSAJE_GENERICO, leerRespuesta, toApiError } from './api-client'

// Disclaimer breve para las respuestas del copiloto
const DISCLAIMER_SHORT =
  'Información orientativa. Consultá con un despachante matriculado para operaciones concretas.'

/**
 * Construye el prefijo de contexto del informe que se inyecta en cada pregunta
 * antes de enviarla a /api/consulta.
 * El texto resultante debe quedar bien dentro del límite de 2000 chars de `pregunta`.
 */
function buildContextPrefix(meta, costoTotal) {
  const costo = costoTotal !== null && costoTotal !== undefined
    ? `USD ${Math.round(Number(costoTotal)).toLocaleString('es-AR')}`
    : 'no disponible'

  const flete = meta.flete ? ` Flete declarado: USD ${Number(meta.flete).toLocaleString('es-AR')}.` : ''

  return (
    `[Contexto del informe] Producto: ${meta.ncmDescripcion}. ` +
    `NCM: ${meta.ncm}. ` +
    `Origen: ${meta.origenNombre}. ` +
    `Valor FOB: USD ${Number(meta.valor).toLocaleString('es-AR')}.` +
    flete +
    ` Costo total estimado puesto en Argentina: ${costo}. ` +
    `Régimen general de importación. ` +
    `Pregunta del usuario: `
  )
}

/**
 * Burbuja de mensaje individual del copiloto.
 * Reusa el mismo sistema de render Markdown que la página de consulta.
 */
function Bubble({ mensaje }) {
  if (mensaje.tipo === 'limite') {
    return (
      <UpgradePrompt
        feature={mensaje.limite?.feature}
        limit={mensaje.limite?.limit}
        used={mensaje.limite?.used}
      />
    )
  }

  const esUsuario = mensaje.tipo === 'usuario'
  const esError = mensaje.tipo === 'error'

  const texto = mensaje.texto
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim()

  return (
    <div className={`flex gap-2 ${esUsuario ? 'flex-row-reverse' : 'flex-row'}`}>
      <div
        className={`w-6 h-6 rounded-md flex items-center justify-center flex-shrink-0 text-[9px] font-body font-bold mt-0.5 ${
          esUsuario ? 'bg-surface-2 text-ink-subtle' : 'bg-primary text-on-primary'
        }`}
      >
        {esUsuario ? 'V' : 'AI'}
      </div>

      <div className={`flex flex-col max-w-[85%] ${esUsuario ? 'items-end' : 'items-start'}`}>
        {esError ? (
          <p role="alert" className="px-3 py-2 rounded-md text-xs text-red-600 bg-red-50">
            {mensaje.texto}
          </p>
        ) : esUsuario ? (
          <p className="px-3 py-2 rounded-md rounded-br-sm bg-surface-2 text-xs text-on-surface leading-relaxed">
            {mensaje.texto}
          </p>
        ) : (
          <div className="text-xs text-on-surface leading-relaxed">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={{
                p: ({ children }) => (
                  <p className="mb-1.5 last:mb-0 text-on-surface leading-relaxed">{children}</p>
                ),
                strong: ({ children }) => (
                  <strong className="font-semibold text-on-surface">{children}</strong>
                ),
                ul: ({ children }) => <ul className="mb-1.5 pl-4 space-y-0.5">{children}</ul>,
                ol: ({ children }) => (
                  <ol className="mb-1.5 pl-4 space-y-0.5 list-decimal">{children}</ol>
                ),
                li: ({ children }) => (
                  <li className="text-on-surface-variant leading-relaxed">{children}</li>
                ),
                code: ({ children }) => (
                  <code className="px-1 py-0.5 rounded-sm bg-surface-2 text-on-surface text-[11px] font-mono">
                    {children}
                  </code>
                ),
                h2: ({ children }) => (
                  <h2 className="text-sm font-semibold text-on-surface mt-2 mb-0.5">{children}</h2>
                ),
                h3: ({ children }) => (
                  <h3 className="text-xs font-semibold text-on-surface mt-2 mb-0.5">{children}</h3>
                ),
              }}
            >
              {texto}
            </ReactMarkdown>
            {mensaje.streaming && (
              <span className="inline-block w-0.5 h-3 bg-primary ml-0.5 animate-pulse align-middle" />
            )}
            {!mensaje.streaming && mensaje.texto && (
              <p className="mt-2 pt-2 border-t border-hairline-soft text-[10px] text-ink-tertiary leading-relaxed">
                {DISCLAIMER_SHORT}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * Área de input compartida entre el rail y la bottom-sheet.
 */
function InputArea({ value, onChange, onSend, cargando, placeholder }) {
  const textareaRef = useRef(null)
  const puedeEnviar = value.trim().length > 0 && !cargando

  useEffect(() => {
    const ta = textareaRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = Math.min(ta.scrollHeight, 100) + 'px'
  }, [value])

  function handleKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (puedeEnviar) onSend()
    }
  }

  return (
    <div className="flex items-end gap-2 bg-surface-1 border border-hairline rounded-lg p-2 px-3">
      <textarea
        ref={textareaRef}
        placeholder={placeholder}
        value={value}
        onChange={e => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
        rows={1}
        disabled={cargando}
        className="flex-1 bg-transparent border-0 resize-none outline-none text-xs text-on-surface placeholder:text-ink-tertiary py-1.5 max-h-24 overflow-y-auto leading-relaxed"
        style={{ minHeight: '20px' }}
      />
      <button
        onClick={onSend}
        disabled={!puedeEnviar}
        aria-label="Enviar pregunta"
        className={`flex-shrink-0 w-7 h-7 rounded-md flex items-center justify-center transition-all duration-150 ${
          puedeEnviar
            ? 'bg-primary text-on-primary hover:bg-primary-intense cursor-pointer'
            : 'bg-surface-2 text-ink-tertiary cursor-not-allowed'
        }`}
      >
        {cargando
          ? <Loader2 size={13} className="animate-spin" />
          : <Send size={13} />
        }
      </button>
    </div>
  )
}

/**
 * Lógica de chat compartida entre el rail y la hoja inferior.
 * Recibe `contextPrefix` ya construido y envía a /api/consulta.
 */
function useCopilotChat(contextPrefix) {
  const [mensajes, setMensajes] = useState([])
  const [inputTexto, setInputTexto] = useState('')
  const [cargando, setCargando] = useState(false)

  async function enviar() {
    const texto = inputTexto.trim()
    if (!texto || cargando) return

    // Límite: el prefix + la pregunta deben quedar en 2000 chars.
    const MAX_PREGUNTA = 2000
    const prefix = contextPrefix
    const preguntaFinal = (prefix + texto).slice(0, MAX_PREGUNTA)

    const historial = mensajes
      .filter(m => (m.tipo === 'usuario' || m.tipo === 'sistema') && m.texto && !m.streaming)
      .slice(-6)
      .map(m => ({ role: m.tipo === 'usuario' ? 'user' : 'assistant', content: m.texto }))

    const idUsuario = Date.now()
    setMensajes(prev => [...prev, { id: idUsuario, tipo: 'usuario', texto }])
    setInputTexto('')
    setCargando(true)

    const idSistema = Date.now() + 1
    setMensajes(prev => [...prev, { id: idSistema, tipo: 'sistema', texto: '', streaming: true }])

    // Replaces the pending bubble with an error (or the upgrade prompt) and puts the
    // question back in the input so the user can resend it with one click.
    const fallar = (err, textoParcial = '') => {
      const e = toApiError(err)
      setMensajes(prev => {
        const sinPendiente = textoParcial
          ? prev.map(m => m.id === idSistema ? { ...m, texto: textoParcial, streaming: false } : m)
          : prev.filter(m => m.id !== idSistema)
        return [
          ...sinPendiente,
          e.limite
            ? { id: idSistema + 0.5, tipo: 'limite', texto: e.message, limite: e.limite }
            : { id: idSistema + 0.5, tipo: 'error', texto: `${e.message} Podés reenviar tu pregunta.` },
        ]
      })
      if (!e.limite) setInputTexto(actual => actual || texto)
    }

    try {
      let res
      try {
        res = await fetch('/api/consulta', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pregunta: preguntaFinal, historial }),
        })
      } catch {
        throw new ApiError('No pudimos conectar con el copiloto.')
      }

      if (!res.ok) {
        // leerRespuesta throws an ApiError: limit (429), session (401), generic (5xx) or API message
        await leerRespuesta(res, 'El copiloto no está disponible en este momento. Probá de nuevo en unos minutos.')
        return
      }

      const contentType = res.headers.get('content-type') || ''

      if (contentType.includes('text/event-stream') || contentType.includes('text/plain')) {
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let textoCompleto = ''
        let errorStream = null

        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const lineas = buffer.split('\n')
          buffer = lineas.pop()
          for (const linea of lineas) {
            if (!linea.startsWith('data: ')) continue
            const payload = linea.slice(6).trim()
            if (payload === '[DONE]') break
            let evento
            try {
              evento = JSON.parse(payload)
            } catch {
              continue // malformed chunk: ignore
            }
            // The server reports stream failures as an `error` event. Parsing and handling
            // are separate so the error is not swallowed by the parse try/catch.
            if (evento.error) {
              errorStream = evento.error
              break
            }
            if (evento.texto) {
              textoCompleto += evento.texto
              setMensajes(prev =>
                prev.map(m => m.id === idSistema ? { ...m, texto: textoCompleto, streaming: true } : m)
              )
            }
          }
          if (errorStream) {
            reader.cancel().catch(() => {})
            break
          }
        }

        if (errorStream) {
          fallar(
            new ApiError('No pudimos completar la respuesta del copiloto. Probá de nuevo en unos minutos.'),
            textoCompleto
          )
        } else {
          setMensajes(prev =>
            prev.map(m => m.id === idSistema ? { ...m, streaming: false } : m)
          )
        }
      } else {
        const data = await res.json()
        setMensajes(prev =>
          prev.map(m => m.id === idSistema ? { ...m, texto: data.respuesta, streaming: false } : m)
        )
      }
    } catch (err) {
      // Connection dropped mid-stream or request failure
      fallar(err instanceof ApiError ? err : new ApiError(MENSAJE_GENERICO))
    } finally {
      setCargando(false)
    }
  }

  return { mensajes, inputTexto, setInputTexto, cargando, enviar }
}

/**
 * Contenido del chat (lista de burbujas + input).
 * Compartido entre el rail y la bottom-sheet.
 */
function ChatContent({ mensajes, inputTexto, setInputTexto, cargando, enviar, placeholder, emptyText }) {
  const scrollRef = useRef(null)
  const pegadoAbajo = useRef(true)

  function handleScroll() {
    const el = scrollRef.current
    if (!el) return
    // Si el usuario scrollea hacia arriba, dejamos de auto-bajar para que pueda leer.
    pegadoAbajo.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
  }

  useEffect(() => {
    const el = scrollRef.current
    if (el && pegadoAbajo.current) el.scrollTop = el.scrollHeight
  }, [mensajes])

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Mensajes */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-3 py-3 space-y-3 min-h-0"
      >
        {mensajes.length === 0 ? (
          <p className="text-xs text-ink-subtle text-center mt-4 leading-relaxed px-2">
            {emptyText}
          </p>
        ) : (
          mensajes.map(m => <Bubble key={m.id} mensaje={m} />)
        )}
      </div>

      {/* Input */}
      <div className="px-3 pb-3 pt-1 flex-shrink-0">
        <InputArea
          value={inputTexto}
          onChange={setInputTexto}
          onSend={enviar}
          cargando={cargando}
          placeholder={placeholder}
        />
      </div>
    </div>
  )
}

/**
 * CopilotRail — componente principal exportado.
 *
 * - Desktop: riel lateral fijo a la derecha del informe
 * - Mobile: botón flotante que abre una hoja inferior (bottom-sheet)
 *
 * Props:
 *   meta         — { ncm, ncmDescripcion, origen, origenNombre, valor, flete }
 *   costoTotal   — número o null; el costo total calculado del régimen general
 */
export default function CopilotRail({ meta, costoTotal }) {
  const contextPrefix = buildContextPrefix(meta, costoTotal)
  const chat = useCopilotChat(contextPrefix)

  // Estado de la bottom-sheet en mobile
  const [sheetAbierto, setSheetAbierto] = useState(false)

  const PLACEHOLDER = '¿Qué querés saber sobre tu importación?'
  const EMPTY_TEXT = 'Preguntame lo que quieras sobre este informe. Por ejemplo: «¿por qué pago tanto IVA?» o «¿qué es la tasa estadística?»'

  return (
    <>
      {/* ─── RAIL DESKTOP (lg+) ─── */}
      <div
        className="hidden lg:flex flex-col bg-surface-1 border border-hairline rounded-lg overflow-hidden"
        style={{ height: 'min(680px, calc(100vh - 3rem))' }}
      >
        {/* Header */}
        <div className="flex items-center gap-2 px-4 py-3 border-b border-hairline flex-shrink-0">
          <MessageCircle size={14} className="text-primary" />
          <span className="font-body text-xs font-semibold text-on-surface">Copiloto IA</span>
        </div>

        {/* Chat */}
        <ChatContent
          {...chat}
          placeholder={PLACEHOLDER}
          emptyText={EMPTY_TEXT}
        />
      </div>

      {/* ─── BOTÓN FLOTANTE MOBILE (hasta lg) — naranja: es la acción de IA ─── */}
      <button
        onClick={() => setSheetAbierto(true)}
        aria-label="Abrir copiloto de IA"
        className="lg:hidden fixed bottom-[76px] right-4 z-40 w-12 h-12 rounded-full bg-primary text-on-primary flex items-center justify-center transition-transform hover:scale-105 cursor-pointer"
      >
        <MessageCircle size={20} />
      </button>

      {/* ─── BOTTOM SHEET MOBILE ─── */}
      {sheetAbierto && (
        <>
          {/* Overlay */}
          <div
            className="lg:hidden fixed inset-0 z-40 bg-on-surface/40"
            onClick={() => setSheetAbierto(false)}
          />

          {/* Sheet */}
          <div className="lg:hidden fixed bottom-0 left-0 right-0 z-50 flex flex-col bg-surface-1 border-t border-hairline rounded-t-xl overflow-hidden"
            style={{ height: '65vh', paddingBottom: 'env(safe-area-inset-bottom)' }}
          >
            {/* Handle + header */}
            <div className="flex items-center justify-between px-4 pt-3 pb-2 flex-shrink-0">
              <div className="flex items-center gap-2">
                <MessageCircle size={14} className="text-primary" />
                <span className="font-body text-xs font-semibold text-on-surface">Copiloto IA</span>
              </div>
              <button
                onClick={() => setSheetAbierto(false)}
                aria-label="Cerrar copiloto"
                className="w-7 h-7 rounded-md bg-surface-2 flex items-center justify-center hover:bg-hairline transition-colors cursor-pointer"
              >
                <X size={14} className="text-on-surface-variant" />
              </button>
            </div>
            <div className="h-px bg-hairline flex-shrink-0" />

            {/* Chat */}
            <div className="flex-1 min-h-0">
              <ChatContent
                {...chat}
                placeholder={PLACEHOLDER}
                emptyText={EMPTY_TEXT}
              />
            </div>
          </div>
        </>
      )}
    </>
  )
}
