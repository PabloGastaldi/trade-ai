# trade.ai — Contexto del Proyecto

## Qué es
Producto import-first para PYMEs argentinas que importan ocasionalmente. Un solo recorrido guiado
(`/importar`: producto → origen → valor) responde: cuánto sale puesto en Argentina, qué se necesita
para importarlo legalmente y si conviene según el origen. El informe se convierte en una operación
gestionable (checklist + Kanban) y un copiloto IA (Claude Haiku) responde dudas con el informe como contexto.
Usuarios: dueños de PYME que no dominan comercio exterior; no se expone jerga aduanera.

La exportación fue eliminada del producto. Las herramientas sueltas del modelo viejo (inicio, simulador,
calculadora, comparador, nomenclador, catálogo, mercados) se eliminaron; sus APIs internas que usa el flujo siguen.

## Stack
- Next.js 14 (App Router, JS) en Vercel · API Routes · Tailwind 3 · Lucide · react-markdown + remark-gfm
- Supabase (Postgres + Auth). Esquema y reconstrucción: `docs/database.md`
- Claude Haiku 4.5 (clasificación y respuestas) · Pinecone (RAG normativo) · MercadoPago Checkout Pro
- Rate limit: Upstash si está configurado, memoria si no (`lib/rate-limit.js`)
- Idioma de la app: español (Argentina)

