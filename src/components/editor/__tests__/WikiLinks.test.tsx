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
import type {
  BacklinkHit,
  NoteDocument,
  NoteMeta,
  SearchHit,
  TagDef,
  TreeNode,
} from "../../../lib/types";
import { useTabsStore } from "../../../stores/tabsStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";

const mocks = vi.hoisted(() => ({
  saveNote: vi.fn(),
  saveAsset: vi.fn(),
  readNote: vi.fn(),
  createNote: vi.fn(),
  createFolder: vi.fn(),
  getVaultTree: vi.fn(),
  listRecentNotes: vi.fn(),
  listFavorites: vi.fn(),
  listTags: vi.fn(),
  searchVault: vi.fn(),
  getBacklinks: vi.fn(),
  resolveVaultAssetUrl: vi.fn((src: string) => src),
}));

vi.mock("../../../lib/ipc", () => ({
  api: {
    saveNote: mocks.saveNote,
    saveAsset: mocks.saveAsset,
    readNote: mocks.readNote,
    createNote: mocks.createNote,
    createFolder: mocks.createFolder,
    getVaultTree: mocks.getVaultTree,
    listRecentNotes: mocks.listRecentNotes,
    listFavorites: mocks.listFavorites,
    listTags: mocks.listTags,
    searchVault: mocks.searchVault,
    getBacklinks: mocks.getBacklinks,
  },
  resolveVaultAssetUrl: mocks.resolveVaultAssetUrl,
}));

import { BacklinksPanel } from "../BacklinksPanel";
import { NotionEditor } from "../NotionEditor";
import { WIKI_LINK_PLUGIN_KEY } from "../WikiLinkSuggestion";

const SAMPLE_TAGS: TagDef[] = [];

const SAMPLE_TREE: TreeNode[] = [
  {
    id: "01CLASE02",
    name: "Clase 02",
    relPath: "Clase 02.md",
    isFolder: false,
    icon: "📗",
    favorite: false,
    children: [],
  },
  {
    id: null,
    name: "Notas",
    relPath: "Notas",
    isFolder: true,
    icon: null,
    favorite: false,
    children: [
      {
        id: "01NOTE1",
        name: "Clase 01",
        relPath: "Notas/Clase 01.md",
        isFolder: false,
        icon: "📘",
        favorite: false,
        children: [],
      },
      {
        id: "01DERIV",
        name: "Clase 04: Derivadas",
        relPath: "Notas/Clase 04 - Derivadas.md",
        isFolder: false,
        icon: null,
        favorite: false,
        children: [],
      },
    ],
  },
  {
    id: null,
    name: "Matematicas",
    relPath: "Matematicas",
    isFolder: true,
    icon: null,
    favorite: false,
    children: [
      {
        id: "01MATRES",
        name: "Resumen",
        relPath: "Matematicas/Resumen.md",
        isFolder: false,
        icon: "🧮",
        favorite: false,
        children: [],
      },
    ],
  },
  {
    id: null,
    name: "Historia",
    relPath: "Historia",
    isFolder: true,
    icon: null,
    favorite: false,
    children: [
      {
        id: "01HISRES",
        name: "Resumen",
        relPath: "Historia/Resumen.md",
        isFolder: false,
        icon: "🏛️",
        favorite: false,
        children: [],
      },
    ],
  },
];

function makeNote(overrides?: Partial<NoteMeta> & { body?: string }): NoteDocument {
  const { body = "", ...metaOverrides } = overrides ?? {};
  return {
    meta: {
      id: "01NOTE1",
      relPath: "Notas/Clase 01.md",
      title: "Clase 01",
      icon: "📘",
      cover: null,
      tags: [],
      favorite: false,
      fullWidth: false,
      fontStyle: "sans",
      createdAt: "2026-12-20T00:00:00Z",
      updatedAt: "2026-12-20T00:00:00Z",
      ...metaOverrides,
    },
    body,
  };
}

function installDomGeometryMocks() {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () =>
      ({
        length: 0,
        item: () => null,
        [Symbol.iterator]: function* () {},
      }) as DOMRectList;
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  }
  if (!HTMLElement.prototype.scrollIntoView) {
    HTMLElement.prototype.scrollIntoView = () => {};
  }
  if (!document.elementFromPoint) {
    document.elementFromPoint = () => null;
  }
}

