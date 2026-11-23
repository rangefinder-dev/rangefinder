import { useEffect, useId, useState } from 'react';

const STORAGE_KEY = 'rangefinder.theme';
const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

const isTheme = (value: unknown): value is Theme => THEMES.includes(value as Theme);

/** What the browser remembered, if it will remember anything at all. Anything else means "system". */
export function rememberedTheme(): Theme {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return isTheme(value) ? value : 'system';
  } catch {
    return 'system';
  }
}

function rememberTheme(theme: Theme): void {
  try {
    // "System" is the absence of a choice, so nothing is kept for it.
    if (theme === 'system') localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Private browsing, or storage switched off: the choice lasts for this visit only.
  }
}

/**
 * Puts the choice where the stylesheet reads it: `data-theme` on `<html>`. With "system" the
 * attribute is absent and the browser's own preference decides.
 */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  if (theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme;
}

/** Light, dark, or whatever the device says. A way of looking, so the choice stays in the browser. */
export function ThemeControl() {
  const [theme, setTheme] = useState<Theme>(rememberedTheme);
  const id = useId();
  useEffect(() => applyTheme(theme), [theme]);

  return (
    <span className="theme-control">
      <label htmlFor={id}>Theme</label>
      <select
        id={id}
        value={theme}
        onChange={(event) => {
          const chosen = isTheme(event.target.value) ? event.target.value : 'system';
          setTheme(chosen);
          rememberTheme(chosen);
        }}
      >
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </span>
  );
}
