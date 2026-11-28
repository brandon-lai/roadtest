import { NavLink } from 'react-router';
import { RoadSign } from './road-sign';

const LINKS = [
  { to: '/', label: 'Leaderboard', end: true },
  { to: '/drive', label: 'Take the test' },
  { to: '/runs', label: 'Replays' },
  { to: '/rules', label: 'Rules' },
  { to: '/method', label: 'Method' },
];

export function SiteHeader() {
  return (
    <header className="border-b border-rule">
      <div className="mx-auto flex max-w-[75rem] flex-wrap items-center gap-x-8 gap-y-2 px-6 py-3 lg:px-10">
        <NavLink to="/" className="-my-1 rounded-md py-1 text-[1.0625rem] no-underline" aria-label="Road Test, home">
          <RoadSign />
        </NavLink>
        <nav aria-label="Site" className="-mx-2 flex min-w-0 flex-1 overflow-x-auto max-sm:basis-full">
          <ul className="flex items-center gap-1">
            {LINKS.map((l) => (
              <li key={l.to}>
                <NavLink
                  to={l.to}
                  end={l.end}
                  className="inline-flex h-11 items-center rounded-md px-1.5 text-sm sm:px-2.5 sm:text-[0.9375rem] whitespace-nowrap text-ink-muted no-underline transition-[color,background-color] duration-[var(--dur-hover)] hover:bg-well hover:text-ink aria-[current=page]:text-ink aria-[current=page]:underline aria-[current=page]:decoration-2 aria-[current=page]:decoration-sign aria-[current=page]:underline-offset-[0.45em]"
                >
                  {l.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </header>
  );
}
