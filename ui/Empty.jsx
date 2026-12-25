import React from 'react'
import { EmptyState, ErrorState } from '@mobius/ui'
import { ArtifactIcon } from './Icons.jsx'

export function Empty() {
  return (
    <EmptyState icon={<ArtifactIcon />} title="Your pages will live here">
      Ask the agent in any chat to build an interactive page, a visualization, or a polished document or report, and it will show up here to preview, version, and share.
    </EmptyState>
  )
}

export function LoadError({ message, onRetry }) {
  return (
    <ErrorState title="Pages could not be loaded" onRetry={onRetry}>
      {message || 'Check your connection and try again.'}
    </ErrorState>
  )
}
