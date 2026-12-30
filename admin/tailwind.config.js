/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        bg: "rgb(var(--bg) / <alpha-value>)",
        panel: "rgb(var(--panel) / <alpha-value>)",
        line: "rgb(var(--line) / <alpha-value>)",
        "line-strong": "rgb(var(--line-strong) / <alpha-value>)",
        text: "rgb(var(--text) / <alpha-value>)",
        muted: "rgb(var(--muted) / <alpha-value>)",
        accent: "rgb(var(--accent) / <alpha-value>)",
        fill: "#e5181f",
        soft: "rgb(var(--soft) / <alpha-value>)",
        good: "rgb(var(--good) / <alpha-value>)",
        ok: "rgb(var(--good) / <alpha-value>)",
        warn: "rgb(var(--warn) / <alpha-value>)",
        bad: "rgb(var(--bad) / <alpha-value>)",
      },
      fontFamily: {
        sans: ['"Instrument Sans"', '"Segoe UI"', "system-ui", "sans-serif"],
        mono: ["ui-monospace", '"Cascadia Code"', "Consolas", "monospace"],
      },
      boxShadow: { pop: "0 16px 48px rgba(0,0,0,0.3)" },
    },
  },
  plugins: [],
}