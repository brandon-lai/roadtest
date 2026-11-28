import { Menu } from 'lucide-react';
import { NavLink } from 'react-router';
import { buttonVariants } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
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
      <div className="mx-auto flex max-w-[75rem] items-center justify-between gap-x-8 px-6 py-3 lg:px-10">
        <div className="flex min-w-0 items-center gap-x-8">
          <NavLink to="/" className="-my-1 rounded-md py-1 text-[1.0625rem] no-underline" aria-label="Road Test, home">
            <RoadSign />
          </NavLink>
          <nav aria-label="Site" className="-mx-2 hidden sm:flex">
            <ul className="flex items-center gap-1">
              {LINKS.map((l) => (
                <li key={l.to}>
                  <NavLink
                    to={l.to}
                    end={l.end}
                    className="inline-flex h-11 items-center rounded-md px-2.5 text-[0.9375rem] whitespace-nowrap text-ink-muted no-underline transition-[color,background-color] duration-[var(--dur-hover)] hover:bg-well hover:text-ink aria-[current=page]:text-ink aria-[current=page]:underline aria-[current=page]:decoration-2 aria-[current=page]:decoration-sign aria-[current=page]:underline-offset-[0.45em]"
                  >
                    {l.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger className={buttonVariants({ variant: 'outline', className: 'sm:hidden' })} aria-label="Site menu">
            <Menu className="size-5" aria-hidden />
            Menu
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {LINKS.map((l) => (
              <DropdownMenuItem key={l.to} className="h-11 px-3 text-base no-underline" render={<NavLink to={l.to} end={l.end} />}>
                {l.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
