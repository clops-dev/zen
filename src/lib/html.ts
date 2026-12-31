import { NAME, PORTAL } from "./brand"
export function escape(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch] as string))
}

const DARK = `
    --bg: #0b0b0d; --panel: #141417; --panel-2: #1d1d21; --line: #2a2a30; --line-strong: #45454d;
    --text: #f5f5f6; --muted: #a3a3ab; --accent-text: #ff6066; --good: #4ade80; color-scheme: dark;`

/** Same colours as the customer portal (nezcode/src/index.css). */
const STYLE = `
  @font-face { font-family: "Instrument Sans"; src: url("${PORTAL}/brand/instrument-sans.woff2") format("woff2"); font-weight: 400 700; font-display: swap; }
  :root {
    --bg: #fff; --panel: #fff; --panel-2: #f5f4f3; --line: #e5e3e1; --line-strong: #c9c6c3;
    --text: #0b0b0d; --muted: #605d63; --accent: #e5181f; --accent-text: #c8121a; --good: #15803d; color-scheme: light;
  }
  @media (prefers-color-scheme: dark) { :root:not(.light) {${DARK} } }
  :root.dark {${DARK} }
  * { box-sizing: border-box; min-width: 0; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.55 "Instrument Sans", "Segoe UI", system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
  a { color: inherit; text-decoration: none; }
  a:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  a.accent { color: var(--accent-text); }
  a.accent:hover { text-decoration: underline; }

  .logo { display: inline-flex; }
  .logo img { height: 20px; width: auto; display: block; }
  .logo .on-dark { display: none; }
  :root.dark .logo .on-dark { display: block; }
  :root.dark .logo .on-light { display: none; }
  @media (prefers-color-scheme: dark) {
    :root:not(.light) .logo .on-dark { display: block; }
    :root:not(.light) .logo .on-light { display: none; }
  }

  nav { display: flex; gap: 4px; padding: 14px 24px; border-bottom: 1px solid var(--line); align-items: center; }
  nav .brandmark { margin-right: 16px; }
  nav a { padding: 8px 12px; border-radius: 8px; color: var(--muted); font-size: 15px; }
  nav a.active, nav a:hover { color: var(--text); background: var(--panel-2); }
  nav .spacer { flex: 1; }
  nav form { margin: 0; }

  main { max-width: 1080px; margin: 0 auto; padding: 32px 24px; }
  h1 { font-weight: 650; font-size: 28px; line-height: 1.15; letter-spacing: -0.02em; margin: 0 0 8px; }
  h2 { font-weight: 650; font-size: 19px; letter-spacing: -0.01em; margin: 32px 0 12px; }
  h2:first-child { margin-top: 0; }
  p { margin: 0 0 12px; }
  p.lead { color: var(--muted); max-width: 60ch; }

  table { width: 100%; border-collapse: collapse; margin-bottom: 16px; font-size: 15px; }
  th, td { text-align: left; padding: 12px 16px 12px 0; border-bottom: 1px solid var(--line); }
  th { color: var(--muted); font-weight: 500; font-size: 14px; }

  input, select, button, textarea {
    font: inherit; background: var(--bg); color: var(--text);
    border: 1px solid var(--line-strong); border-radius: 8px; padding: 10px 14px; min-height: 44px;
  }
  input::placeholder, textarea::placeholder { color: var(--muted); }
  input:focus, select:focus, textarea:focus { outline: 2px solid var(--accent); outline-offset: -1px; }
  button { cursor: pointer; font-weight: 600; }
  button:hover { background: var(--panel-2); }
  .primary, button.primary { background: var(--accent); color: #fff; border-color: var(--accent); font-weight: 600; }
  .primary:hover, button.primary:hover { background: #c41218; border-color: #c41218; }
  a.primary { display: inline-block; padding: 10px 18px; border-radius: 8px; }
  button.danger { color: var(--accent-text); background: transparent; border-color: var(--line); }
  .form-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }

  .badge { display: inline-flex; font-size: 14px; font-weight: 500; }
  .badge.good { color: var(--good); }
  .badge.rejected { color: var(--accent-text); }

  .center-wrap { min-height: 100vh; min-height: 100dvh; display: grid; place-items: center; padding: 32px 16px; }
  .center-card { width: 100%; max-width: 400px; }
  .center-card .brandmark { display: block; margin-bottom: 36px; }
  .center-card .brandmark img { height: 26px; }
  .center-card .lead { margin: 0 0 22px; }
  .center-card form { display: flex; flex-direction: column; gap: 12px; }
  .center-card form button { width: 100%; }
  .center-card .secondary { display: block; margin-top: 12px; padding: 10px 14px; min-height: 44px; text-align: center; font-weight: 600; border: 1px solid var(--line-strong); border-radius: 8px; }
  .center-card .secondary:hover { background: var(--panel-2); }
  .check { display: flex; align-items: center; gap: 10px; font-size: 15px; color: var(--muted); }
  .check input { min-height: 0; width: 20px; height: 20px; margin: 0; accent-color: var(--accent); }
  .center-card .switch { margin-top: 18px; font-size: 15px; color: var(--muted); }

  .facts { border-top: 1px solid var(--line); margin: 0 0 20px; font-size: 15px; }
  .facts div { display: flex; justify-content: space-between; gap: 16px; padding: 10px 0; border-bottom: 1px solid var(--line); }
  .facts span:first-child { color: var(--muted); }
  .facts span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .facts .code { font: 600 20px ui-monospace, Consolas, monospace; letter-spacing: 2px; }

  .muted { color: var(--muted); }
  code { font-family: ui-monospace, "Cascadia Code", Consolas, monospace; background: var(--panel-2); padding: 2px 6px; border-radius: 5px; font-size: 0.9em; }
  code.mono-block { display: block; padding: 12px 14px; margin-top: 8px; white-space: pre-wrap; word-break: break-all; border-radius: 8px; }
  .error-box, .success-box { padding: 12px 14px; border-radius: 8px; margin-bottom: 18px; font-size: 15px; background: var(--panel-2); }
  .error-box { color: var(--accent-text); box-shadow: inset 0 0 0 1px var(--accent); }

  .theme { min-height: 40px; min-width: 40px; padding: 8px; border: 0; background: transparent; color: var(--muted); display: none; }
  .dark .theme, .light .theme { display: inline-grid; place-items: center; }
  .theme:hover { color: var(--text); }
`

