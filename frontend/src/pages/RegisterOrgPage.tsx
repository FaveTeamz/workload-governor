import { useState, useEffect, useRef, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import {
  saveDraft,
  loadDraft,
  clearDraft,
} from "../hooks/useRegistrationDraft";
import "./RegisterOrgPage.css";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type Step = 1 | 2 | 3 | 4;

interface FormData {
  orgId: string;
  maintainers: string[];
  cap: number;
}

type GithubCheckStatus = "idle" | "checking" | "found" | "not_found" | "error";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const STELLAR_RE = /^G[A-Z2-7]{54,55}$/;

function isValidStellarAddress(addr: string): boolean {
  return STELLAR_RE.test(addr.trim());
}

function stepLabel(step: Step): string {
  switch (step) {
    case 1: return "GitHub Org";
    case 2: return "Maintainers";
    case 3: return "Cap";
    case 4: return "Review";
  }
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

const fields = {
  apiKey: { id: "api-key-input", label: "Admin API key", step: 1 },
  org_id: { id: "org-id-input", label: "GitHub organisation", step: 1 },
  maintainers: { id: "maintainer-input", label: "Stellar address", step: 2 },
  cap: { id: "cap-input", label: "Assignment cap", step: 3 },
} as const;

type Field = keyof typeof fields;
type FieldErrors = Partial<Record<Field, string>>;

function ErrorSummary({ errors, onSelect }: {
  errors: FieldErrors;
  onSelect?: (field: Field) => void;
}) {
  const summary = useRef<HTMLDivElement>(null);
  useEffect(() => { summary.current?.focus(); }, []);

  return (
    <div className="registration-errors" ref={summary} tabIndex={-1}
      role={onSelect ? "alert" : "group"} aria-label="Correct the following fields">
      <strong>Correct the following before continuing</strong>
      <ul>
        {(Object.keys(fields) as Field[]).map((field) => errors[field] && (
          <li key={field}>
            <a href={`#${fields[field].id}`} onClick={(event) => {
              event.preventDefault();
              if (onSelect) onSelect(field);
              else document.getElementById(fields[field].id)?.focus();
            }}>
              {fields[field].label} — {errors[field]}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Step indicator strip */
function StepBar({ current }: { current: Step }) {
  const steps: Step[] = [1, 2, 3, 4];
  return (
    <nav className="register-org__step-bar" aria-label="Form steps">
      <ol className="step-bar__list">
        {steps.map((s) => (
          <li
            key={s}
            className={[
              "step-bar__item",
              s === current ? "step-bar__item--active" : "",
              s < current ? "step-bar__item--done" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            aria-current={s === current ? "step" : undefined}
          >
            <span className="step-bar__num" aria-hidden="true">
              {s < current ? "✓" : s}
            </span>
            <span className="step-bar__label">{stepLabel(s)}</span>
          </li>
        ))}
      </ol>
    </nav>
  );
}

// ---------------------------------------------------------------------------
// Draft restore banner
// ---------------------------------------------------------------------------

interface DraftBannerProps {
  onRestore: () => void;
  onDiscard: () => void;
}

function DraftBanner({ onRestore, onDiscard }: DraftBannerProps) {
  return (
    <div
      className="register-org__draft-banner"
      role="alert"
      aria-label="Unsaved draft detected"
      data-testid="draft-banner"
    >
      <span className="draft-banner__icon" aria-hidden="true">📋</span>
      <span className="draft-banner__text">
        You have an unfinished registration draft. Would you like to restore it?
      </span>
      <div className="draft-banner__actions">
        <Button variant="secondary" onClick={onRestore} type="button">
          Restore draft
        </Button>
        <Button variant="ghost" onClick={onDiscard} type="button">
          Discard
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Step 1 — GitHub Org Lookup
// ---------------------------------------------------------------------------

interface Step1Props {
  fieldError?: string;
  orgId: string;
  onChange: (v: string) => void;
  status: GithubCheckStatus;
  onNext: () => void;
}

function Step1({ fieldError, orgId, onChange, status, onNext }: Step1Props) {
  const statusMsg: Record<GithubCheckStatus, string> = {
    idle: "",
    checking: "Checking GitHub…",
    found: `✓ "${orgId}" exists on GitHub`,
    not_found: `✗ No GitHub organisation named "${orgId}"`,
    error: "Could not reach GitHub — please try again",
  };

  const statusClass: Record<GithubCheckStatus, string> = {
    idle: "",
    checking: "field-hint field-hint--checking",
    found: "field-hint field-hint--ok",
    not_found: "field-hint field-hint--error",
    error: "field-hint field-hint--error",
  };

  return (
    <section aria-labelledby="step1-heading">
      <h2 id="step1-heading" className="register-org__step-title">
        Step 1: GitHub Organisation Lookup
      </h2>
      <p className="register-org__step-desc">
        Enter the exact GitHub organisation name (e.g.{" "}
        <code>stellar</code>). We'll verify it exists before proceeding.
      </p>

      <div className="form-field">
        <label htmlFor="org-id-input" className="form-label">
          GitHub Organisation Name
        </label>
        <input
          id="org-id-input"
          type="text"
          className="form-input"
          value={orgId}
          onChange={(e) => onChange(e.target.value)}
          placeholder="e.g. stellar"
          autoComplete="off"
          aria-describedby="org-id-hint"
          aria-invalid={fieldError || status === "not_found" || status === "error" ? true : undefined}
        />
        {fieldError ? (
          <p id="org-id-hint" className="field-hint field-hint--error">{fieldError}</p>
        ) : status !== "idle" && (
          <p
            id="org-id-hint"
            className={statusClass[status]}
            role={status === "not_found" || status === "error" ? "alert" : "status"}
            aria-live="polite"
          >
            {statusMsg[status]}
          </p>
        )}
      </div>

      <div className="register-org__actions">
        <Button
          onClick={onNext}
          disabled={!!fieldError || status !== "found"}
          aria-disabled={!!fieldError || status !== "found"}
        >
          Next: Set Maintainers →
        </Button>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Step 2 — Set Maintainers
// ---------------------------------------------------------------------------

interface Step2Props {
  fieldError?: string;
  maintainers: string[];
  onAdd: (addr: string) => void;
  onRemove: (addr: string) => void;
  onNext: () => void;
  onBack: () => void;
}

function Step2({ fieldError, maintainers, onAdd, onRemove, onNext, onBack }: Step2Props) {
  const [input, setInput] = useState("");
  const [localError, setError] = useState("");
  const error = localError || fieldError;

  function handleAdd() {
    const addr = input.trim();
    if (!addr) {
      setError("Address cannot be empty");
      return;
    }
    if (!isValidStellarAddress(addr)) {
      setError("Invalid Stellar address — must start with G and be 56 characters");
      return;
    }
    if (maintainers.includes(addr)) {
      setError("This address has already been added");
      return;
    }
    setError("");
    onAdd(addr);
    setInput("");
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      handleAdd();
    }
  }

  return (
    <section aria-labelledby="step2-heading">
      {localError && <ErrorSummary errors={{ maintainers: localError }} />}
      <h2 id="step2-heading" className="register-org__step-title">
        Step 2: Set Maintainers
      </h2>
      <p className="register-org__step-desc">
        Add one or more Stellar public key addresses that will be authorised
        as maintainers for this organisation.
      </p>

      <div className="form-field">
        <label htmlFor="maintainer-input" className="form-label">
          Stellar Address
        </label>
        <div className="input-row">
          <input
            id="maintainer-input"
            type="text"
            className={`form-input${error ? " form-input--error" : ""}`}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              if (error) setError("");
            }}
            onKeyDown={handleKeyDown}
            placeholder="GABC…"
            autoComplete="off"
            aria-describedby={error ? "maintainer-error" : undefined}
            aria-invalid={error ? true : undefined}
          />
          <Button variant="secondary" onClick={handleAdd} type="button">
            Add
          </Button>
        </div>
        {error && (
          <p id="maintainer-error" className="field-hint field-hint--error" role="alert">
            {error}
          </p>
        )}
      </div>

      {maintainers.length > 0 && (
        <ul className="maintainer-list" aria-label="Added maintainers">
          {maintainers.map((addr) => (
            <li key={addr} className="maintainer-list__item">
              <code className="maintainer-list__addr">{addr}</code>
              <button
                type="button"
                className="maintainer-list__remove btn btn-ghost btn-sm"
                onClick={() => onRemove(addr)}
                aria-label={`Remove maintainer ${addr}`}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}

      {maintainers.length === 0 && (
        <p className="register-org__empty">No maintainers added yet.</p>
      )}

      <div className="register-org__actions">
        <Button variant="ghost" onClick={onBack} type="button">
          ← Back
        </Button>
        <Button
          onClick={onNext}
          disabled={!!fieldError || maintainers.length === 0}
          aria-disabled={!!fieldError || maintainers.length === 0}
          type="button"
        >
          Next: Configure Cap →
        </Button>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Step 3 — Configure Cap
// ---------------------------------------------------------------------------

interface Step3Props {
  fieldError?: string;
  cap: number;
  onChange: (v: number) => void;
  onNext: () => void;
  onBack: () => void;
}

function capDescription(cap: number): string {
  if (cap <= 3) return "Very strict — contributors can only hold up to " + cap + " active assignment(s) per org. Ideal for tightly-scoped sprints.";
  if (cap <= 7) return "Balanced — contributors hold up to " + cap + " assignments. Good for medium-sized orgs with steady issue flow.";
  if (cap <= 12) return "Generous — contributors can juggle " + cap + " tasks simultaneously. Best for large orgs with many parallel work streams.";
  return "Maximum — " + cap + " concurrent assignments. Reserve for high-trust contributors or orgs with exceptional throughput.";
}

function Step3({ fieldError, cap, onChange, onNext, onBack }: Step3Props) {
  const [localError, setError] = useState("");
  const error = localError || fieldError;

  const [draft, setDraft] = useState(String(cap));

  function handleChange(raw: string) {
    setDraft(raw);
    const n = Number(raw);
    if (!raw || !Number.isInteger(n) || n < 1 || n > 20) {
      setError("Cap must be between 1 and 20 (whole numbers only)");
      return;
    }
    setError("");
    onChange(n);
  }

  return (
    <section aria-labelledby="step3-heading">
      <h2 id="step3-heading" className="register-org__step-title">
        Step 3: Configure Assignment Cap
      </h2>
      <p className="register-org__step-desc">
        Set the maximum number of active assignments a single contributor may
        hold within this organisation at any time (1–20).
      </p>

      <div className="form-field">
        <label htmlFor="cap-input" className="form-label">
          Assignment Cap (1–20)
        </label>
        <div className="cap-row">
          <input
            id="cap-input"
            type="number"
            min={1}
            max={20}
            step={1}
            className={`form-input form-input--narrow${error ? " form-input--error" : ""}`}
            value={draft}
            onChange={(e) => handleChange(e.target.value)}
            aria-describedby={error ? "cap-error" : "cap-impact cap-range-hint"}
            aria-invalid={error ? true : undefined}
          />
          <input
            type="range"
            min={1}
            max={20}
            step={1}
            className="cap-slider"
            value={cap}
            onChange={(e) => handleChange(e.target.value)}
            aria-hidden="true"
            tabIndex={-1}
          />
        </div>
        {error && (
          <p id="cap-error" className="field-hint field-hint--error" role="alert">
            {error}
          </p>
        )}
        <p id="cap-range-hint" className="field-hint">
          Allowed range: 1–20
        </p>
      </div>

      <div className="cap-impact" id="cap-impact" aria-live="polite">
        <strong>Impact:</strong> {capDescription(cap)}
      </div>

      <div className="register-org__actions">
        <Button variant="ghost" onClick={onBack} type="button">
          ← Back
        </Button>
        <Button
          onClick={onNext}
          disabled={!!error}
          aria-disabled={!!error}
          type="button"
        >
          Next: Review →
        </Button>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Step 4 — Review and Submit
// ---------------------------------------------------------------------------

interface Step4Props {
  data: FormData;
  apiKey: string;
  onBack: () => void;
  onSubmit: () => Promise<void>;
  submitting: boolean;
  hasErrors: boolean;
  submitError: string | null;
}

function Step4({ hasErrors, data, apiKey, onBack, onSubmit, submitting, submitError }: Step4Props) {
  return (
    <section aria-labelledby="step4-heading">
      <h2 id="step4-heading" className="register-org__step-title">
        Step 4: Review &amp; Submit
      </h2>
      <p className="register-org__step-desc">
        Review the details below before registering the organisation.
      </p>

      <dl className="review-list">
        <div className="review-list__row">
          <dt>GitHub Organisation</dt>
          <dd>
            <code>{data.orgId}</code>
          </dd>
        </div>

        <div className="review-list__row">
          <dt>Maintainers ({data.maintainers.length})</dt>
          <dd>
            <ul className="review-list__maintainers">
              {data.maintainers.map((addr) => (
                <li key={addr}>
                  <code>{addr}</code>
                </li>
              ))}
            </ul>
          </dd>
        </div>

        <div className="review-list__row">
          <dt>Assignment Cap</dt>
          <dd>
            <strong>{data.cap}</strong>{" "}
            <span className="review-list__muted">concurrent assignments per contributor</span>
          </dd>
        </div>

        <div className="review-list__row">
          <dt>API Key</dt>
          <dd>
            <code>{apiKey.length > 8 ? `${apiKey.slice(0, 4)}${"•".repeat(apiKey.length - 8)}${apiKey.slice(-4)}` : "•".repeat(apiKey.length)}</code>
          </dd>
        </div>
      </dl>

      {submitError && (
        <p className="field-hint field-hint--error" role="alert">
          {submitError}
        </p>
      )}

      <div className="register-org__actions">
        <Button variant="ghost" onClick={onBack} disabled={submitting} type="button">
          ← Back
        </Button>
        <Button
          onClick={onSubmit}
          disabled={submitting || hasErrors}
          aria-busy={submitting}
          type="button"
        >
          {submitting ? "Registering…" : "Register Organisation"}
        </Button>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Access Denied
// ---------------------------------------------------------------------------

function AccessDenied() {
  return (
    <main className="register-org register-org--denied" id="main-content" tabIndex={-1}>
      <Card>
        <div className="access-denied">
          <span className="access-denied__icon" aria-hidden="true">🔒</span>
          <h1>Access Denied</h1>
          <p>
            An admin API key is required to register organisations.
            Please provide a valid key in the field below.
          </p>
        </div>
      </Card>
    </main>
  );
}

// ---------------------------------------------------------------------------
// Main page
// ---------------------------------------------------------------------------

interface RegisterOrgPageProps {
  /** Override API base URL (for tests) */
  apiBase?: string;
  /** Inject the GitHub check function (for tests) */
  checkGitHubOrg?: (org: string) => Promise<GithubCheckStatus>;
  /**
   * Stellar network identifier used to scope the draft key (e.g. "TESTNET").
   * Defaults to the VITE_STELLAR_NETWORK env var, falling back to "TESTNET".
   */
  network?: string;
  /**
   * Connected wallet public key used to scope the draft key.
   * Defaults to "anonymous" when no wallet is connected.
   */
  account?: string;
}

async function defaultCheckGitHubOrg(org: string): Promise<GithubCheckStatus> {
  try {
    const res = await fetch(`https://api.github.com/orgs/${encodeURIComponent(org)}`, {
      headers: { Accept: "application/vnd.github.v3+json" },
    });
    if (res.status === 200) return "found";
    if (res.status === 404) return "not_found";
    return "error";
  } catch {
    return "error";
  }
}

function resolveNetwork(override?: string): string {
  if (override) return override;
  return (
    (typeof import.meta !== "undefined" && (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_STELLAR_NETWORK) ||
    "TESTNET"
  );
}

export function RegisterOrgPage({
  apiBase = "/api",
  checkGitHubOrg = defaultCheckGitHubOrg,
  network: networkProp,
  account: accountProp,
}: RegisterOrgPageProps) {
  const navigate = useNavigate();

  const network = resolveNetwork(networkProp);
  const account = accountProp ?? "anonymous";

  // ── Auth guard ──────────────────────────────────────────────────────────
  const [apiKey, setApiKey] = useState(() => localStorage.getItem("wg_admin_api_key") ?? "");
  const [keyInput, setKeyInput] = useState("");
  const [keyError, setKeyError] = useState("");
  const authenticated = apiKey.length > 0;

  function handleSaveKey(e: React.FormEvent) {
    e.preventDefault();
    const k = keyInput.trim();
    if (!k) {
      setKeyError("API key cannot be empty");
      return;
    }
    setKeyError("");
    localStorage.setItem("wg_admin_api_key", k);
    setApiKey(k);
    setKeyInput("");
  }

  // ── Form state ──────────────────────────────────────────────────────────
  const [step, setStep] = useState<Step>(1);
  const [orgId, setOrgId] = useState("");
  const [githubStatus, setGithubStatus] = useState<GithubCheckStatus>("idle");
  const [maintainers, setMaintainers] = useState<string[]>([]);
  const [cap, setCap] = useState(4);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // ── Draft state ─────────────────────────────────────────────────────────
  const [pendingDraft, setPendingDraft] = useState<{
    orgId: string;
    maintainers: string[];
    cap: number;
  } | null>(null);

  // On mount (and whenever auth state flips to authenticated) check for a
  // stored draft.  We only show the banner once per session, so we gate on
  // `authenticated` and clear pendingDraft after the user acts on it.
  useEffect(() => {
    if (!authenticated) return;
    const draft = loadDraft(network, account);
    if (draft) {
      setPendingDraft(draft);
    }
  }, [authenticated, network, account]);

  // ── Auto-save ───────────────────────────────────────────────────────────
  // Persist the allowlisted public fields whenever they change, but only
  // after a draft has been accepted (or once the user has dismissed the
  // banner) and when there is something worth saving.
  //
  // We skip auto-save while the restore banner is still showing — we don't
  // want to overwrite a richer stored draft with a blank state before the
  // user has had a chance to restore it.
  const draftDismissed = pendingDraft === null;

  useEffect(() => {
    if (!authenticated) return;
    if (!draftDismissed) return;
    // Only persist when the form has been touched
    if (!orgId && maintainers.length === 0 && cap === 4) return;
    saveDraft(network, account, { orgId, maintainers, cap });
  }, [orgId, maintainers, cap, authenticated, network, account, draftDismissed]);

  // ── Field error tracking (PR #1616) ─────────────────────────────────────
  const [errors, setErrors] = useState<FieldErrors>({});
  const [focusField, setFocusField] = useState<Field | null>(null);

  useEffect(() => {
    if (focusField) {
      document.getElementById(fields[focusField].id)?.focus();
      setFocusField(null);
    }
  }, [focusField]);

  function clearError(field: Field) {
    setSubmitError(null);
    setErrors((previous) => {
      const next = { ...previous };
      delete next[field];
      return next;
    });
  }

  // ── Debounced GitHub check ───────────────────────────────────────────────
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const triggerGithubCheck = useCallback(
    (value: string) => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      const trimmed = value.trim();
      if (!trimmed) {
        setGithubStatus("idle");
        return;
      }
      setGithubStatus("checking");
      debounceRef.current = setTimeout(async () => {
        const result = await checkGitHubOrg(trimmed);
        setGithubStatus(result);
      }, 500);
    },
    [checkGitHubOrg],
  );

  function handleOrgIdChange(value: string) {
    clearError("org_id");
    setOrgId(value);
    triggerGithubCheck(value);
  }

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  // ── Draft restore / discard ──────────────────────────────────────────────

  function handleRestoreDraft() {
    if (!pendingDraft) return;
    setOrgId(pendingDraft.orgId);
    setMaintainers(pendingDraft.maintainers);
    setCap(pendingDraft.cap);
    // Rerun GitHub validation for the restored orgId so the user sees an
    // up-to-date status and the Next button is enabled/disabled correctly.
    if (pendingDraft.orgId) {
      triggerGithubCheck(pendingDraft.orgId);
    }
    setPendingDraft(null);
  }

  function handleDiscardDraft() {
    clearDraft(network, account);
    setPendingDraft(null);
  }

  // ── Submit ──────────────────────────────────────────────────────────────
  async function handleSubmit() {
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await fetch(`${apiBase}/admin/orgs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ org_id: orgId, maintainers, cap }),
      });

      if (res.status === 401 || res.status === 403) {
        setKeyError("Invalid or expired API key. Please update your key.");
        // Wipe stored key so the auth form reappears
        localStorage.removeItem("wg_admin_api_key");
        setApiKey("");
        return;
      }

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
          errors?: FieldErrors;
        };
        const next: FieldErrors = {};
        for (const field of ["org_id", "maintainers", "cap"] as const) {
          const message = body?.errors?.[field];
          if (typeof message === "string" && message.trim()) next[field] = message;
        }
        const message = typeof body?.error === "string" ? body.error : `Server error (${res.status})`;
        if (res.status === 409 && !next.org_id) next.org_id = message;
        if (Object.keys(next).length) setErrors(next);
        else setSubmitError(message);
        return;
      }

      // Success — clear the draft then redirect to org detail page
      clearDraft(network, account);
      navigate(`/orgs/${encodeURIComponent(orgId)}`);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Network error");
    } finally {
      setSubmitting(false);
    }
  }

  // ── Render ──────────────────────────────────────────────────────────────

  // Show API key entry if not authenticated
  if (!authenticated) {
    return (
      <main className="register-org" id="main-content" tabIndex={-1}>
        <h1 className="register-org__title">Register Organisation</h1>
        <Card>
          {keyError && <ErrorSummary errors={{ apiKey: keyError }} />}
          <AccessDenied />
          <form
            className="api-key-form"
            onSubmit={handleSaveKey}
            aria-label="Enter admin API key"
          >
            <div className="form-field">
              <label htmlFor="api-key-input" className="form-label">
                Admin API Key
              </label>
              <input
                id="api-key-input"
                type="password"
                className={`form-input${keyError ? " form-input--error" : ""}`}
                value={keyInput}
                onChange={(e) => {
                  setKeyInput(e.target.value);
                  if (keyError) setKeyError("");
                }}
                placeholder="Enter your admin API key"
                aria-describedby={keyError ? "api-key-error" : undefined}
                aria-invalid={keyError ? true : undefined}
              />
              {keyError && (
                <p id="api-key-error" className="field-hint field-hint--error" role="alert">
                  {keyError}
                </p>
              )}
            </div>
            <Button type="submit">Unlock</Button>
          </form>
        </Card>
      </main>
    );
  }

  return (
    <main className="register-org" id="main-content" tabIndex={-1}>
      <h1 className="register-org__title">Register Organisation</h1>

      {pendingDraft && (
        <DraftBanner
          onRestore={handleRestoreDraft}
          onDiscard={handleDiscardDraft}
        />
      )}

      <div className="register-org__header-row">
        <StepBar current={step} />
        <button
          type="button"
          className="btn btn-ghost btn-sm register-org__logout"
          onClick={() => {
            localStorage.removeItem("wg_admin_api_key");
            setApiKey("");
          }}
          aria-label="Clear API key and log out"
        >
          Clear key
        </button>
      </div>

      <Card>
        {Object.keys(errors).length > 0 && (
          <ErrorSummary errors={errors} onSelect={(field) => {
            setStep(fields[field].step);
            setFocusField(field);
          }} />
        )}
        {step === 1 && (
          <Step1
            fieldError={errors.org_id}
            orgId={orgId}
            onChange={handleOrgIdChange}
            status={githubStatus}
            onNext={() => setStep(2)}
          />
        )}

        {step === 2 && (
          <Step2
            fieldError={errors.maintainers}
            maintainers={maintainers}
            onAdd={(addr) => {
              clearError("maintainers");
              setMaintainers((prev) => [...prev, addr]);
            }}
            onRemove={(addr) => {
              clearError("maintainers");
              setMaintainers((prev) => prev.filter((a) => a !== addr));
            }}
            onNext={() => setStep(3)}
            onBack={() => setStep(1)}
          />
        )}

        {step === 3 && (
          <Step3
            fieldError={errors.cap}
            cap={cap}
            onChange={(value) => { clearError("cap"); setCap(value); }}
            onNext={() => {
              // Summary links can jump over earlier steps. Recheck their prerequisites.
              if (githubStatus !== "found") setStep(1);
              else if (!maintainers.length) setStep(2);
              else setStep(4);
            }}
            onBack={() => setStep(2)}
          />
        )}

        {step === 4 && (
          <Step4
            data={{ orgId, maintainers, cap }}
            apiKey={apiKey}
            onBack={() => setStep(3)}
            onSubmit={handleSubmit}
            hasErrors={Object.keys(errors).length > 0}
            submitting={submitting}
            submitError={submitError}
          />
        )}
      </Card>
    </main>
  );
}
