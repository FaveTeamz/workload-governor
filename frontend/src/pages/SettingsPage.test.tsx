import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import SettingsPage from './SettingsPage';

describe('SettingsPage preference reset preview', () => {
  afterEach(() => localStorage.clear());

  function renderWithCustomizedPreferences() {
    localStorage.setItem('wg_settings_anonymous', JSON.stringify({
      theme: 'dark', language: 'es', defaultOrg: 'stellar-org', hideApplied: true,
      emailNotifications: true,
    }));
    localStorage.setItem('wg_bookmarked_orgs', JSON.stringify(['keep-this-org']));
    return render(<SettingsPage />);
  }

  it('shows changed values, and cancel keeps the current preferences', () => {
    renderWithCustomizedPreferences();
    fireEvent.click(screen.getByRole('button', { name: /preview reset to defaults/i }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Theme: dark → system/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Language: es → en/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Default organisation: stellar-org → None/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('combobox', { name: 'Theme' })).toHaveValue('dark');
    expect(screen.getByRole('combobox', { name: 'Language' })).toHaveValue('es');
    expect(JSON.parse(localStorage.getItem('wg_settings_anonymous') ?? '{}').theme).toBe('dark');
  });

  it('resets preferences to defaults and preserves bookmarked organisations', () => {
    renderWithCustomizedPreferences();
    fireEvent.click(screen.getByRole('button', { name: /preview reset to defaults/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reset' }));
    expect(screen.getByRole('combobox', { name: 'Theme' })).toHaveValue('system');
    expect(screen.getByRole('combobox', { name: 'Language' })).toHaveValue('en');
    expect(screen.getByRole('combobox', { name: 'Default organisation' })).toHaveValue('');
    expect(screen.getByRole('checkbox', { name: /hide applied issues/i })).not.toBeChecked();
    expect(JSON.parse(localStorage.getItem('wg_settings_anonymous') ?? '{}')).toMatchObject({
      theme: 'system', language: 'en', defaultOrg: '', hideApplied: false, emailNotifications: false,
    });
    expect(localStorage.getItem('wg_bookmarked_orgs')).toBe('["keep-this-org"]');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