beforeEach(() => {
  installDomGeometryMocks();
  vi.clearAllMocks();

  const note = makeNote();
  mocks.getVaultTree.mockResolvedValue(SAMPLE_TREE);
  mocks.listRecentNotes.mockResolvedValue([]);
  mocks.listFavorites.mockResolvedValue([]);
  mocks.listTags.mockResolvedValue(SAMPLE_TAGS);
  mocks.searchVault.mockResolvedValue([]);
  mocks.getBacklinks.mockResolvedValue([]);
  mocks.readNote.mockImplementation(async (noteId: string) =>
    makeNote({ id: noteId, title: `Nota ${noteId}`, relPath: `${noteId}.md` })
  );
  mocks.saveNote.mockImplementation(async (input) => ({
    note: {
      meta: {
        ...note.meta,
        id: input.noteId,
        relPath: input.relPath,
        title: input.title,
        updatedAt: "2026-12-20T01:00:00Z",
      },
      body: input.body,
    },
    calendarSyncPatches: [],
  }));
  mocks.createNote.mockImplementation(async (parent: string, title: string) =>
    makeNote({
      id: `01NEW_${title.replace(/\s+/g, "_")}`,
      relPath: parent ? `${parent}/${title}.md` : `${title}.md`,
      title,
      icon: null,
      body: "",
    })
  );
  mocks.createFolder.mockImplementation(
    async (parent: string, name: string): Promise<TreeNode> => ({
      id: null,
      name,
      relPath: parent ? `${parent}/${name}` : name,
      isFolder: true,
      icon: null,
      favorite: false,
      children: [],
    })
  );

  useWorkspaceStore.setState({
    vault: {
      name: "Mi Vault",
      path: "/tmp/vault",
      noteCount: 5,
      needsRebuild: false,
    },
    tree: SAMPLE_TREE,
    recents: [],
    favorites: [],
    tags: SAMPLE_TAGS,
    activeNote: note,
    isLoading: false,
    isSaving: false,
    isDirty: false,
    externalConflict: false,
    error: null,
    toasts: [],
  });

  useTabsStore.setState({
    tabs: [
      {
        id: "tab-note-1",
        kind: "note",
        title: note.meta.title,
        closable: true,
        noteId: note.meta.id,
        relPath: note.meta.relPath,
        icon: note.meta.icon,
      },
    ],
    activeTabId: "tab-note-1",
    sidePeek: null,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("WikiLinkSuggestion + WikiLinkNode", () => {
  it("triggers on '[[' after text, filters live via searchVault/tree, and inserts homonym folder-qualified target", async () => {
    const searchHits: SearchHit[] = [
      {
        noteId: "01MATRES",
        relPath: "Matematicas/Resumen.md",
        title: "Resumen",
        icon: "🧮",
        excerpt: "",
      },
      {
        noteId: "01HISRES",
        relPath: "Historia/Resumen.md",
        title: "Resumen",
        icon: "🏛️",
        excerpt: "",
      },
    ];
    mocks.searchVault.mockResolvedValue(searchHits);

    const note = makeNote({ body: "" });
    useWorkspaceStore.setState({ activeNote: note });

    const { container } = render(<NotionEditor note={note} />);

    await waitFor(() => {
      expect(container.querySelector(".ProseMirror")).toBeInTheDocument();
    });

    const editor = (
      container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;

    await act(async () => {
      editor.commands.focus("start");
      editor.commands.insertContent("Ver:[[Resu");
    });

    const listbox = await screen.findByRole("listbox", {
      name: ES.editor.wikiLink.menuLabel,
    });
    expect(listbox).toBeInTheDocument();
    expect(mocks.searchVault).toHaveBeenCalledWith("Resu", 15);

    const matOption = await screen.findByRole("option", {
      name: /Matematicas/i,
    });

    await act(async () => {
      fireEvent.click(matOption);
    });

    await waitFor(() => {
      const chip = container.querySelector('[data-type="wiki-link"]');
      expect(chip).toBeInTheDocument();
      expect(chip).toHaveAttribute("data-target", "Matematicas/Resumen");
    });

    expect(
      screen.queryByRole("listbox", { name: ES.editor.wikiLink.menuLabel })
    ).not.toBeInTheDocument();
    expect(useWorkspaceStore.getState().activeNote?.body).toContain(
      "[[Matematicas/Resumen]]"
    );
  });

  it("preserves alias when sanitized filename differs from title (Decision 1.A)", async () => {
    mocks.searchVault.mockResolvedValue([
      {
        noteId: "01DERIV",
        relPath: "Notas/Clase 04 - Derivadas.md",
        title: "Clase 04: Derivadas",
        icon: null,
        excerpt: "",
      },
    ]);

    const note = makeNote({ body: "" });
    useWorkspaceStore.setState({ activeNote: note });

    const { container } = render(<NotionEditor note={note} />);
    await waitFor(() => {
      expect(container.querySelector(".ProseMirror")).toBeInTheDocument();
    });

    const editor = (
      container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;

    await act(async () => {
      editor.commands.focus("start");
      editor.commands.insertContent("[[Clase 04");
    });

    const option = await screen.findByRole("option", {
      name: /Clase 04: Derivadas/i,
    });

    await act(async () => {
      fireEvent.click(option);
    });

    await waitFor(() => {
      const chip = container.querySelector('[data-type="wiki-link"]');
      expect(chip).toBeInTheDocument();
      expect(chip).toHaveAttribute("data-target", "Clase 04 - Derivadas");
      expect(chip).toHaveAttribute("data-alias", "Clase 04: Derivadas");
    });

    expect(useWorkspaceStore.getState().activeNote?.body).toContain(
      "[[Clase 04 - Derivadas|Clase 04: Derivadas]]"
    );
  });

  it("offers 'Crear nueva página' when no exact match exists, creates note and inserts wikiLink", async () => {
    mocks.searchVault.mockResolvedValue([]);
    const note = makeNote({ body: "" });
    useWorkspaceStore.setState({ activeNote: note });

    const { container } = render(<NotionEditor note={note} />);
    await waitFor(() => {
      expect(container.querySelector(".ProseMirror")).toBeInTheDocument();
    });

    const editor = (
      container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;

    await act(async () => {
      editor.commands.focus("start");
      editor.commands.insertContent("[[Nueva Idea");
    });

    const createOption = await screen.findByRole("option", {
      name: /Crear nueva página 'Nueva Idea'/i,
    });

    await act(async () => {
      fireEvent.click(createOption);
    });

    await waitFor(() => {
      expect(mocks.createNote).toHaveBeenCalledWith("", "Nueva Idea");
      const chip = container.querySelector('[data-type="wiki-link"]');
      expect(chip).toBeInTheDocument();
      expect(chip).toHaveAttribute("data-target", "Nueva Idea");
    });

    expect(useWorkspaceStore.getState().activeNote?.body).toContain(
      "[[Nueva Idea]]"
    );
  });

  it("dismisses WikiLinkSuggestion via outside click and exits suggestion plugin state", async () => {
    const note = makeNote({ body: "" });
    useWorkspaceStore.setState({ activeNote: note });

    const { container } = render(<NotionEditor note={note} />);
    await waitFor(() => {
      expect(container.querySelector(".ProseMirror")).toBeInTheDocument();
    });

    const editor = (
      container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;

    await act(async () => {
      editor.commands.focus("start");
      editor.commands.insertContent("[[Clase");
    });

    await screen.findByRole("listbox", {
      name: ES.editor.wikiLink.menuLabel,
    });
    expect(WIKI_LINK_PLUGIN_KEY.getState(editor.view.state)?.active).toBe(true);

    await act(async () => {
      fireEvent.mouseDown(document.body);
    });

    expect(
      screen.queryByRole("listbox", { name: ES.editor.wikiLink.menuLabel })
    ).not.toBeInTheDocument();
    expect(WIKI_LINK_PLUGIN_KEY.getState(editor.view.state)?.active).toBe(false);
  });

  it("navigates on WikiLink click, opens new tab on Cmd+Click (stripping #heading), and creates missing note", async () => {
    const openTabSpy = vi.spyOn(useTabsStore.getState(), "openTab");
    const note = makeNote({
      body: "Ir a [[Clase 02#Introducción]] o [[Página Inexistente]]",
    });
    useWorkspaceStore.setState({ activeNote: note });

    const { container } = render(<NotionEditor note={note} />);

    await waitFor(() => {
      expect(
        container.querySelectorAll('[data-type="wiki-link"]')
      ).toHaveLength(2);
    });

    const existingBtn = screen.getByRole("button", {
      name: new RegExp("Clase 02#Introducción"),
    });

    // Normal click -> active tab (inNewTab: false)
    await act(async () => {
      fireEvent.click(existingBtn);
    });

    expect(openTabSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "note",
        noteId: "01CLASE02",
        relPath: "Clase 02.md",
        inNewTab: false,
      })
    );

    // Cmd+Click -> new tab (inNewTab: true)
    await act(async () => {
      fireEvent.click(existingBtn, { metaKey: true });
    });

    expect(openTabSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "note",
        noteId: "01CLASE02",
        inNewTab: true,
      })
    );

    // Unresolved wikiLink -> creates note and opens it
    const missingBtn = screen.getByRole("button", {
      name: new RegExp("Página Inexistente"),
    });
    await act(async () => {
      fireEvent.click(missingBtn);
    });

    await waitFor(() => {
      expect(mocks.createNote).toHaveBeenCalledWith("", "Página Inexistente");
      expect(openTabSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: "note",
          title: "Página Inexistente",
          inNewTab: false,
        })
      );
    });
  });

  it("creates missing folder hierarchy for unresolved folder-qualified WikiLinks and resolves subsequent clicks", async () => {
    const openTabSpy = vi.spyOn(useTabsStore.getState(), "openTab");
    const createdTree: TreeNode[] = [
      {
        id: null,
        name: "Matematicas",
        relPath: "Matematicas",
        isFolder: true,
        icon: null,
        favorite: false,
        children: [
          {
            id: "01TEOREMA",
            name: "Teorema Nuevo",
            relPath: "Matematicas/Teorema Nuevo.md",
            isFolder: false,
            icon: null,
            favorite: false,
            children: [],
          },
        ],
      },
    ];
    mocks.getVaultTree.mockResolvedValue(createdTree);
    mocks.createNote.mockResolvedValue(
      makeNote({
        id: "01TEOREMA",
        relPath: "Matematicas/Teorema Nuevo.md",
        title: "Teorema Nuevo",
        icon: null,
        body: "",
      })
    );

    const note = makeNote({
      body: "Ver [[Matematicas/Teorema Nuevo]]",
    });
    useWorkspaceStore.setState({ tree: [], activeNote: note });

    const { container } = render(<NotionEditor note={note} />);
    await waitFor(() => {
      expect(container.querySelector('[data-type="wiki-link"]')).toBeInTheDocument();
    });

    const linkBtn = screen.getByRole("button", {
      name: new RegExp("Matematicas/Teorema Nuevo"),
    });

    await act(async () => {
      fireEvent.click(linkBtn);
    });

    await waitFor(() => {
      expect(mocks.createFolder).toHaveBeenCalledWith("", "Matematicas");
      expect(mocks.createNote).toHaveBeenCalledWith("Matematicas", "Teorema Nuevo");
      expect(mocks.createNote).not.toHaveBeenCalledWith(
        "",
        "Matematicas/Teorema Nuevo"
      );
      expect(openTabSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: "note",
          noteId: "01TEOREMA",
          relPath: "Matematicas/Teorema Nuevo.md",
          title: "Teorema Nuevo",
          inNewTab: false,
        })
      );
    });

    // Subsequent click resolves directly via refreshed tree without creating again
    await act(async () => {
      fireEvent.click(linkBtn);
    });
    expect(mocks.createFolder).toHaveBeenCalledTimes(1);
    expect(mocks.createNote).toHaveBeenCalledTimes(1);
  });

  it("exits suggestion and replaces trigger range synchronously while async createNote is pending, surviving concurrent edits", async () => {
    mocks.searchVault.mockResolvedValue([]);
    let resolveCreate!: (doc: NoteDocument) => void;
    mocks.createNote.mockImplementationOnce(
      () =>
        new Promise<NoteDocument>((res) => {
          resolveCreate = res;
        })
    );

    const note = makeNote({ body: "" });
    useWorkspaceStore.setState({ activeNote: note });

    const { container } = render(<NotionEditor note={note} />);
    await waitFor(() => {
      expect(container.querySelector(".ProseMirror")).toBeInTheDocument();
    });

    const editor = (
      container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;

    await act(async () => {
      editor.commands.focus("start");
      editor.commands.insertContent("[[Clase 05: Repaso");
    });

    const createOption = await screen.findByRole("option", {
      name: /Crear nueva página 'Clase 05: Repaso'/i,
    });

    await act(async () => {
      fireEvent.click(createOption);
    });

    // Immediately exits suggestion plugin and replaces trigger range before IPC resolves
    expect(WIKI_LINK_PLUGIN_KEY.getState(editor.view.state)?.active).toBe(false);
    expect(
      screen.queryByRole("listbox", { name: ES.editor.wikiLink.menuLabel })
    ).not.toBeInTheDocument();
    const initialChip = container.querySelector('[data-type="wiki-link"]');
    expect(initialChip).toBeInTheDocument();
    expect(initialChip).toHaveAttribute("data-target", "Clase 05: Repaso");

    // Simulate user editing before and after the chip while createNote is still pending
    await act(async () => {
      editor.chain().focus("start").insertContent("Prefijo largo antes ").run();
      editor.chain().focus("end").insertContent("texto posterior").run();
    });

    // Resolve createNote with sanitized + suffixed filename
    await act(async () => {
      resolveCreate(
        makeNote({
          id: "01CLASE05",
          relPath: "Clase 05 - Repaso (2).md",
          title: "Clase 05: Repaso",
          icon: null,
          body: "",
        })
      );
    });

    await waitFor(() => {
      const updatedChip = container.querySelector('[data-type="wiki-link"]');
      expect(updatedChip).toHaveAttribute("data-target", "Clase 05 - Repaso (2)");
      expect(updatedChip).toHaveAttribute("data-alias", "Clase 05: Repaso");
    });

    const finalBody = useWorkspaceStore.getState().activeNote?.body ?? "";
    expect(finalBody).toContain(
      "Prefijo largo antes [[Clase 05 - Repaso (2)|Clase 05: Repaso]]"
    );
    expect(finalBody).toContain("texto posterior");
  });
});

describe("BacklinksPanel", () => {
  it("renders backlinks from api.getBacklinks, toggles accordion, and opens tab (inNewTab on Cmd+Click)", async () => {
    const hits: BacklinkHit[] = [
      {
        sourceNoteId: "01SRC1",
        sourceRelPath: "Notas/Apuntes.md",
        sourceTitle: "Apuntes",
        excerpt: "Repasar [[Clase 01]] antes del examen",
      },
      {
        sourceNoteId: "01SRC2",
        sourceRelPath: "Proyecto.md",
        sourceTitle: "Proyecto",
        excerpt: "Ver [[Clase 01|introducción]]",
      },
    ];
    mocks.getBacklinks.mockResolvedValue(hits);
    const openTabSpy = vi.spyOn(useTabsStore.getState(), "openTab");

    render(<BacklinksPanel noteId="01NOTE1" updatedAt="2026-12-20T00:00:00Z" />);

    await waitFor(() => {
      expect(mocks.getBacklinks).toHaveBeenCalledWith("01NOTE1");
      expect(screen.getByText("Apuntes")).toBeInTheDocument();
    });

    expect(
      screen.getByText("Referencias entrantes (Backlinks)")
    ).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.getByText("Notas/Apuntes.md")).toBeInTheDocument();
    expect(
      screen.getByText("Repasar [[Clase 01]] antes del examen")
    ).toBeInTheDocument();

    // Normal click opens in active tab
    fireEvent.click(screen.getByRole("button", { name: /Apuntes/i }));
    expect(openTabSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "note",
        noteId: "01SRC1",
        relPath: "Notas/Apuntes.md",
        title: "Apuntes",
        inNewTab: false,
      })
    );

    // Cmd+Click opens in new tab
    fireEvent.click(screen.getByRole("button", { name: /Proyecto/i }), {
      metaKey: true,
    });
    expect(openTabSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "note",
        noteId: "01SRC2",
        relPath: "Proyecto.md",
        title: "Proyecto",
        inNewTab: true,
      })
    );

    // Accordion collapses and expands
    const toggleBtn = screen.getByRole("button", {
      name: /Referencias entrantes \(Backlinks\)/i,
    });
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Apuntes")).not.toBeInTheDocument();
  });

  it("ignores stale async getBacklinks responses when noteId changes quickly", async () => {
    let resolveA!: (value: BacklinkHit[]) => void;
    let resolveB!: (value: BacklinkHit[]) => void;

    mocks.getBacklinks
      .mockImplementationOnce(
        () =>
          new Promise<BacklinkHit[]>((res) => {
            resolveA = res;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise<BacklinkHit[]>((res) => {
            resolveB = res;
          })
      );

    const { rerender } = render(<BacklinksPanel noteId="01NOTE_A" />);
    rerender(<BacklinksPanel noteId="01NOTE_B" />);

    await act(async () => {
      resolveB([
        {
          sourceNoteId: "01FOR_B",
          sourceRelPath: "Para B.md",
          sourceTitle: "Para B",
          excerpt: "Enlace a B",
        },
      ]);
    });

    await waitFor(() => {
      expect(screen.getByText("Para B")).toBeInTheDocument();
    });

    // Resolve slow A response afterwards — must NOT overwrite B's list
    await act(async () => {
      resolveA([
        {
          sourceNoteId: "01FOR_A",
          sourceRelPath: "Para A.md",
          sourceTitle: "Para A",
          excerpt: "Enlace a A",
        },
      ]);
    });

    expect(screen.getByText("Para B")).toBeInTheDocument();
    expect(screen.queryByText("Para A")).not.toBeInTheDocument();
  });
});
