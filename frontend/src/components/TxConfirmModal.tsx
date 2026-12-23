import {
  useRef,
  useState,
  useEffect,
  useCallback,
} from 'react';
import type { UseTxModal } from '../hooks/useTxModal';
import { useWalletContext } from '../context/WalletContext';
import { useFocusTrap } from '../hooks/useFocusTrap';

interface Props {
  modal: UseTxModal;
  /**
   * Wallet public key currently active. When supplied and different from
   * TxDetails.account the modal blocks signing and shows the invalidation
   * banner. Falls back to the WalletContext snapshot when omitted.
   */
  currentAccount?: string | null;
  /** Currently selected network; a mismatch with TxDetails.network blocks signing. */
  currentNetwork?: string | null;
  /** Called when the user clicks "Rebuild transaction". */
  onRebuild?: () => void;
}

/** Plain-language icon for the action type */
function actionIcon(action: string, destructive?: boolean): string {
  if (destructive) return '⚠️';
  const lower = action.toLowerCase();
  if (lower.includes('apply'))    return '📝';
  if (lower.includes('assign'))   return '✅';
  if (lower.includes('complete')) return '🎉';
  if (lower.includes('withdraw')) return '↩️';
  if (lower.includes('revoke'))   return '🚫';
  return '🔏';
}

