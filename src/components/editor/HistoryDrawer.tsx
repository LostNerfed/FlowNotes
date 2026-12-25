import { History, RotateCcw, Save, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ES } from "../../i18n/es";
import {
  formatBytes,
  formatDateTime,
  formatErrorMessage,
} from "../../lib/format";
import { api } from "../../lib/ipc";
import type { HistorySnapshotMeta } from "../../lib/types";
import { useTabsStore } from "../../stores/tabsStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";

export interface HistoryDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  noteId?: string | null;
  noteTitle?: string | null;
}

const MAX_SNAPSHOTS = 30;

function stripFrontmatter(raw: string): string {
  const match = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/);
  if (!match) return raw;
  return raw.slice(match[0].length);
}

export function HistoryDrawer({
  isOpen,
  onClose,
  noteId: noteIdProp,
  noteTitle: noteTitleProp,
}: HistoryDrawerProps) {
  const activeNote = useWorkspaceStore((s) => s.activeNote);
  const targetNoteId = noteIdProp ?? activeNote?.meta.id ?? null;
  const targetNoteTitle =
    noteTitleProp ?? activeNote?.meta.title ?? ES.editor.untitled;

  const [snapshots, setSnapshots] = useState<HistorySnapshotMeta[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewRaw, setPreviewRaw] = useState<string | null>(null);
  const [isLoadingList, setIsLoadingList] = useState(false);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [isSavingSnapshot, setIsSavingSnapshot] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const previewSeqRef = useRef(0);

  useEffect(() => {
    previewSeqRef.current += 1;
    setIsLoadingPreview(false);

    if (!isOpen || !targetNoteId) {
      setSnapshots([]);
      setSelectedId(null);
      setPreviewRaw(null);
      return;
    }

    let cancelled = false;
    setIsLoadingList(true);
    setSelectedId(null);
    setPreviewRaw(null);
    setErrorMessage(null);

    api
      .listNoteHistory(targetNoteId)
      .then((list) => {
        if (!cancelled) {
          setSnapshots(list.slice(0, MAX_SNAPSHOTS));
          setIsLoadingList(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(formatErrorMessage(err));
          setIsLoadingList(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, targetNoteId]);

  if (!isOpen) {
    return null;
  }

  const handleSelectSnapshot = async (snapshotId: string) => {
    if (!targetNoteId) return;
    const seq = ++previewSeqRef.current;
    setSelectedId(snapshotId);
    setPreviewRaw(null);
    setIsLoadingPreview(true);
    setErrorMessage(null);
    try {
      const content = await api.readHistorySnapshot(targetNoteId, snapshotId);
      if (previewSeqRef.current !== seq) return;
      setPreviewRaw(content);
    } catch (err) {
      if (previewSeqRef.current !== seq) return;
      setPreviewRaw(null);
      setErrorMessage(formatErrorMessage(err));
    } finally {
      if (previewSeqRef.current === seq) {
        setIsLoadingPreview(false);
      }
    }
  };

  const handleCreateSnapshot = async () => {
    if (!targetNoteId || activeNote?.meta.id !== targetNoteId) return;
    setIsSavingSnapshot(true);
    setErrorMessage(null);
    try {
      const saved = await useWorkspaceStore
        .getState()
        .saveActiveNote({ forceSnapshot: true });
      if (!saved) {
        return;
      }
      const list = await api.listNoteHistory(targetNoteId);
      setSnapshots(list.slice(0, MAX_SNAPSHOTS));
      useWorkspaceStore
        .getState()
        .addToast(ES.history.snapshotSavedToast, "success");
    } catch (err) {
      setErrorMessage(formatErrorMessage(err));
    } finally {
      setIsSavingSnapshot(false);
    }
  };

  const handleRestoreVersion = async () => {
    if (!targetNoteId || !selectedId) return;
    setIsRestoring(true);
    setErrorMessage(null);
    try {
      const restored = await api.restoreNoteHistory(targetNoteId, selectedId);
      const store = useWorkspaceStore.getState();
      if (store.activeNote?.meta.id === restored.meta.id) {
        store.setActiveNote(restored);
      }
      useTabsStore
        .getState()
        .updateTabForNoteRename(
          restored.meta.id,
          restored.meta.title,
          restored.meta.relPath
        );
      await Promise.all([store.refreshTree(), store.refreshSidebar()]);
      const updatedList = await api.listNoteHistory(targetNoteId);
      setSnapshots(updatedList.slice(0, MAX_SNAPSHOTS));
      store.addToast(ES.history.restoredToast, "success");
    } catch (err) {
      setErrorMessage(formatErrorMessage(err));
    } finally {
      setIsRestoring(false);
    }
  };

  const canSaveSnapshot =
    Boolean(targetNoteId) && activeNote?.meta.id === targetNoteId;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ES.history.title}
      onClick={onClose}
      className="fixed inset-0 z-50 flex justify-end bg-black/20"
    >
      <aside
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-[400px] max-w-[92vw] flex-col border-l border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <History
              className="h-4 w-4 shrink-0 text-[var(--text-secondary)]"
              strokeWidth={1.75}
            />
            <div className="min-w-0">
              <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                {ES.history.title}
              </h2>
              {targetNoteId && (
                <p className="truncate text-[11.5px] text-[var(--text-muted)]">
                  {targetNoteTitle}
                </p>
              )}
            </div>
          </div>

          <button
            type="button"
            aria-label={ES.common.close}
            onClick={onClose}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        {!targetNoteId ? (
          <div className="p-5 text-[13px] text-[var(--text-secondary)]">
            {ES.history.noActiveNote}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            {canSaveSnapshot && (
              <div className="border-b border-[var(--border-hairline)] px-4 py-2.5">
                <button
                  type="button"
                  disabled={isSavingSnapshot}
                  onClick={() => void handleCreateSnapshot()}
                  className="flex h-7 w-full items-center justify-center gap-1.5 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  <span>{ES.history.createSnapshot}</span>
                </button>
              </div>
            )}

            {errorMessage && (
              <p className="mx-4 mt-3 rounded-[6px] border border-[var(--color-red-text)]/30 bg-[var(--color-red-surface-bg)] px-3 py-2 text-[12px] text-[var(--color-red-text)]">
                {errorMessage}
              </p>
            )}

            {/* Snapshot List */}
            <div className="max-h-[42%] overflow-y-auto border-b border-[var(--border-hairline)] p-3">
              <p className="mb-2 px-1 text-[11px] font-semibold tracking-[0.04em] text-[var(--text-muted)] uppercase">
                {ES.history.versionsHeader}
              </p>

              {isLoadingList ? (
                <p className="px-1 text-[12.5px] text-[var(--text-muted)]">
                  {ES.common.loading}
                </p>
              ) : snapshots.length === 0 ? (
                <p className="px-1 py-3 text-[12.5px] text-[var(--text-secondary)]">
                  {ES.history.empty}
                </p>
              ) : (
                <ul className="space-y-1">
                  {snapshots.map((snapshot) => {
                    const isSelected = snapshot.id === selectedId;
                    return (
                      <li key={snapshot.id}>
                        <button
                          type="button"
                          onClick={() => void handleSelectSnapshot(snapshot.id)}
                          className={`flex w-full items-center justify-between gap-2 rounded-[6px] px-2.5 py-2 text-left transition-colors ${
                            isSelected
                              ? "bg-[var(--bg-hover)] text-[var(--text-primary)]"
                              : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="truncate text-[12.5px] font-medium">
                              {formatDateTime(snapshot.createdAt)}
                            </p>
                            <p className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                              {snapshot.id}
                            </p>
                          </div>
                          <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                            {formatBytes(snapshot.sizeBytes)}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Preview Pane */}
            <div className="flex min-h-0 flex-1 flex-col p-4">
              <p className="mb-2 text-[11px] font-semibold tracking-[0.04em] text-[var(--text-muted)] uppercase">
                {ES.history.previewHeader}
              </p>

              {!selectedId ? (
                <p className="text-[12.5px] text-[var(--text-secondary)]">
                  {ES.history.selectSnapshotHint}
                </p>
              ) : isLoadingPreview ? (
                <p className="text-[12.5px] text-[var(--text-muted)]">
                  {ES.common.loading}
                </p>
              ) : previewRaw !== null ? (
                <>
                  <div className="min-h-0 flex-1 overflow-y-auto rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
                    <pre className="whitespace-pre-wrap font-sans text-[12.5px] leading-relaxed text-[var(--text-primary)]">
                      {stripFrontmatter(previewRaw) || ES.editor.untitled}
                    </pre>
                  </div>
                  <button
                    type="button"
                    disabled={isRestoring}
                    onClick={() => void handleRestoreVersion()}
                    className="mt-3 flex h-8 w-full items-center justify-center gap-1.5 rounded-[6px] bg-[var(--accent-blue)] px-3 text-[12.5px] font-medium text-white hover:opacity-95 disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>{ES.history.restoreVersion}</span>
                  </button>
                </>
              ) : null}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
