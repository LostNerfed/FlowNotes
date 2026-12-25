import { Plug, X } from "lucide-react";
import { ES } from "../../i18n/es";

export interface IntegrationsViewProps {
  isOpen: boolean;
  onClose: () => void;
}

export function IntegrationsView({ isOpen, onClose }: IntegrationsViewProps) {
  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ES.integrations.title}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[460px] rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Plug
              className="h-4 w-4 text-[var(--text-secondary)]"
              strokeWidth={1.75}
            />
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              {ES.integrations.title}
            </h2>
            <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
              {ES.integrations.comingSoonBadge}
            </span>
          </div>
          <button
            type="button"
            aria-label={ES.common.close}
            onClick={onClose}
            className="flex h-6 w-6 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        <div className="space-y-3 p-5 text-[13px] leading-relaxed">
          <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
            {ES.integrations.futureTitle}
          </h3>
          <p className="text-[13px] text-[var(--text-secondary)]">
            {ES.integrations.futureDescription}
          </p>
          <div className="flex justify-end pt-2">
            <button
              type="button"
              onClick={onClose}
              className="h-8 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              {ES.common.close}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
