import { Image as ImageIcon, Smile, Tag, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { ES } from "../../i18n/es";
import { resolveVaultAssetUrl } from "../../lib/ipc";
import {
  SEMANTIC_COLORS,
  type NoteDocument,
  type SemanticColor,
  type TagDef,
} from "../../lib/types";
import { useTabsStore } from "../../stores/tabsStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";

const HEADER_EMOJIS = [
  "📘",
  "📝",
  "📄",
  "💡",
  "📌",
  "📐",
  "🧪",
  "🧠",
  "🎯",
  "🚀",
  "⚙️",
  "📊",
  "📚",
  "🔖",
  "🗂️",
  "🗓️",
  "✅",
  "🔥",
  "🌱",
  "✨",
  "🎓",
  "💼",
  "💻",
  "🎨",
] as const;

const COVER_PRESET_SET = new Set<string>(SEMANTIC_COLORS);

function resolveCoverStyle(
  cover: string,
  vaultPath: string | null
): string | undefined {
  if (COVER_PRESET_SET.has(cover)) {
    return `linear-gradient(135deg, var(--color-${cover}-surface-bg) 0%, var(--color-${cover}-tag-bg) 100%)`;
  }
  const safeAssetUrl = resolveVaultAssetUrl(cover, vaultPath);
  if (!safeAssetUrl) {
    return undefined;
  }
  const escaped = safeAssetUrl.replace(/["'()\\]/g, (ch) => `\\${ch}`);
  return `center / cover no-repeat url("${escaped}")`;
}

function normalizeTagColor(raw: string | undefined): SemanticColor {
  if (raw && COVER_PRESET_SET.has(raw)) {
    return raw as SemanticColor;
  }
  return "gray";
}

type HeaderPopover = "icon" | "cover" | "tags" | null;

export interface PageHeaderProps {
  note: NoteDocument;
  frameClassName: string;
  onFocusBody?: () => void;
  pendingSnapshotRef?: RefObject<NoteDocument | null>;
  pendingSnapshotMetaRef?: RefObject<{
    noteId: string;
    vaultEpoch: number;
  } | null>;
  onCancelBodyTimer?: () => void;
}

export function PageHeader({
  note,
  frameClassName,
  onFocusBody,
  pendingSnapshotRef: sharedPendingSnapshotRef,
  pendingSnapshotMetaRef: sharedPendingSnapshotMetaRef,
  onCancelBodyTimer,
}: PageHeaderProps) {
  const vaultPath = useWorkspaceStore((s) => s.vault?.path ?? null);
  const vaultEpoch = useWorkspaceStore((s) => s.vaultEpoch);
  const tags = useWorkspaceStore((s) => s.tags);
  const externalConflict = useWorkspaceStore((s) => s.externalConflict);
  const updateActiveNoteDraft = useWorkspaceStore((s) => s.updateActiveNoteDraft);
  const saveActiveNote = useWorkspaceStore((s) => s.saveActiveNote);

  const [titleDraft, setTitleDraft] = useState(note.meta.title);
  const [openPopover, setOpenPopover] = useState<HeaderPopover>(null);

  const isFocusedRef = useRef(false);
  const titleDebounceRef = useRef<number | null>(null);
  const lastSavedTitleRef = useRef(note.meta.title);
  const prevPropTitleRef = useRef(note.meta.title);
  const activeNoteIdRef = useRef(note.meta.id);
  const lastVaultEpochRef = useRef(vaultEpoch);
  const outgoingConflictRef = useRef(externalConflict);
  const localPendingSnapshotRef = useRef<NoteDocument | null>(null);
  const localPendingSnapshotMetaRef = useRef<{
    noteId: string;
    vaultEpoch: number;
  } | null>(null);
  const pendingSnapshotRef = sharedPendingSnapshotRef ?? localPendingSnapshotRef;
  const pendingSnapshotMetaRef =
    sharedPendingSnapshotMetaRef ?? localPendingSnapshotMetaRef;
  const popoverAreaRef = useRef<HTMLDivElement | null>(null);

  const clearTitleTimer = useCallback(() => {
    if (titleDebounceRef.current !== null) {
      window.clearTimeout(titleDebounceRef.current);
      titleDebounceRef.current = null;
    }
  }, []);

  const flushSave = useCallback(
    async (explicitSnapshot?: NoteDocument, explicitEpoch?: number) => {
      clearTitleTimer();
      onCancelBodyTimer?.();
      const snapshot = explicitSnapshot ?? pendingSnapshotRef.current;
      const meta = pendingSnapshotMetaRef.current;
      const state = useWorkspaceStore.getState();

      if (snapshot) {
        const expectedVaultEpoch = explicitEpoch ?? meta?.vaultEpoch;
        if (
          expectedVaultEpoch === undefined ||
          expectedVaultEpoch !== state.vaultEpoch ||
          state.isFlushSuppressed(snapshot.meta.id)
        ) {
          pendingSnapshotRef.current = null;
          pendingSnapshotMetaRef.current = null;
          return;
        }
        const isCurrentActive = state.activeNote?.meta.id === snapshot.meta.id;
        if (isCurrentActive ? state.externalConflict : outgoingConflictRef.current) {
          return;
        }
        pendingSnapshotRef.current = null;
        pendingSnapshotMetaRef.current = null;
        const savedMeta = await saveActiveNote({
          snapshot,
          expectedVaultEpoch,
        });
        if (savedMeta) {
          if (activeNoteIdRef.current === savedMeta.id) {
            lastSavedTitleRef.current = savedMeta.title;
          }
          useTabsStore
            .getState()
            .updateTabForNoteRename(
              savedMeta.id,
              savedMeta.title,
              savedMeta.relPath
            );
        }
        return;
      }

      if (
        !state.activeNote ||
        state.activeNote.meta.id !== activeNoteIdRef.current ||
        state.isFlushSuppressed(activeNoteIdRef.current)
      ) {
        return;
      }
      if (state.externalConflict) return;

      const savedMeta = await saveActiveNote({
        expectedVaultEpoch: state.vaultEpoch,
      });
      if (savedMeta) {
        lastSavedTitleRef.current = savedMeta.title;
        useTabsStore
          .getState()
          .updateTabForNoteRename(
            savedMeta.id,
            savedMeta.title,
            savedMeta.relPath
          );
      }
    },
    [
      clearTitleTimer,
      onCancelBodyTimer,
      pendingSnapshotRef,
      pendingSnapshotMetaRef,
      saveActiveNote,
    ]
  );

  // Cancel pending title/snapshot flushes immediately whenever Vault epoch changes
  useEffect(() => {
    if (lastVaultEpochRef.current !== vaultEpoch) {
      lastVaultEpochRef.current = vaultEpoch;
      clearTitleTimer();
      pendingSnapshotRef.current = null;
      pendingSnapshotMetaRef.current = null;
    }
  }, [vaultEpoch, clearTitleTimer, pendingSnapshotRef, pendingSnapshotMetaRef]);

  // Flush pending title draft on note switch before resetting header state
  useEffect(() => {
    if (activeNoteIdRef.current !== note.meta.id) {
      if (titleDebounceRef.current !== null) {
        const outgoingSnapshot = pendingSnapshotRef.current;
        const outgoingMeta = pendingSnapshotMetaRef.current;
        const state = useWorkspaceStore.getState();
        clearTitleTimer();
        if (
          outgoingSnapshot &&
          outgoingMeta &&
          outgoingMeta.noteId === outgoingSnapshot.meta.id &&
          outgoingMeta.vaultEpoch === state.vaultEpoch &&
          !state.isFlushSuppressed(outgoingSnapshot.meta.id) &&
          !outgoingConflictRef.current
        ) {
          void flushSave(outgoingSnapshot, outgoingMeta.vaultEpoch);
        } else {
          pendingSnapshotRef.current = null;
          pendingSnapshotMetaRef.current = null;
        }
      }
      activeNoteIdRef.current = note.meta.id;
      outgoingConflictRef.current = externalConflict;
      setTitleDraft(note.meta.title);
      lastSavedTitleRef.current = note.meta.title;
      prevPropTitleRef.current = note.meta.title;
      setOpenPopover(null);
      return;
    }
    outgoingConflictRef.current = externalConflict;
  }, [
    note.meta.id,
    note.meta.title,
    externalConflict,
    clearTitleTimer,
    flushSave,
    pendingSnapshotRef,
    pendingSnapshotMetaRef,
  ]);

  useEffect(() => {
    if (note.meta.title !== prevPropTitleRef.current) {
      prevPropTitleRef.current = note.meta.title;
      if (!isFocusedRef.current) {
        setTitleDraft(note.meta.title);
        lastSavedTitleRef.current = note.meta.title;
      }
    }
  }, [note.meta.title]);

  useEffect(() => {
    return () => {
      if (titleDebounceRef.current !== null) {
        const outgoingSnapshot = pendingSnapshotRef.current;
        const outgoingMeta = pendingSnapshotMetaRef.current;
        const state = useWorkspaceStore.getState();
        clearTitleTimer();
        if (
          outgoingSnapshot &&
          outgoingMeta &&
          outgoingMeta.noteId === outgoingSnapshot.meta.id &&
          outgoingMeta.vaultEpoch === state.vaultEpoch &&
          !state.isFlushSuppressed(outgoingSnapshot.meta.id) &&
          !outgoingConflictRef.current
        ) {
          pendingSnapshotRef.current = null;
          pendingSnapshotMetaRef.current = null;
          void state
            .saveActiveNote({
              snapshot: outgoingSnapshot,
              expectedVaultEpoch: outgoingMeta.vaultEpoch,
            })
            .then((savedMeta) => {
              if (savedMeta) {
                useTabsStore
                  .getState()
                  .updateTabForNoteRename(
                    savedMeta.id,
                    savedMeta.title,
                    savedMeta.relPath
                  );
              }
            });
        } else {
          pendingSnapshotRef.current = null;
          pendingSnapshotMetaRef.current = null;
        }
      }
    };
  }, [clearTitleTimer, pendingSnapshotRef, pendingSnapshotMetaRef]);

  useEffect(() => {
    if (!openPopover) return;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        popoverAreaRef.current &&
        target &&
        !popoverAreaRef.current.contains(target)
      ) {
        setOpenPopover(null);
      }
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenPopover(null);
      }
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [openPopover]);

  const handleTitleChange = (value: string) => {
    setTitleDraft(value);
    updateActiveNoteDraft({ title: value });
    const latestState = useWorkspaceStore.getState();
    const latest = latestState.activeNote;
    if (latest && latest.meta.id === note.meta.id) {
      pendingSnapshotRef.current = {
        ...latest,
        meta: { ...latest.meta },
        body: latest.body,
      };
      pendingSnapshotMetaRef.current = {
        noteId: note.meta.id,
        vaultEpoch: latestState.vaultEpoch,
      };
    }
    clearTitleTimer();
    titleDebounceRef.current = window.setTimeout(() => {
      titleDebounceRef.current = null;
      void flushSave();
    }, 450);
  };

  const handleTitleBlur = () => {
    isFocusedRef.current = false;
    const state = useWorkspaceStore.getState();
    if (
      titleDraft !== lastSavedTitleRef.current ||
      titleDebounceRef.current !== null ||
      state.isDirty
    ) {
      void flushSave();
    }
  };

  const handleTitleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void flushSave();
      onFocusBody?.();
    }
  };

  const updateMetaAndSave = useCallback(
    async (patch: Partial<NoteDocument["meta"]>) => {
      updateActiveNoteDraft(patch);
      const latestState = useWorkspaceStore.getState();
      const latest = latestState.activeNote;
      if (latest && latest.meta.id === note.meta.id) {
        pendingSnapshotRef.current = {
          ...latest,
          meta: { ...latest.meta },
          body: latest.body,
        };
        pendingSnapshotMetaRef.current = {
          noteId: note.meta.id,
          vaultEpoch: latestState.vaultEpoch,
        };
      }
      await flushSave();
    },
    [
      updateActiveNoteDraft,
      note.meta.id,
      pendingSnapshotRef,
      pendingSnapshotMetaRef,
      flushSave,
    ]
  );

  const selectedTagDefs: TagDef[] = note.meta.tags
    .map((tagId) => tags.find((t) => t.id === tagId))
    .filter((tag): tag is TagDef => Boolean(tag));

  const toggleTag = (tagId: string) => {
    const exists = note.meta.tags.includes(tagId);
    const nextTags = exists
      ? note.meta.tags.filter((id) => id !== tagId)
      : [...note.meta.tags, tagId];
    void updateMetaAndSave({ tags: nextTags });
  };

  const coverBackground = note.meta.cover
    ? resolveCoverStyle(note.meta.cover, vaultPath)
    : undefined;

  return (
    <header ref={popoverAreaRef} className="group w-full">
      {coverBackground && (
        <div
          style={{ background: coverBackground }}
          className="relative h-[136px] w-full border-b border-[var(--border-hairline)]"
        >
          <div className="absolute right-4 bottom-3 flex items-center gap-1.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            <button
              type="button"
              onClick={() =>
                setOpenPopover((prev) => (prev === "cover" ? null : "cover"))
              }
              className="rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/90 px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] backdrop-blur hover:bg-[var(--bg-hover)]"
            >
              {ES.editor.changeCover}
            </button>
            <button
              type="button"
              onClick={() => {
                setOpenPopover(null);
                void updateMetaAndSave({ cover: null });
              }}
              className="rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)]/90 px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] backdrop-blur hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              {ES.editor.removeCover}
            </button>
          </div>
        </div>
      )}

      <div className={`mx-auto w-full pt-8 pb-2 ${frameClassName}`}>
        {/* Subtle Notion-style hover controls */}
        <div className="relative mb-2 flex flex-wrap items-center gap-1 opacity-70 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          <button
            type="button"
            onClick={() =>
              setOpenPopover((prev) => (prev === "icon" ? null : "icon"))
            }
            className="flex h-6 items-center gap-1.5 rounded-[4px] px-2 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Smile className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>{note.meta.icon ? ES.editor.changeIcon : ES.editor.addIcon}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              setOpenPopover((prev) => (prev === "cover" ? null : "cover"))
            }
            className="flex h-6 items-center gap-1.5 rounded-[4px] px-2 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <ImageIcon className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>
              {note.meta.cover ? ES.editor.changeCover : ES.editor.addCover}
            </span>
          </button>

          <button
            type="button"
            onClick={() =>
              setOpenPopover((prev) => (prev === "tags" ? null : "tags"))
            }
            className="flex h-6 items-center gap-1.5 rounded-[4px] px-2 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Tag className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>{ES.editor.addTag}</span>
          </button>

          {openPopover === "icon" && (
            <div
              role="dialog"
              aria-label={ES.editor.iconPickerLabel}
              className="absolute top-8 left-0 z-40 w-[264px] rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5 shadow-xl"
            >
              <div className="grid grid-cols-6 gap-1">
                {HEADER_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => {
                      setOpenPopover(null);
                      void updateMetaAndSave({ icon: emoji });
                    }}
                    className={`flex h-8 w-8 items-center justify-center rounded-[5px] text-[18px] hover:bg-[var(--bg-hover)] ${
                      note.meta.icon === emoji ? "bg-[var(--bg-hover)]" : ""
                    }`}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
              {note.meta.icon && (
                <button
                  type="button"
                  onClick={() => {
                    setOpenPopover(null);
                    void updateMetaAndSave({ icon: null });
                  }}
                  className="mt-2 w-full rounded-[5px] border border-[var(--border-hairline)] px-2 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  {ES.editor.removeIcon}
                </button>
              )}
            </div>
          )}

          {openPopover === "cover" && (
            <div
              role="dialog"
              aria-label={ES.editor.coverPickerLabel}
              className="absolute top-8 left-16 z-40 w-[260px] rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5 shadow-xl"
            >
              <div className="grid grid-cols-3 gap-2">
                {SEMANTIC_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-label={ES.settings.colors[color]}
                    title={ES.settings.colors[color]}
                    onClick={() => {
                      setOpenPopover(null);
                      void updateMetaAndSave({ cover: color });
                    }}
                    style={{ background: resolveCoverStyle(color, vaultPath) }}
                    className={`h-10 rounded-[6px] border transition-transform hover:scale-[1.03] ${
                      note.meta.cover === color
                        ? "border-[var(--accent-blue)] ring-1 ring-[var(--accent-blue)]"
                        : "border-[var(--border-hairline)]"
                    }`}
                  />
                ))}
              </div>
              {note.meta.cover && (
                <button
                  type="button"
                  onClick={() => {
                    setOpenPopover(null);
                    void updateMetaAndSave({ cover: null });
                  }}
                  className="mt-2 w-full rounded-[5px] border border-[var(--border-hairline)] px-2 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  {ES.editor.removeCover}
                </button>
              )}
            </div>
          )}

          {openPopover === "tags" && (
            <div
              role="dialog"
              aria-label={ES.editor.tagsLabel}
              className="absolute top-8 left-32 z-40 w-[240px] rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2 shadow-xl"
            >
              {tags.length === 0 ? (
                <p className="px-2 py-1.5 text-[12px] text-[var(--text-muted)]">
                  {ES.editor.noTagsConfigured}
                </p>
              ) : (
                <div className="max-h-[200px] space-y-1 overflow-y-auto">
                  {tags.map((tag) => {
                    const checked = note.meta.tags.includes(tag.id);
                    const color = normalizeTagColor(tag.color);
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        onClick={() => toggleTag(tag.id)}
                        className={`flex w-full items-center justify-between rounded-[5px] px-2 py-1.5 text-left text-[12.5px] transition-colors hover:bg-[var(--bg-hover)] ${
                          checked ? "bg-[var(--bg-hover)]/70" : ""
                        }`}
                      >
                        <span
                          style={{
                            backgroundColor: `var(--color-${color}-tag-bg)`,
                            color: `var(--color-${color}-text)`,
                          }}
                          className="rounded-[4px] px-2 py-0.5 text-[11.5px] font-medium"
                        >
                          {tag.name}
                        </span>
                        {checked && (
                          <span className="text-[11px] font-semibold text-[var(--accent-blue)]">
                            ✓
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Selected icon */}
        {note.meta.icon && (
          <div className="mb-3">
            <button
              type="button"
              aria-label={ES.editor.changeIcon}
              onClick={() =>
                setOpenPopover((prev) => (prev === "icon" ? null : "icon"))
              }
              className="rounded-[8px] p-1 text-[44px] leading-none transition-colors hover:bg-[var(--bg-hover)]"
            >
              {note.meta.icon}
            </button>
          </div>
        )}

        {/* Selected tags */}
        {selectedTagDefs.length > 0 && (
          <div
            aria-label={ES.editor.tagsLabel}
            className="mb-3 flex flex-wrap items-center gap-1.5"
          >
            {selectedTagDefs.map((tag) => {
              const color = normalizeTagColor(tag.color);
              return (
                <span
                  key={tag.id}
                  style={{
                    backgroundColor: `var(--color-${color}-tag-bg)`,
                    color: `var(--color-${color}-text)`,
                  }}
                  className="inline-flex items-center gap-1 rounded-[4px] px-2 py-0.5 text-[12px] font-medium"
                >
                  <span>{tag.name}</span>
                  <button
                    type="button"
                    aria-label={`${ES.editor.removeTag} ${tag.name}`}
                    onClick={() => toggleTag(tag.id)}
                    className="rounded-[2px] opacity-70 hover:opacity-100"
                  >
                    <X className="h-3 w-3" strokeWidth={2} />
                  </button>
                </span>
              );
            })}
          </div>
        )}

        {/* Editable H1 synchronized with note title */}
        <input
          type="text"
          value={titleDraft}
          placeholder={ES.editor.untitled}
          aria-label={ES.editor.titleLabel}
          onFocus={() => {
            isFocusedRef.current = true;
          }}
          onChange={(e) => handleTitleChange(e.target.value)}
          onBlur={handleTitleBlur}
          onKeyDown={handleTitleKeyDown}
          className="w-full bg-transparent text-[34px] font-bold leading-tight tracking-tight text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
        />
      </div>
    </header>
  );
}
