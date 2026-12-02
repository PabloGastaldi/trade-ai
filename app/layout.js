import { SpeedInsights } from '@vercel/speed-insights/next'
import { Inter, JetBrains_Mono } from 'next/font/google'
import './globals.css'

// Self-hosted at build time (no request to fonts.googleapis.com, no CSP exception needed).
// The CSS variables are consumed by --font-body/--font-mono in globals.css (see tailwind.config.js).
const inter = Inter({ subsets: ['latin'], weight: ['400', '500', '600'], display: 'swap', variable: '--font-inter' })
const jetbrainsMono = JetBrains_Mono({ subsets: ['latin'], weight: ['400', '500'], display: 'swap', variable: '--font-jetbrains' })

export const metadata = {
  icons: { icon: '/favicon.ico' },
  title: 'trade.ai — Importá con claridad',
  description:
    'Describí tu producto, elegí el origen y sabé cuánto te sale puesto en Argentina, qué necesitás para importarlo y si conviene. Estimaciones orientativas basadas en fuentes oficiales.',
  keywords: 'importación, importar a Argentina, costo de importación, aranceles, NCM, aduana, PYMEs, comercio exterior',
  openGraph: {
    title: 'trade.ai',
    description: 'Importá con claridad: costo, requisitos y origen en un solo informe',
    type: 'website',
  },
}

export const viewport = {
  width: 'device-width',
  initialScale: 1,
}

export default function RootLayout({ children }) {
  return (
    <html lang="es" className={`${inter.variable} ${jetbrainsMono.variable}`}>
      <body>
        {children}
        <SpeedInsights />
      </body>
    </html>
  )
}
