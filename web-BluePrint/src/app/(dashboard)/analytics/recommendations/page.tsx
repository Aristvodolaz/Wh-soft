'use client'

import { PlanReview } from '@/widgets/optimization/plan-review'

/** The two-point sample from the unit backtest. Not a warehouse savings estimate. */
const PUBLISHED_BACKTEST = {
  samples: 2,
  meanAbsoluteError: 2.5,
  note: 'measured error only; no savings claimed',
}

export default function RecommendationsPage() {
  return <PlanReview {...PUBLISHED_BACKTEST} />
}