## Design tokens
La fuente de verdad es `tailwind.config.js` y `app/globals.css` (sistema claro estilo Intercom). No inventar colores.
- Superficies: `bg-surface` (#f5f1ec crema), `bg-surface-1` (#fff cards), `bg-surface-2` (#ebe7e1)
- Texto: `text-on-surface` (#111 charcoal), `text-on-surface-variant` (#626260), `text-ink-subtle`, `text-ink-tertiary`
- Acento: `bg-primary` (#ff5600 naranja, reservado a CTA/IA), `primary-intense` (hover), `text-on-primary`
- Bordes: `border-hairline` (#d3cec6), `hairline-soft`
- Fuentes (next/font en `app/layout.js`): Inter para todo (`font-body/display/logo`), JetBrains Mono para NCM y montos (`font-mono`)
- Estados: `text-emerald-600`, `text-red-600`, `text-amber-600`
- Referencia de diseño: `openspec/changes/intercom-redesign/DESIGN-intercom.md` (`design.md` en la raíz está obsoleto)

## Rutas
- Páginas: `/importar` (puerta principal), `/operaciones` (+ `/[id]`), `/consulta` (chat), `/historial`, `/cuenta`, `/planes`,
  auth (`/login`, `/registro`, …), landing `/`, `/terminos`, `/privacidad`
- Post-login siempre a `/importar`. `app/(app)/page.js` NO debe existir (colisiona con `app/page.js`: los route groups no generan segmento).
- APIs: `/api/consulta` (chat con streaming), `/api/simulador` (informe: NCM + país + régimen), `/api/calculadora/importacion` (costos),
  `/api/comparador` (comparar orígenes), `/api/nomenclador/clasificar` (producto → NCM), `/api/ncm-search`, `/api/operaciones*`,
  `/api/checkout`, `/api/historial/[id]`, `/api/webhooks/mercadopago`
- Sidebar y MobileNav: Importar, Operaciones, Chat IA, cuenta.

## Flujo `/importar` (`app/(app)/importar/`)
- `ImportarClient.js`: stepper de 3 pasos. Condición frente a IVA/ARCA se elige en el paso de valor. Link compartible por query
  params (`/importar?ncm=&pais=&valor=&flete=&regimen=&iva=`).
- `ImportReport.jsx`: costo total, desglose de impuestos y logística, requisitos (organismos, documentos), comparación de orígenes a demanda.
- `CopilotRail.jsx`: chat contextual sobre `/api/consulta`.
- `api-client.js` + `ErrorAviso.jsx`: todo fetch del flujo usa `llamarApi`; los errores se muestran junto a la acción con reintento, y
  el límite de plan (429 `limitAlcanzado`) renderiza `components/ui/UpgradePrompt.jsx`. Nunca mostrar detalle crudo de errores 5xx.
- El NCM viaja oculto en el estado; el usuario ve la descripción.

## Planes y cuotas
Fuente: `lib/plans-config.js` (`getPlanConfig`). Límites mensuales actuales:

| Feature | Gratuito | Pro | Empresa |
|---|---|---|---|
| consulta (chat) | 10 | 100 | ilimitada |
| simulador, calculadora, comparador, operaciones, nomenclador | 10 c/u | ilimitado | ilimitado |

- `lib/usage-limiter.js`: `consumirUso(supabase, userId, feature)` reserva una unidad ANTES del trabajo (RPC `consume_usage`,
  atómico, falla cerrado con 503); `respuestaLimite()` arma el 429/503; `devolverUso(userId, feature)` devuelve la unidad
  (RPC `refund_usage`, solo `service_role`) y se llama SOLO ante fallos del servidor (5xx: LLM, DB, excepciones), nunca por errores
  del usuario (4xx) ni por resultados vacíos.
- Los contadores `*_this_month` de `users_profile` solo se modifican vía RPC `SECURITY DEFINER` o `service_role`.
  `lib/monthly-reset.js` + `apply_monthly_reset`: reset mensual.
- Cliente service role: `lib/supabase/service.js` (`createServiceClient`). No crear más copias.

## Datos (ver `docs/database.md`)
- `ncm` (10.433 posiciones de 8 dígitos; `codigo_ncm` TEXT de 11 dígitos = 8 + `000`) y `aranceles_importacion`
  (solo `aec` y `die` vienen de la fuente; `iva=21`, `te=3`, `dii=0` son defaults; `iva_ad/gan/iibb` NULL → el cálculo usa 20/6/2,5).
- `acuerdos_importacion` está VACÍA; `acuerdos_generales` tiene 4 filas reconstruidas. La UI debe decir "dato no cargado", no "sin preferencia".
- NTM (UNCTAD): `ntm_measures`, `ntm_measures_affecting_argentina`, `ntm_measures_applied_by_argentina`; `country_codes`.
- Operativas: `documentos_requeridos`, `regimen_intervenciones`, `restricciones_regimenes`, `productos_regimen` (vacía).
- App: `users_profile`, `queries_log`, `documents_registry`, `operations`, `operation_documents`, `operation_timeline`.
- `granos_bcr` y `user_products` quedaron sin uso (se mantienen en las migraciones por historial). `operaciones` todavía lee `user_products` para ofrecer productos, pero ya no hay forma de crearlos.
- Búsqueda por prefijo de NCM: rango `gte`/`lt` sobre el TEXT; normalizar siempre con `normalizarCodigoNCM()` (`lib/ncm-lookup.js`).
- Cálculo de costos: `lib/calculadora/calc-importacion.js`. Regímenes: `general`, `courier_comercial`, `courier_personal`,
  `puerta_a_puerta`, `pef`, `correo_upu`. Condiciones IVA: `responsable_inscripto`, `monotributista`, `consumidor_final`, `exento`.

## Convenciones
- Dominio en español (`derechoImportacion`), técnico en inglés (`fetchData`). Componentes PascalCase, utilidades camelCase.
- Tailwind para estilos nuevos; CSS modules solo en archivos legacy. Sin emojis (SVG o Lucide).
- Copy de UI en español neutro y claro para no expertos; código y comentarios en inglés.
- Tests: `npm test` (vitest). Lint: `npm run lint`. Verificar `npm run build` antes de dar un cambio por listo.

## Reglas estrictas (NUNCA violar)
1. Nunca hardcodear API keys o credenciales
2. Nunca modificar datos de la base sin confirmación explícita
3. Nunca borrar archivos sin preguntar primero
4. Toda respuesta del copiloto incluye el disclaimer legal
5. Las consultas responden en español argentino
6. Commit tras cada cambio funcional importante
7. Nunca deshabilitar el rate limiting ni la validación HMAC del webhook
8. Nunca loguear emails, user_ids u otros datos de usuario

## Disclaimer obligatorio
"Esta información es orientativa y está respaldada por fuentes oficiales.
Para operaciones concretas, consultá con un despachante de aduana
matriculado o un profesional de comercio exterior."

## Entorno de desarrollo
- macOS. `npm run dev` en cualquier puerto libre (`npm run dev -- -p 3005`)
- Supabase cloud; datos crudos fuera del repo en `DATA_DIR` (ver `docs/database.md`)
- Validar SQL en un Postgres local descartable con `scripts/db/local-supabase-stub.sql` + migraciones + `npm run db:smoke`
