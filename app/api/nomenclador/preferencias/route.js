import { NextResponse } from 'next/server'
import { createClient as createAuthClient } from '@/lib/supabase/server'
import { buscarPreferencias } from '@/lib/preferencias-lookup'

export async function GET(request) {
  // Auth required (cheap read, but not meant to be public)
  const authSupabase = await createAuthClient()
  const { data: { user }, error: authError } = await authSupabase.auth.getUser()
  if (authError || !user) {
    return NextResponse.json({ error: 'No autenticado' }, { status: 401 })
  }

  const { searchParams } = new URL(request.url)
  const ncm = searchParams.get('ncm')

  if (!ncm) {
    return NextResponse.json({ error: 'Parámetro ncm requerido' }, { status: 400 })
  }

  try {
    const resultado = await buscarPreferencias(ncm)
    return NextResponse.json(resultado)
  } catch (err) {
    console.error('[api/nomenclador/preferencias] Error:', err.message)
    return NextResponse.json({ error: 'Error al buscar preferencias' }, { status: 500 })
  }
}
