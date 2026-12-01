# Database

Supabase (PostgreSQL). The original project was deleted without a backup; the schema was rebuilt
from how the code uses each table and the data from the local raw datasets. This document is the
single reference to rebuild it from zero.

## Migration order

Apply the files in `supabase/migrations/` in filename order (`supabase db push`, or paste them in
the SQL Editor one by one). They are idempotent.

| # | File | What it does |
|---|------|--------------|
| 1 | `20261130000000_baseline_schema.sql` | All tables, constraints, indexes, `truncate_ntm_measures()`, status-history trigger |
| 2 | `20261130000100_operational_rpcs.sql` | `documentos_por_operacion`, `intervenciones_por_operacion`, `restricciones_por_regimen` |
| 3 | `20261130000200_rls_and_signup_trigger.sql` | RLS on **every** table, grants, `on_auth_user_created` trigger |
| 4 | `20261201000000_lock_users_profile.sql` | Phase 0 security: profile guard trigger, `consume_usage`, `apply_monthly_reset`. |
| 5 | `20261202000000_refund_usage.sql` | `refund_usage(user, feature)`: gives back a metered unit after a server-side failure. EXECUTE for `service_role` only. **Must run last.** |

Old unprefixed files were folded in: `add_usage_columns.sql` and `add-deleted-column.sql` (columns now in
the baseline), `granos_bcr.sql` / `granos-bcr-setup.sql` (table in the baseline, policies in #3; the old
`sql/granos_bcr.sql` allowed anonymous INSERT/DELETE and was dropped), `rls-setup.sql` (-> #3),
`add_rpcs_operaciones.sql` (-> #2).

Access model: `operations` and `user_products` accept INSERT only from the service role (the API routes insert after auth + plan
quota, `user_id` taken from the session); `operations.status` has a CHECK with the nine import stages. Reference tables are `SELECT` for `authenticated` only; user-owned tables use own-row
policies; `documents_registry` is service-role only; `users_profile` updates are limited to
`full_name`/`company_name` by the Phase 0 migration.

## Rebuild from scratch

1. Create a new Supabase project; set the new URL/keys in `.env.local` and Vercel.
2. Apply the five migrations (above).
3. Build and load the data (needs the raw dataset folder and the **direct** connection string, port 5432):
   ```bash
   DATA_DIR=/path/to/trade-ai-data npm run db:build-seeds   # writes build/db/*.csv (gitignored)
   DATABASE_URL='postgresql://postgres:...@db.<ref>.supabase.co:5432/postgres' npm run db:load
   ```
   `db:load` is idempotent: NCM/tariffs are upserted, the other tables truncated and reloaded, then
   `country_codes` and `acuerdos_generales` seeds (`supabase/seed/*.sql`) are applied.
4. Smoke test: `DATABASE_URL=... npm run db:smoke` (86 checks, runs in a rolled-back transaction).

To validate on a throwaway local Postgres instead of Supabase: create an empty database, run
`scripts/db/local-supabase-stub.sql` (fake `auth` schema and roles, **local testing only**), then steps 2-4.

`scripts/load-ntm.js`, `load-tariffs.js` and `ingest.js` are older API-based loaders; they now read `DATA_DIR`
instead of a Windows path. `data/scripts/importar-acuerdos.js` is legacy (old `preferencias_arancelarias`).

## Data sources and what was loaded

| Table | Rows | Source |
|-------|------|--------|
| `ncm` / `aranceles_importacion` | 10,433 | `1-ncm/Nueva carpeta/NCM_2022_COMPLETO.csv` (NCM 2022, file dated Mar 2026) |
| `documentos_requeridos` / `regimen_intervenciones` / `restricciones_regimenes` | 50 / 52 / 25 | `tablas_completas_v2.xlsx` |
| `ntm_measures` | 199,165 | `ntm_argentina_filtrado.csv` (UNCTAD TRAINS) |
| `ntm_measures_affecting_argentina` / `_applied_by_argentina` | 326,036 / 89,691 | `ntm_argentina.csv` (reporter != ARG & partner = ARG / reporter = ARG) |
| `country_codes` | 251 | `supabase/seed/country_codes.sql` (ISO 3166-1 alpha-3 + `EUN`, `XKX`) |
| `acuerdos_generales` | 4 | `supabase/seed/acuerdos_generales.sql` (reconstructed, see below) |

### NCM storage: 8 digits + `000`

The source nomenclature has 8-digit positions. `codigo_ncm` is 11-digit TEXT, stored as the 8 digits plus `000`
(no SIM suffix), which is exactly what `normalizarCodigoNCM()` produces from 8- or 11-digit input. Prefix
queries (`gte/lt` range and `like 'xxxx%'`) are indexed. `seccion` is the roman numeral from the standard HS
chapter->section table, `capitulo` is 2 digits and `partida` 4 digits. `descripcion` is the ancestor chain
joined with ` > ` (e.g. `Caballos... > Caballos > Los demás`) so that "Los demás" leaves stay searchable.

### Tariff columns: what the CSV really contains

- `aec_tec` -> `aec` and `derecho_importacion` -> `die`: plausible tariffs (0-35%); used as is.
- `percepcion_ganancias` and `percepcion_iva` are **identical in all 10,433 rows** and range 0-8 in quarter
  steps. They look like export reintegros, not perceptions (real ones are 6% / 20%). **Not mapped.**
- `impuestos_internos` repeats the import duty on some rows. Not mapped (not in the app schema).
- The file has no IVA, statistics fee, intrazona duty or IIBB. Explicit defaults in `scripts/db/build-seeds.js`:
  `iva = 21`, `te = 3`, `dii = 0`; `iva_ad`, `gan`, `iibb` are NULL (not defined per position). The calculator applies its own
  defaults 20 / 6 / 2.5 for NULL only (a real 0 is honoured), UIs show "Según régimen" and the LLM context omits them.
  IVA 10.5% positions are not modelled. Tariffs are the **2022** NCM values: refresh before relying on them.
- 46 positions have no `derecho_importacion` (the app falls back to `aec`); 8705.10.10 has neither (loads as NULL).

## Known gaps

- `acuerdos_importacion` is **empty** (the 1.4M-row preference data was lost). The UI says preference data is
  not loaded yet instead of "no preference". Load it later with the same column names; `db:load` does not touch it.
- `acuerdos_generales` has 4 rows reconstructed from git history (ACE-35 Chile; MERCOSUR Brasil, Uruguay,
  Paraguay; total coverage). `/api/simulador` treats a match as 0% duty.
- `productos_regimen` is empty (no source data); the operations UI handles that.
- `user_products` has no writer anymore (`/api/catalogo` was removed; operations still reads it for a product picker, which is now always empty). Kept in the baseline for history.
- `granos_bcr` is unused (the markets page and its cron were removed); the table stays in the baseline for history.
- Not recreated (no active code): export tables, `preferencias_arancelarias`, `ntm_measures_summary_by_country`,
  `destination_tariffs`.
- `operation_timeline` is filled by a trigger written for the rebuild (the original mechanism is unknown).
- `ntm_measures` comes from the filtered file, the two extended tables from the full file, so they are not
  row-for-row consistent. Argentina's measures against partner `WLD` ("all origins") are loaded but not matched
  by origin-specific lookups.
