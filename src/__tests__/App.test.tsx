import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ES } from "../i18n/es";
import type { AppConfig, VaultSummary } from "../lib/types";
import { useTabsStore } from "../stores/tabsStore";
import { useWorkspaceStore } from "../stores/workspaceStore";

const mocks = vi.hoisted(() => ({
  getAppConfig: vi.fn(),
  onVaultChanged: vi.fn(),
  onCalendarChanged: vi.fn(),
  onCalendarAlarmFired: vi.fn(),
  listCalendars: vi.fn(),
  listCalendarOccurrences: vi.fn(),
  listUnscheduledTasks: vi.fn(),
  listOverdueTasks: vi.fn(),
  selectOrCreateVault: vi.fn(),
  getVaultTree: vi.fn(),
  listRecentNotes: vi.fn(),
  listFavorites: vi.fn(),
  listTags: vi.fn(),
  documentDir: vi.fn(),
  join: vi.fn(),
}));

vi.mock("@tauri-apps/api/path", () => ({
  documentDir: mocks.documentDir,
  join: mocks.join,
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

vi.mock("../lib/ipc", () => ({
  api: {
    getAppConfig: mocks.getAppConfig,
    onVaultChanged: mocks.onVaultChanged,
    onCalendarChanged: mocks.onCalendarChanged,
    onCalendarAlarmFired: mocks.onCalendarAlarmFired,
    listCalendars: mocks.listCalendars,
    listCalendarOccurrences: mocks.listCalendarOccurrences,
    listUnscheduledTasks: mocks.listUnscheduledTasks,
    listOverdueTasks: mocks.listOverdueTasks,
    selectOrCreateVault: mocks.selectOrCreateVault,
    getVaultTree: mocks.getVaultTree,
    listRecentNotes: mocks.listRecentNotes,
    listFavorites: mocks.listFavorites,
    listTags: mocks.listTags,
  },
}));

import { App } from "../App";

const BASE_CONFIG: AppConfig = {
  activeVaultPath: null,
  recentVaults: [],
  theme: "light",
  sidebarCollapsed: false,
  backupRetentionDays: 14,
  backupsDir: null,
};

const SAMPLE_VAULT: VaultSummary = {
  name: "FlowNotes",
  path: "/Users/tester/FlowNotes",
  noteCount: 0,
  needsRebuild: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.onVaultChanged.mockResolvedValue(() => {});
  mocks.onCalendarChanged.mockResolvedValue(() => {});
  mocks.onCalendarAlarmFired.mockResolvedValue(() => {});
  mocks.listCalendars.mockResolvedValue({
    version: 1,
    defaultTimezone: "America/Mexico_City",
    displayTimezone: null,
    weekStartsOn: "monday",
    calendars: [],
  });
  mocks.listCalendarOccurrences.mockResolvedValue([]);
  mocks.listUnscheduledTasks.mockResolvedValue([]);
  mocks.listOverdueTasks.mockResolvedValue([]);
  mocks.getAppConfig.mockResolvedValue(BASE_CONFIG);
  mocks.selectOrCreateVault.mockResolvedValue(SAMPLE_VAULT);
  mocks.getVaultTree.mockResolvedValue([]);
  mocks.listRecentNotes.mockResolvedValue([]);
  mocks.listFavorites.mockResolvedValue([]);
  mocks.listTags.mockResolvedValue([]);
  mocks.documentDir.mockResolvedValue("/Users/tester/Documents");
  mocks.join.mockImplementation((...parts: string[]) => parts.join("/"));

  useTabsStore.setState({ tabs: [], activeTabId: null, sidePeek: null });
  useWorkspaceStore.setState({
    vault: null,
    config: BASE_CONFIG,
    tree: [],
    recents: [],
    favorites: [],
    tags: [],
    activeNote: null,
    isLoading: false,
    isSaving: false,
    isDirty: false,
    externalConflict: false,
    error: null,
    toasts: [],
  });
});

afterEach(() => {
  cleanup();
});

describe("App keyboard shortcuts", () => {
  it("ignores Cmd+Shift+C when no vault is open and opens Calendario tab once a vault is active", async () => {
    render(<App />);

    await waitFor(() => {
      expect(mocks.getAppConfig).toHaveBeenCalledTimes(1);
    });

    fireEvent.keyDown(window, {
      key: "C",
      metaKey: true,
      shiftKey: true,
    });
    expect(useTabsStore.getState().tabs).toEqual([]);
    expect(useTabsStore.getState().activeTabId).toBeNull();

    // Once a vault is active, Cmd+Shift+C opens the singleton Calendario tab.
    act(() => {
      useWorkspaceStore.setState({
        vault: SAMPLE_VAULT,
        config: { ...BASE_CONFIG, activeVaultPath: SAMPLE_VAULT.path },
      });
    });

    fireEvent.keyDown(window, {
      key: "C",
      metaKey: true,
      shiftKey: true,
    });

    const state = useTabsStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0].kind).toBe("agenda");
    expect(state.tabs[0].title).toBe(ES.tabs.calendarTitle);
    expect(state.activeTabId).toBe(state.tabs[0].id);
  });
});
