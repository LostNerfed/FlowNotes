import { TasksWorkspace } from "./components/tasks/TasksWorkspace";
import { FolderPlus, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarWorkspace } from "./components/calendar/CalendarWorkspace";
import { QuickCreatePopover } from "./components/calendar/QuickCreatePopover";
import { HistoryDrawer } from "./components/editor/HistoryDrawer";
import { NotionEditor } from "./components/editor/NotionEditor";
import { HomeBaseView } from "./components/home/HomeBaseView";
import { OnboardingVaultModal } from "./components/settings/OnboardingVaultModal";
import { IntegrationsView } from "./components/settings/IntegrationsView";
import { SettingsModal } from "./components/settings/SettingsModal";
import { TrashView } from "./components/settings/TrashView";
import { CommandPalette } from "./components/shell/CommandPalette";
import { Sidebar } from "./components/shell/Sidebar";
import { SidePeekDrawer } from "./components/shell/SidePeekDrawer";
import { TitlebarTabs } from "./components/shell/TitlebarTabs";
import { ToastContainer } from "./components/shell/ToastContainer";
import { Topbar } from "./components/shell/Topbar";
import { ES } from "./i18n/es";
import { api } from "./lib/ipc";
import { stripCalendarTaskMarkers } from "./lib/markdownCodec";
import type { FontStyle, NoteMeta, TreeNode } from "./lib/types";
import { useCalendarStore } from "./stores/calendarStore";
import { useTabsStore } from "./stores/tabsStore";
import { useThemeStore } from "./stores/themeStore";
import { useWorkspaceStore } from "./stores/workspaceStore";
import { useSyncStore } from "./stores/syncStore";

type UtilitySlot = "trash" | "integrations" | "settings" | null;

