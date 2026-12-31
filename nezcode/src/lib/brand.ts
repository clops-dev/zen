/** Name, files and pages of ours, in one place. The pages are served by the
 * gateway (src/routes/pages.ts), outside of this app. */
export const NAME = 'NezCode';
export const PORTAL = '/nezcode';
export const FILES = {
  /** The official wordmark: one file for each theme. */
  light: `${PORTAL}/brand/nezcode-wordmark-for-light.svg`,
  dark: `${PORTAL}/brand/nezcode-wordmark-for-dark.svg`,
  code: `${PORTAL}/brand/screenshot-code.png`,
  diff: `${PORTAL}/brand/screenshot-diff.png`,
};
/** Opens the page of the extension inside VS Code. */
export const OPEN_IN_VSCODE = 'vscode:extension/nezcode.nezcode';
export const PAGES = {
  docs: `${PORTAL}/docs`,
  cli: `${PORTAL}/cli`,
  extension: `${PORTAL}/extension`,
  support: `${PORTAL}/support`,
  privacy: `${PORTAL}/privacy`,
  terms: `${PORTAL}/terms`,
};
