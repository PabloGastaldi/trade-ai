# trade.ai

Herramienta import-first para PYMEs argentinas. Describís tu producto, elegís el origen y el valor, y trade.ai
te dice cuánto sale puesto en Argentina, qué necesitás para importarlo y si conviene según el origen. El informe
se convierte en una operación con checklist, y un copiloto IA responde dudas con el informe como contexto.

Esquema de base de datos, migraciones y carga de datos: [`docs/database.md`](docs/database.md).

---

## Stack tecnológico

| Capa | Tecnología |
|---|---|
| Frontend | Next.js 14 (App Router) |
| Base de datos estructurada | Supabase (PostgreSQL) |
| Autenticación | Supabase Auth |
| Base de datos vectorial | Pinecone |
| Motor de IA | Claude API (Anthropic) |
| Pagos | MercadoPago (Checkout Pro) |
| Deploy | Vercel |

---

## Requisitos previos

- Node.js 18 o superior
- npm
- Cuenta en [Supabase](https://supabase.com)
- Cuenta en [Pinecone](https://pinecone.io)
- Cuenta en [Anthropic](https://console.anthropic.com)
- Cuenta en [MercadoPago Developers](https://www.mercadopago.com.ar/developers)
- Cuenta en [Vercel](https://vercel.com)

---

## Instalación y uso local

```bash
# 1. Clonar el repositorio
git clone https://github.com/TU_USUARIO/trade-ai.git
cd trade-ai

# 2. Instalar dependencias
npm install

# 3. Configurar variables de entorno
cp .env.example .env.local
# Editá .env.local con tus claves reales (ver sección Variables de entorno)

# 4. Correr en desarrollo
npm run dev
```

Abrí [http://localhost:3000](http://localhost:3000) en el browser.

---

## Estructura del proyecto

```
trade-ai/
├── app/
│   ├── page.js                 # Landing pública
│   ├── (auth)/                 # Login, registro, recuperación de contraseña
│   ├── (app)/                  # Rutas con sesión
│   │   ├── importar/           # Flujo guiado (producto → origen → valor) + informe + copiloto
│   │   ├── operaciones/        # Lista/Kanban y detalle con checklist
│   │   ├── consulta/           # Chat IA
│   │   └── historial, cuenta, planes
│   └── api/                    # consulta, simulador, calculadora/importacion, comparador,
│                               # nomenclador/clasificar, ncm-search, operaciones,
│                               # checkout, historial, webhooks/mercadopago
├── components/                 # ui, chat, layout, planes
├── lib/                        # supabase (client/server/service), calculadora, límites de plan,
│                               # lookups NCM/NTM, prompts, rate limit, MercadoPago
├── supabase/                   # migrations + seeds
├── scripts/db/                 # build-seeds, load, smoke test, stub local de Supabase
├── docs/database.md            # Esquema, orden de migraciones, reconstrucción
├── tests/                      # vitest (unit + integration)
├── middleware.js               # Rate limit por IP + sesión
└── SECURITY.md                 # Política de seguridad
```

---

## Variables de entorno

Copiá `.env.example` como `.env.local` y completá cada valor:

| Variable | Descripción |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | URL pública de tu proyecto Supabase |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Clave anónima de Supabase (segura para el browser) |
| `SUPABASE_SERVICE_ROLE_KEY` | Clave de servicio de Supabase (solo servidor, nunca al browser) |
| `PINECONE_API_KEY` | API key de Pinecone |
| `PINECONE_INDEX_NAME` | Nombre del índice vectorial en Pinecone |
| `ANTHROPIC_API_KEY` | API key de Anthropic para acceder a Claude |
| `MERCADOPAGO_ACCESS_TOKEN` | Access token de MercadoPago (solo servidor) |
| `MP_WEBHOOK_SECRET` | Secreto para validar la firma HMAC de los webhooks de MercadoPago (obligatorio en producción) |
| `UPSTASH_REDIS_REST_URL` | URL REST de Upstash Redis para el rate limiting (Vercel Marketplace). Opcional en dev |
| `UPSTASH_REDIS_REST_TOKEN` | Token REST de Upstash Redis. Opcional en dev |
| `NEXT_PUBLIC_SITE_URL` | URL base del sitio (localhost en desarrollo, dominio en producción) |

---

## Deploy en Vercel

1. Importá el repositorio desde [vercel.com/new](https://vercel.com/new)
2. Vercel detecta Next.js automáticamente — no requiere configuración de build
3. En **Environment Variables**, agregá todas las variables de `.env.example` con sus valores reales
4. Hacé click en **Deploy**

Para deploys posteriores, cada `git push` a `main` dispara un deploy automático.

> ⚠️ Acordate de actualizar `NEXT_PUBLIC_SITE_URL` con el dominio real de producción.

---

## Licencia

Privado / Propietario — todos los derechos reservados.
