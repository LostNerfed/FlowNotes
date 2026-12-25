import {
  Check,
  Clock,
  Download,
  FileText,
  Folder,
  Home,
  MoreHorizontal,
  Star,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ES } from "../../i18n/es";
import type { FontStyle, NoteDocument } from "../../lib/types";
import type { TabKind } from "../../stores/tabsStore";

export interface TopbarProps {
  activeTabKind: TabKind;
  activeNote: NoteDocument | null;
  onNavigateHome: () => void;
  onSelectFolder?: (folderRelPath: string) => void;
  onToggleFavorite: () => void;
  onOpenHistory: () => void;
  onChangeFontStyle: (fontStyle: FontStyle) => void;
  onToggleFullWidth: () => void;
  onExportMarkdown: () => void;
  onMoveToTrash: () => void;
}

const FONT_OPTIONS: { value: FontStyle; label: string; sampleClass: string }[] = [
  { value: "sans", label: ES.topbar.fontSans, sampleClass: "font-sans" },
  { value: "serif", label: ES.topbar.fontSerif, sampleClass: "font-serif" },
  { value: "mono", label: ES.topbar.fontMono, sampleClass: "font-mono" },
];

export function Topbar({
  activeTabKind,
  activeNote,
  onNavigateHome,
  onSelectFolder,
  onToggleFavorite,
  onOpenHistory,
  onChangeFontStyle,
  onToggleFullWidth,
  onExportMarkdown,
  onMoveToTrash,
}: TopbarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  const folderSegments =
    activeNote && activeTabKind === "note"
      ? activeNote.meta.relPath.split("/").slice(0, -1).filter(Boolean)
      : [];

  return (
    <div className="flex h-[44px] shrink-0 items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 select-none">
      {/* Left: Breadcrumbs */}
      <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
        <nav
          aria-label={ES.topbar.breadcrumbsLabel}
          className="flex min-w-0 items-center gap-1 text-[var(--text-secondary)]"
        >
          <button
            type="button"
            onClick={onNavigateHome}
            className="flex shrink-0 items-center gap-1.5 rounded-[5px] px-1.5 py-1 transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Home className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>{ES.sidebar.home}</span>
          </button>

          {activeTabKind === "note" && activeNote && (
            <>
              {folderSegments.map((segment, idx) => {
                const folderRelPath = folderSegments.slice(0, idx + 1).join("/");
                return (
                  <div
                    key={folderRelPath}
                    className="flex min-w-0 items-center gap-1"
                  >
                    <span className="text-[var(--text-muted)]">/</span>
                    <button
                      type="button"
                      onClick={() => onSelectFolder?.(folderRelPath)}
                      className="flex max-w-[140px] items-center gap-1 truncate rounded-[5px] px-1.5 py-1 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <Folder className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                      <span className="truncate">{segment}</span>
                    </button>
                  </div>
                );
              })}

              <span className="text-[var(--text-muted)]">/</span>
              <span className="flex max-w-[260px] items-center gap-1.5 truncate rounded-[5px] px-1.5 py-1 font-medium text-[var(--text-primary)]">
                {activeNote.meta.icon ? (
                  <span className="shrink-0 text-xs leading-none">
                    {activeNote.meta.icon}
                  </span>
                ) : (
                  <FileText className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                )}
                <span className="truncate">
                  {activeNote.meta.title || ES.editor.untitled}
                </span>
              </span>
            </>
          )}
        </nav>
      </div>

      {/* Right: Note actions */}
      {activeTabKind === "note" && activeNote && (
        <div className="relative flex shrink-0 items-center gap-1" ref={menuRef}>
          <button
            type="button"
            aria-label={
              activeNote.meta.favorite
                ? ES.topbar.favoriteRemove
                : ES.topbar.favoriteAdd
            }
            title={
              activeNote.meta.favorite
                ? ES.topbar.favoriteRemove
                : ES.topbar.favoriteAdd
            }
            onClick={onToggleFavorite}
            className="flex h-7 w-7 items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Star
              className={`h-4 w-4 ${
                activeNote.meta.favorite
                  ? "fill-[#DFAB01] text-[#DFAB01]"
                  : ""
              }`}
              strokeWidth={1.75}
            />
          </button>

          <button
            type="button"
            aria-label={ES.topbar.history}
            title={ES.topbar.history}
            onClick={onOpenHistory}
            className="flex h-7 w-7 items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Clock className="h-4 w-4" strokeWidth={1.75} />
          </button>

          <button
            type="button"
            aria-label={ES.topbar.moreOptions}
            aria-expanded={menuOpen}
            title={ES.topbar.moreOptions}
            onClick={() => setMenuOpen((prev) => !prev)}
            className="flex h-7 w-7 items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <MoreHorizontal className="h-4 w-4" strokeWidth={1.75} />
          </button>

          {menuOpen && (
            <div
              role="menu"
              className="absolute top-full right-0 z-50 mt-1.5 w-[236px] rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1.5 shadow-lg"
            >
              <div className="px-2 py-1 text-[11px] font-semibold tracking-[0.04em] text-[var(--text-muted)] uppercase">
                {ES.topbar.typography}
              </div>
              <div className="grid grid-cols-3 gap-1 px-1 pb-1.5">
                {FONT_OPTIONS.map((option) => {
                  const selected = activeNote.meta.fontStyle === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      onClick={() => {
                        onChangeFontStyle(option.value);
                      }}
                      className={`flex flex-col items-center justify-center rounded-[5px] border px-2 py-1.5 text-[11.5px] transition-colors ${
                        selected
                          ? "border-[var(--accent-blue)] bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]"
                          : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <span className={`text-[15px] leading-tight ${option.sampleClass}`}>
                        Ag
                      </span>
                      <span className="mt-0.5 truncate">{option.label}</span>
                    </button>
                  );
                })}
              </div>

              <div className="my-1 h-px bg-[var(--border-hairline)]" />

              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={activeNote.meta.fullWidth}
                onClick={() => {
                  onToggleFullWidth();
                }}
                className="flex w-full items-center justify-between rounded-[5px] px-2.5 py-1.5 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <span>{ES.topbar.fullWidth}</span>
                {activeNote.meta.fullWidth && (
                  <Check className="h-3.5 w-3.5 text-[var(--accent-blue)]" />
                )}
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onExportMarkdown();
                }}
                className="flex w-full items-center gap-2 rounded-[5px] px-2.5 py-1.5 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                <span>{ES.topbar.exportMarkdown}</span>
              </button>

              <div className="my-1 h-px bg-[var(--border-hairline)]" />

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onMoveToTrash();
                }}
                className="flex w-full items-center gap-2 rounded-[5px] px-2.5 py-1.5 text-left text-[13px] text-[var(--color-red-text)] hover:bg-[var(--bg-hover)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{ES.topbar.moveToTrash}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
