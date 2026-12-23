import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import TxConfirmModal from './TxConfirmModal';
import type { UseTxModal, TxDetails } from '../hooks/useTxModal';

// ── Wallet context mock ───────────────────────────────────────────────────────
// TxConfirmModal now reads wallet state via useWalletContext. Provide a stable
// default and allow per-test overrides via mockWalletContext().
const mockWallet = {
  publicKey: 'GABC1234' as string | null,
  networkMismatch: false,
  error: null,
  connecting: false,
  isInstalled: true,
  connect: vi.fn(),
  disconnect: vi.fn(),
};

vi.mock('../context/WalletContext', () => ({
  useWalletContext: () => mockWallet,
}));

function mockWalletContext(overrides: Partial<typeof mockWallet>) {
  Object.assign(mockWallet, overrides);
}

function resetWalletContext() {
  mockWallet.publicKey = 'GABC1234';
  mockWallet.networkMismatch = false;
}

// ── helpers ───────────────────────────────────────────────────────────────────

const defaultDetails: TxDetails = {
  action: 'Apply for issue #42 in stellar-org',
  target: 'org: stellar-org / issue: #42',
  fee: '0.00001 XLM',
  network: 'testnet',
  estimatedTime: '~5 seconds',
  xdr: 'AAAAAQAAAAC...',
};

function makeModal(overrides: Partial<UseTxModal> = {}): UseTxModal {
  return {
    state: { status: 'idle' },
    confirm: vi.fn(),
    setLoading: vi.fn(),
    setSubmitting: vi.fn(),
    setConfirmed: vi.fn(),
    setError: vi.fn(),
    close: vi.fn(),
    _resolve: vi.fn(),
    _reject: vi.fn(),
    ...overrides,
  };
}

// ── TxConfirmModal ────────────────────────────────────────────────────────────

