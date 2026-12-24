import { useInspector } from '../../app/store';
import { AlertIcon, CheckIcon, InfoIcon, XIcon } from './Icons';

export function Toasts() {
  const toasts = useInspector((s) => s.toasts);
  const dismissToast = useInspector((s) => s.dismissToast);
  if (!toasts.length) return null;
  return (
    <div className="toasts" aria-live="polite" aria-atomic="false">
      {toasts.map((toast) => {
        const Icon = toast.kind === 'success' ? CheckIcon : toast.kind === 'error' || toast.kind === 'warning' ? AlertIcon : InfoIcon;
        return (
          <div key={toast.id} className={`toast ${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>
            <Icon size={14} className="toast-icon" />
            <span className="toast-text">{toast.message}</span>
            <button
              type="button"
              className="toast-close"
              aria-label="Tutup notifikasi"
              onClick={() => dismissToast(toast.id)}
            >
              <XIcon size={12} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
