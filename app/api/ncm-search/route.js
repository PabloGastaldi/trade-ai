import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { createClient as createAuthClient } from '@/lib/supabase/server'
import { consumirUso, devolverUso, respuestaLimite } from '@/lib/usage-limiter'

export async function GET(request) {
  const { searchParams } = new URL(request.url)
  const q = searchParams.get('q')?.trim() || ''

  if (q.length < 2) {
    return NextResponse.json([])
  }

  // Verificar autenticación y límite de plan
  const authSupabase = await createAuthClient()
  const { data: { user }, error: authError } = await authSupabase.auth.getUser()
  if (authError || !user) {
    return NextResponse.json({ error: 'No autenticado' }, { status: 401 })
  }

  // Atomic reserve of one unit (fails closed)
  const uso = await consumirUso(authSupabase, user.id, 'nomenclador')
  if (!uso.permitido) return respuestaLimite(uso)

  try {
    const supabase = createServiceClient()

    const isNum = /^\d/.test(q)

    let query = supabase
      .from('ncm')
      .select('codigo_ncm, descripcion')
      .order('codigo_ncm')
      .limit(5)

    if (isNum) {
      // codigo_ncm es texto — comparación lexicográfica, strings con ceros funcionan correctamente
      const digits = q.replace(/\D/g, '')
      if (digits.length > 0) {
        const desde = digits.padEnd(11, '0')
        const hasta = String(parseInt(digits, 10) + 1).padStart(digits.length, '0').padEnd(11, '0')
        query = query.gte('codigo_ncm', desde).lt('codigo_ncm', hasta)
      }
    } else {
      query = query.ilike('descripcion', `%${q}%`)
    }

    const { data, error } = await query

    if (error) {
      console.error('[api/ncm-search] Error:', error)
      await devolverUso(user.id, 'nomenclador')
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    const formatted = (data ?? []).map(row => ({
      ncm_code: formatNCMDisplay(row.codigo_ncm),
      description: row.descripcion,
    }))

    return NextResponse.json(formatted)
  } catch (err) {
    console.error('[api/ncm-search] Exception:', err)
    await devolverUso(user.id, 'nomenclador')
    return NextResponse.json({ error: 'Internal error' }, { status: 500 })
  }
}

function formatNCMDisplay(codigo) {
  if (!codigo || codigo.length < 4) return codigo
  if (codigo.length === 11) {
    return `${codigo.slice(0,4)}.${codigo.slice(4,6)}.${codigo.slice(6,8)}.${codigo.slice(8)}`
  }
  if (codigo.length === 8) {
    return `${codigo.slice(0,4)}.${codigo.slice(4,6)}.${codigo.slice(6)}`
  }
  return codigo
}