describe('TxConfirmModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetWalletContext();
  });

  afterEach(() => {
    // Ensure body scroll is restored
    document.body.style.overflow = '';
  });

  // ── Idle state ────────────────────────────────────────────────────────────

  it('renders null when status is idle', () => {
    const modal = makeModal({ state: { status: 'idle' } });
    const { container } = render(<TxConfirmModal modal={modal} />);
    expect(container.firstChild).toBeNull();
  });

  // ── Confirming state ──────────────────────────────────────────────────────

  it('renders modal when status is confirming', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('shows action text from details.action', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.getByText('Apply for issue #42 in stellar-org')).toBeTruthy();
  });

  it('shows target from details.target', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.getByText('org: stellar-org / issue: #42')).toBeTruthy();
  });

  it('shows fee from details.fee', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.getByText('0.00001 XLM')).toBeTruthy();
  });

  it('shows the operation and named parameters', () => {
    const details: TxDetails = {
      ...defaultDetails,
      operation: 'apply_for_issue',
      parameters: { org_id: 'stellar-org', issue_id: 42 },
    };
    const modal = makeModal({ state: { status: 'confirming', details } });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.getByText('apply_for_issue')).toBeTruthy();
    expect(screen.getByText('org_id')).toBeTruthy();
    expect(screen.getByText('stellar-org')).toBeTruthy();
    expect(screen.getByText('42')).toBeTruthy();
  });

  it('shows network badge from details.network', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.getByTestId('txmodal-network-badge').textContent).toBe('TESTNET');
  });

  it('shows estimated time when provided', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.getByText('~5 seconds')).toBeTruthy();
  });

  it('does not render estimated time when not provided', () => {
    const details: TxDetails = { ...defaultDetails, estimatedTime: undefined };
    const modal = makeModal({ state: { status: 'confirming', details } });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.queryByText('~5 seconds')).toBeNull();
  });

  // ── Confirm button ────────────────────────────────────────────────────────

  it('Confirm button calls _resolve', () => {
    const _resolve = vi.fn();
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
      _resolve,
    });
    render(<TxConfirmModal modal={modal} />);
    fireEvent.click(screen.getByTestId('txmodal-confirm'));
    expect(_resolve).toHaveBeenCalledTimes(1);
  });

  it('shows custom confirmLabel on confirm button', () => {
    const details: TxDetails = { ...defaultDetails, confirmLabel: 'Confirm Application' };
    const modal = makeModal({ state: { status: 'confirming', details } });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.getByTestId('txmodal-confirm').textContent).toBe('Confirm Application');
  });

  it('shows default "Confirm & Sign" label when confirmLabel is not set', () => {
    const details: TxDetails = { ...defaultDetails, confirmLabel: undefined };
    const modal = makeModal({ state: { status: 'confirming', details } });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.getByTestId('txmodal-confirm').textContent).toBe('Confirm & Sign');
  });

  // ── Cancel button ─────────────────────────────────────────────────────────

  it('Cancel button calls _reject', () => {
    const _reject = vi.fn();
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
      _reject,
    });
    render(<TxConfirmModal modal={modal} />);
    fireEvent.click(screen.getByTestId('txmodal-cancel'));
    expect(_reject).toHaveBeenCalledTimes(1);
  });

  // ── ARIA attributes ───────────────────────────────────────────────────────

  it('dialog has role=dialog, aria-modal=true, aria-labelledby, aria-describedby', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    render(<TxConfirmModal modal={modal} />);
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBe('tx-modal-title');
    expect(dialog.getAttribute('aria-describedby')).toBe('txmodal-subtitle');
  });

  // ── Loading state ─────────────────────────────────────────────────────────

  it('shows spinner and "Signing…" when status is loading', () => {
    const modal = makeModal({
      state: { status: 'loading', details: defaultDetails },
    });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.getByTestId('txmodal-spinner')).toBeTruthy();
    expect(screen.getByTestId('txmodal-confirm').textContent).toContain('Signing…');
  });

  it('disables confirm button when loading', () => {
    const modal = makeModal({
      state: { status: 'loading', details: defaultDetails },
    });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.getByTestId('txmodal-confirm')).toBeDisabled();
  });

  it('disables cancel button when loading', () => {
    const modal = makeModal({
      state: { status: 'loading', details: defaultDetails },
    });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.getByTestId('txmodal-cancel')).toBeDisabled();
  });

  it('confirm button has aria-busy=true when loading', () => {
    const modal = makeModal({
      state: { status: 'loading', details: defaultDetails },
    });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.getByTestId('txmodal-confirm').getAttribute('aria-busy')).toBe('true');
  });

  // ── Error state ───────────────────────────────────────────────────────────

  it('shows error message when status is error', () => {
    const modal = makeModal({
      state: { status: 'error', details: defaultDetails, message: 'Transaction rejected' },
    });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.getByTestId('txmodal-error').textContent).toBe('Transaction rejected');
  });

  it('error message has role=alert', () => {
    const modal = makeModal({
      state: { status: 'error', details: defaultDetails, message: 'Something went wrong' },
    });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('Retry button in error state calls _resolve', () => {
    const _resolve = vi.fn();
    const modal = makeModal({
      state: { status: 'error', details: defaultDetails, message: 'Error' },
      _resolve,
    });
    render(<TxConfirmModal modal={modal} />);
    fireEvent.click(screen.getByTestId('txmodal-retry'));
    expect(_resolve).toHaveBeenCalledTimes(1);
  });

  it('Dismiss button in error state calls close', () => {
    const close = vi.fn();
    const modal = makeModal({
      state: { status: 'error', details: defaultDetails, message: 'Error' },
      close,
    });
    render(<TxConfirmModal modal={modal} />);
    fireEvent.click(screen.getByTestId('txmodal-dismiss'));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('does not show Cancel/Confirm buttons in error state', () => {
    const modal = makeModal({
      state: { status: 'error', details: defaultDetails, message: 'Error' },
    });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.queryByTestId('txmodal-cancel')).toBeNull();
    expect(screen.queryByTestId('txmodal-confirm')).toBeNull();
  });

  // ── XDR collapsible ───────────────────────────────────────────────────────

  it('shows XDR toggle button when xdr is provided', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.getByTestId('txmodal-xdr-toggle')).toBeTruthy();
  });

  it('XDR content is hidden initially', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.queryByTestId('txmodal-xdr-content')).toBeNull();
  });

  it('toggles XDR section open on click', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    render(<TxConfirmModal modal={modal} />);
    const toggle = screen.getByTestId('txmodal-xdr-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('txmodal-xdr-content').textContent).toBe('AAAAAQAAAAC...');
  });

  it('toggles XDR section closed on second click', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    render(<TxConfirmModal modal={modal} />);
    const toggle = screen.getByTestId('txmodal-xdr-toggle');
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('txmodal-xdr-content')).toBeNull();
  });

  it('does not show XDR toggle when xdr is not provided', () => {
    const details: TxDetails = { ...defaultDetails, xdr: undefined };
    const modal = makeModal({ state: { status: 'confirming', details } });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.queryByTestId('txmodal-xdr-toggle')).toBeNull();
  });

  // ── Keyboard: Escape ──────────────────────────────────────────────────────

  it('Escape key calls _reject when confirming', () => {
    const _reject = vi.fn();
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
      _reject,
    });
    render(<TxConfirmModal modal={modal} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(_reject).toHaveBeenCalledTimes(1);
  });

  it('Escape key does NOT call _reject when loading', () => {
    const _reject = vi.fn();
    const modal = makeModal({
      state: { status: 'loading', details: defaultDetails },
      _reject,
    });
    render(<TxConfirmModal modal={modal} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(_reject).not.toHaveBeenCalled();
  });

  // ── Backdrop click ────────────────────────────────────────────────────────

  it('backdrop click calls _reject when not loading', () => {
    const _reject = vi.fn();
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
      _reject,
    });
    render(<TxConfirmModal modal={modal} />);
    fireEvent.click(screen.getByTestId('txmodal-backdrop'));
    expect(_reject).toHaveBeenCalledTimes(1);
  });

  it('backdrop click does NOT call _reject when loading', () => {
    const _reject = vi.fn();
    const modal = makeModal({
      state: { status: 'loading', details: defaultDetails },
      _reject,
    });
    render(<TxConfirmModal modal={modal} />);
    fireEvent.click(screen.getByTestId('txmodal-backdrop'));
    expect(_reject).not.toHaveBeenCalled();
  });

  // ── Destructive mode ──────────────────────────────────────────────────────

  it('destructive mode: dialog has txmodal--destructive class', () => {
    const details: TxDetails = { ...defaultDetails, destructive: true };
    const modal = makeModal({ state: { status: 'confirming', details } });
    render(<TxConfirmModal modal={modal} />);
    const dialog = screen.getByTestId('txmodal-dialog');
    expect(dialog.className).toContain('txmodal--destructive');
  });

  it('destructive mode: shows warning icon ⚠️', () => {
    const details: TxDetails = { ...defaultDetails, destructive: true };
    const modal = makeModal({ state: { status: 'confirming', details } });
    const { container } = render(<TxConfirmModal modal={modal} />);
    expect(container.textContent).toContain('⚠️');
  });

  it('non-destructive apply action shows 📝 icon', () => {
    const details: TxDetails = { ...defaultDetails, action: 'Apply for issue #1', destructive: false };
    const modal = makeModal({ state: { status: 'confirming', details } });
    const { container } = render(<TxConfirmModal modal={modal} />);
    expect(container.textContent).toContain('📝');
  });

  it('non-destructive assign action shows ✅ icon', () => {
    const details: TxDetails = { ...defaultDetails, action: 'Assign contributor', destructive: false };
    const modal = makeModal({ state: { status: 'confirming', details } });
    const { container } = render(<TxConfirmModal modal={modal} />);
    expect(container.textContent).toContain('✅');
  });

  // ── Snapshot test ─────────────────────────────────────────────────────────

  it('matches snapshot for confirming state', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    const { container } = render(<TxConfirmModal modal={modal} />);
    expect(container).toMatchSnapshot();
  });

  it('matches snapshot for loading state', () => {
    const modal = makeModal({
      state: { status: 'loading', details: defaultDetails },
    });
    const { container } = render(<TxConfirmModal modal={modal} />);
    expect(container).toMatchSnapshot();
  });

  it('matches snapshot for error state', () => {
    const modal = makeModal({
      state: { status: 'error', details: defaultDetails, message: 'Freighter rejected the transaction' },
    });
    const { container } = render(<TxConfirmModal modal={modal} />);
    expect(container).toMatchSnapshot();
  });
});

