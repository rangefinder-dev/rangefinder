import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, rememberedTheme, ThemeControl } from './theme';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe('the theme control', () => {
  it('follows the system until a choice is made', () => {
    render(<ThemeControl />);
    expect(screen.getByRole('combobox', { name: 'Theme' })).toHaveValue('system');
    expect(document.documentElement).not.toHaveAttribute('data-theme');
  });

  it('applies and remembers an explicit choice', async () => {
    render(<ThemeControl />);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Theme' }), 'Dark');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(localStorage.getItem('rangefinder.theme')).toBe('dark');
  });

  it('starts from what was remembered', () => {
    localStorage.setItem('rangefinder.theme', 'light');
    render(<ThemeControl />);
    expect(screen.getByRole('combobox', { name: 'Theme' })).toHaveValue('light');
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  });

  it('forgets the choice when set back to the system', async () => {
    localStorage.setItem('rangefinder.theme', 'dark');
    render(<ThemeControl />);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Theme' }), 'System');
    expect(document.documentElement).not.toHaveAttribute('data-theme');
    expect(localStorage.getItem('rangefinder.theme')).toBeNull();
  });

  it('treats a remembered value it does not know as the system', () => {
    localStorage.setItem('rangefinder.theme', '"><script>');
    expect(rememberedTheme()).toBe('system');
  });

  it('works when storage refuses to be read or written', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    render(<ThemeControl />);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Theme' }), 'Light');
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  });

  it('removes the attribute for the system theme', () => {
    applyTheme('dark');
    applyTheme('system');
    expect(document.documentElement).not.toHaveAttribute('data-theme');
  });
});
