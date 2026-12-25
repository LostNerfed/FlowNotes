import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { useEffect } from "react";
import { ES } from "../../i18n/es";
import { type ToastVariant, useWorkspaceStore } from "../../stores/workspaceStore";

const VARIANT_STYLES: Record<
  ToastVariant,
  { border: string; iconColor: string; Icon: typeof Info }
> = {
  info: {
    border: "border-[var(--border-hairline)]",
    iconColor: "text-[var(--color-blue-text)]",
    Icon: Info,
  },
  success: {
    border: "border-[var(--border-hairline)]",
    iconColor: "text-[var(--color-green-text)]",
    Icon: CheckCircle2,
  },
  warning: {
    border: "border-[var(--border-hairline)]",
    iconColor: "text-[var(--color-yellow-text)]",
    Icon: AlertTriangle,
  },
  error: {
    border: "border-[var(--color-red-text)]/40",
    iconColor: "text-[var(--color-red-text)]",
    Icon: XCircle,
  },
};

export function ToastContainer() {
  const toasts = useWorkspaceStore((s) => s.toasts);
  const dismissToast = useWorkspaceStore((s) => s.dismissToast);

  useEffect(() => {
    if (toasts.length === 0) return;
    const timers = toasts.map((toast) => {
      const delay = toast.action ? 10000 : toast.variant === "error" ? 7000 : 4000;
      return window.setTimeout(() => {
        dismissToast(toast.id);
      }, delay);
    });
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, [toasts, dismissToast]);

  if (toasts.length === 0) {
    return null;
  }

  return (
    <div
      aria-live="polite"
      className="fixed right-4 bottom-4 z-50 flex max-w-[360px] flex-col gap-2"
    >
      {toasts.map((toast) => {
        const { border, iconColor, Icon } = VARIANT_STYLES[toast.variant];
        return (
          <div
            key={toast.id}
            role="status"
            className={`flex items-start gap-2.5 rounded-[8px] border ${border} bg-[var(--bg-elevated)] px-3 py-2.5 text-[13px] text-[var(--text-primary)] shadow-lg`}
          >
            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${iconColor}`} strokeWidth={1.75} />
            <span className="min-w-0 flex-1 leading-snug">{toast.message}</span>
            {toast.action && (
              <button
                type="button"
                onClick={() => {
                  const action = toast.action;
                  dismissToast(toast.id);
                  action?.onClick();
                }}
                className="shrink-0 rounded-[4px] bg-[var(--accent-blue)]/10 px-2 py-0.5 text-[12px] font-medium text-[var(--accent-blue)] transition-colors hover:bg-[var(--accent-blue)]/20"
              >
                {toast.action.label}
              </button>
            )}
            <button
              type="button"
              aria-label={ES.common.dismissToast}
              onClick={() => dismissToast(toast.id)}
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
