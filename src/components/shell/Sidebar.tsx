import {
  Calendar,
  ChevronsLeft,
  CheckSquare,
  Cloud,
  CloudOff,
  FilePlus,
  FileText,
  FolderPlus,
  Home,
  Moon,
  Plug,
  Search,
  Settings,
  Star,
  Sun,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import flowNotesLogo from "../../../src-tauri/icons/brand/128x128.png";
import { ES } from "../../i18n/es";
import type { NoteMeta, TreeNode } from "../../lib/types";
import { useSyncStore } from "../../stores/syncStore";
import { useThemeStore } from "../../stores/themeStore";
import { SidebarTree } from "./SidebarTree";

const MIN_WIDTH = 220;
const MAX_WIDTH = 340;
const DEFAULT_WIDTH = 248;

export interface SidebarProps {
  collapsed: boolean;
  vaultName: string;
  tree: TreeNode[];
  favorites: NoteMeta[];
  activeNoteId?: string | null;
  activeRelPath?: string | null;
  revealedFolderPath?: { relPath: string; seq: number } | null;
  isHomeActive: boolean;
  isTasksActive: boolean;
  onOpenTasks: (options?: { newTab?: boolean }) => void;
  isCalendarActive: boolean;
  onToggleCollapse: () => void;
  onOpenSearch: () => void;
  onOpenHome: () => void;
  onOpenCalendar: (options?: { newTab?: boolean }) => void;
  onOpenNoteByMeta: (note: NoteMeta, options?: { newTab?: boolean }) => void;
  onOpenNoteByNode: (node: TreeNode, options?: { newTab?: boolean }) => void;
  onCreateNote: (parentRelPath: string) => void;
  onCreateFolder: (parentRelPath: string) => void;
  onRenameNode: (node: TreeNode, newName: string) => void;
  onDuplicateNode: (node: TreeNode) => void;
  onMoveToTrash: (node: TreeNode) => void;
  onMoveNode: (relPath: string, newParentRelPath: string) => void;
  onOpenTrash: () => void;
  onOpenIntegrations: () => void;
  onOpenSettings: () => void;
  onPersistTheme: (mode: "light" | "dark") => void;
}

export function Sidebar({
  collapsed,
  vaultName,
  tree,
  favorites,
  activeNoteId,
  activeRelPath,
  revealedFolderPath,
  isHomeActive,
  isCalendarActive,
  isTasksActive,
  onOpenTasks,
  onToggleCollapse,
  onOpenSearch,
  onOpenHome,
  onOpenCalendar,
  onOpenNoteByMeta,
  onOpenNoteByNode,
  onCreateNote,
  onCreateFolder,
  onRenameNode,
  onDuplicateNode,
  onMoveToTrash,
  onMoveNode,
  onOpenTrash,
  onOpenIntegrations,
  onOpenSettings,
  onPersistTheme,
}: SidebarProps) {
  const syncStatus = useSyncStore((s) => s.status);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [isResizing, setIsResizing] = useState(false);
  const startXRef = useRef(0);
  const startWidthRef = useRef(DEFAULT_WIDTH);

  const resolvedTheme = useThemeStore((s) => s.resolvedTheme);
  const setThemeMode = useThemeStore((s) => s.setMode);

  useEffect(() => {
    if (!isResizing) return;

    const handleMouseMove = (event: MouseEvent) => {
      const delta = event.clientX - startXRef.current;
      const next = Math.min(
        MAX_WIDTH,
        Math.max(MIN_WIDTH, startWidthRef.current + delta)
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

  if (collapsed) {
    return null;
  }

  const handleToggleTheme = () => {
    const next = resolvedTheme === "dark" ? "light" : "dark";
    setThemeMode(next);
    onPersistTheme(next);
  };

  return (
    <aside
      style={{ width: `${width}px` }}
      className="relative flex h-full shrink-0 select-none flex-col border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)]"
    >
      {/* Top window drag strip (macOS traffic lights + collapse button) */}
      <div
        data-tauri-drag-region
        className="flex h-[38px] shrink-0 items-center justify-between pr-2"
      >
        <div data-tauri-drag-region className="h-full w-[74px] shrink-0" />
        <button
          type="button"
          aria-label={ES.sidebar.collapse}
          title={`${ES.sidebar.collapse} (⌘\\)`}
          data-tauri-drag-region="false"
          onClick={onToggleCollapse}
          className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <ChevronsLeft className="h-4 w-4" strokeWidth={1.75} />
        </button>
      </div>

      {/* Vault header */}
      <div className="flex h-[44px] shrink-0 items-center gap-2 px-3">
        <img src={flowNotesLogo} alt="" width={20} height={20} className="h-5 w-5 shrink-0 rounded-[4px]" />
        <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
          {vaultName}
        </span>
      </div>

      {/* Primary actions */}
      <div className="space-y-0.5 px-2 pb-2">
        <button
          type="button"
          onClick={onOpenSearch}
          className="flex h-[30px] w-full items-center justify-between rounded-[5px] px-2 text-[13px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <span className="flex items-center gap-2">
            <Search className="h-4 w-4" strokeWidth={1.75} />
            <span>{ES.sidebar.search}</span>
          </span>
          <kbd className="rounded-[4px] border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)]">
            {ES.search.shortcutHint}
          </kbd>
        </button>

        <button
          type="button"
          aria-current={isHomeActive ? "page" : undefined}
          onClick={onOpenHome}
          className={`flex h-[30px] w-full items-center gap-2 rounded-[5px] px-2 text-[13px] transition-colors ${
            isHomeActive
              ? "bg-[var(--bg-hover)] font-medium text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Home className="h-4 w-4" strokeWidth={1.75} />
          <span>{ES.sidebar.home}</span>
        </button>

        <button
          type="button"
          aria-current={isCalendarActive ? "page" : undefined}
          onClick={(e) => onOpenCalendar({ newTab: e.metaKey || e.ctrlKey })}
          className={`flex h-[30px] w-full items-center gap-2 rounded-[5px] px-2 text-[13px] transition-colors ${
            isCalendarActive
              ? "bg-[var(--bg-hover)] font-medium text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Calendar className="h-4 w-4" strokeWidth={1.75} />
          <span>{ES.sidebar.calendar}</span>
        </button>
        <button
          type="button"
          aria-current={isTasksActive ? "page" : undefined}
          onClick={(e) => onOpenTasks({ newTab: e.metaKey || e.ctrlKey })}
          className={`flex h-[30px] w-full items-center gap-2 rounded-[5px] px-2 text-[13px] transition-colors ${
            isTasksActive
              ? "bg-[var(--bg-hover)] font-medium text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <CheckSquare className="h-4 w-4" strokeWidth={1.75} />
          <span>{ES.sidebar.tasks}</span>
        </button>
      </div>

      {/* Scrollable tree & favorites */}
      <div className="flex-1 overflow-y-auto px-2 pb-3">
        {/* Favorites section */}
        <div className="mt-2">
          <div className="flex items-center justify-between px-2 py-1">
            <span className="text-[11px] font-semibold tracking-[0.04em] text-[var(--text-muted)]">
              {ES.sidebar.favorites}
            </span>
          </div>
          {favorites.length === 0 ? (
            <p className="px-2 py-1 text-[12px] text-[var(--text-muted)]">
              {ES.sidebar.emptyFavorites}
            </p>
          ) : (
            <div className="space-y-0.5">
              {favorites.map((fav) => {
                const isActive = activeNoteId === fav.id;
                return (
                  <button
                    key={fav.id}
                    type="button"
                    onClick={(e) =>
                      onOpenNoteByMeta(fav, { newTab: e.metaKey || e.ctrlKey })
                    }
                    className={`flex h-[28px] w-full items-center gap-2 rounded-[5px] px-2 text-left text-[13px] transition-colors ${
                      isActive
                        ? "bg-[var(--bg-hover)] font-medium text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {fav.icon ? (
                      <span className="shrink-0 text-xs leading-none">
                        {fav.icon}
                      </span>
                    ) : (
                      <FileText
                        className="h-3.5 w-3.5 shrink-0"
                        strokeWidth={1.75}
                      />
                    )}
                    <span className="min-w-0 flex-1 truncate">
                      {fav.title || ES.editor.untitled}
                    </span>
                    <Star
                      className="h-3 w-3 shrink-0 fill-[#DFAB01] text-[#DFAB01]"
                      strokeWidth={1.75}
                    />
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Folders & pages tree */}
        <div className="mt-4">
          <div className="group flex items-center justify-between px-2 py-1">
            <span className="text-[11px] font-semibold tracking-[0.04em] text-[var(--text-muted)]">
              {ES.sidebar.folders}
            </span>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                aria-label={ES.sidebar.newPage}
                title={ES.sidebar.newPage}
                onClick={() => onCreateNote("")}
                className="flex h-5 w-5 items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <FilePlus className="h-3.5 w-3.5" strokeWidth={1.75} />
              </button>
              <button
                type="button"
                aria-label={ES.sidebar.newFolder}
                title={ES.sidebar.newFolder}
                onClick={() => onCreateFolder("")}
                className="flex h-5 w-5 items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <FolderPlus className="h-3.5 w-3.5" strokeWidth={1.75} />
              </button>
            </div>
          </div>

          <SidebarTree
            nodes={tree}
            activeNoteId={activeNoteId}
            activeRelPath={activeRelPath}
            revealedFolderPath={revealedFolderPath}
            onOpenNote={onOpenNoteByNode}
            onCreateNote={onCreateNote}
            onCreateFolder={onCreateFolder}
            onRenameNode={onRenameNode}
            onDuplicateNode={onDuplicateNode}
            onMoveToTrash={onMoveToTrash}
            onMoveNode={onMoveNode}
          />
        </div>
      </div>

      {/* Footer actions */}
      <div className="space-y-0.5 border-t border-[var(--border-hairline)] px-2 py-2">
        <button
          type="button"
          onClick={onOpenTrash}
          className="flex h-[28px] w-full items-center gap-2 rounded-[5px] px-2 text-[13px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
          <span>{ES.sidebar.trash}</span>
        </button>

        <button
          type="button"
          onClick={onOpenIntegrations}
          className="flex h-[28px] w-full items-center gap-2 rounded-[5px] px-2 text-[13px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <Plug className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
          <span className="truncate">{ES.sidebar.integrations}</span>
        </button>

        {syncStatus.mode === "selfHosted" && <button
          type="button"
          onClick={onOpenSettings}
          aria-label={ES.settings.cloud.title}
          className="flex h-[28px] w-full items-center gap-2 rounded-[5px] px-2 text-[13px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          {syncStatus.state === "offline" || syncStatus.state === "paused" ? <CloudOff className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} /> : <Cloud className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />}
          <span className="min-w-0 truncate">{ES.settings.cloud.title}</span>
          <span className="ml-auto truncate text-[10px] text-[var(--text-muted)]">{ES.sync.state[syncStatus.state]}</span>
        </button>}

        <button
          type="button"
          onClick={onOpenSettings}
          className="flex h-[28px] w-full items-center gap-2 rounded-[5px] px-2 text-[13px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <Settings className="h-3.5 w-3.5" strokeWidth={1.75} />
          <span>{ES.sidebar.settings}</span>
        </button>

        <button
          type="button"
          onClick={handleToggleTheme}
          className="flex h-[28px] w-full items-center gap-2 rounded-[5px] px-2 text-[13px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          {resolvedTheme === "dark" ? (
            <>
              <Sun className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>{ES.sidebar.themeLight}</span>
            </>
          ) : (
            <>
              <Moon className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>{ES.sidebar.themeDark}</span>
            </>
          )}
        </button>
      </div>

      {/* Resize handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={ES.sidebar.resizeSidebar}
        onMouseDown={(e) => {
          e.preventDefault();
          startXRef.current = e.clientX;
          startWidthRef.current = width;
          setIsResizing(true);
        }}
        className={`absolute top-0 right-0 h-full w-1 cursor-col-resize transition-colors hover:bg-[var(--accent-blue)]/50 ${
          isResizing ? "bg-[var(--accent-blue)]" : "bg-transparent"
        }`}
      />
    </aside>
  );
}
