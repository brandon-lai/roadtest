import { Check, Minus, TriangleAlert, X } from 'lucide-react';
import { cn } from 'cn';
import { Link } from 'react-router';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

export type TickState = 'pass' | 'intended' | 'other' | 'clear';

/** One box on the score sheet: a pass, the error the driver was built to make, a different error, or a faulty driver whose fault never came up. */
function TickGlyph({ state, children }: { state: TickState; children?: React.ReactNode }) {
  return (
    <span
      className={cn(
        'inline-flex size-7 items-center justify-center rounded-sm border',
        state === 'pass' && 'border-sign bg-sign text-sign-ink',
        state === 'intended' && 'border-pen bg-pen text-sign-ink',
        state === 'other' && 'border-pen bg-raised text-pen',
        state === 'clear' && 'border-rule-strong bg-raised text-ink-faint',
      )}
    >
      {state === 'pass' ? <Check className="size-4" strokeWidth={2.75} aria-hidden /> : state === 'clear' ? <Minus className="size-4" strokeWidth={2.5} aria-hidden /> : state === 'other' ? <TriangleAlert className="size-4" strokeWidth={2.25} aria-hidden /> : <X className="size-4" strokeWidth={2.75} aria-hidden />}
      {children}
    </span>
  );
}

export function TickBox({ state, label, href }: { state: TickState; label: string; href?: string }) {
  const box = (
    <TickGlyph state={state}>
      <span className="sr-only">{label}</span>
    </TickGlyph>
  );
  // Only boxes with a replay are tab stops; the rest show their reason on hover and carry it as text for screen readers.
  return (
    <Tooltip>
      <TooltipTrigger render={href ? <Link to={href} aria-label={label} /> : <span />} className="relative rounded-sm outline-offset-2 after:absolute after:-inset-1">
        {box}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** The legend for the boxes, so no box depends on colour alone. */
export function TickLegend() {
  const items: Array<[TickState, string]> = [
    ['pass', 'Passed'],
    ['intended', 'Failed for the error it was built to make'],
    ['other', 'Failed for a different error'],
    ['clear', 'Passed: its fault never came up'],
  ];
  return (
    <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-ink-muted">
      {items.map(([state, text]) => (
        <li key={state} className="flex items-center gap-2">
          <TickGlyph state={state} />
          {text}
        </li>
      ))}
    </ul>
  );
}
