import { AlertTriangle, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { ES } from "../../i18n/es";
import type { RecurrenceScope } from "../../lib/types";

export interface RecurrenceScopeModalProps {
  isOpen: boolean;
  mode: "edit" | "delete";
  rruleChanged?: boolean;
  itemTitle?: string;
  escapeDisabled?: boolean;
  onSelect: (scope: RecurrenceScope) => void;
  onCancel: () => void;
}

const SCOPE_OPTIONS: ReadonlyArray<{
  value: RecurrenceScope;
  label: string;
  description: string;
}> = [
  {
    value: "this",
    label: ES.recurrence.scopeModal.thisOption,
    description: ES.recurrence.scopeModal.thisDesc,
  },
  {
    value: "following",
    label: ES.recurrence.scopeModal.followingOption,
    description: ES.recurrence.scopeModal.followingDesc,
  },
  {
    value: "all",
    label: ES.recurrence.scopeModal.allOption,
    description: ES.recurrence.scopeModal.allDesc,
  },
];

export function RecurrenceScopeModal({
  isOpen,
  mode,
  rruleChanged = false,
  itemTitle,
  escapeDisabled = false,
  onSelect,
  onCancel,
}: RecurrenceScopeModalProps) {
  const [selectedScope, setSelectedScope] = useState<RecurrenceScope>("this");
  const radioName = useId();

  useEffect(() => {
    if (!isOpen) return;
    setSelectedScope("this");
  }, [isOpen, mode]);

  useEffect(() => {
    if (!isOpen || escapeDisabled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopImmediatePropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [isOpen, escapeDisabled, onCancel]);

  if (!isOpen) {
    return null;
  }

  const title =
    mode === "delete"
      ? ES.recurrence.scopeModal.deleteTitle
      : ES.recurrence.scopeModal.editTitle;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onCancel}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[420px] rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              {title}
            </h2>
            {itemTitle && (
              <p className="mt-0.5 truncate text-[12.5px] text-[var(--text-secondary)]">
                {itemTitle}
              </p>
            )}
          </div>
          <button
            type="button"
            aria-label={ES.common.close}
            onClick={onCancel}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        {mode === "edit" && rruleChanged && (
          <div className="mt-3 flex items-start gap-2 rounded-[6px] border border-[var(--color-yellow-text)]/25 bg-[var(--color-yellow-surface-bg)] px-3 py-2 text-[12px] text-[var(--color-yellow-text)]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{ES.recurrence.scopeModal.rruleChangeWarning}</span>
          </div>
        )}

        <div className="mt-4 space-y-2">
          {SCOPE_OPTIONS.map((opt) => {
            const active = selectedScope === opt.value;
            return (
              <label
                key={opt.value}
                className={`flex cursor-pointer items-start gap-2.5 rounded-[7px] border p-3 transition-colors ${
                  active
                    ? "border-[var(--accent-blue)] bg-[var(--bg-subtle)]"
                    : "border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)]/50"
                }`}
              >
                <input
                  type="radio"
                  name={radioName}
                  checked={active}
                  onChange={() => setSelectedScope(opt.value)}
                  className="mt-0.5"
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium text-[var(--text-primary)]">
                    {opt.label}
                  </span>
                  <span className="mt-0.5 block text-[11.5px] text-[var(--text-secondary)]">
                    {opt.description}
                  </span>
                </span>
              </label>
            );
          })}
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-8 rounded-[6px] px-3 text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            {ES.common.cancel}
          </button>
          <button
            type="button"
            onClick={() => onSelect(selectedScope)}
            className={`h-8 rounded-[6px] px-3.5 text-[12.5px] font-medium text-white transition-opacity hover:opacity-95 ${
              mode === "delete"
                ? "bg-[var(--color-red-text)]"
                : "bg-[var(--accent-blue)]"
            }`}
          >
            {ES.recurrence.scopeModal.confirm}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
