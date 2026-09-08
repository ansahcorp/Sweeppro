/** Central theme manager — single source of truth for every page.
 *  Default follows the OS/browser preference (prefers-color-scheme),
 *  with the user's explicit choice persisted in localStorage. */
const KEY = 'sweeppro_theme';

export function getTheme(): boolean {
  const stored = localStorage.getItem(KEY);
  if (stored === 'light') return false;
  if (stored === 'dark') return true;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;
}

export function applyTheme(dark: boolean) {
  document.documentElement.classList.toggle('dark', dark);
  localStorage.setItem(KEY, dark ? 'dark' : 'light');
}
