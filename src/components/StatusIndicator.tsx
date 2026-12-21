import { AlertCircle, CheckCircle2, Clock } from 'lucide-react';

type SemanticTone = 'positive' | 'warning' | 'critical';

const STATUS_TONE_MAP: Record<string, SemanticTone> = {
  Active: 'positive',
  'Closed Won': 'positive',
  Ready: 'positive',
  Onboarding: 'warning',
  Qualification: 'warning',
  Proposal: 'warning',
  Negotiation: 'warning',
  Running: 'warning',
  Paused: 'critical',
  'At Risk': 'critical',
  Failed: 'critical',
};

interface StatusIndicatorProps {
  status: string;
}

export function StatusIndicator({ status }: StatusIndicatorProps) {
  const tone = STATUS_TONE_MAP[status] ?? 'warning';

  if (tone === 'positive') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{status}</span>
      </span>
    );
  }

  if (tone === 'critical') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 dark:text-red-400 whitespace-nowrap">
        <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{status}</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400 whitespace-nowrap">
      <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{status}</span>
    </span>
  );
}