/** The wordmark, as delivered by the designer: one file for each theme. */
export const LOGO = `<span class="logo"><img class="on-light" src="${PORTAL}/brand/nezcode-wordmark-for-light.svg" alt="${NAME}"><img class="on-dark" src="${PORTAL}/brand/nezcode-wordmark-for-dark.svg" alt="${NAME}"></span>`

/** Needs brand/theme.js. Hidden without JavaScript: the page then follows the computer. */
export const themeButton = (label: string) => `<button type="button" class="theme" data-theme-toggle aria-label="${escape(label)}" title="${escape(label)}"><svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9 2a7 7 0 0 1 0 14z" fill="currentColor"/></svg></button>`

export function layoutHtml(title: string, activeNav: string, body: string, opts: {
  role?: "user" | "admin"
  error?: string | null
  lang?: string
} = {}): string {
  const navItems = opts.role
    ? [["/dashboard", "dashboard", "API keys"], ...(opts.role === "admin" ? [["/admin2", "admin", "Back office"]] : [])]
    : []

  const brand = `<span class="brandmark">${LOGO}</span>`

  return `<!doctype html>
<html lang="${opts.lang ?? "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<script src="${PORTAL}/brand/theme.js"></script>
<title>${escape(title)} · ${NAME}</title>
<link rel="icon" type="image/svg+xml" href="${PORTAL}/brand/nezcode-icon.svg">
<style>${STYLE}</style></head>
<body>
${navItems.length ? `<nav>
  ${brand}
  ${navItems.map(([href, key, label]) => `<a href="${href}" class="${activeNav === key ? "active" : ""}">${label}</a>`).join("")}
  <span class="spacer"></span>
  ${themeButton("Light or dark")}
  <form method="POST" action="/logout"><button type="submit">Log out</button></form>
</nav>` : ""}
${opts.error ? `<div style="max-width:432px;margin:24px auto -24px;padding:0 16px"><div class="error-box">${escape(opts.error)}</div></div>` : ""}
${body}
</body></html>`
}