// ── Account / network invalidation ───────────────────────────────────────────
//
// Reproduction steps for the account-switch scenario:
//   1. Open TxConfirmModal with wallet account "GABC1234" on testnet.
//   2. While the modal is open, switch the Freighter active account to "GXYZ5678".
//   3. The modal detects the change and renders the invalidation banner.
//   4. The "Confirm & Sign" button becomes disabled — signing is blocked.
//   5. Clicking "Rebuild Transaction" calls close() so the caller can re-invoke
//      confirm() with a fresh transaction built for the new account.
//
// Reproduction steps for the unchanged-session scenario:
//   1. Open TxConfirmModal with wallet account "GABC1234" on testnet.
//   2. Do not change account or network.
//   3. The "Confirm & Sign" button remains enabled — normal flow proceeds.

describe('TxConfirmModal – account/network invalidation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetWalletContext();
  });

  afterEach(() => {
    document.body.style.overflow = '';
  });

  // ── Normal (unchanged) session ────────────────────────────────────────────

  it('unchanged session: confirm button is enabled and no invalidation banner shown', () => {
    // Wallet stays at publicKey=GABC1234, networkMismatch=false throughout
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    render(<TxConfirmModal modal={modal} />);
    expect(screen.queryByTestId('txmodal-invalidated')).toBeNull();
    expect(screen.getByTestId('txmodal-confirm')).not.toBeDisabled();
  });

  it('unchanged session: confirm button calls _resolve normally', () => {
    const _resolve = vi.fn();
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
      _resolve,
    });
    render(<TxConfirmModal modal={modal} />);
    fireEvent.click(screen.getByTestId('txmodal-confirm'));
    expect(_resolve).toHaveBeenCalledTimes(1);
  });

  // ── Account switch invalidation ───────────────────────────────────────────

  it('account switch: shows invalidation banner with role=alert', () => {
    // Start with GABC1234, then switch to GXYZ5678
    mockWalletContext({ publicKey: 'GABC1234', networkMismatch: false });
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    const { rerender } = render(<TxConfirmModal modal={modal} />);

    // Simulate account switch
    mockWalletContext({ publicKey: 'GXYZ5678' });
    rerender(<TxConfirmModal modal={modal} />);

    expect(screen.getByTestId('txmodal-invalidated')).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('account switch: invalidation banner contains account-change message', () => {
    mockWalletContext({ publicKey: 'GABC1234', networkMismatch: false });
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    const { rerender } = render(<TxConfirmModal modal={modal} />);

    mockWalletContext({ publicKey: 'GXYZ5678' });
    rerender(<TxConfirmModal modal={modal} />);

    const banner = screen.getByTestId('txmodal-invalidated');
    expect(banner.textContent).toContain('wallet account changed');
  });

  it('account switch: confirm button is disabled', () => {
    mockWalletContext({ publicKey: 'GABC1234', networkMismatch: false });
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    const { rerender } = render(<TxConfirmModal modal={modal} />);

    mockWalletContext({ publicKey: 'GXYZ5678' });
    rerender(<TxConfirmModal modal={modal} />);

    expect(screen.getByTestId('txmodal-confirm')).toBeDisabled();
  });

  it('account switch: confirm button click does NOT call _resolve', () => {
    const _resolve = vi.fn();
    mockWalletContext({ publicKey: 'GABC1234', networkMismatch: false });
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
      _resolve,
    });
    const { rerender } = render(<TxConfirmModal modal={modal} />);

    mockWalletContext({ publicKey: 'GXYZ5678' });
    rerender(<TxConfirmModal modal={modal} />);

    // Button is disabled so click should have no effect
    fireEvent.click(screen.getByTestId('txmodal-confirm'));
    expect(_resolve).not.toHaveBeenCalled();
  });

  it('account switch: Rebuild Transaction button calls close()', () => {
    const close = vi.fn();
    mockWalletContext({ publicKey: 'GABC1234', networkMismatch: false });
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
      close,
    });
    const { rerender } = render(<TxConfirmModal modal={modal} />);

    mockWalletContext({ publicKey: 'GXYZ5678' });
    rerender(<TxConfirmModal modal={modal} />);

    fireEvent.click(screen.getByTestId('txmodal-rebuild'));
    expect(close).toHaveBeenCalledTimes(1);
  });

  // ── Network change invalidation ───────────────────────────────────────────

  it('network change: shows invalidation banner', () => {
    mockWalletContext({ publicKey: 'GABC1234', networkMismatch: false });
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    const { rerender } = render(<TxConfirmModal modal={modal} />);

    mockWalletContext({ networkMismatch: true });
    rerender(<TxConfirmModal modal={modal} />);

    expect(screen.getByTestId('txmodal-invalidated')).toBeTruthy();
  });

  it('network change: invalidation banner contains network-change message', () => {
    mockWalletContext({ publicKey: 'GABC1234', networkMismatch: false });
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    const { rerender } = render(<TxConfirmModal modal={modal} />);

    mockWalletContext({ networkMismatch: true });
    rerender(<TxConfirmModal modal={modal} />);

    const banner = screen.getByTestId('txmodal-invalidated');
    expect(banner.textContent).toContain('network changed');
  });

  it('network change: confirm button is disabled', () => {
    mockWalletContext({ publicKey: 'GABC1234', networkMismatch: false });
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    const { rerender } = render(<TxConfirmModal modal={modal} />);

    mockWalletContext({ networkMismatch: true });
    rerender(<TxConfirmModal modal={modal} />);

    expect(screen.getByTestId('txmodal-confirm')).toBeDisabled();
  });

  it('network change: Rebuild Transaction button calls close()', () => {
    const close = vi.fn();
    mockWalletContext({ publicKey: 'GABC1234', networkMismatch: false });
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
      close,
    });
    const { rerender } = render(<TxConfirmModal modal={modal} />);

    mockWalletContext({ networkMismatch: true });
    rerender(<TxConfirmModal modal={modal} />);

    fireEvent.click(screen.getByTestId('txmodal-rebuild'));
    expect(close).toHaveBeenCalledTimes(1);
  });

  // ── Both account AND network change ───────────────────────────────────────

  it('both changes: shows combined invalidation message', () => {
    mockWalletContext({ publicKey: 'GABC1234', networkMismatch: false });
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    const { rerender } = render(<TxConfirmModal modal={modal} />);

    mockWalletContext({ publicKey: 'GXYZ5678', networkMismatch: true });
    rerender(<TxConfirmModal modal={modal} />);

    const banner = screen.getByTestId('txmodal-invalidated');
    expect(banner.textContent).toContain('account and network changed');
  });

  // ── No false invalidation on disconnected wallet ──────────────────────────

  it('null→null publicKey does not trigger account invalidation', () => {
    // Modal opened with no wallet connected (publicKey=null)
    mockWalletContext({ publicKey: null, networkMismatch: false });
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    const { rerender } = render(<TxConfirmModal modal={modal} />);

    // publicKey stays null — no change
    rerender(<TxConfirmModal modal={modal} />);

    expect(screen.queryByTestId('txmodal-invalidated')).toBeNull();
  });

  // ── Snapshot for invalidated state ────────────────────────────────────────

  it('matches snapshot for invalidated state (account switch)', () => {
    mockWalletContext({ publicKey: 'GABC1234', networkMismatch: false });
    const modal = makeModal({
      state: { status: 'confirming', details: defaultDetails },
    });
    const { container, rerender } = render(<TxConfirmModal modal={modal} />);

    mockWalletContext({ publicKey: 'GXYZ5678' });
    rerender(<TxConfirmModal modal={modal} />);

    expect(container).toMatchSnapshot();
  });
});

