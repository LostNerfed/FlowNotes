import {
  AlertTriangle,
  Calendar,
  FileText,
  Folder,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { ES } from "../../i18n/es";
import { formatDateTime, formatErrorMessage } from "../../lib/format";
import { api } from "../../lib/ipc";
import type { TrashEntry, TrashKind } from "../../lib/types";
import { useCalendarStore } from "../../stores/calendarStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";

export interface TrashViewProps {
  isOpen: boolean;
  onClose: () => void;
  onRestored?: (restoredRelPath: string) => void;
}

function getKindMeta(kind: TrashKind): {
  label: string;
  Icon: typeof FileText;
} {
  switch (kind) {
    case "folder":
      return { label: ES.trash.kindFolder, Icon: Folder };
    case "agendaItem":
      return { label: ES.trash.kindAgendaItem, Icon: Calendar };
    case "calendarItem":
      return { label: ES.trash.kindCalendarItem, Icon: Calendar };
    case "note":
    default:
      return { label: ES.trash.kindNote, Icon: FileText };
  }
}

export function TrashView({ isOpen, onClose, onRestored }: TrashViewProps) {
  const [entries, setEntries] = useState<TrashEntry[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setIsLoading(true);
    setConfirmingId(null);
    setErrorMessage(null);

    api
      .listTrash()
      .then((list) => {
        if (!cancelled) {
          setEntries(list);
          setIsLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(formatErrorMessage(err));
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  if (!isOpen) {
    return null;
  }

  const handleRestore = async (entry: TrashEntry) => {
    setBusyId(entry.id);
    setErrorMessage(null);
    try {
      const restoredRelPath = await api.restoreTrashEntry(entry.id);
      setEntries((prev) => prev.filter((item) => item.id !== entry.id));

      const store = useWorkspaceStore.getState();
      await Promise.all([
        store.refreshTree(),
        store.refreshSidebar(),
        ...(entry.kind === "calendarItem"
          ? [useCalendarStore.getState().refreshLoadedWindow()]
          : []),
      ]);
      const active = useWorkspaceStore.getState().activeNote;
      if (active && active.meta.relPath === restoredRelPath) {
        await store.openNote(active.meta.id);
      }
      store.addToast(ES.trash.restoredToast, "success");
      onRestored?.(restoredRelPath);
    } catch (err) {
      setErrorMessage(formatErrorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const handlePurgeConfirm = async (trashId: string) => {
    setBusyId(trashId);
    setErrorMessage(null);
    try {
      await api.purgeTrashEntry(trashId);
      setEntries((prev) => prev.filter((item) => item.id !== trashId));
      setConfirmingId(null);
      useWorkspaceStore.getState().addToast(ES.trash.purgedToast, "info");
    } catch (err) {
      setErrorMessage(formatErrorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ES.trash.title}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[82vh] w-full max-w-[600px] flex-col rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Trash2
              className="h-4 w-4 text-[var(--text-secondary)]"
              strokeWidth={1.75}
            />
            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
              {ES.trash.title}
            </h2>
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

        <div className="min-h-[160px] flex-1 overflow-y-auto p-5">
          {errorMessage && (
            <p className="mb-3 rounded-[6px] border border-[var(--color-red-text)]/30 bg-[var(--color-red-surface-bg)] px-3 py-2 text-[12.5px] text-[var(--color-red-text)]">
              {errorMessage}
            </p>
          )}

          {isLoading ? (
            <p className="text-[13px] text-[var(--text-muted)]">
              {ES.common.loading}
            </p>
          ) : entries.length === 0 ? (
            <p className="py-8 text-center text-[13.5px] text-[var(--text-secondary)]">
              {ES.trash.empty}
            </p>
          ) : (
            <ul className="space-y-2.5">
              {entries.map((entry) => {
                const { label, Icon } = getKindMeta(entry.kind);
                const isBusy = busyId === entry.id;
                const isConfirming = confirmingId === entry.id;

                return (
                  <li
                    key={entry.id}
                    className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <Icon
                            className="h-4 w-4 shrink-0 text-[var(--text-secondary)]"
                            strokeWidth={1.75}
                          />
                          <span className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
                            {entry.name}
                          </span>
                          <span className="rounded-[4px] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                            {label}
                          </span>
                        </div>
                        <p className="mt-1 truncate font-mono text-[11.5px] text-[var(--text-secondary)]">
                          {ES.trash.originalPathLabel}: {entry.originalRelPath}
                        </p>
                        <p className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                          {ES.trash.deletedAtLabel}:{" "}
                          {formatDateTime(entry.deletedAt)}
                        </p>
                      </div>

                      {!isConfirming && (
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleRestore(entry)}
                            className="flex h-7 items-center gap-1.5 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                          >
                            <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
                            <span>{ES.trash.restore}</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmingId(entry.id)}
                            className="flex h-7 items-center gap-1.5 rounded-[5px] px-2.5 text-[12px] font-medium text-[var(--color-red-text)] hover:bg-[var(--color-red-surface-bg)] disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                            <span>{ES.trash.deleteForever}</span>
                          </button>
                        </div>
                      )}
                    </div>

                    {isConfirming && (
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-[var(--color-red-text)]/30 bg-[var(--color-red-surface-bg)] px-3 py-2">
                        <div className="flex items-start gap-2 text-[12px] text-[var(--color-red-text)]">
                          <AlertTriangle
                            className="mt-0.5 h-3.5 w-3.5 shrink-0"
                            strokeWidth={1.75}
                          />
                          <div>
                            <p className="font-semibold">
                              {ES.trash.confirmPurgeTitle}
                            </p>
                            <p>{ES.trash.confirmPurgeMessage}</p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmingId(null)}
                            className="h-7 rounded-[5px] px-2.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                          >
                            {ES.common.cancel}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handlePurgeConfirm(entry.id)}
                            className="h-7 rounded-[5px] bg-[var(--color-red-text)] px-2.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                          >
                            {ES.common.confirm}
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