export default function TxConfirmModal({
  modal,
  currentAccount,
  currentNetwork,
  onRebuild,
}: Props) {
  const { state, _resolve, _reject, close } = modal;
  const { publicKey, networkMismatch } = useWalletContext();
  const dialogRef     = useRef<HTMLDivElement>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);

  // ── Account / network snapshot ──────────────────────────────
  // Capture the account and network in effect when the modal opens
  // so we can detect mid-review changes.
  const capturedAccountRef = useRef<string | null>(null);
  const capturedNetworkMismatchRef = useRef<boolean>(false);
  const [invalidated, setInvalidated] = useState(false);
  const [invalidationReason, setInvalidationReason] = useState<string>('');

  const isOpen    = state.status !== 'idle';
  const isWalletApproval = state.status === 'wallet-approval' || state.status === 'loading';
  const isSubmitting = state.status === 'submitting';
  const isConfirmed = state.status === 'confirmed';
  const isLoading = isWalletApproval || isSubmitting;
  const isError   = state.status === 'error';

  const details =
    state.status === 'confirming' ||
    state.status === 'wallet-approval' ||
    state.status === 'loading' ||
    state.status === 'submitting' ||
    state.status === 'confirmed' ||
    state.status === 'error'
      ? state.details
      : null;

  const destructive  = details?.destructive ?? false;
  const confirmLabel = details?.confirmLabel ?? 'Confirm & Sign';
  const errorMsg     = state.status === 'error' ? state.message : '';
  const stageTitle = isWalletApproval
    ? 'Approve in Freighter'
    : isSubmitting
      ? 'Submitting transaction'
      : isConfirmed
        ? 'Ledger confirmed'
        : details?.action ?? 'Confirm Transaction';
  // ── Prop-driven context invalidation (PR #1608) ──────────────
  // When the caller passes the live wallet context explicitly, compare it
  // with the account/network recorded on the prepared transaction.
  const propsAccountChanged =
    details?.account !== undefined &&
    currentAccount !== undefined &&
    currentAccount !== null &&
    details.account !== currentAccount;
  const propsNetworkChanged =
    details?.network !== undefined &&
    currentNetwork !== undefined &&
    currentNetwork !== null &&
    details.network.toLowerCase() !== currentNetwork.toLowerCase();
  const propsInvalidated = (propsAccountChanged || propsNetworkChanged) && !isLoading;
  const propsInvalidationReason = propsAccountChanged
    ? `Your signing account changed to ${currentAccount}. Rebuild the transaction for the new account.`
    : 'Your network changed. Rebuild the transaction for the new network.';

  const stageCopy = isWalletApproval
    ? 'Review the request in Freighter and approve it there. This dialog will not ask for another signature.'
    : isSubmitting
      ? 'Your wallet approved this transaction. It is being submitted and checked against the ledger.'
      : isConfirmed
        ? 'The ledger confirmed your transaction.'
        : 'Review the details, then continue to Freighter to approve the transaction.';

  useFocusTrap(dialogRef, isOpen);

  // ── Capture context when the modal first opens ───────────────
  // Reset invalidation state on each fresh open and record the
  // wallet account + network that were active when the transaction
  // was prepared.
  useEffect(() => {
    if (isOpen) {
      capturedAccountRef.current = publicKey;
      capturedNetworkMismatchRef.current = networkMismatch;
      setInvalidated(false);
      setInvalidationReason('');
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]); // only re-capture when the modal transitions to open

  // ── Detect mid-review changes to account or network ─────────
  useEffect(() => {
    if (!isOpen) return;

    const accountChanged =
      capturedAccountRef.current !== null &&
      publicKey !== capturedAccountRef.current;

    const networkChanged =
      networkMismatch !== capturedNetworkMismatchRef.current;

    if (accountChanged && networkChanged) {
      setInvalidated(true);
      setInvalidationReason('Your wallet account and network changed. Rebuild the transaction for the new context.');
    } else if (accountChanged) {
      setInvalidated(true);
      setInvalidationReason('Your wallet account changed. Rebuild the transaction for the new account.');
    } else if (networkChanged) {
      setInvalidated(true);
      setInvalidationReason('Your network changed. Rebuild the transaction for the new network.');
    }
  }, [isOpen, publicKey, networkMismatch]);

  // ── Escape key ──────────────────────────────────────────────
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && !isLoading) {
        e.preventDefault();
        _reject();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen, isLoading, _reject]);

  // ── Backdrop click ──────────────────────────────────────────
  const handleBackdropClick = useCallback(() => {
    if (!isLoading) _reject();
  }, [isLoading, _reject]);

  if (state.status === 'idle') return null;

  return (
    <>
      {/* Backdrop */}
      <div
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 40,
          backgroundColor: 'rgba(0,0,0,0.5)',
        }}
        aria-hidden="true"
        data-testid="txmodal-backdrop"
        onClick={handleBackdropClick}
      />

      {/* Dialog */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tx-modal-title"
        aria-describedby="txmodal-subtitle"
        tabIndex={-1}
        data-testid="txmodal-dialog"
        className={`txmodal${destructive ? ' txmodal--destructive' : ''}`}
        style={{
          position: 'fixed',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          zIndex: 50,
          background: '#fff',
          borderRadius: '0.75rem',
          padding: '1.5rem',
          maxWidth: '480px',
          width: '90vw',
          boxShadow: '0 25px 50px rgba(0,0,0,0.25)',
        }}
      >
        {/* ── Hero ────────────────────────────────────────────── */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1rem' }}>
          <span aria-hidden="true" style={{ fontSize: '2rem' }}>
            {actionIcon(details?.action ?? '', destructive)}
          </span>
          <div>
            <h2
              id="tx-modal-title"
              style={{ margin: 0, fontSize: '1.1rem', fontWeight: 600 }}
            >
              {stageTitle}
            </h2>
            <p
              id="txmodal-subtitle"
              role="status"
              aria-live="polite"
              style={{ margin: 0, fontSize: '0.875rem', color: '#666' }}
            >
              {stageCopy}
            </p>
          </div>
        </div>

        {isLoading && (
          <p role="status" aria-live="polite" style={{ margin: '0 0 1rem', fontSize: '0.875rem' }}>
            {isWalletApproval ? 'Waiting for wallet approval…' : 'Submitting and waiting for ledger confirmation…'}
          </p>
        )}

        {/* ── Info grid ───────────────────────────────────────── */}
        {details && (
          <dl style={{ margin: '0 0 1rem', padding: 0 }}>
            {details.operation && (
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                <dt style={{ fontWeight: 600, fontSize: '0.875rem' }}>Operation</dt>
                <dd style={{ margin: 0, fontSize: '0.875rem' }}>{details.operation}</dd>
              </div>
            )}
            {details.parameters && Object.keys(details.parameters).length > 0 && (
              <div style={{ marginBottom: '0.5rem' }}>
                <dt style={{ fontWeight: 600, fontSize: '0.875rem' }}>Parameters</dt>
                <dd style={{ margin: 0 }}>
                  <dl style={{ margin: '0.25rem 0 0' }}>
                    {Object.entries(details.parameters).map(([name, value]) => (
                      <div key={name} style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem' }}>
                        <dt style={{ fontSize: '0.8rem', color: '#666' }}>{name}</dt>
                        <dd style={{ margin: 0, fontSize: '0.8rem', overflowWrap: 'anywhere' }}>{String(value)}</dd>
                      </div>
                    ))}
                  </dl>
                </dd>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
              <dt style={{ fontWeight: 600, fontSize: '0.875rem' }}>Target</dt>
              <dd style={{ margin: 0, fontSize: '0.875rem' }}>{details.target}</dd>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
              <dt style={{ fontWeight: 600, fontSize: '0.875rem' }}>Est. fee</dt>
              <dd style={{ margin: 0, fontSize: '0.875rem' }}>{details.fee}</dd>
            </div>
            {details.estimatedTime && (
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                <dt style={{ fontWeight: 600, fontSize: '0.875rem' }}>Confirmation</dt>
                <dd style={{ margin: 0, fontSize: '0.875rem' }}>{details.estimatedTime}</dd>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
              <dt style={{ fontWeight: 600, fontSize: '0.875rem' }}>Network</dt>
              <dd style={{ margin: 0 }}>
                <span
                  data-testid="txmodal-network-badge"
                  style={{
                    display: 'inline-block',
                    padding: '0.125rem 0.5rem',
                    borderRadius: '9999px',
                    fontSize: '0.75rem',
                    fontWeight: 700,
                    background: details.network === 'mainnet' ? '#15803d' : '#1d4ed8',
                    color: '#fff',
                  }}
                >
                  {details.network.toUpperCase()}
                </span>
              </dd>
            </div>
          </dl>
        )}

        {/* ── Collapsible XDR ─────────────────────────────────── */}
        {details?.xdr && (
          <div style={{ marginBottom: '1rem' }}>
            <button
              type="button"
              aria-expanded={detailsOpen}
              aria-controls="txmodal-xdr"
              data-testid="txmodal-xdr-toggle"
              onClick={() => setDetailsOpen(v => !v)}
              style={{
                background: 'none',
                border: '1px solid #ddd',
                borderRadius: '0.25rem',
                padding: '0.25rem 0.75rem',
                cursor: 'pointer',
                fontSize: '0.875rem',
              }}
            >
              Technical details (XDR) {detailsOpen ? '▲' : '▼'}
            </button>
            {detailsOpen && (
              <div id="txmodal-xdr" style={{ marginTop: '0.5rem' }}>
                <pre
                  data-testid="txmodal-xdr-content"
                  style={{
                    background: '#f5f5f5',
                    padding: '0.75rem',
                    borderRadius: '0.25rem',
                    fontSize: '0.75rem',
                    overflowX: 'auto',
                    wordBreak: 'break-all',
                    whiteSpace: 'pre-wrap',
                  }}
                >
                  {details.xdr}
                </pre>
              </div>
            )}
          </div>
        )}

        {/* ── Invalidation banner ──────────────────────────────────── */}
        {(invalidated || propsInvalidated) && (
          <div
            role="alert"
            data-testid="txmodal-invalidated"
            style={{
              background: '#fff7ed',
              border: '1px solid #fed7aa',
              borderRadius: '0.375rem',
              padding: '0.75rem',
              marginBottom: '1rem',
              color: '#c2410c',
              fontSize: '0.875rem',
            }}
          >
            <strong style={{ display: 'block', marginBottom: '0.25rem' }}>
              Transaction Invalidated
            </strong>
            {propsInvalidated ? propsInvalidationReason : invalidationReason}
            <div style={{ marginTop: '0.5rem' }}>
              <button
                type="button"
                data-testid="txmodal-rebuild"
                onClick={() => (onRebuild ? onRebuild() : close())}
                style={{
                  padding: '0.375rem 0.875rem',
                  borderRadius: '0.375rem',
                  border: 'none',
                  background: '#c2410c',
                  color: '#fff',
                  cursor: 'pointer',
                  fontSize: '0.8125rem',
                  fontWeight: 600,
                }}
              >
                Rebuild Transaction
              </button>
            </div>
          </div>
        )}

        {/* ── Error banner ─────────────────────────────────────── */}
        {isError && (
          <div
            role="alert"
            data-testid="txmodal-error"
            style={{
              background: '#fef2f2',
              border: '1px solid #fca5a5',
              borderRadius: '0.375rem',
              padding: '0.75rem',
              marginBottom: '1rem',
              color: '#dc2626',
              fontSize: '0.875rem',
            }}
          >
            {errorMsg}
          </div>
        )}

        {isConfirmed && state.status === 'confirmed' && (
          <div style={{ marginBottom: '1rem' }}>
            <p style={{ margin: '0 0 0.35rem' }}>Transaction reference</p>
            <code
              data-testid="txmodal-transaction-reference"
              style={{ display: 'block', overflowWrap: 'anywhere', fontSize: '0.8rem' }}
            >
              {state.transactionRef}
            </code>
          </div>
        )}

        {/* ── Footer ───────────────────────────────────────────── */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
          {isConfirmed ? (
            <button type="button" data-testid="txmodal-done" onClick={close}>
              Done
            </button>
          ) : isError ? (
            <>
              <button
                type="button"
                data-testid="txmodal-dismiss"
                onClick={close}
                style={{
                  padding: '0.5rem 1rem',
                  borderRadius: '0.375rem',
                  border: '1px solid #ddd',
                  background: '#fff',
                  cursor: 'pointer',
                }}
              >
                Dismiss
              </button>
              <button
                type="button"
                data-testid="txmodal-retry"
                onClick={_resolve}
                style={{
                  padding: '0.5rem 1rem',
                  borderRadius: '0.375rem',
                  border: 'none',
                  background: destructive ? '#dc2626' : '#1d4ed8',
                  color: '#fff',
                  cursor: 'pointer',
                }}
              >
                Retry
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                data-testid="txmodal-cancel"
                onClick={_reject}
                disabled={isLoading}
                style={{
                  padding: '0.5rem 1rem',
                  borderRadius: '0.375rem',
                  border: '1px solid #ddd',
                  background: '#fff',
                  cursor: isLoading ? 'not-allowed' : 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="txmodal-confirm"
                onClick={_resolve}
                disabled={isLoading || invalidated || propsInvalidated}
                aria-busy={isLoading}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  padding: '0.5rem 1rem',
                  borderRadius: '0.375rem',
                  border: 'none',
                  background: destructive ? '#dc2626' : '#1d4ed8',
                  color: '#fff',
                  cursor: isLoading || invalidated || propsInvalidated ? 'not-allowed' : 'pointer',
                  fontWeight: 600,
                }}
              >
                {isLoading && (
                  <span
                    data-testid="txmodal-spinner"
                    aria-hidden="true"
                    style={{
                      display: 'inline-block',
                      width: '1em',
                      height: '1em',
                      border: '2px solid rgba(255,255,255,0.3)',
                      borderTopColor: '#fff',
                      borderRadius: '50%',
                      animation: 'spin 0.6s linear infinite',
                    }}
                  />
                )}
                {isWalletApproval
                  ? 'Waiting for Freighter…'
                  : isSubmitting
                    ? 'Submitting…'
                    : `${confirmLabel} in Freighter`}
              </button>
            </>
          )}
        </div>
      </div>
    </>
  );
}
