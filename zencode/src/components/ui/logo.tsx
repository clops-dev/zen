import { FILES, NAME } from '@/lib/brand';

/** The wordmark that fits the theme. The files are the designer's, unchanged. */
export const Logo = ({ className = 'h-5' }: { className?: string }) => (
  <>
    <img src={FILES.light} alt={NAME} className={`${className} w-auto dark:hidden`} />
    <img src={FILES.dark} alt={NAME} className={`${className} w-auto hidden dark:block`} />
  </>
);

/** The click is handled by brand/theme.js, which every page of the site loads. */
export const ThemeButton = () => (
  <button type="button" data-theme-toggle aria-label="Light or dark" title="Light or dark" className="grid place-items-center size-11 rounded-lg text-fg-muted hover:text-fg hover:bg-soft">
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <circle cx="9" cy="9" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M9 2a7 7 0 0 1 0 14z" fill="currentColor" />
    </svg>
  </button>
);
