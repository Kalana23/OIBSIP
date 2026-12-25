import { useCallback, useMemo, useRef, useState } from 'react';
import { ToastContext } from './toastContextInstance';

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const idCounter = useRef(0);

  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    ({ title, message = '', variant = 'info', durationMs = 3600 }) => {
      idCounter.current += 1;
      const id = idCounter.current;
      setToasts((prev) => [...prev.slice(-3), { id, title, message, variant }]);
      if (durationMs > 0) {
        setTimeout(() => {
          setToasts((prev) => prev.filter((t) => t.id !== id));
        }, durationMs);
      }
      return id;
    },
    []
  );

  const value = useMemo(
    () => ({ toasts, pushToast, dismissToast }),
    [toasts, pushToast, dismissToast]
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pr-toast-stack" role="region" aria-label="Notifications" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={`pr-toast pr-toast--${toast.variant}`}>
            <div className="pr-toast-content">
              <p className="pr-toast-title">{toast.title}</p>
              {toast.message && <p className="pr-toast-msg">{toast.message}</p>}
            </div>
            <button
              type="button"
              className="pr-toast-close"
              aria-label="Dismiss notification"
              onClick={() => dismissToast(toast.id)}
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
