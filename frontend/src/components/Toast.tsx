import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

export type ToastType = "success" | "error" | "warning" | "info" | "pending";

/** Matching notices inside this interval share a single dismissible toast. */
export const TOAST_COALESCE_WINDOW_MS = 2000;

export interface Toast {
  id: number;
  message: string;
  type: ToastType;
  duration: number;
  count: number;
  operationId?: string;
}

interface ToastOptions {
  duration?: number;
  /** Same-operation notices coalesce; distinct operation IDs remain separate. */
  operationId?: string;
}

interface ToastContextValue {
  toasts: Toast[];
  add: (message: string, type?: ToastType, options?: ToastOptions) => void;
  remove: (id: number) => void;
}

const ToastContext = createContext<ToastContextValue | undefined>(undefined);

let _nextId = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [visibleToasts, setVisibleToasts] = useState<Toast[]>([]);
  const [queuedToasts, setQueuedToasts] = useState<Toast[]>([]);
  const visibleRef = useRef<Toast[]>([]);
  const queuedRef = useRef<Toast[]>([]);
  const timersRef = useRef(new Map<number, { timeoutId: number; startedAt: number; remaining: number }>());
  const recentRef = useRef(new Map<string, { id: number; addedAt: number }>());

  const clearTimer = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (!timer) return;
    window.clearTimeout(timer.timeoutId);
    timersRef.current.delete(id);
  }, []);

  const startTimer = useCallback((toast: Toast, remaining = toast.duration) => {
    clearTimer(toast.id);
    const startedAt = Date.now();
    const timeoutId = window.setTimeout(() => remove(toast.id), remaining);
    timersRef.current.set(toast.id, { timeoutId, startedAt, remaining });
  }, [clearTimer]);

  const pauseTimer = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (!timer) return;
    const remaining = Math.max(0, timer.remaining - (Date.now() - timer.startedAt));
    window.clearTimeout(timer.timeoutId);
    timersRef.current.set(id, { ...timer, remaining });
  }, []);

  const resumeTimer = useCallback((toast: Toast) => {
    const timer = timersRef.current.get(toast.id);
    if (!timer) return;
    startTimer(toast, timer.remaining);
  }, [startTimer]);

  const add = useCallback((message: string, type: ToastType = "info", options: ToastOptions = {}) => {
    const key = `${type}\0${options.operationId ?? message}`;
    const now = Date.now();
    const recent = recentRef.current.get(key);
    if (recent && now - recent.addedAt <= TOAST_COALESCE_WINDOW_MS) {
      const existing = [...visibleRef.current, ...queuedRef.current].find((item) => item.id === recent.id);
      if (existing) {
        const updated = { ...existing, count: existing.count + 1, duration: options.duration ?? existing.duration };
        visibleRef.current = visibleRef.current.map((item) => item.id === existing.id ? updated : item);
        queuedRef.current = queuedRef.current.map((item) => item.id === existing.id ? updated : item);
        setVisibleToasts(visibleRef.current);
        setQueuedToasts(queuedRef.current);
        if (visibleRef.current.some((item) => item.id === existing.id)) startTimer(updated);
        recentRef.current.set(key, { id: existing.id, addedAt: now });
        return;
      }
    }

    const toast: Toast = {
      id: ++_nextId,
      message,
      type,
      duration: options.duration ?? 5000,
      count: 1,
      operationId: options.operationId,
    };
    recentRef.current.set(key, { id: toast.id, addedAt: now });
    for (const [recentKey, value] of recentRef.current) {
      if (now - value.addedAt > TOAST_COALESCE_WINDOW_MS) recentRef.current.delete(recentKey);
    }

    if (visibleRef.current.length >= 3) {
      queuedRef.current = [...queuedRef.current, toast];
      setQueuedToasts(queuedRef.current);
      return;
    }

    visibleRef.current = [...visibleRef.current, toast];
    setVisibleToasts(visibleRef.current);
    startTimer(toast);
  }, [startTimer]);

  const remove = useCallback((id: number) => {
    clearTimer(id);
    visibleRef.current = visibleRef.current.filter((toast) => toast.id !== id);
    setVisibleToasts(visibleRef.current);

    if (queuedRef.current.length > 0) {
      const [nextToast, ...rest] = queuedRef.current;
      queuedRef.current = rest;
      setQueuedToasts(rest);
      visibleRef.current = [...visibleRef.current, nextToast];
      setVisibleToasts(visibleRef.current);
      startTimer(nextToast);
    }
  }, [clearTimer, startTimer]);

  useEffect(() => () => {
    timersRef.current.forEach(({ timeoutId }) => window.clearTimeout(timeoutId));
    timersRef.current.clear();
  }, []);

  return (
    <ToastContext.Provider value={{ toasts: visibleToasts, add, remove }}>
      {children}
      <div
        className="toast-container"
        role="region"
        aria-label="Notifications"
        aria-live="polite"
        aria-atomic="false"
        aria-relevant="additions"
      >
        {visibleToasts.map((toast) => (
          <ToastItem
            key={toast.id}
            toast={toast}
            onRemove={remove}
            onPause={() => pauseTimer(toast.id)}
            onResume={() => resumeTimer(toast)}
          />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) {
    return {
      toasts: [],
      add: () => {},
      remove: () => {},
    };
  }
  return context;
}

export function ToastContainer({
  toasts,
  onRemove,
}: {
  toasts?: Toast[];
  onRemove?: (id: number) => void;
}) {
  if (!toasts || toasts.length === 0) return null;
  return (
    <div className="toast-container" aria-label="Notifications">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast toast-${toast.type}`}>
          <span>{toast.message}</span>
          {onRemove && (
            <button
              className="toast-close"
              onClick={() => onRemove(toast.id)}
              aria-label="Dismiss notification"
              type="button"
            >
              ✕
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function ToastItem({
  toast,
  onRemove,
  onPause,
  onResume,
}: {
  toast: Toast;
  onRemove: (id: number) => void;
  onPause: () => void;
  onResume: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const hoveredRef = useRef(false);
  const focusedRef = useRef(false);
  const pausedRef = useRef(false);

  const updateInteraction = (kind: "hovered" | "focused", active: boolean) => {
    if (kind === "hovered") hoveredRef.current = active;
    else focusedRef.current = active;

    const paused = hoveredRef.current || focusedRef.current;
    if (paused === pausedRef.current) return;
    pausedRef.current = paused;
    if (paused) onPause();
    else onResume();
  };

  useEffect(() => {
    ref.current?.focus();
  }, []);

  const liveRole = toast.type === "error" ? "alert" : "status";
  const liveValue = toast.type === "error" ? "assertive" : "polite";

  return (
    <div
      ref={ref}
      role={liveRole}
      aria-live={liveValue}
      className={`toast toast-${toast.type}`}
      tabIndex={-1}
      aria-busy={toast.type === "pending"}
      onMouseEnter={() => updateInteraction("hovered", true)}
      onMouseLeave={() => updateInteraction("hovered", false)}
      onFocus={() => updateInteraction("focused", true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          updateInteraction("focused", false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onRemove(toast.id);
        }
      }}
    >
      {toast.type === "pending" && (
        <span className="toast-spinner" aria-hidden="true" />
      )}
      <span className="toast-message">
        {toast.message}
        {toast.count > 1 && (
          <span className="toast-repeat-count" aria-label={`repeated ${toast.count} times`}>
            {` (×${toast.count})`}
          </span>
        )}
      </span>
      <button
        className="toast-close"
        onClick={() => onRemove(toast.id)}
        aria-label="Dismiss notification"
        type="button"
      >
        ✕
      </button>
    </div>
  );
}
