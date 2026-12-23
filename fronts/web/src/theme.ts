/** Light or dark. The device decides until the visitor uses the switch; the choice stays on the device. */
export type Theme = "light" | "dark";

const STORAGE = "dvf-theme";

export function storedTheme(): Theme | null {
  try {
    const value = window.localStorage.getItem(STORAGE);
    return value === "light" || value === "dark" ? value : null;
  } catch { return null; }
}

export const deviceTheme = (): Theme => window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";

/** Inline scripts are refused by the site policy, so this runs from the page script, before the first render. */
export function applyTheme(theme: Theme | null) {
  if (theme) document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

export function chooseTheme(theme: Theme) {
  applyTheme(theme);
  try { window.localStorage.setItem(STORAGE, theme); } catch { /* Private browsing: the choice lasts until the page is closed. */ }
}
