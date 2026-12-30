import { Menu } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { LOGO, NAME } from '@/lib/brand';

interface HeaderProps {
  onMenuClick: () => void;
  title?: string;
  subtitle?: string;
}

export const Header = ({ onMenuClick, title, subtitle }: HeaderProps) => {
  const { user } = useAuth();

  const initials = user?.email
    ? user.email.slice(0, 2).toUpperCase()
    : 'N';

  return (
    <header className="sticky top-0 z-30 bg-bg/80 backdrop-blur-sm border-b border-border">
      <div className="h-14 px-4 lg:px-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            onClick={onMenuClick}
            className="lg:hidden p-2 -ml-2 text-fg-muted hover:text-fg"
            aria-label="Open menu"
          >
            <Menu size={20} />
          </button>
          <div className="lg:hidden flex items-center gap-2">
            <img src={LOGO} alt={NAME} className="h-4 w-auto" />
          </div>
          {title && (
            <div className="hidden lg:block">
              <h1 className="text-sm font-bold tracking-wide">{title}</h1>
              {subtitle && (
                <div className="text-[10px] text-fg-subtle uppercase">{subtitle}</div>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="hidden sm:flex items-center gap-2">
            {/* Real user avatar or fallback initials */}
            {user?.avatar_url ? (
              <img
                src={user.avatar_url}
                alt={user.email ?? 'User'}
                className="w-7 h-7 rounded-sm object-cover"
                title={user.email ?? undefined}
              />
            ) : (
              <div
                className="w-7 h-7 bg-brand/20 border border-brand/30 rounded-sm flex items-center justify-center text-[10px] font-bold text-brand"
                title={user?.email ?? undefined}
              >
                {initials}
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};
