import { ReplayOnboardingButton } from "../components/OnboardingWizard";
import { useState } from "react";
import { DEFAULT_SETTINGS, useSettings, type Settings } from "../hooks/useSettings";

const preferenceLabels: Record<keyof Settings, string> = {
  theme: "Theme",
  language: "Language",
  defaultOrg: "Default organisation",
  hideApplied: "Hide applied issues",
  emailNotifications: "Email notifications",
};

function displaySetting(value: Settings[keyof Settings]): string {
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (value === "") return "None";
  return value;
}

/**
 * User settings page.
 * Accessible via the #/settings hash route.
 */
export function SettingsPage() {
  const { settings, updateSetting, resetSettings } = useSettings(null);
  const [showResetPreview, setShowResetPreview] = useState(false);
  const changedPreferences = (Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[])
    .filter((key) => settings[key] !== DEFAULT_SETTINGS[key]);

  function confirmReset() {
    resetSettings();
    setShowResetPreview(false);
  }

  return (
    <section className="settings-page" aria-labelledby="settings-heading">
      <header className="settings-header">
        <h1 id="settings-heading">Settings</h1>
      </header>

      <div className="settings-section" aria-labelledby="preferences-heading">
        <h2 id="preferences-heading">Preferences</h2>
        <div className="settings-field">
          <label className="settings-label" htmlFor="settings-theme">Theme</label>
          <select id="settings-theme" aria-label="Theme" value={settings.theme}
            onChange={(event) => updateSetting("theme", event.target.value as Settings["theme"])}>
            <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
          </select>
        </div>
        <div className="settings-field">
          <label className="settings-label" htmlFor="settings-language">Language</label>
          <select id="settings-language" aria-label="Language" value={settings.language}
            onChange={(event) => updateSetting("language", event.target.value as Settings["language"])}>
            <option value="en">English</option><option value="es">Español</option>
          </select>
        </div>
        <div className="settings-field">
          <label className="settings-label" htmlFor="settings-default-org">Default organisation</label>
          <select id="settings-default-org" aria-label="Default organisation" value={settings.defaultOrg}
            onChange={(event) => updateSetting("defaultOrg", event.target.value)}>
            <option value="">None</option><option value="stellar-org">Stellar Org</option>
            <option value="meridian-dao">Meridian DAO</option><option value="soroban-devs">Soroban Devs</option>
          </select>
        </div>
        <label className="settings-field"><input type="checkbox" checked={settings.hideApplied}
          onChange={(event) => updateSetting("hideApplied", event.target.checked)} /> Hide applied issues</label>
        <label className="settings-field"><input type="checkbox" checked={settings.emailNotifications}
          onChange={(event) => updateSetting("emailNotifications", event.target.checked)} /> Email notifications</label>
        <button type="button" onClick={() => setShowResetPreview(true)} disabled={changedPreferences.length === 0}>
          Preview reset to defaults
        </button>
      </div>

      {showResetPreview && (
        <div className="modal-backdrop" role="presentation">
          <section role="dialog" aria-modal="true" aria-labelledby="reset-preview-title" className="modal">
            <h2 id="reset-preview-title">Review preference reset</h2>
            {changedPreferences.length === 0 ? <p>All preferences already match their defaults.</p> : (
              <ul aria-label="Preferences that will change">
                {changedPreferences.map((key) => (
                  <li key={key}>{preferenceLabels[key]}: {displaySetting(settings[key])} → {displaySetting(DEFAULT_SETTINGS[key])}</li>
                ))}
              </ul>
            )}
            <p>Only preferences will be reset. Bookmarked organisations will be kept.</p>
            <button type="button" onClick={() => setShowResetPreview(false)}>Cancel</button>
            <button type="button" onClick={confirmReset} disabled={changedPreferences.length === 0}>Confirm reset</button>
          </section>
        </div>
      )}

      {/* ── Onboarding ──────────────────────────────────────────────────── */}
      <div className="settings-section" aria-labelledby="onboarding-settings-heading">
        <h2 id="onboarding-settings-heading">Onboarding</h2>
        <p className="settings-description">
          Re-run the onboarding wizard to revisit how to connect your Freighter
          wallet, understand the fairness caps, and find open issues.
        </p>
        <ReplayOnboardingButton />
      </div>

      {/* ── About ───────────────────────────────────────────────────────── */}
      <div className="settings-section" aria-labelledby="about-settings-heading">
        <h2 id="about-settings-heading">About</h2>
        <dl className="settings-list">
          <div className="settings-row">
            <dt>Application</dt>
            <dd>WorkloadGovernor</dd>
          </div>
          <div className="settings-row">
            <dt>Network</dt>
            <dd>Stellar Testnet</dd>
          </div>
          <div className="settings-row">
            <dt>Documentation</dt>
            <dd>
              <a
                href="https://github.com/FaveTeamz/workload-governor"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="WorkloadGovernor repository (opens in new tab)"
              >
                GitHub Repository ↗
              </a>
            </dd>
          </div>
        </dl>
      </div>
    </section>
  );
}

export default SettingsPage;