export function App() {
  const vault = useWorkspaceStore((s) => s.vault);
  const vaultEpoch = useWorkspaceStore((s) => s.vaultEpoch);
  const config = useWorkspaceStore((s) => s.config);
  const tree = useWorkspaceStore((s) => s.tree);
  const recents = useWorkspaceStore((s) => s.recents);
  const favorites = useWorkspaceStore((s) => s.favorites);
  const activeNote = useWorkspaceStore((s) => s.activeNote);
  const isLoading = useWorkspaceStore((s) => s.isLoading);

  const loadConfig = useWorkspaceStore((s) => s.loadConfig);
  const updateConfig = useWorkspaceStore((s) => s.updateConfig);
  const openVault = useWorkspaceStore((s) => s.openVault);
  const openNote = useWorkspaceStore((s) => s.openNote);
  const createNote = useWorkspaceStore((s) => s.createNote);
  const createFolder = useWorkspaceStore((s) => s.createFolder);
  const renameNode = useWorkspaceStore((s) => s.renameNode);
  const moveNode = useWorkspaceStore((s) => s.moveNode);
  const moveToTrash = useWorkspaceStore((s) => s.moveToTrash);
  const updateActiveNoteDraft = useWorkspaceStore((s) => s.updateActiveNoteDraft);
  const saveActiveNote = useWorkspaceStore((s) => s.saveActiveNote);

  const tabs = useTabsStore((s) => s.tabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const sidePeek = useTabsStore((s) => s.sidePeek);
  const quickCreate = useCalendarStore((s) => s.quickCreate);
  const closeQuickCreate = useCalendarStore((s) => s.closeQuickCreate);
  const openHome = useTabsStore((s) => s.openHome);
  const openTab = useTabsStore((s) => s.openTab);
  const closeTab = useTabsStore((s) => s.closeTab);
  const activateTabByIndex = useTabsStore((s) => s.activateTabByIndex);
  const updateTabForNoteRename = useTabsStore((s) => s.updateTabForNoteRename);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [isBootstrapped, setIsBootstrapped] = useState(false);
  const [isVaultPickerOpen, setIsVaultPickerOpen] = useState(false);

  // Slots wired for Task 9 modals/drawers
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [utilitySlot, setUtilitySlot] = useState<UtilitySlot>(null);

  // Folder creation modal (avoids window.prompt which is unsupported in Tauri WKWebView)
  const [folderPromptParent, setFolderPromptParent] = useState<string | null>(
    null
  );
  const [folderNameDraft, setFolderNameDraft] = useState("");
  const [revealedFolderPath, setRevealedFolderPath] = useState<{
    relPath: string;
    seq: number;
  } | null>(null);

  const activeTab = useMemo(
    () => (activeTabId ? tabs.find((t) => t.id === activeTabId) ?? null : null),
    [tabs, activeTabId]
  );

  // Bootstrap theme listener, app config, and initial vault
  useEffect(() => {
    const cleanupThemeListener = useThemeStore.getState().initSystemListener();
    let cancelled = false;

    (async () => {
      const loadedConfig = await loadConfig();
      if (cancelled) return;

      if (loadedConfig) {
        useThemeStore.getState().hydrateFromConfig(loadedConfig.theme);
        setSidebarCollapsed(loadedConfig.sidebarCollapsed);
        if (loadedConfig.activeVaultPath) {
          await openVault(loadedConfig.activeVaultPath);
        }
      }
      if (!cancelled) {
        setIsBootstrapped(true);
      }
    })();

    return () => {
      cancelled = true;
      cleanupThemeListener();
    };
  }, [loadConfig, openVault]);

  useEffect(() => {
    const sync = useSyncStore.getState();
    sync.bindVault(vault?.path ?? null, vaultEpoch);
    if (vault?.path) void sync.refreshStatus();
  }, [vault?.path, vaultEpoch]);

  useEffect(() => {
    if (typeof api.onSyncStatus !== "function") return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void api.onSyncStatus((status) => {
      if (!cancelled) useSyncStore.getState().handleStatusEvent(status);
    }).then((dispose) => {
      if (cancelled) dispose();
      else unlisten = dispose;
    }).catch(() => {});
    return () => { cancelled = true; unlisten?.(); };
  }, []);

  // Listen to backend file-watcher vault://changed events
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    api
      .onVaultChanged((events) => {
        void useWorkspaceStore.getState().handleVaultChanged(events);
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // Running outside Tauri runtime (e.g. unit tests)
      });

    return () => {
      cancelled = true;
      if (unlisten) {
        unlisten();
      }
    };
  }, []);

  // Listen to backend calendar://changed events
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    api
      .onCalendarChanged((event) => {
        void useCalendarStore.getState().handleCalendarChanged(event);
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // Running outside Tauri runtime (e.g. unit tests)
      });

    return () => {
      cancelled = true;
      if (unlisten) {
        unlisten();
      }
    };
  }, []);

  // Listen to backend calendar://alarm-fired events with interactive "Ver" toast
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    api
      .onCalendarAlarmFired((event) => {
        useWorkspaceStore
          .getState()
          .addToast(
            `${ES.calendar.toast.alarmPrefix}: ${event.summary}`,
            "info",
            {
              label: ES.calendar.toast.alarmViewAction,
              onClick: () => {
                useTabsStore.getState().openCalendarSidePeek(event.uid, {
                  occurrenceStart: event.occurrenceStart,
                  title: event.summary,
                });
              },
            }
          );
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // Running outside Tauri runtime (e.g. unit tests)
      });

    return () => {
      cancelled = true;
      if (unlisten) {
        unlisten();
      }
    };
  }, []);

  // Synchronize active note whenever active tab changes to a note tab
  useEffect(() => {
    if (!activeTab || activeTab.kind !== "note" || !activeTab.noteId) return;
    if (activeNote?.meta.id === activeTab.noteId) return;
    void openNote(activeTab.noteId);
  }, [activeTab?.id, activeTab?.kind, activeTab?.noteId, activeNote?.meta.id, openNote]);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      void updateConfig({ sidebarCollapsed: next });
      return next;
    });
  }, [updateConfig]);

  const handleCreateNote = useCallback(
    async (
      parentRelPath: string,
      title: string = ES.editor.untitled,
      options?: { newTab?: boolean }
    ) => {
      const created = await createNote(parentRelPath, title);
      if (!created) return;
      openTab({
        kind: "note",
        noteId: created.meta.id,
        relPath: created.meta.relPath,
        title: created.meta.title,
        icon: created.meta.icon,
        inNewTab: options?.newTab,
      });
    },
    [createNote, openTab]
  );

  const handleOpenCalendar = useCallback(
    (options?: { newTab?: boolean }) => {
      openTab({
        kind: "agenda",
        title: ES.tabs.calendarTitle,
        closable: true,
        inNewTab: options?.newTab,
      });
    },
    [openTab]
  );

  const handleOpenTasks = useCallback((options?: { newTab?: boolean }) => {
    openTab({ kind: "tasks", title: ES.tabs.tasksTitle, inNewTab: options?.newTab });
  }, [openTab]);

  // Global keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (isVaultPickerOpen && vault) {
          setIsVaultPickerOpen(false);
          return;
        }
        if (folderPromptParent !== null) {
          setFolderPromptParent(null);
          return;
        }
        if (isSearchOpen) {
          setIsSearchOpen(false);
          return;
        }
        if (utilitySlot !== null) {
          setUtilitySlot(null);
          return;
        }
        if (isHistoryOpen) {
          setIsHistoryOpen(false);
          return;
        }
      }

      const isMod = event.metaKey || event.ctrlKey;
      if (!isMod) return;

      if (event.key === "\\") {
        event.preventDefault();
        toggleSidebar();
        return;
      }

      const lower = event.key.toLowerCase();
      if (event.shiftKey && lower === "c") {
        event.preventDefault();
        if (!vault) return;
        handleOpenCalendar();
        return;
      }

      if (event.shiftKey && lower === "t") {
        event.preventDefault();
        if (vault) handleOpenTasks();
        return;
      }
      if (!event.shiftKey && lower === "t") {
        event.preventDefault();
        if (!vault) return;
        void handleCreateNote("", ES.editor.untitled, { newTab: true });
        return;
      }

      if (lower === "w") {
        event.preventDefault();
        const currentActiveTabId = useTabsStore.getState().activeTabId;
        if (currentActiveTabId) {
          closeTab(currentActiveTabId);
        }
        return;
      }

      if (lower === "k") {
        event.preventDefault();
        if (!vault) return;
        setIsSearchOpen((prev) => !prev);
        return;
      }

      if (/^[1-9]$/.test(event.key)) {
        event.preventDefault();
        activateTabByIndex(Number(event.key) - 1);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    toggleSidebar,
    handleOpenCalendar,
    handleOpenTasks,
    handleCreateNote,
    closeTab,
    activateTabByIndex,
    isVaultPickerOpen,
    vault,
    folderPromptParent,
    isSearchOpen,
    utilitySlot,
    isHistoryOpen,
  ]);

  const handleOpenNote = useCallback(
    async (
      target: {
        id: string | null;
        relPath: string;
        title?: string;
        name?: string;
        icon: string | null;
      },
      options?: { newTab?: boolean }
    ) => {
      if (!target.id) return;
      const title = target.title ?? target.name ?? ES.editor.untitled;
      const prevActiveTabId = useTabsStore.getState().activeTabId;
      const nextTabId = openTab({
        kind: "note",
        noteId: target.id,
        relPath: target.relPath,
        title,
        icon: target.icon,
        inNewTab: options?.newTab,
      });
      if (
        prevActiveTabId === nextTabId &&
        useWorkspaceStore.getState().activeNote?.meta.id !== target.id &&
        !useWorkspaceStore.getState().isLoading
      ) {
        await openNote(target.id);
      }
    },
    [openTab, openNote]
  );

  const syncFolderTabsRelPath = useCallback(
    (oldFolderRelPath: string, newFolderRelPath: string) => {
      const prefix = `${oldFolderRelPath}/`;
      for (const tab of useTabsStore.getState().tabs) {
        if (
          tab.kind === "note" &&
          tab.noteId &&
          tab.relPath &&
          tab.relPath.startsWith(prefix)
        ) {
          const updatedRel = `${newFolderRelPath}/${tab.relPath.slice(prefix.length)}`;
          updateTabForNoteRename(tab.noteId, tab.title, updatedRel);
        }
      }
    },
    [updateTabForNoteRename]
  );

  const handleRenameNode = useCallback(
    async (node: TreeNode, newName: string) => {
      const result = await renameNode(node.relPath, newName, true);
      if (!result) return;
      if (!node.isFolder && node.id) {
        updateTabForNoteRename(
          node.id,
          result.updatedTitle,
          result.updatedRelPath
        );
      } else if (node.isFolder) {
        syncFolderTabsRelPath(node.relPath, result.updatedRelPath);
      }
    },
    [renameNode, updateTabForNoteRename, syncFolderTabsRelPath]
  );

  const handleDuplicateNode = useCallback(
    async (node: TreeNode) => {
      if (node.isFolder || !node.id) return;
      try {
        const original = await api.readNote(node.id);
        const lastSlash = node.relPath.lastIndexOf("/");
        const parentRelPath =
          lastSlash === -1 ? "" : node.relPath.slice(0, lastSlash);
        const copyTitle = `${original.meta.title || ES.editor.untitled} (${ES.common.copySuffix})`;
        const created = await api.createNote(parentRelPath, copyTitle);
        await api.saveNote({
          noteId: created.meta.id,
          relPath: created.meta.relPath,
          title: created.meta.title,
          icon: original.meta.icon,
          cover: original.meta.cover,
          tags: original.meta.tags,
          favorite: false,
          fullWidth: original.meta.fullWidth,
          fontStyle: original.meta.fontStyle,
          body: stripCalendarTaskMarkers(original.body),
          forceSnapshot: false,
        });
        await useWorkspaceStore.getState().refreshSidebar();
        await handleOpenNote({
          id: created.meta.id,
          relPath: created.meta.relPath,
          title: created.meta.title,
          icon: original.meta.icon,
        });
      } catch {
        useWorkspaceStore.getState().addToast(ES.errors.generic, "error");
      }
    },
    [handleOpenNote]
  );

  const closeTabsMatchingNode = useCallback(
    (kind: "note" | "folder", relPath: string, noteId?: string | null) => {
      const currentTabs = useTabsStore.getState().tabs;
      for (const tab of currentTabs) {
        if (tab.kind !== "note" || !tab.closable) continue;
        if (kind === "note") {
          if (
            (noteId && tab.noteId === noteId) ||
            tab.relPath === relPath
          ) {
            closeTab(tab.id);
          }
        } else if (
          tab.relPath &&
          (tab.relPath === relPath || tab.relPath.startsWith(`${relPath}/`))
        ) {
          closeTab(tab.id);
        }
      }
    },
    [closeTab]
  );

  const handleMoveToTrashNode = useCallback(
    async (node: TreeNode) => {
      const kind = node.isFolder ? "folder" : "note";
      const target = node.isFolder ? node.relPath : (node.id ?? node.relPath);
      const entry = await moveToTrash(kind, target);
      if (entry) {
        closeTabsMatchingNode(kind, node.relPath, node.id);
      }
    },
    [moveToTrash, closeTabsMatchingNode]
  );

  const handleMoveNode = useCallback(
    async (relPath: string, newParentRelPath: string) => {
      const result = await moveNode(relPath, newParentRelPath, true);
      if (!result) return;
      if (!result.node.isFolder && result.node.id) {
        updateTabForNoteRename(
          result.node.id,
          result.node.name,
          result.node.relPath
        );
      } else if (result.node.isFolder) {
        syncFolderTabsRelPath(relPath, result.node.relPath);
      }
    },
    [moveNode, updateTabForNoteRename, syncFolderTabsRelPath]
  );

  const handleNavigateHome = useCallback(() => {
    openHome();
  }, [openHome]);

  const handleToggleFavorite = useCallback(async () => {
    if (!activeNote) return;
    updateActiveNoteDraft({ favorite: !activeNote.meta.favorite });
    await saveActiveNote();
  }, [activeNote, updateActiveNoteDraft, saveActiveNote]);

  const handleChangeFontStyle = useCallback(
    async (fontStyle: FontStyle) => {
      if (!activeNote) return;
      updateActiveNoteDraft({ fontStyle });
      await saveActiveNote();
    },
    [activeNote, updateActiveNoteDraft, saveActiveNote]
  );

  const handleToggleFullWidth = useCallback(async () => {
    if (!activeNote) return;
    updateActiveNoteDraft({ fullWidth: !activeNote.meta.fullWidth });
    await saveActiveNote();
  }, [activeNote, updateActiveNoteDraft, saveActiveNote]);

  const handleExportMarkdown = useCallback(() => {
    if (!activeNote) return;
    const title = activeNote.meta.title || ES.editor.untitled;
    const content = activeNote.body.trimStart().startsWith(`# ${title}`)
      ? activeNote.body
      : `# ${title}\n\n${activeNote.body}`;
    const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${title.replace(/[\\/:*?"<>|]/g, "-")}.md`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }, [activeNote]);

  const handleMoveActiveNoteToTrash = useCallback(async () => {
    if (!activeNote) return;
    const { id, relPath } = activeNote.meta;
    const entry = await moveToTrash("note", id);
    if (entry) {
      closeTabsMatchingNode("note", relPath, id);
    }
  }, [activeNote, moveToTrash, closeTabsMatchingNode]);

  const handleSelectVault = useCallback(
    async (path: string): Promise<boolean> => {
      const opened = await openVault(path);
      if (!opened) return false;
      useTabsStore.getState().resetForVaultChange();
      useCalendarStore.getState().resetForVaultChange();
      await loadConfig();
      setIsVaultPickerOpen(false);
      return true;
    },
    [openVault, loadConfig]
  );

  const handleSubmitNewFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = folderNameDraft.trim();
    if (!trimmed || folderPromptParent === null) return;
    const parent = folderPromptParent;
    setFolderPromptParent(null);
    setFolderNameDraft("");
    await createFolder(parent, trimmed);
  };

  const needsOnboarding =
    isVaultPickerOpen ||
    (isBootstrapped && (!config?.activeVaultPath || !vault));

  const vaultName = vault?.name ?? ES.app.name;
  const currentNoteForTab =
    activeTab?.kind === "note" &&
    activeNote &&
    activeNote.meta.id === activeTab.noteId
      ? activeNote
      : null;

  return (
    <div className="flex h-screen w-screen flex-row overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <Sidebar
        collapsed={sidebarCollapsed}
        vaultName={vaultName}
        tree={tree}
        favorites={favorites}
        activeNoteId={currentNoteForTab?.meta.id ?? null}
        activeRelPath={currentNoteForTab?.meta.relPath ?? null}
        revealedFolderPath={revealedFolderPath}
        isHomeActive={!activeTab}
        isTasksActive={activeTab?.kind === "tasks"}
        onOpenTasks={handleOpenTasks}
        isCalendarActive={activeTab?.kind === "agenda"}
        onToggleCollapse={toggleSidebar}
        onOpenSearch={() => setIsSearchOpen(true)}
        onOpenHome={handleNavigateHome}
        onOpenCalendar={handleOpenCalendar}
        onOpenNoteByMeta={(note: NoteMeta, opts) =>
          void handleOpenNote(note, opts)
        }
        onOpenNoteByNode={(node: TreeNode, opts) =>
          void handleOpenNote(node, opts)
        }
        onCreateNote={(parentRelPath) => void handleCreateNote(parentRelPath)}
        onCreateFolder={(parentRelPath) => {
          setFolderPromptParent(parentRelPath);
          setFolderNameDraft("");
        }}
        onRenameNode={(node, newName) => void handleRenameNode(node, newName)}
        onDuplicateNode={(node) => void handleDuplicateNode(node)}
        onMoveToTrash={(node) => void handleMoveToTrashNode(node)}
        onMoveNode={(relPath, newParent) =>
          void handleMoveNode(relPath, newParent)
        }
        onOpenTrash={() => setUtilitySlot("trash")}
        onOpenIntegrations={() => setUtilitySlot("integrations")}
        onOpenSettings={() => setUtilitySlot("settings")}
        onPersistTheme={(mode) => {
          void updateConfig({ theme: mode });
        }}
      />

      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
        <TitlebarTabs
          sidebarCollapsed={sidebarCollapsed}
          onExpandSidebar={toggleSidebar}
          onNewTab={() =>
            void handleCreateNote("", ES.editor.untitled, { newTab: true })
          }
        />

        {activeTab?.kind === "note" && (
          <Topbar
            activeTabKind={activeTab.kind}
            activeNote={currentNoteForTab}
            onNavigateHome={handleNavigateHome}
            onSelectFolder={(folderRelPath) => {
              if (sidebarCollapsed) {
                setSidebarCollapsed(false);
                void updateConfig({ sidebarCollapsed: false });
              }
              setRevealedFolderPath((prev) => ({
                relPath: folderRelPath,
                seq: (prev?.seq ?? 0) + 1,
              }));
            }}
            onToggleFavorite={() => void handleToggleFavorite()}
            onOpenHistory={() => setIsHistoryOpen(true)}
            onChangeFontStyle={(font) => void handleChangeFontStyle(font)}
            onToggleFullWidth={() => void handleToggleFullWidth()}
            onExportMarkdown={handleExportMarkdown}
            onMoveToTrash={() => void handleMoveActiveNoteToTrash()}
          />
        )}

        <div className="min-h-0 flex-1 overflow-hidden">
          {!isBootstrapped ? (
            <div className="flex h-full items-center justify-center text-[13.5px] text-[var(--text-secondary)]">
              {ES.app.loading}
            </div>
          ) : !activeTab ? (
            <HomeBaseView
              vaultName={vaultName}
              recents={recents}
              favorites={favorites}
              onCreateNote={() => void handleCreateNote("")}
              onOpenNote={(note, opts) => void handleOpenNote(note, opts)}
              onOpenCalendar={() => handleOpenCalendar()}
              onOpenQuickCreate={() => useCalendarStore.getState().openQuickCreate()}
            />
          ) : activeTab.kind === "tasks" ? (
            <TasksWorkspace key={activeTab.id} />
          ) : activeTab.kind === "agenda" ? (
            <CalendarWorkspace
              onOpenSettings={() => setUtilitySlot("settings")}
              shortcutsDisabled={
                needsOnboarding ||
                folderPromptParent !== null ||
                isSearchOpen ||
                utilitySlot !== null ||
                isHistoryOpen ||
                sidePeek !== null
              }
            />
          ) : activeTab.kind === "note" ? (
            currentNoteForTab ? (
              <NotionEditor
                note={currentNoteForTab}
                onOpenTrash={() => setUtilitySlot("trash")}
              />
            ) : (
              <div className="flex h-full items-center justify-center text-[13.5px] text-[var(--text-secondary)]">
                {isLoading ? ES.app.loading : ES.errors.fileReadFailed}
              </div>
            )
          ) : null}
        </div>
      </main>

      {/* Side Peek Drawer */}
      <SidePeekDrawer
        escapeDisabled={
          needsOnboarding ||
          folderPromptParent !== null ||
          isSearchOpen ||
          utilitySlot !== null ||
          isHistoryOpen ||
          quickCreate.isOpen
        }
      />

      {/* Quick create popover when outside Calendar tab (e.g. from HomeBaseView) */}
      {activeTab?.kind !== "agenda" && (
        <QuickCreatePopover
          isOpen={quickCreate.isOpen}
          onClose={closeQuickCreate}
          initialKind={quickCreate.defaultKind}
          initialDate={quickCreate.date}
          initialStartTime={quickCreate.startTime}
          initialEndTime={quickCreate.endTime}
          initialAllDay={quickCreate.allDay}
          initialRelatedToUid={quickCreate.relatedToUid}
          initialSourceNoteId={quickCreate.sourceNoteId}
          escapeDisabled={
            needsOnboarding ||
            folderPromptParent !== null ||
            isSearchOpen ||
            utilitySlot !== null ||
            isHistoryOpen
          }
        />
      )}

      {/* Folder Creation Modal */}
      {folderPromptParent !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={ES.sidebar.newFolder}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
        >
          <form
            onSubmit={handleSubmitNewFolder}
            className="w-full max-w-[360px] rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text-primary)]">
                <FolderPlus className="h-4 w-4 text-[var(--text-secondary)]" />
                <span>
                  {folderPromptParent
                    ? ES.sidebar.newSubfolder
                    : ES.sidebar.newFolder}
                </span>
              </span>
              <button
                type="button"
                aria-label={ES.common.close}
                onClick={() => setFolderPromptParent(null)}
                className="flex h-6 w-6 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <input
              type="text"
              autoFocus
              value={folderNameDraft}
              onChange={(e) => setFolderNameDraft(e.target.value)}
              placeholder={ES.sidebar.folderNamePlaceholder}
              className="mt-3 h-9 w-full rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-[13.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setFolderPromptParent(null)}
                className="h-8 rounded-[6px] px-3 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                {ES.common.cancel}
              </button>
              <button
                type="submit"
                disabled={!folderNameDraft.trim()}
                className="h-8 rounded-[6px] bg-[var(--accent-blue)] px-3 text-[13px] font-medium text-white disabled:opacity-50"
              >
                {ES.sidebar.createFolderAction}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Search palette */}
      <CommandPalette
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
        recents={recents}
        onOpenNote={(target, opts) => void handleOpenNote(target, opts)}
        onOpenCalendarItem={(hit) =>
          useTabsStore.getState().openCalendarSidePeek(hit.uid, {
            title: hit.summary,
          })
        }
        onCreatePage={(title, opts) => handleCreateNote("", title, opts)}
      />

      {/* Utility views */}
      <TrashView
        isOpen={utilitySlot === "trash"}
        onClose={() => setUtilitySlot(null)}
      />
      <IntegrationsView
        isOpen={utilitySlot === "integrations"}
        onClose={() => setUtilitySlot(null)}
      />
      <SettingsModal
        isOpen={utilitySlot === "settings"}
        onClose={() => setUtilitySlot(null)}
      />

      {/* Note version history drawer */}
      <HistoryDrawer
        isOpen={isHistoryOpen}
        onClose={() => setIsHistoryOpen(false)}
        noteId={currentNoteForTab?.meta.id ?? null}
        noteTitle={currentNoteForTab?.meta.title ?? null}
      />

      {/* Onboarding / Vault selector modal */}
      <OnboardingVaultModal
        isOpen={needsOnboarding}
        canDismiss={Boolean(vault)}
        onClose={() => setIsVaultPickerOpen(false)}
        onSelectVault={handleSelectVault}
      />

      {/* Toasts */}
      <ToastContainer />
    </div>
  );
}

export default App;
