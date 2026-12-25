import { Calendar, CheckSquare, ChevronsRight, FileText, Home, Plus, X } from "lucide-react";
import { ES } from "../../i18n/es";
import { useTabsStore } from "../../stores/tabsStore";

export interface TitlebarTabsProps {
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onNewTab: () => void;
}

export function TitlebarTabs({
  sidebarCollapsed,
  onExpandSidebar,
  onNewTab,
}: TitlebarTabsProps) {
  const tabs = useTabsStore((s) => s.tabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const closeTab = useTabsStore((s) => s.closeTab);
  const activateTab = useTabsStore((s) => s.activateTab);

  return (
    <header
      className={`flex h-[38px] shrink-0 select-none items-end border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] pr-2 ${
        sidebarCollapsed ? "pl-0" : "pl-2"
      }`}
    >
      {sidebarCollapsed && (
        <>
          <div data-tauri-drag-region className="h-full w-[74px] shrink-0" />
          <button
            type="button"
            aria-label={ES.sidebar.expand}
            title={`${ES.sidebar.expand} (⌘\\)`}
            data-tauri-drag-region="false"
            onClick={onExpandSidebar}
            className="mr-1.5 mb-[6px] flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <ChevronsRight className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </>
      )}

      <div
        role="tablist"
        aria-label={ES.app.name}
        className="flow-tablist -mb-px flex min-w-0 items-end overflow-x-auto overflow-y-hidden px-2 pt-1"
      >
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const displayTitle = tab.title || ES.editor.untitled;

          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={isActive}
              aria-label={displayTitle}
              tabIndex={0}
              data-tauri-drag-region="false"
              onClick={() => activateTab(tab.id)}
              onAuxClick={(e) => {
                if (e.button === 1 && tab.closable) {
                  e.preventDefault();
                  closeTab(tab.id);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  activateTab(tab.id);
                }
              }}
              className={`group relative flex max-w-[190px] min-w-[100px] shrink-0 cursor-pointer items-center gap-1.5 px-2.5 text-[12.5px] transition-colors ${
                isActive
                  ? "z-10 h-[31px] rounded-t-[10px] border border-b-0 border-[var(--border-hairline)] bg-[var(--bg-canvas)] font-medium text-[var(--text-primary)]"
                  : "mb-[3px] h-[28px] rounded-[8px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              {isActive && ["left", "right"].map(side => (
                <svg key={side} aria-hidden="true" viewBox="0 0 8 8" className={`pointer-events-none absolute bottom-0 h-2 w-2 ${side === "left" ? "-left-2" : "-right-2 -scale-x-100"}`}>
                  <path d="M8 8H0A8 8 0 0 0 8 0Z" fill="var(--bg-canvas)" />
                  <path d="M0 8A8 8 0 0 0 8 0" fill="none" stroke="var(--border-hairline)" />
                </svg>
              ))}
              <span className="flex shrink-0 items-center text-[var(--text-secondary)]">
                {tab.kind === "agenda" ? (
                  <Calendar className="h-3.5 w-3.5" strokeWidth={1.75} />
                ) : tab.kind === "tasks" ? (
                  <CheckSquare className="h-3.5 w-3.5" strokeWidth={1.75} />
                ) : tab.kind === "home" ? (
                  <Home className="h-3.5 w-3.5" strokeWidth={1.75} />
                ) : tab.icon ? (
                  <span className="text-xs leading-none">{tab.icon}</span>
                ) : (
                  <FileText className="h-3.5 w-3.5" strokeWidth={1.75} />
                )}
              </span>

              <span className="flex-1 truncate">{displayTitle}</span>

              {tab.closable && (
                <button
                  type="button"
                  aria-label={`${ES.tabs.closeTab} ${displayTitle}`}
                  title={ES.tabs.closeTab}
                  data-tauri-drag-region="false"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.id);
                  }}
                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-opacity hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] ${
                    isActive
                      ? "opacity-80 group-hover:opacity-100"
                      : "opacity-0 group-hover:opacity-100 focus:opacity-100"
                  }`}
                >
                  <X className="h-3 w-3" strokeWidth={1.75} />
                </button>
              )}
            </div>
          );
        })}
      </div>

      <button
        type="button"
        aria-label={ES.tabs.newTab}
        title={ES.tabs.newTab}
        data-tauri-drag-region="false"
        onClick={onNewTab}
        className="mb-[5px] ml-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
      >
        <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
      </button>

      <div data-tauri-drag-region className="h-full flex-1" />
    </header>
  );
}
