import { ExternalLink, FileText, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ES } from "../../i18n/es";
import { api } from "../../lib/ipc";
import type { NoteDocument } from "../../lib/types";
import { useTabsStore } from "../../stores/tabsStore";
import { CalendarItemSidePeek } from "../calendar/CalendarItemSidePeek";

const MIN_DRAWER_WIDTH = 360;
const DEFAULT_DRAWER_WIDTH = 480;
const MAX_DRAWER_WIDTH = 680;

export interface SidePeekDrawerProps {
  escapeDisabled?: boolean;
}

export function SidePeekDrawer({ escapeDisabled = false }: SidePeekDrawerProps) {
  const sidePeek = useTabsStore((s) => s.sidePeek);
  const closeSidePeek = useTabsStore((s) => s.closeSidePeek);
  const openTab = useTabsStore((s) => s.openTab);

  const [width, setWidth] = useState(DEFAULT_DRAWER_WIDTH);
  const [isResizing, setIsResizing] = useState(false);
  const [isEntered, setIsEntered] = useState(false);
  const [doc, setDoc] = useState<NoteDocument | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [nestedModalOpen, setNestedModalOpen] = useState(false);

  const startXRef = useRef(0);
  const startWidthRef = useRef(DEFAULT_DRAWER_WIDTH);

  useEffect(() => {
    if (!sidePeek || sidePeek.kind !== "note") {
      setDoc(null);
      setIsLoading(false);
      setLoadError(null);
      return;
    }

    let cancelled = false;
    setIsLoading(true);
    setLoadError(null);

    api
      .readNote(sidePeek.noteId)
      .then((loaded) => {
        if (!cancelled) {
          setDoc(loaded);
          setIsLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError(ES.errors.fileReadFailed);
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [sidePeek]);

  useEffect(() => {
    if (!sidePeek) {
      setIsEntered(false);
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      setIsEntered(true);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [sidePeek]);

  useEffect(() => {
    if (!sidePeek || escapeDisabled || nestedModalOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeSidePeek();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [sidePeek, escapeDisabled, nestedModalOpen, closeSidePeek]);

  useEffect(() => {
    if (!isResizing) return;

    const handleMouseMove = (event: MouseEvent) => {
      const delta = startXRef.current - event.clientX;
      const next = Math.min(
        MAX_DRAWER_WIDTH,
        Math.max(MIN_DRAWER_WIDTH, startWidthRef.current + delta)
      );
      setWidth(next);
    };

    const handleMouseUp = () => {
      setIsResizing(false);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [isResizing]);

  if (!sidePeek) {
    return null;
  }

  if (sidePeek.kind === "calendarItem") {
    return (
      <div
        role="dialog"
        aria-label={ES.sidePeek.title}
        className="fixed inset-y-0 right-0 z-40 flex"
      >
        <div
          onClick={closeSidePeek}
          className={`fixed inset-0 bg-black/15 transition-opacity duration-200 ${
            isEntered ? "opacity-100" : "opacity-0"
          }`}
          aria-hidden="true"
        />
        <section
          style={{ width: `${width}px` }}
          className={`relative z-10 ml-auto flex h-full max-w-[92vw] flex-col border-l border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-2xl transition-transform duration-200 ease-out ${
            isEntered ? "translate-x-0" : "translate-x-full"
          }`}
        >
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={ES.sidePeek.resize}
            onMouseDown={(e) => {
              e.preventDefault();
              startXRef.current = e.clientX;
              startWidthRef.current = width;
              setIsResizing(true);
            }}
            className={`absolute top-0 left-0 h-full w-1 cursor-col-resize transition-colors hover:bg-[var(--accent-blue)]/50 ${
              isResizing ? "bg-[var(--accent-blue)]" : "bg-transparent"
            }`}
          />
          <CalendarItemSidePeek
            uid={sidePeek.uid}
            occurrenceStart={sidePeek.occurrenceStart}
            initialTitle={sidePeek.title}
            onClose={closeSidePeek}
            onModalOpenChange={setNestedModalOpen}
          />
        </section>
      </div>
    );
  }

  const displayTitle = doc?.meta.title || sidePeek.title || ES.editor.untitled;

  return (
    <div
      role="dialog"
      aria-label={ES.sidePeek.title}
      className="fixed inset-y-0 right-0 z-40 flex"
    >
      <div
        onClick={closeSidePeek}
        className={`fixed inset-0 bg-black/15 transition-opacity duration-200 ${
          isEntered ? "opacity-100" : "opacity-0"
        }`}
        aria-hidden="true"
      />

      <section
        style={{ width: `${width}px` }}
        className={`relative z-10 ml-auto flex h-full max-w-[92vw] flex-col border-l border-[var(--border-hairline)] bg-[var(--bg-elevated)] shadow-2xl transition-transform duration-200 ease-out ${
          isEntered ? "translate-x-0" : "translate-x-full"
        }`}
      >
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={ES.sidePeek.resize}
          onMouseDown={(e) => {
            e.preventDefault();
            startXRef.current = e.clientX;
            startWidthRef.current = width;
            setIsResizing(true);
          }}
          className={`absolute top-0 left-0 h-full w-1 cursor-col-resize transition-colors hover:bg-[var(--accent-blue)]/50 ${
            isResizing ? "bg-[var(--accent-blue)]" : "bg-transparent"
          }`}
        />

        <header className="flex h-[44px] shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-4">
          <div className="flex min-w-0 items-center gap-2">
            {doc?.meta.icon ? (
              <span className="text-sm">{doc.meta.icon}</span>
            ) : (
              <FileText
                className="h-4 w-4 shrink-0 text-[var(--text-secondary)]"
                strokeWidth={1.75}
              />
            )}
            <span className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
              {displayTitle}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => {
                openTab({
                  kind: "note",
                  noteId: sidePeek.noteId,
                  relPath: doc?.meta.relPath ?? sidePeek.relPath,
                  title: displayTitle,
                  icon: doc?.meta.icon ?? null,
                });
                closeSidePeek();
              }}
              className="flex h-7 items-center gap-1.5 rounded-[5px] px-2 text-[12px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>{ES.sidePeek.openInTab}</span>
            </button>

            <button
              type="button"
              aria-label={ES.sidePeek.close}
              title={ES.sidePeek.close}
              onClick={closeSidePeek}
              className="flex h-7 w-7 items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto px-8 py-6">
          {isLoading ? (
            <p className="text-[13px] text-[var(--text-muted)]">
              {ES.app.loading}
            </p>
          ) : loadError ? (
            <p className="text-[13px] text-[var(--color-red-text)]">
              {loadError}
            </p>
          ) : doc ? (
            <div>
              <h2 className="text-2xl font-bold tracking-tight text-[var(--text-primary)]">
                {doc.meta.title || ES.editor.untitled}
              </h2>
              <p className="mt-1 text-[12px] text-[var(--text-muted)]">
                {doc.meta.relPath}
              </p>
              <div className="mt-6 whitespace-pre-wrap text-[14.5px] leading-relaxed text-[var(--text-primary)]">
                {doc.body || ES.editor.placeholder}
              </div>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}
