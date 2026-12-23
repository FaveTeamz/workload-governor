/**
 * OnboardingWizard — issue #320
 *
 * Multi-step wizard (5 steps) guiding first-time contributors through:
 *   1. Welcome            – intro to WorkloadGovernor
 *   2. Install Freighter  – wallet browser extension
 *   3. Connect Wallet     – authenticate with Freighter
 *   4. Understanding Caps – global (15) and org (4) limits
 *   5. Browse Issues      – discover and apply for work
 *
 * Features:
 *   - Progress bar + dot indicators for current step
 *   - Skip available after step 2 (permanently dismisses via localStorage)
 *   - Completing all 5 steps marks onboarding done in localStorage
 *   - Keyboard accessible: Escape closes, ArrowRight/ArrowLeft navigate,
 *     Tab focus trap inside dialog
 *   - Onboarding never shown again after completion or skip
 */

import { useState, useEffect, useRef, useCallback } from "react";
import type { KeyboardEvent } from "react";

export const STORAGE_KEY = "wg_onboarding_done";

interface Step {
  illustration: string;
  title: string;
  content: string;
  link?: { href: string; label: string };
  cta?: string;
}

const STEPS: Step[] = [
  {
    illustration: "⚙️",
    title: "Welcome to WorkloadGovernor",
    content:
      "WorkloadGovernor keeps open-source tasks fair. Caps prevent any contributor from monopolising work: up to 15 pending applications globally and up to 4 active assignments per organisation.",
  },
  {
    illustration: "🔑",
    title: "Install Freighter Wallet",
    content:
      "Freighter is a Stellar browser wallet used to approve transactions. Install the extension and switch to Testnet before continuing.",
    link: { href: "https://freighter.app", label: "Get Freighter — freighter.app" },
    cta: "I have Freighter",
  },
  {
    illustration: "🔗",
    title: "Connect Your Wallet",
    content:
      "Connect Freighter to use your contributor account. Your public key identifies your account on the Stellar network.",
    cta: "Continue",
  },
  {
    illustration: "📊",
    title: "Understanding the Cap System",
    content:
      "You may hold at most 15 pending applications across all organisations and 4 active assignments per organisation. Caps reset as applications resolve.",
  },
  {
    illustration: "🚀",
    title: "Browse Open Issues",
    content:
      "Browse the issue list, find work that matches your skills, and apply. A maintainer will review your application.",
    cta: "Browse Issues",
  },
];

interface Props {
  onComplete?: () => void;
  onConnectWallet?: () => void;
  walletConnected?: boolean;
  forceVisible?: boolean;
  initialStep?: number;
}

const FOCUSABLE = 'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

