import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ES } from "../../../i18n/es";
import type { NoteMeta, SearchHit } from "../../../lib/types";
import { useTabsStore } from "../../../stores/tabsStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";

const mocks = vi.hoisted(() => ({
  searchVault: vi.fn(),
  searchCalendarItems: vi.fn(),
  readNote: vi.fn(),
  createNote: vi.fn(),
  getVaultTree: vi.fn(),
  listRecentNotes: vi.fn(),
  listFavorites: vi.fn(),
  listTags: vi.fn(),
}));

vi.mock("../../../lib/ipc", () => ({
  api: mocks,
}));

import { CommandPalette } from "../CommandPalette";

const RECENT_NOTES: NoteMeta[] = [
  {
    id: "01RECENT1",
    relPath: "Notas/Bienvenida.md",
    title: "Bienvenida",
    icon: "👋",
    cover: null,
    tags: [],
    favorite: false,
    fullWidth: false,
    fontStyle: "sans",
    createdAt: "2026-12-20T00:00:00Z",
    updatedAt: "2026-12-20T00:00:00Z",
  },
];

const SEARCH_HITS: SearchHit[] = [
  {
    noteId: "01CALC1",
    relPath: "Docencia/2026/Calculo I.md",
    title: "Calculo I",
    icon: "📐",
    excerpt: "Introducción al calculo diferencial",
  },
  {
    noteId: "01CALC2",
    relPath: "Docencia/2026/Calculo II.md",
    title: "Calculo II",
    icon: "📘",
    excerpt: "Integrales múltiples y series",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.searchCalendarItems.mockResolvedValue([]);
  mocks.getVaultTree.mockResolvedValue([]);
  mocks.listRecentNotes.mockResolvedValue(RECENT_NOTES);
  mocks.listFavorites.mockResolvedValue([]);
  mocks.listTags.mockResolvedValue([]);
  useWorkspaceStore.setState({
    recents: RECENT_NOTES,
    activeNote: null,
    toasts: [],
  });
  useTabsStore.setState({
    tabs: [],
    activeTabId: null,
    sidePeek: null,
  });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("CommandPalette", () => {
  it("shows recent notes when query is empty without calling searchVault", () => {
    render(<CommandPalette isOpen={true} onClose={vi.fn()} />);

    expect(screen.getByText(ES.search.recentsHeader)).toBeInTheDocument();
    expect(screen.getByText("Bienvenida")).toBeInTheDocument();
    expect(screen.getByText("Notas")).toBeInTheDocument();
    expect(mocks.searchVault).not.toHaveBeenCalled();
  });

  it("debounces searchVault(query, 20), renders SearchHit breadcrumbs, and opens selected note with ArrowDown + Enter", async () => {
    vi.useFakeTimers();
    mocks.searchVault.mockResolvedValue(SEARCH_HITS);
    const onClose = vi.fn();
    const onOpenNote = vi.fn();

    render(
      <CommandPalette
        isOpen={true}
        onClose={onClose}
        onOpenNote={onOpenNote}
      />
    );

    const input = screen.getByPlaceholderText(ES.search.placeholder);
    fireEvent.change(input, { target: { value: "calculo" } });

    expect(mocks.searchVault).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(80);
      await Promise.resolve();
    });

    expect(mocks.searchVault).toHaveBeenCalledWith("calculo", 20);
    expect(screen.getByText("Calculo I")).toBeInTheDocument();
    expect(screen.getByText("Calculo II")).toBeInTheDocument();
    expect(screen.getAllByText("Docencia / 2026")).toHaveLength(2);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onOpenNote).toHaveBeenCalledWith(
      {
        id: "01CALC2",
        relPath: "Docencia/2026/Calculo II.md",
        title: "Calculo II",
        icon: "📘",
      },
      { newTab: false }
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("opens selected hit in a new tab on Cmd+Enter", async () => {
    vi.useFakeTimers();
    mocks.searchVault.mockResolvedValue(SEARCH_HITS);
    const onClose = vi.fn();
    const onOpenNote = vi.fn();

    render(
      <CommandPalette
        isOpen={true}
        onClose={onClose}
        onOpenNote={onOpenNote}
      />
    );

    const input = screen.getByPlaceholderText(ES.search.placeholder);
    fireEvent.change(input, { target: { value: "calculo" } });

    await act(async () => {
      vi.advanceTimersByTime(80);
      await Promise.resolve();
    });

    fireEvent.keyDown(input, { key: "Enter", metaKey: true });

    expect(onOpenNote).toHaveBeenCalledWith(
      {
        id: "01CALC1",
        relPath: "Docencia/2026/Calculo I.md",
        title: "Calculo I",
        icon: "📐",
      },
      { newTab: true }
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows quick create option when there is no exact title match and hides it when an exact match exists", async () => {
    mocks.searchVault.mockResolvedValue(SEARCH_HITS);
    const onClose = vi.fn();
    const onCreatePage = vi.fn();

    render(
      <CommandPalette
        isOpen={true}
        onClose={onClose}
        onCreatePage={onCreatePage}
      />
    );

    const input = screen.getByPlaceholderText(ES.search.placeholder);
    fireEvent.change(input, { target: { value: "Calculo III" } });

    const createOption = await screen.findByText("Crear página 'Calculo III'");
    expect(createOption).toBeInTheDocument();

    fireEvent.click(createOption);
    await waitFor(() => {
      expect(onCreatePage).toHaveBeenCalledWith("Calculo III", { newTab: false });
      expect(onClose).toHaveBeenCalled();
    });

    mocks.searchVault.mockResolvedValueOnce(SEARCH_HITS);
    fireEvent.change(input, { target: { value: "Calculo I" } });

    expect(await screen.findByText("Calculo I")).toBeInTheDocument();
    expect(mocks.searchVault).toHaveBeenCalledWith("Calculo I", 20);
    expect(
      screen.queryByText("Crear página 'Calculo I'")
    ).not.toBeInTheDocument();
  });

  it("clears stale hits during debounce/in-flight search so Enter does not open previous query results", async () => {
    vi.useFakeTimers();
    let resolveSecondSearch!: (hits: SearchHit[]) => void;
    mocks.searchVault
      .mockResolvedValueOnce(SEARCH_HITS)
      .mockImplementationOnce(
        () =>
          new Promise<SearchHit[]>((resolve) => {
            resolveSecondSearch = resolve;
          })
      );

    const onClose = vi.fn();
    const onOpenNote = vi.fn();

    render(
      <CommandPalette
        isOpen={true}
        onClose={onClose}
        onOpenNote={onOpenNote}
      />
    );

    const input = screen.getByPlaceholderText(ES.search.placeholder);
    fireEvent.change(input, { target: { value: "calculo" } });

    await act(async () => {
      vi.advanceTimersByTime(80);
      await Promise.resolve();
    });
    expect(screen.getByText("Calculo I")).toBeInTheDocument();

    // Change query -> previous hits cleared immediately before debounce and while in flight
    fireEvent.change(input, { target: { value: "algebra" } });
    expect(screen.queryByText("Calculo I")).not.toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onOpenNote).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    // Advance debounce -> searchVault("algebra", 20) starts, still in-flight
    await act(async () => {
      vi.advanceTimersByTime(80);
      await Promise.resolve();
    });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onOpenNote).not.toHaveBeenCalled();

    // Resolve second search
    await act(async () => {
      resolveSecondSearch([
        {
          noteId: "01ALG1",
          relPath: "Algebra.md",
          title: "Algebra Lineal",
          icon: null,
          excerpt: "",
        },
      ]);
      await Promise.resolve();
    });

    expect(screen.getByText("Algebra Lineal")).toBeInTheDocument();
  });

  it("prevents duplicate page creation on double-Enter or double-click while creating", async () => {
    vi.useFakeTimers();
    mocks.searchVault.mockResolvedValue([]);

    let resolveCreate!: () => void;
    const onCreatePage = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveCreate = resolve;
        })
    );
    const onClose = vi.fn();

    render(
      <CommandPalette
        isOpen={true}
        onClose={onClose}
        onCreatePage={onCreatePage}
      />
    );

    const input = screen.getByPlaceholderText(ES.search.placeholder);
    fireEvent.change(input, { target: { value: "Nota Nueva" } });

    await act(async () => {
      vi.advanceTimersByTime(80);
      await Promise.resolve();
    });

    const createBtn = screen.getByRole("option", {
      name: "Crear página 'Nota Nueva'",
    });
    fireEvent.click(createBtn);
    fireEvent.click(createBtn);
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onCreatePage).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveCreate();
      await Promise.resolve();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape", () => {
    const onClose = vi.fn();
    render(<CommandPalette isOpen={true} onClose={onClose} />);

    const input = screen.getByPlaceholderText(ES.search.placeholder);
    fireEvent.keyDown(input, { key: "Escape" });

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
