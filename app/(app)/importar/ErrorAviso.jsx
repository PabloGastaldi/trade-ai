'use client'

import { AlertCircle, RotateCw } from 'lucide-react'
import UpgradePrompt from '@/components/ui/UpgradePrompt'

/**
 * Visible error block for the /importar flow.
 * Plan limit -> UpgradePrompt. Anything else -> message with optional retry.
 *
 * @param {{ error: import('./api-client').ApiError | { message: string, limite?: object } | null,
 *           onRetry?: () => void, retrying?: boolean }} props
 */
export default function ErrorAviso({ error, onRetry, retrying = false }) {
  if (!error) return null

  if (error.limite) {
    return (
      <div className="mt-4" role="alert">
        <UpgradePrompt
          feature={error.limite.feature}
          limit={error.limite.limit}
          used={error.limite.used}
        />
      </div>
    )
  }

  return (
    <div role="alert" className="mt-4 p-3 bg-red-500/10 rounded-md border border-red-500/20 flex items-start gap-2.5">
      <AlertCircle size={16} className="text-red-600 shrink-0 mt-0.5" />
      <div className="flex-1 min-w-0">
        <p className="font-body text-sm text-red-600">{error.message}</p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            disabled={retrying}
            className="mt-2 inline-flex items-center gap-1.5 font-body text-xs font-medium text-on-surface underline underline-offset-2 disabled:opacity-40 cursor-pointer"
          >
            <RotateCw size={12} className={retrying ? 'animate-spin' : ''} />
            Reintentar
          </button>
        )}
      </div>
    </div>
  )
}
