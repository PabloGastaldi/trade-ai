#!/usr/bin/env node

/**
 * Builds clean, load-ready CSV seeds for the database from the raw local datasets.
 *
 * Usage:
 *   DATA_DIR=/path/to/trade-ai-data node scripts/db/build-seeds.js
 *   (or `npm run db:build-seeds` with DATA_DIR exported)
 *
 * DATA_DIR is REQUIRED (no default on purpose). The raw files are only read,
 * never modified or copied into the repo. Output goes to ./build/db (gitignored).
 *
 * Expected inputs under DATA_DIR:
 *   1-ncm/Nueva carpeta/NCM_2022_COMPLETO.csv   NCM + tariff columns (see NOTES below)
 *   tablas_completas_v2.xlsx                    documentos_requeridos / regimen_intervenciones /
 *                                               restricciones_regimenes (3 sheets)
 *   ntm_argentina_filtrado.csv                  UNCTAD TRAINS NTM rows involving ARG -> ntm_measures
 *   ntm_argentina.csv                           full NTM file -> affecting / applied_by tables
 *
 * Outputs (build/db):
 *   ncm.csv, aranceles_importacion.csv, documentos_requeridos.csv,
 *   regimen_intervenciones.csv, restricciones_regimenes.csv, ntm_measures.csv,
 *   ntm_measures_affecting_argentina.csv, ntm_measures_applied_by_argentina.csv
 *
 * NOTES ON THE NCM SOURCE (inspected on the 2022 file; see docs/database.md)
 *   - Only `aec_tec` (AEC/TEC) and `derecho_importacion` (DIE) look like import tariffs
 *     and are mapped. `derecho_exportacion` is an export duty (unused by the app).
 *   - `percepcion_ganancias` and `percepcion_iva` are IDENTICAL in 100% of the rows
 *     and range 0-8 in quarter steps (looks like export reintegros, not perceptions;
 *     real perceptions are 6% / 20%). They are NOT mapped: explicit defaults below.
 *   - `impuestos_internos` repeats the import duty on some rows (sugar, trucks): unreliable,
 *     not part of the app schema, not mapped.
 *   - The file has no IVA, statistics fee, intrazona duty or IIBB columns: explicit defaults.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'csv-parse/sync'
import XLSX from 'xlsx'

// ─────────────────────────────────────────────
// CONFIG
// ─────────────────────────────────────────────
const DATA_DIR = process.env.DATA_DIR
if (!DATA_DIR) {
  console.error('Error: set the DATA_DIR env var to the folder with the raw datasets.')
  console.error('Example: DATA_DIR=/path/to/trade-ai-data npm run db:build-seeds')
  process.exit(1)
}

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const OUT_DIR = path.join(REPO_ROOT, 'build', 'db')

const FILES = {
  ncm: path.join(DATA_DIR, '1-ncm', 'Nueva carpeta', 'NCM_2022_COMPLETO.csv'),
  tablas: path.join(DATA_DIR, 'tablas_completas_v2.xlsx'),
  ntmFiltrado: path.join(DATA_DIR, 'ntm_argentina_filtrado.csv'),
  ntmFull: path.join(DATA_DIR, 'ntm_argentina.csv'),
}

// ─────────────────────────────────────────────
// EXPLICIT TAX DEFAULTS (domain assumptions, NOT present in the source file)
// ─────────────────────────────────────────────
// IVA general rate. The source has no IVA column. 10.5% positions (capital goods,
// some food) are NOT modelled: every row gets 21%. Same value the app falls back to.
const DEFAULT_IVA = 21.0
// Tasa de estadística on extrazona imports. Not in the source. 3% matches the flat
// rate hardcoded for couriers in calc-importacion.js.
const DEFAULT_TE = 3.0
// Intrazona (Mercosur) duty. Not in the source. 0 = Mercosur free trade; known
// exceptions (autos, sugar) are not modelled.
const DEFAULT_DII = 0.0
// NULL = "not defined per position": calc-importacion.js applies its own default rates
// (20 / 6 / 2.5) only for NULL (`??`), UIs show "—" and the LLM context omits them.
const DEFAULT_IVA_AD = null
const DEFAULT_GAN = null
const DEFAULT_IIBB = null

// ─────────────────────────────────────────────
// NCM SECTIONS (standard HS 21 sections by chapter)
// ─────────────────────────────────────────────
const SECCIONES = [
  ['I', 1, 5], ['II', 6, 14], ['III', 15, 15], ['IV', 16, 24], ['V', 25, 27],
  ['VI', 28, 38], ['VII', 39, 40], ['VIII', 41, 43], ['IX', 44, 46], ['X', 47, 49],
  ['XI', 50, 63], ['XII', 64, 67], ['XIII', 68, 70], ['XIV', 71, 71], ['XV', 72, 83],
  ['XVI', 84, 85], ['XVII', 86, 89], ['XVIII', 90, 92], ['XIX', 93, 93], ['XX', 94, 96],
  ['XXI', 97, 99],
]

function seccionDeCapitulo(cap) {
  const n = Number(cap)
  const s = SECCIONES.find(([, from, to]) => n >= from && n <= to)
  return s ? s[0] : null
}

// ─────────────────────────────────────────────
// NTM LABELS (same wording as lib/ntm-lookup.js NTM_CATEGORIAS)
// ─────────────────────────────────────────────
const NTM_CATEGORIAS = {
  A: 'Sanitaria/Fitosanitaria (SPS)',
  B: 'Barrera técnica (TBT)',
  C: 'Inspección previa al embarque',
  D: 'Medidas contingentes de comercio',
  E: 'Licencias, cuotas, prohibiciones',
  F: 'Control de precios',
  G: 'Medidas financieras',
  H: 'Medidas anticompetitivas',
  I: 'Medidas de inversión',
  J: 'Restricciones de distribución',
  K: 'Restricciones post-venta',
  L: 'Subsidios',
  M: 'Obstáculos de gobierno',
  N: 'Propiedad intelectual',
  O: 'Reglas de origen',
  P: 'Medida de exportación',
}

function tipoMedida(ntmCode) {
  if (!ntmCode) return 'Sin clasificar'
  const letra = ntmCode.charAt(0).toUpperCase()
  return NTM_CATEGORIAS[letra] ?? `Categoría ${letra}`
}

// Same rule as lib/ntm-lookup.js resolverCobertura
function cobertura(full, partial) {
  if (full === 1) return 'total'
  if (partial === 1) return 'parcial'
  return 'específica'
}

// ─────────────────────────────────────────────
// CSV helpers
// ─────────────────────────────────────────────
function readCsv(file) {
  return parse(fs.readFileSync(file), {
    columns: true,
    bom: true,
    skip_empty_lines: true,
    relax_column_count: true,
    trim: true,
  })
}

function csvCell(v) {
  if (v === null || v === undefined) return '' // unquoted empty = NULL for \copy ... CSV
  const s = String(v)
  if (s === '') return '""'
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function writeCsv(name, columns, rows) {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const lines = [columns.join(',')]
  for (const r of rows) lines.push(columns.map((c) => csvCell(r[c])).join(','))
  fs.writeFileSync(path.join(OUT_DIR, name), lines.join('\n') + '\n', 'utf8')
  console.log(`  ${name.padEnd(42)} ${rows.length.toLocaleString('en-US').padStart(9)} rows`)
}

function need(file) {
  if (!fs.existsSync(file)) {
    console.error(`Error: input file not found: ${file}`)
    process.exit(1)
  }
}

const num = (v) => (v === '' || v == null ? null : Number(v))
const int = (v) => (v === '' || v == null ? null : parseInt(v, 10))
const flag = (v) => (int(v) > 0 ? 1 : 0)

// ─────────────────────────────────────────────
// 1. NCM + aranceles_importacion
// ─────────────────────────────────────────────
// Exact generic labels only: "Los demás animales vivos" is informative, "Los demás" is not.
const GENERICO = /^((los|las) demás|otros?|otras?)$/i

// Ancestor titles can be a full paragraph; keep the first clause, capped at 120 chars.
function acortar(t) {
  let s = t.split(';')[0].trim()
  if (s.length > 120) s = s.slice(0, 120).replace(/\s+\S*$/, '')
  // Do not leave a dangling "(excepto ..." when the cap cut inside parentheses.
  if (s.split('(').length > s.split(')').length) s = s.slice(0, s.lastIndexOf('(')).trim()
  return s
}

function limpiarTexto(t) {
  return t
    .replace(/^(-\s*)+/, '')
    .replace(/\s+/g, ' ')
    .replace(/[:;.,\s]+$/, '')
    .trim()
}

function buildNcm() {
  need(FILES.ncm)
  const rows = readCsv(FILES.ncm)

  const ncmRows = []
  const arancelRows = []
  // Hierarchy stack of ancestors: { level, text, code|null }
  let partida = null // { code4, text }
  let stack = []
  let sinArancel = 0

  for (const r of rows) {
    const code = r.NCM
    const raw = r.DESCRIPCION ?? ''
    const dashes = (raw.match(/^(-\s*)+/)?.[0].match(/-/g) ?? []).length
    const texto = limpiarTexto(raw)

    // Heading level 0: "01.01"
    if (/^\d{2}\.\d{2}$/.test(code)) {
      partida = { code4: code.replace('.', ''), text: texto }
      stack = []
      continue
    }

    // Heading without code ("- Caballos:") or 6-digit subheading ("0102.21")
    const es6 = /^\d{4}\.\d{2}$/.test(code)
    if (!code || es6) {
      const level = Math.max(dashes, 1)
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop()
      stack.push({ level, text: texto, code: es6 ? code : null })
      continue
    }

    // 7-digit grouping ("0102.29.1"): no dashes, child of the previous coded entry
    if (/^\d{4}\.\d{2}\.\d$/.test(code)) {
      while (stack.length && stack[stack.length - 1].code && !code.startsWith(stack[stack.length - 1].code)) stack.pop()
      const level = (stack.length ? stack[stack.length - 1].level : 0) + 1
      stack.push({ level, text: texto, code })
      continue
    }

    // Leaf: 8-digit position
    if (!/^\d{4}\.\d{2}\.\d{2}$/.test(code)) continue
    if (!partida || !code.startsWith(`${partida.code4.slice(0, 4)}`)) {
      // Defensive: leaf outside its partida context. Keep it, with no ancestors.
      stack = []
    }

    // Pop stale coded ancestors whose code is not a prefix of this leaf
    while (stack.length && stack[stack.length - 1].code && !code.startsWith(stack[stack.length - 1].code)) stack.pop()
    // Leaves with dashes sit at an explicit level: drop deeper/equal ancestors
    if (dashes > 0) {
      while (stack.length && stack[stack.length - 1].level >= dashes) stack.pop()
    }

    // Description = readable ancestor chain + own text. Generic ancestors ("Los demás")
    // carry no information and are dropped; a generic leaf keeps its own label so the
    // result still says what it is ("Caballos > Los demás"). Own text is never lost.
    const cadena = [partida?.text, ...stack.map((s) => s.text)].map((t) => (t ? acortar(t) : t)).filter(
      (t) => t && !GENERICO.test(t)
    )
    const partes = []
    for (const t of [...cadena, texto]) if (partes[partes.length - 1] !== t) partes.push(t)
    const descripcion = partes.join(' > ')

    const digits = code.replace(/\./g, '') // 8 digits
    const codigoNcm = `${digits}000` // canonical 11-digit TEXT code, "000" = no SIM suffix
    const capitulo = digits.slice(0, 2)

    ncmRows.push({
      codigo_ncm: codigoNcm,
      seccion: seccionDeCapitulo(capitulo),
      capitulo,
      partida: digits.slice(0, 4),
      descripcion,
    })

    const aec = num(r.aec_tec)
    const die = num(r.derecho_importacion)
    if (aec === null && die === null) sinArancel++
    arancelRows.push({
      codigo_ncm: codigoNcm,
      aec,
      die,
      dii: DEFAULT_DII,
      te: DEFAULT_TE,
      iva: DEFAULT_IVA,
      iva_ad: DEFAULT_IVA_AD,
      gan: DEFAULT_GAN,
      iibb: DEFAULT_IIBB,
    })
  }

  writeCsv('ncm.csv', ['codigo_ncm', 'seccion', 'capitulo', 'partida', 'descripcion'], ncmRows)
  writeCsv(
    'aranceles_importacion.csv',
    ['codigo_ncm', 'aec', 'die', 'dii', 'te', 'iva', 'iva_ad', 'gan', 'iibb'],
    arancelRows
  )
  const sinSeccion = ncmRows.filter((r) => !r.seccion).length
  if (sinSeccion) console.warn(`  WARNING: ${sinSeccion} NCM rows without section`)
  if (sinArancel) console.warn(`  NOTE: ${sinArancel} NCM rows have neither AEC nor DIE in the source (loaded as NULL)`)
}

// ─────────────────────────────────────────────
// 2. Operational tables from the xlsx (3 sheets)
// ─────────────────────────────────────────────
function sheetRows(wb, name) {
  const ws = wb.Sheets[name]
  if (!ws) {
    console.error(`Error: sheet "${name}" not found in ${FILES.tablas}`)
    process.exit(1)
  }
  return XLSX.utils.sheet_to_json(ws, { defval: '' })
}

// Empty strings and the literal "nan" (pandas export artifact) become NULL.
const txt = (v) => {
  if (v === null || v === undefined) return null
  const s = String(v).trim()
  return s === '' || s.toLowerCase() === 'nan' ? null : s
}

function buildOperational() {
  need(FILES.tablas)
  const wb = XLSX.readFile(FILES.tablas)

  const docs = sheetRows(wb, 'documentos_requeridos').map((r) => ({
    tipo_operacion: txt(r.tipo_operacion),
    regimen: txt(r.regimen),
    documento_nombre: txt(r.documento_nombre),
    documento_categoria: txt(r.documento_categoria),
    organismo_emisor: txt(r.organismo_emisor),
    condicion: txt(r.condicion),
    ncm_patron: txt(r.ncm_patron),
    pais_patron: txt(r.pais_patron),
    base_legal: txt(r.base_legal),
    notas: txt(r.notas),
    sort_order: int(txt(r.sort_order)) ?? 0,
  }))
  writeCsv(
    'documentos_requeridos.csv',
    ['tipo_operacion', 'regimen', 'documento_nombre', 'documento_categoria', 'organismo_emisor', 'condicion', 'ncm_patron', 'pais_patron', 'base_legal', 'notas', 'sort_order'],
    docs
  )

  const interv = sheetRows(wb, 'regimen_intervenciones').map((r) => ({
    operacion: txt(r.operacion),
    regimen: txt(r.regimen),
    organismo: txt(r.organismo),
    estado: txt(r.estado),
    categoria_producto: txt(r.categoria_producto),
    ncm_patron: txt(r.ncm_patron),
    base_legal: txt(r.base_legal),
    notas: txt(r.notas),
  }))
  writeCsv(
    'regimen_intervenciones.csv',
    ['operacion', 'regimen', 'organismo', 'estado', 'categoria_producto', 'ncm_patron', 'base_legal', 'notas'],
    interv
  )

  const restr = sheetRows(wb, 'restricciones_regimenes').map((r) => ({
    regimen: txt(r.regimen),
    restriccion: txt(r.restriccion),
    valor: txt(r.valor),
    base_legal: txt(r.base_legal),
    notas: txt(r.notas),
  }))
  writeCsv('restricciones_regimenes.csv', ['regimen', 'restriccion', 'valor', 'base_legal', 'notas'], restr)
}

// ─────────────────────────────────────────────
// 3. NTM tables
// ─────────────────────────────────────────────
function buildNtm() {
  need(FILES.ntmFiltrado)
  need(FILES.ntmFull)

  // ntm_measures: same transformation as scripts/load-ntm.js (flags normalised to 0/1)
  const filtrado = readCsv(FILES.ntmFiltrado)
  const measures = []
  let skipped = 0
  for (const r of filtrado) {
    if (!r.Year || !r.Reporter || !r.Partner || !r.HSCode) {
      skipped++
      continue
    }
    measures.push({
      year: int(r.Year),
      reporter: r.Reporter,
      reporter_iso_n: int(r.ReporterISON),
      partner: r.Partner,
      partner_iso_n: int(r.PartnerISON),
      hs_code: r.HSCode,
      ntm_all: flag(r.ntm_all),
      ntm_non_h: flag(r.ntm_nonH),
      ntm_h: flag(r.ntm_H),
      ntm_full_coverage: flag(r.ntm_FullCoverage),
      ntm_partial_coverage: flag(r.ntm_PartialCoverage),
      ntm_code: r.NTMCode || null,
    })
  }
  writeCsv(
    'ntm_measures.csv',
    ['year', 'reporter', 'reporter_iso_n', 'partner', 'partner_iso_n', 'hs_code', 'ntm_all', 'ntm_non_h', 'ntm_h', 'ntm_full_coverage', 'ntm_partial_coverage', 'ntm_code'],
    measures
  )
  if (skipped) console.warn(`  NOTE: ${skipped} incomplete rows skipped in ntm_measures`)

  // Affecting / applied-by tables come from the FULL file.
  //   reporter != ARG and partner == ARG  -> measures others apply to Argentine goods
  //   reporter == ARG                     -> measures Argentina applies (partner = affected origin)
  // Country columns hold ISO3 (callers upper-case an ISO3 and compare with .eq / .in).
  const full = readCsv(FILES.ntmFull)
  const affecting = []
  const applied = []
  for (const r of full) {
    const f = flag(r.ntm_FullCoverage)
    const p = flag(r.ntm_PartialCoverage)
    const base = {
      year: int(r.Year),
      hs_code: r.HSCode,
      ntm_code: r.NTMCode || null,
      tipo_medida: tipoMedida(r.NTMCode),
      cobertura: cobertura(f, p),
    }
    if (r.Reporter === 'ARG') applied.push({ ...base, pais_afectado: r.Partner })
    else if (r.Partner === 'ARG') affecting.push({ ...base, pais_que_aplica: r.Reporter })
  }
  writeCsv(
    'ntm_measures_affecting_argentina.csv',
    ['year', 'hs_code', 'ntm_code', 'tipo_medida', 'cobertura', 'pais_que_aplica'],
    affecting
  )
  writeCsv(
    'ntm_measures_applied_by_argentina.csv',
    ['year', 'hs_code', 'ntm_code', 'tipo_medida', 'cobertura', 'pais_afectado'],
    applied
  )
}

// ─────────────────────────────────────────────
// RUN
// ─────────────────────────────────────────────
console.log(`DATA_DIR: ${DATA_DIR}`)
console.log(`Output:   ${OUT_DIR}\n`)
buildNcm()
buildOperational()
buildNtm()
console.log('\nDone. Next: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/db/load.sql')
