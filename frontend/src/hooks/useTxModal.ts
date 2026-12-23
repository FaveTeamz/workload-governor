'use client';
import { useState, useCallback, useRef } from 'react';

export interface TxDetails {
  action: string;
  operation?: string;
  parameters?: Record<string, string | number | boolean>;
  target: string;
  fee: string;
  network: string;
  /** The wallet account (public key) that was active when the tx was prepared. */
  account?: string;
  destructive?: boolean;
  xdr?: string;
  estimatedTime?: string;
  confirmLabel?: string;
}

export type ModalState =
  | { status: 'idle' }
  | { status: 'confirming'; details: TxDetails }
  | { status: 'wallet-approval'; details: TxDetails }
  | { status: 'loading'; details: TxDetails }
  | { status: 'submitting'; details: TxDetails }
  | { status: 'confirmed'; details: TxDetails; transactionRef: string }
  | { status: 'error';      details: TxDetails; message: string };

export interface UseTxModal {
  state: ModalState;
  confirm: (details: TxDetails) => Promise<void>;
  setLoading: () => void;
  setSubmitting: () => void;
  setConfirmed: (transactionRef: string) => void;
  setError: (message: string) => void;
  close: () => void;
  /** Internal — used by TxConfirmModal to wire confirm button */
  _resolve: () => void;
  /** Internal — used by TxConfirmModal to wire cancel button */
  _reject: () => void;
}

export function useTxModal(): UseTxModal {
  const [state, setState] = useState<ModalState>({ status: 'idle' });
  const [resolver, setResolver] = useState<{ resolve: () => void; reject: (r?: unknown) => void } | null>(null);
  const resolvedRef = useRef(false);

  const confirm = useCallback((details: TxDetails) => {
    return new Promise<void>((resolve, reject) => {
      resolvedRef.current = false;
      setResolver({ resolve, reject });
      setState({ status: 'confirming', details });
    });
  }, []);

  const setLoading = useCallback(() => {
    setState(prev =>
      prev.status === 'confirming'
        ? { status: 'wallet-approval', details: prev.details }
        : prev
    );
  }, []);

  const setSubmitting = useCallback(() => {
    setState(prev => prev.status === 'wallet-approval' || prev.status === 'loading'
      ? { status: 'submitting', details: prev.details }
      : prev
    );
  }, []);

  const setConfirmed = useCallback((transactionRef: string) => {
    setState(prev => prev.status === 'submitting'
      ? { status: 'confirmed', details: prev.details, transactionRef }
      : prev
    );
  }, []);

  const setError = useCallback((message: string) => {
    setState(prev =>
      prev.status === 'wallet-approval' || prev.status === 'loading' || prev.status === 'submitting'
        ? { status: 'error', details: prev.details, message }
        : prev
    );
  }, []);

  const close = useCallback(() => {
    setState({ status: 'idle' });
    setResolver(null);
  }, []);

  const _resolve = useCallback(() => {
    if (resolvedRef.current || !resolver) return;
    resolvedRef.current = true;
    resolver.resolve();
  }, [resolver]);
  const _reject = useCallback(() => {
    if (resolvedRef.current) return;
    resolvedRef.current = true;
    resolver?.reject(new DOMException('User cancelled', 'AbortError'));
    close();
  }, [resolver, close]);

  return { state, confirm, setLoading, setSubmitting, setConfirmed, setError, close, _resolve, _reject };
}
