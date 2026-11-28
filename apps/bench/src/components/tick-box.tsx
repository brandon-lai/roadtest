import { Check, Minus, X } from 'lucide-react';
import { cn } from 'cn';
import { Link } from 'react-router';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

export type TickState = 'pass' | 'intended' | 'other' | 'clear';

/** One box on the score sheet: a pass, the error the driver was built to make, a different error, or a faulty driver whose fault never came up. */
export function TickBox({ state, label, href }: { state: TickState; label: string; href?: string }) {
  const box = (
    <span
      className={cn(
        'inline-flex size-7 items-center justify-center rounded-sm border',
        state === 'pass' && 'border-sign bg-sign text-sign-ink',
        state === 'intended' && 'border-pen bg-pen-well text-pen',
        state === 'other' && 'border-pen bg-raised text-pen',
        state === 'clear' && 'border-rule-strong bg-raised text-ink-faint',
      )}
    >
      {state === 'pass' ? <Check className="size-4" strokeWidth={2.75} aria-hidden /> : state === 'clear' ? <Minus className="size-4" strokeWidth={2.5} aria-hidden /> : <X className="size-4" strokeWidth={2.75} aria-hidden />}
      <span className="sr-only">{label}</span>
    </span>
  );
  // Only boxes with a replay are tab stops; the rest carry their label as text for screen readers.
  if (!href) return <span title={label}>{box}</span>;
  return (
    <Tooltip>
      <TooltipTrigger render={<Link to={href} aria-label={label} />} className="relative rounded-sm outline-offset-2 after:absolute after:-inset-1">
        {box}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
