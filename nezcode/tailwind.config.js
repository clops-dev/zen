const color = (name) => `rgb(var(--${name}) / <alpha-value>)`;

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Instrument Sans"', '"Segoe UI"', 'system-ui', 'sans-serif'],
        mono: ['ui-monospace', '"Cascadia Code"', 'Consolas', 'monospace'],
      },
      // Values for each theme are in src/index.css.
      colors: {
        bg: color('bg'),
        soft: color('soft'),
        line: { DEFAULT: color('line'), strong: color('line-strong') },
        fg: { DEFAULT: color('fg'), muted: color('muted') },
        brand: { DEFAULT: '#e5181f', hover: '#c41218', text: color('brand-text') },
        ok: color('ok'),
        warn: color('warn'),
        ink: '#0b0b0d',
      },
    },
  },
  plugins: [],
};