// ── Prop-driven context invalidation (PR #1608) ─────────────────────────────



describe('TxConfirmModal – context invalidation', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => { document.body.style.overflow = ''; });

  const preparedDetails: TxDetails = {
    ...defaultDetails,
    account: 'GABC1111111111111111111111111111111111111111111111111111',
    network: 'testnet',
  };

  // ── Criterion 3: unchanged session proceeds normally ─────────────────────

  it('unchanged session: confirm button is enabled and fires _resolve', () => {
    const _resolve = vi.fn();
    const modal = makeModal({
      state: { status: 'confirming', details: preparedDetails },
      _resolve,
    });
    render(
      <TxConfirmModal
        modal={modal}
        currentAccount={preparedDetails.account}
        currentNetwork={preparedDetails.network}
      />
    );

    const confirmBtn = screen.getByTestId('txmodal-confirm');
    expect(confirmBtn).not.toBeDisabled();
    expect(screen.queryByTestId('txmodal-invalidated')).toBeNull();

    fireEvent.click(confirmBtn);
    expect(_resolve).toHaveBeenCalledTimes(1);
  });

  it('no invalidation when account and network props are not provided', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: preparedDetails },
    });
    render(<TxConfirmModal modal={modal} />);

    expect(screen.queryByTestId('txmodal-invalidated')).toBeNull();
    expect(screen.getByTestId('txmodal-confirm')).not.toBeDisabled();
  });

  // ── Criterion 1: account switch blocks signing ───────────────────────────

  it('account switch: shows invalidation banner', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: preparedDetails },
    });
    render(
      <TxConfirmModal
        modal={modal}
        currentAccount="GDIFFERENT2222222222222222222222222222222222222222222222"
        currentNetwork="testnet"
      />
    );

    expect(screen.getByTestId('txmodal-invalidated')).toBeTruthy();
  });

  it('account switch: invalidation banner has role=alert', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: preparedDetails },
    });
    render(
      <TxConfirmModal
        modal={modal}
        currentAccount="GDIFFERENT2222222222222222222222222222222222222222222222"
        currentNetwork="testnet"
      />
    );

    const alerts = screen.getAllByRole('alert');
    const banner = alerts.find(el => el.dataset['testid'] === 'txmodal-invalidated');
    expect(banner).toBeTruthy();
  });

  it('account switch: confirm button is disabled', () => {
    const _resolve = vi.fn();
    const modal = makeModal({
      state: { status: 'confirming', details: preparedDetails },
      _resolve,
    });
    render(
      <TxConfirmModal
        modal={modal}
        currentAccount="GDIFFERENT2222222222222222222222222222222222222222222222"
        currentNetwork="testnet"
        onRebuild={vi.fn()}
      />
    );

    expect(screen.getByTestId('txmodal-confirm')).toBeDisabled();
  });

  it('account switch: clicking disabled confirm does not call _resolve', () => {
    const _resolve = vi.fn();
    const modal = makeModal({
      state: { status: 'confirming', details: preparedDetails },
      _resolve,
    });
    render(
      <TxConfirmModal
        modal={modal}
        currentAccount="GDIFFERENT2222222222222222222222222222222222222222222222"
        currentNetwork="testnet"
        onRebuild={vi.fn()}
      />
    );

    fireEvent.click(screen.getByTestId('txmodal-confirm'));
    expect(_resolve).not.toHaveBeenCalled();
  });

  it('account switch: banner text mentions signing account', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: preparedDetails },
    });
    render(
      <TxConfirmModal
        modal={modal}
        currentAccount="GDIFFERENT2222222222222222222222222222222222222222222222"
        currentNetwork="testnet"
      />
    );

    const banner = screen.getByTestId('txmodal-invalidated');
    expect(banner.textContent).toMatch(/signing account/i);
  });

  // ── Criterion 1: network switch blocks signing ───────────────────────────

  it('network switch: shows invalidation banner', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: preparedDetails },
    });
    render(
      <TxConfirmModal
        modal={modal}
        currentAccount={preparedDetails.account}
        currentNetwork="mainnet"
      />
    );

    expect(screen.getByTestId('txmodal-invalidated')).toBeTruthy();
  });

  it('network switch: confirm button is disabled', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: preparedDetails },
    });
    render(
      <TxConfirmModal
        modal={modal}
        currentAccount={preparedDetails.account}
        currentNetwork="mainnet"
      />
    );

    expect(screen.getByTestId('txmodal-confirm')).toBeDisabled();
  });

  it('network switch: banner text mentions network', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: preparedDetails },
    });
    render(
      <TxConfirmModal
        modal={modal}
        currentAccount={preparedDetails.account}
        currentNetwork="mainnet"
      />
    );

    const banner = screen.getByTestId('txmodal-invalidated');
    expect(banner.textContent).toMatch(/network/i);
  });

  it('network comparison is case-insensitive', () => {
    // details.network = "testnet"; currentNetwork = "TESTNET" → no mismatch
    const modal = makeModal({
      state: { status: 'confirming', details: preparedDetails },
    });
    render(
      <TxConfirmModal
        modal={modal}
        currentAccount={preparedDetails.account}
        currentNetwork="TESTNET"
      />
    );

    expect(screen.queryByTestId('txmodal-invalidated')).toBeNull();
    expect(screen.getByTestId('txmodal-confirm')).not.toBeDisabled();
  });

  it('both account and network changed: banner describes both changes', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: preparedDetails },
    });
    render(
      <TxConfirmModal
        modal={modal}
        currentAccount="GDIFFERENT2222222222222222222222222222222222222222222222"
        currentNetwork="mainnet"
      />
    );

    const banner = screen.getByTestId('txmodal-invalidated');
    expect(banner.textContent).toMatch(/signing account and network/i);
  });

  // ── Criterion 2: rebuild action displays new context ─────────────────────

  it('rebuild button is shown when onRebuild is provided and invalidated', () => {
    const onRebuild = vi.fn();
    const modal = makeModal({
      state: { status: 'confirming', details: preparedDetails },
    });
    render(
      <TxConfirmModal
        modal={modal}
        currentAccount="GDIFFERENT2222222222222222222222222222222222222222222222"
        currentNetwork="testnet"
        onRebuild={onRebuild}
      />
    );

    expect(screen.getByTestId('txmodal-rebuild')).toBeTruthy();
  });

  it('rebuild button is not shown when onRebuild is not provided', () => {
    const modal = makeModal({
      state: { status: 'confirming', details: preparedDetails },
    });
    render(
      <TxConfirmModal
        modal={modal}
        currentAccount="GDIFFERENT2222222222222222222222222222222222222222222222"
        currentNetwork="testnet"
      />
    );

    expect(screen.queryByTestId('txmodal-rebuild')).toBeNull();
  });

  it('rebuild button calls onRebuild when clicked', () => {
    const onRebuild = vi.fn();
    const modal = makeModal({
      state: { status: 'confirming', details: preparedDetails },
    });
    render(
      <TxConfirmModal
        modal={modal}
        currentAccount="GDIFFERENT2222222222222222222222222222222222222222222222"
        currentNetwork="testnet"
        onRebuild={onRebuild}
      />
    );

    fireEvent.click(screen.getByTestId('txmodal-rebuild'));
    expect(onRebuild).toHaveBeenCalledTimes(1);
  });

  it('after rebuild with matching context, confirm is re-enabled', () => {
    const newAccount = 'GDIFFERENT2222222222222222222222222222222222222222222222';
    const newDetails: TxDetails = {
      ...preparedDetails,
      account: newAccount,
      network: 'testnet',
    };
    const modal = makeModal({
      state: { status: 'confirming', details: newDetails },
    });
    // Now currentAccount matches the rebuilt details
    render(
      <TxConfirmModal
        modal={modal}
        currentAccount={newAccount}
        currentNetwork="testnet"
      />
    );

    expect(screen.queryByTestId('txmodal-invalidated')).toBeNull();
    expect(screen.getByTestId('txmodal-confirm')).not.toBeDisabled();
  });

  it('invalidation does not appear when TxDetails has no account field', () => {
    // details.account is undefined → no account comparison → no invalidation
    const detailsWithoutAccount: TxDetails = {
      ...defaultDetails,
      // account not set
    };
    const modal = makeModal({
      state: { status: 'confirming', details: detailsWithoutAccount },
    });
    render(
      <TxConfirmModal
        modal={modal}
        currentAccount="GDIFFERENT2222222222222222222222222222222222222222222222"
        currentNetwork="testnet"
      />
    );

    expect(screen.queryByTestId('txmodal-invalidated')).toBeNull();
    expect(screen.getByTestId('txmodal-confirm')).not.toBeDisabled();
  });

  it('loading state: invalidation banner is hidden even when context differs', () => {
    // During loading the tx is already being signed — invalidation banner
    // should not appear on top of the loading state.
    const modal = makeModal({
      state: { status: 'loading', details: preparedDetails },
    });
    render(
      <TxConfirmModal
        modal={modal}
        currentAccount="GDIFFERENT2222222222222222222222222222222222222222222222"
        currentNetwork="mainnet"
      />
    );

    // The confirm button is disabled for a different reason (isLoading),
    // but the invalidation banner should not render on top of a loading tx.
    expect(screen.queryByTestId('txmodal-invalidated')).toBeNull();
  });
});