export function OnboardingWizard({
  onComplete,
  onConnectWallet,
  walletConnected = false,
  forceVisible = false,
  initialStep = 0,
}: Props) {
  const safeInitialStep = Math.min(Math.max(initialStep, 0), STEPS.length - 1);
  const [step, setStep] = useState(safeInitialStep);
  const [furthestStep, setFurthestStep] = useState(safeInitialStep);
  const [visible, setVisible] = useState(forceVisible);
  const dialogRef = useRef<HTMLDivElement>(null);
  const primaryButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (forceVisible || !localStorage.getItem(STORAGE_KEY)) setVisible(true);
  }, [forceVisible]);

  useEffect(() => {
    if (visible) primaryButtonRef.current?.focus();
  }, [visible, step]);

  useEffect(() => {
    if (visible && !previousFocusRef.current) {
      previousFocusRef.current = document.activeElement as HTMLElement;
    }
    if (!visible && previousFocusRef.current) {
      previousFocusRef.current.focus();
      previousFocusRef.current = null;
    }
  }, [visible]);

  function dismiss(permanent: boolean) {
    if (permanent) localStorage.setItem(STORAGE_KEY, "1");
    setVisible(false);
    onComplete?.();
  }

  function showStep(nextStep: number) {
    if (nextStep < 0 || nextStep >= STEPS.length) return;
    if (nextStep > furthestStep && !(nextStep === 2 && walletConnected)) return;
    setStep(nextStep);
  }

  function next() {
    if (step < STEPS.length - 1) {
      const nextStep = step + 1;
      setFurthestStep((furthest) => Math.max(furthest, nextStep));
      setStep(nextStep);
      return;
    }
    dismiss(true);
  }

  function previous() {
    if (step > 0) setStep((current) => current - 1);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      dismiss(false);
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      next();
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      previous();
      return;
    }
    if (event.key === "Tab") {
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (!focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  }

  if (!visible) return null;

  const current = STEPS[step];
  const isLast = step === STEPS.length - 1;
  const canSkip = step >= 1;
  const progressStep = Math.max(furthestStep, walletConnected ? 2 : 0);
  const progressPct = ((progressStep + 1) / STEPS.length) * 100;

  return (
    <div className="onboarding-overlay" onKeyDown={handleKeyDown}>
      <div
        className="onboarding-dialog"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        aria-describedby="onboarding-body"
      >
        <button
          type="button"
          className="onboarding-close"
          onClick={() => dismiss(false)}
          aria-label="Close onboarding dialog"
        >
          ✕
        </button>

        <div
          className="onboarding-progress"
          role="progressbar"
          aria-valuenow={progressStep + 1}
          aria-valuemin={1}
          aria-valuemax={STEPS.length}
          aria-label={`Onboarding progress: ${progressStep + 1} of ${STEPS.length} steps`}
        >
          <div className="onboarding-progress__fill" style={{ width: `${progressPct}%` }} />
        </div>

        <nav aria-label="Onboarding steps">
          <ol className="onboarding-steps">
            {STEPS.map((item, index) => {
              const completed = index < furthestStep || (index === 2 && walletConnected);
              const isCurrent = index === step;
              const blocked = index > furthestStep && !completed;
              const stateLabel = isCurrent ? "current" : completed ? "completed" : "blocked";
              return (
                <li key={item.title}>
                  <button
                    type="button"
                    className={`onboarding-step-link${isCurrent ? " active" : ""}${completed ? " done" : ""}`}
                    aria-current={isCurrent ? "step" : undefined}
                    aria-label={`${item.title}, ${stateLabel}${blocked ? `. Complete step ${furthestStep + 1} first` : ". Review this step"}`}
                    disabled={blocked}
                    onClick={() => showStep(index)}
                  >
                    <span className="step-dot" aria-hidden="true" />
                    <span className="onboarding-step-name">{item.title}</span>
                    <span className="onboarding-step-state">{stateLabel}</span>
                  </button>
                  {blocked && (
                    <p className="onboarding-step-prerequisite">
                      Complete “{STEPS[furthestStep].title}” to unlock this step.
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
        </nav>

        <div className="onboarding-illustration" aria-hidden="true">{current.illustration}</div>
        <h2 id="onboarding-title">{current.title}</h2>
        <p id="onboarding-body">{current.content}</p>
        {step === 2 && onConnectWallet && !walletConnected && (
          <button type="button" className="btn btn-secondary" onClick={onConnectWallet}>
            Connect wallet
          </button>
        )}
        {walletConnected && step === 2 && (
          <p className="onboarding-connected" role="status">Wallet connected. You can continue.</p>
        )}
        {current.link && (
          <a
            href={current.link.href}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secondary"
          >
            {current.link.label}
          </a>
        )}
        <p className="onboarding-step-label" aria-hidden="true">
          Step {step + 1} of {STEPS.length}
        </p>
        <div className="onboarding-actions">
          {step > 0 ? (
            <button type="button" className="btn btn-ghost" onClick={previous}>Back</button>
          ) : <span />}
          <button
            ref={primaryButtonRef}
            type="button"
            className="btn btn-primary"
            onClick={next}
            aria-label={isLast ? "Finish onboarding" : `Next step (${step + 1} of ${STEPS.length})`}
          >
            {isLast ? (current.cta ?? "Get Started") : (current.cta ?? "Next →")}
          </button>
          {canSkip && !isLast && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => dismiss(true)}
              aria-label="Skip onboarding and don't show again"
            >
              Skip
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Replay / Get Started buttons
// ---------------------------------------------------------------------------

interface ReplayButtonProps {
  label?: string;
  className?: string;
}

export function ReplayOnboardingButton({
  label = "Replay Onboarding",
  className = "",
}: ReplayButtonProps) {
  function replay() {
    localStorage.removeItem(STORAGE_KEY);
    window.location.reload();
  }

  return (
    <button type="button" className={`btn btn-primary get-started ${className}`.trim()} onClick={replay}>
      {label}
    </button>
  );
}

/** @deprecated Use ReplayOnboardingButton instead. */
export function GetStartedButton() {
  return <ReplayOnboardingButton label="Get Started" />;
}
