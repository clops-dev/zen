import { Link, NavLink } from 'react-router-dom';
import { LogOut } from 'lucide-react';
import { Logo, ThemeButton } from '@/components/ui/logo';
import { useAuth } from '@/hooks/useAuth';

const ITEMS = [
  { to: '/app/dashboard', label: 'Home' },
  { to: '/app/install', label: 'Install' },
  { to: '/app/credits', label: 'Credits' },
  { to: '/app/api-keys', label: 'Devices' },
  { to: '/app/settings', label: 'Settings' },
];

export const Header = () => {
  const { logout } = useAuth();
  return (
    <header className="sticky top-0 z-30 bg-bg border-b border-line">
      <div className="mx-auto max-w-[1000px] px-4 sm:px-6 flex flex-wrap items-center gap-x-6">
        <Link to="/" className="py-4 md:py-5" aria-label="NezCode, start page"><Logo /></Link>
        <div className="ml-auto md:order-3 flex items-center">
          <ThemeButton />
          <button type="button" onClick={logout} aria-label="Log out" title="Log out" className="grid place-items-center size-11 -mr-2 rounded-lg text-fg-muted hover:text-fg hover:bg-soft"><LogOut size={18} /></button>
        </div>
        <nav aria-label="Account" className="order-4 md:order-2 w-full md:w-auto flex gap-5 sm:gap-6 overflow-x-auto">
          {ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) => `shrink-0 py-3 md:py-5 -mb-px border-b-2 font-medium ${isActive ? 'border-brand text-fg' : 'border-transparent text-fg-muted hover:text-fg'}`}
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
      </div>
    </header>
  );
};
