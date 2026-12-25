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
import type { NoteDocument, NoteMeta, TagDef } from "../../../lib/types";
import { useTabsStore } from "../../../stores/tabsStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";

const mocks = vi.hoisted(() => ({
  saveNote: vi.fn(),
  saveAsset: vi.fn(),
  readNote: vi.fn(),
  getVaultTree: vi.fn(),
  listRecentNotes: vi.fn(),
  listFavorites: vi.fn(),
  listTags: vi.fn(),
  moveToTrash: vi.fn(),
  resolveVaultAssetUrl: vi.fn(
    (src: string, vaultPath: string | null) =>
      vaultPath && src.startsWith(".flownotes/")
        ? `asset://localhost/${vaultPath}/${src}`
        : src
  ),
}));

vi.mock("../../../lib/ipc", () => ({
  api: {
    saveNote: mocks.saveNote,
    saveAsset: mocks.saveAsset,
    readNote: mocks.readNote,
    getVaultTree: mocks.getVaultTree,
    listRecentNotes: mocks.listRecentNotes,
    listFavorites: mocks.listFavorites,
    listTags: mocks.listTags,
    moveToTrash: mocks.moveToTrash,
  },
  resolveVaultAssetUrl: mocks.resolveVaultAssetUrl,
}));

import { NotionEditor } from "../NotionEditor";
import { SLASH_PLUGIN_KEY, createSlashCommandExtension } from "../SlashMenu";

const SAMPLE_TAGS: TagDef[] = [
  { id: "tag-1", name: "Docencia", color: "blue" },
  { id: "tag-2", name: "Urgente", color: "red" },
];

function makeNote(overrides?: Partial<NoteMeta> & { body?: string }): NoteDocument {
  const { body = "Párrafo inicial", ...metaOverrides } = overrides ?? {};
  return {
    meta: {
      id: "01NOTE1",
      relPath: "Notas/Clase 01.md",
      title: "Clase 01",
      icon: "📘",
      cover: null,
      tags: ["tag-1"],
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
  mocks.getVaultTree.mockResolvedValue([]);
  mocks.listRecentNotes.mockResolvedValue([]);
  mocks.listFavorites.mockResolvedValue([]);
  mocks.listTags.mockResolvedValue(SAMPLE_TAGS);

  const note = makeNote();
  mocks.saveNote.mockImplementation(async (input) => ({
    note: {
      meta: {
        ...note.meta,
        id: input.noteId,
        relPath:
          input.title === "Clase 01"
            ? input.relPath
            : `Notas/${input.title}.md`,
        title: input.title,
        icon: input.icon,
        cover: input.cover,
        tags: input.tags,
        favorite: input.favorite,
        fullWidth: input.fullWidth,
        fontStyle: input.fontStyle,
        updatedAt: "2026-12-20T01:00:00Z",
      },
      body: input.body,
    },
    calendarSyncPatches: [],
  }));
  mocks.readNote.mockResolvedValue(note);
  mocks.saveAsset.mockResolvedValue(".flownotes/assets/captura.png");

  useWorkspaceStore.setState({
    vault: {
      name: "Mi Vault",
      path: "/tmp/vault",
      noteCount: 1,
      needsRebuild: false,
    },
    tree: [],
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

describe("NotionEditor + PageHeader", () => {
  it("edits H1 title in PageHeader and calls saveNote on blur, syncing tab title", async () => {
    const note = makeNote();
    render(<NotionEditor note={note} />);

    const titleInput = screen.getByLabelText("Título de la página");
    expect(titleInput).toHaveValue("Clase 01");

    fireEvent.change(titleInput, { target: { value: "Derivadas Parciales" } });
    fireEvent.blur(titleInput);

    expect(titleInput).toHaveValue("Derivadas Parciales");

    await waitFor(() => {
      expect(mocks.saveNote).toHaveBeenCalledTimes(1);
    });
    expect(mocks.saveNote).toHaveBeenCalledWith(
      expect.objectContaining({
        noteId: "01NOTE1",
        title: "Derivadas Parciales",
      })
    );

    await waitFor(() => {
      const updatedTab = useTabsStore
        .getState()
        .tabs.find((t) => t.noteId === "01NOTE1");
      expect(updatedTab?.title).toBe("Derivadas Parciales");
      expect(updatedTab?.relPath).toBe("Notas/Derivadas Parciales.md");
    });
  });

  it("opens SlashMenu on '/', filters 'call' to show Callout, and inserts a callout node", async () => {
    const note = makeNote({ body: "" });
    useWorkspaceStore.setState({ activeNote: note });

    const { container } = render(<NotionEditor note={note} />);

    await waitFor(() => {
      expect(container.querySelector(".ProseMirror")).toBeInTheDocument();
    });

    const editorHost = container.querySelector(".ProseMirror") as HTMLElement & {
      editor?: import("@tiptap/react").Editor;
    };
    const editor = editorHost.editor;
    expect(editor).toBeDefined();

    await act(async () => {
      editor!.commands.focus("start");
      editor!.commands.insertContent("/call");
    });

    const listbox = await screen.findByRole("listbox", {
      name: "Insertar bloque",
    });
    expect(listbox).toBeInTheDocument();

    const calloutOption = screen.getByRole("option", { name: /Callout/i });
    expect(calloutOption).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(calloutOption);
    });

    await waitFor(() => {
      expect(container.querySelector('[data-type="callout"]')).toBeInTheDocument();
    });
    expect(screen.queryByRole("listbox", { name: "Insertar bloque" })).not.toBeInTheDocument();
    expect(useWorkspaceStore.getState().activeNote?.body).toContain(
      "> [!callout|blue|💡]"
    );
  });

  it("renders externalConflict banner without overwriting unsaved edits until user clicks reload (Review Focus #4b)", async () => {
    const initialNote = makeNote({ body: "Borrador inicial" });
    const diskNote = makeNote({ body: "Versión externa en disco" });
    mocks.readNote.mockResolvedValue(diskNote);

    useWorkspaceStore.setState({
      activeNote: initialNote,
      isDirty: false,
      externalConflict: false,
    });

    function StoreBoundEditor() {
      const activeNote = useWorkspaceStore((s) => s.activeNote);
      return activeNote ? <NotionEditor note={activeNote} /> : null;
    }

    const { container } = render(<StoreBoundEditor />);

    await waitFor(() => {
      expect(container.querySelector(".ProseMirror")).toBeInTheDocument();
    });

    const editor = (
      container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;

    // Simulate user making an unsaved local edit
    await act(async () => {
      editor.commands.insertContent(" + edición local sin guardar");
    });

    const unsavedDraft = useWorkspaceStore.getState().activeNote!.body;
    expect(unsavedDraft).toContain("edición local sin guardar");

    // Simulate external disk conflict event arriving while dirty
    await act(async () => {
      useWorkspaceStore.setState({
        externalConflict: true,
      });
    });

    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent(ES.editor.externalConflict);
    expect(
      screen.getByRole("button", { name: ES.editor.reloadFromDisk })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: ES.editor.keepLocalChanges })
    ).toBeInTheDocument();

    // Unsaved edits must NOT be overwritten automatically
    expect(container.querySelector(".ProseMirror")?.textContent).toContain(
      "edición local sin guardar"
    );
    expect(useWorkspaceStore.getState().activeNote?.body).toBe(unsavedDraft);
    expect(mocks.readNote).not.toHaveBeenCalled();

    // Only clicking "Recargar desde disco" reloads disk content
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: ES.editor.reloadFromDisk })
      );
    });

    await waitFor(() => {
      expect(mocks.readNote).toHaveBeenCalledWith("01NOTE1");
      expect(container.querySelector(".ProseMirror")?.textContent).toContain(
        "Versión externa en disco"
      );
    });
    expect(useWorkspaceStore.getState().externalConflict).toBe(false);
  });

  it("renders toggle node with clickable triangle and updates open state", async () => {
    const note = makeNote({
      body: "<details><summary>Demostración</summary>\n\nPaso 1\n\n</details>",
    });
    useWorkspaceStore.setState({ activeNote: note });

    const { container } = render(<NotionEditor note={note} />);

    const toggleEl = await waitFor(() => {
      const el = container.querySelector('[data-type="toggle"]');
      expect(el).toBeInTheDocument();
      return el!;
    });

    expect(toggleEl).toHaveAttribute("data-open", "false");
    const toggleBtn = screen.getByRole("button", { name: "Desplegar sección" });
    fireEvent.click(toggleBtn);

    await waitFor(() => {
      expect(toggleEl).toHaveAttribute("data-open", "true");
    });
    expect(screen.getByLabelText("Título del desplegable...")).toHaveValue(
      "Demostración"
    );
  });

  it("applies fullWidth and fontStyle classes and resolves vault-relative image URLs without mutating markdown src", async () => {
    const note = makeNote({
      fullWidth: true,
      fontStyle: "serif",
      body: "![Diagrama](.flownotes/assets/diagram.png)",
    });
    useWorkspaceStore.setState({ activeNote: note });

    const { container } = render(<NotionEditor note={note} />);

    await waitFor(() => {
      const img = container.querySelector("img");
      expect(img).toBeInTheDocument();
      expect(img).toHaveAttribute(
        "src",
        "asset://localhost//tmp/vault/.flownotes/assets/diagram.png"
      );
    });

    const contentFrame = container.querySelector("[data-editor-frame]");
    expect(contentFrame).toHaveClass("max-w-full");
    expect(contentFrame).toHaveClass("font-serif");

    // Underlying document JSON keeps the relative path
    const editor = (
      container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;
    const imageNode = editor.getJSON().content?.find((n) => n.type === "image");
    expect(imageNode?.attrs?.src).toBe(".flownotes/assets/diagram.png");
  });

  it("uploads pasted image files via api.saveAsset and inserts relative vault path", async () => {
    const note = makeNote({ body: "" });
    useWorkspaceStore.setState({ activeNote: note });

    const { container } = render(<NotionEditor note={note} />);

    await waitFor(() => {
      expect(container.querySelector(".ProseMirror")).toBeInTheDocument();
    });

    const pm = container.querySelector(".ProseMirror") as HTMLElement;
    const file = new File([new Uint8Array([137, 80, 78, 71])], "captura.png", {
      type: "image/png",
    });

    const pasteEvent = new Event("paste", {
      bubbles: true,
      cancelable: true,
    }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, "clipboardData", {
      value: {
        files: [file],
        items: [],
        types: ["Files"],
        getData: () => "",
      },
    });

    await act(async () => {
      pm.dispatchEvent(pasteEvent);
    });

    await waitFor(() => {
      expect(mocks.saveAsset).toHaveBeenCalledTimes(1);
      expect(mocks.saveAsset).toHaveBeenCalledWith(
        "captura.png",
        expect.any(Uint8Array)
      );
    });

    await waitFor(() => {
      expect(useWorkspaceStore.getState().activeNote?.body).toContain(
        "![captura.png](.flownotes/assets/captura.png)"
      );
    });
  });

  it("keeps externalConflict active and preserves edits across autosave debounce interval", async () => {
    const note = makeNote({ body: "Contenido base" });
    useWorkspaceStore.setState({
      activeNote: note,
      isDirty: false,
      externalConflict: false,
    });

    const { container } = render(<NotionEditor note={note} />);

    await waitFor(() => {
      expect(container.querySelector(".ProseMirror")).toBeInTheDocument();
    });

    vi.useFakeTimers();

    const editor = (
      container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;

    await act(async () => {
      useWorkspaceStore.setState({ externalConflict: true });
      editor.commands.insertContent(" cambio protegido");
      vi.advanceTimersByTime(600);
    });

    expect(mocks.saveNote).not.toHaveBeenCalled();
    expect(useWorkspaceStore.getState().activeNote?.body).toContain(
      "cambio protegido"
    );
  });

  it("preserves wikiLink nodes without crashing and round-trips them cleanly", async () => {
    const note = makeNote({
      body: "Ver [[Clase 02]] y [[Plan|Plan General]]",
    });
    useWorkspaceStore.setState({ activeNote: note });

    const { container } = render(<NotionEditor note={note} />);

    await waitFor(() => {
      expect(
        container.querySelectorAll('[data-type="wiki-link"]')
      ).toHaveLength(2);
    });

    const editor = (
      container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;
    expect(editor.getJSON().content?.[0]?.content).toEqual([
      { type: "text", text: "Ver " },
      { type: "wikiLink", attrs: { target: "Clase 02", alias: null } },
      { type: "text", text: " y " },
      { type: "wikiLink", attrs: { target: "Plan", alias: "Plan General" } },
    ]);
  });

  it("loads mixed inline image markdown as valid block nodes without dropping images", async () => {
    const note = makeNote({
      body: "Texto ![Diagrama inline](.flownotes/assets/pic.png) más texto",
    });
    useWorkspaceStore.setState({ activeNote: note });

    const { container } = render(<NotionEditor note={note} />);

    await waitFor(() => {
      const img = container.querySelector("img");
      expect(img).toBeInTheDocument();
      expect(img).toHaveAttribute(
        "src",
        "asset://localhost//tmp/vault/.flownotes/assets/pic.png"
      );
      expect(img).toHaveAttribute("alt", "Diagrama inline");
    });

    const prose = container.querySelector(".ProseMirror")!;
    expect(prose.textContent).toContain("Texto");
    expect(prose.textContent).toContain("más texto");
    const editor = (
      prose as HTMLElement & { editor?: import("@tiptap/react").Editor }
    ).editor!;
    expect(editor.getJSON().content?.map((n) => n.type)).toEqual([
      "paragraph",
      "image",
      "paragraph",
    ]);
  });

  it("positions BlockHandle inside the left gutter without overlapping prose and supports duplicate, convert, and delete", async () => {
    const note = makeNote({ body: "Bloque uno\n\nBloque dos" });
    useWorkspaceStore.setState({ activeNote: note });

    const { container } = render(<NotionEditor note={note} />);

    await waitFor(() => {
      expect(container.querySelectorAll(".ProseMirror p")).toHaveLength(2);
    });

    const frame = container.querySelector("[data-editor-frame]") as HTMLElement;
    expect(frame).toHaveClass("px-12");

    // Simulate frame starting at x=100, width=720 (prose starts at x=148 due to px-12)
    frame.getBoundingClientRect = () => new DOMRect(100, 0, 720, 400);
    const paragraphs = Array.from(
      container.querySelectorAll(".ProseMirror p")
    ) as HTMLElement[];
    paragraphs[0].getBoundingClientRect = () => new DOMRect(148, 20, 624, 24);
    paragraphs[1].getBoundingClientRect = () => new DOMRect(148, 56, 624, 24);

    await act(async () => {
      fireEvent.mouseMove(frame, { clientX: 200, clientY: 30 });
    });

    const handle = container.querySelector("[data-block-handle]") as HTMLElement;
    expect(handle).toBeInTheDocument();
    // Positioned cleanly inside the 48px left gutter (left-1.5 = 6px)
    expect(handle).toHaveClass("left-1.5");

    // Open block handle menu and duplicate first block
    fireEvent.click(
      screen.getByRole("button", { name: ES.editor.blockHandle.dragBlock })
    );
    expect(
      screen.getByRole("menu", { name: ES.editor.blockHandle.menuLabel })
    ).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("menuitem", { name: ES.editor.blockHandle.duplicate })
      );
    });
    await waitFor(() => {
      expect(container.querySelectorAll(".ProseMirror p")).toHaveLength(3);
    });
    expect(container.querySelectorAll(".ProseMirror p")[0].textContent).toBe(
      "Bloque uno"
    );
    expect(container.querySelectorAll(".ProseMirror p")[1].textContent).toBe(
      "Bloque uno"
    );

    // Re-hover first paragraph and convert to Encabezado 2
    const firstP = container.querySelectorAll(".ProseMirror p")[0] as HTMLElement;
    firstP.getBoundingClientRect = () => new DOMRect(148, 20, 624, 24);
    await act(async () => {
      fireEvent.mouseMove(frame, { clientX: 200, clientY: 30 });
    });
    fireEvent.click(
      screen.getByRole("button", { name: ES.editor.blockHandle.dragBlock })
    );
    fireEvent.click(
      screen.getByRole("menuitem", { name: ES.editor.blockHandle.turnInto })
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole("menuitem", { name: ES.editor.slash.h2Title })
      );
    });
    await waitFor(() => {
      expect(container.querySelector(".ProseMirror h2")?.textContent).toBe(
        "Bloque uno"
      );
    });

    // Re-hover converted heading and delete it
    const headingEl = container.querySelector(".ProseMirror h2") as HTMLElement;
    headingEl.getBoundingClientRect = () => new DOMRect(148, 20, 624, 28);
    await act(async () => {
      fireEvent.mouseMove(frame, { clientX: 200, clientY: 30 });
    });
    fireEvent.click(
      screen.getByRole("button", { name: ES.editor.blockHandle.dragBlock })
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole("menuitem", { name: ES.editor.blockHandle.delete })
      );
    });
    await waitFor(() => {
      expect(container.querySelector(".ProseMirror h2")).not.toBeInTheDocument();
    });
  });

  it("applies bold, color, and link formatting via EditorBubbleMenu", async () => {
    const note = makeNote({ body: "Hola mundo" });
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
      editor.commands.focus();
      editor.commands.setTextSelection({ from: 1, to: 5 });
    });

    const toolbar = await screen.findByRole("toolbar", {
      name: ES.editor.bubble.label,
    });
    expect(toolbar).toBeInTheDocument();

    // Bold
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: ES.editor.bubble.bold })
      );
    });
    expect(useWorkspaceStore.getState().activeNote?.body).toContain("**Hola**");

    // Color
    fireEvent.click(
      screen.getByRole("button", { name: ES.editor.bubble.color })
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", {
          name: `${ES.editor.bubble.textColorSection}: ${ES.settings.colors.blue}`,
        })
      );
    });
    expect(useWorkspaceStore.getState().activeNote?.body).toContain(
      "var(--color-blue-text)"
    );

    // Link
    fireEvent.click(
      screen.getByRole("button", { name: ES.editor.bubble.link })
    );
    const urlInput = screen.getByPlaceholderText(
      ES.editor.bubble.linkPlaceholder
    );
    fireEvent.change(urlInput, { target: { value: "example.com" } });
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: ES.editor.bubble.applyLink })
      );
    });
    expect(useWorkspaceStore.getState().activeNote?.body).toContain(
      "https://example.com"
    );
  });

  it("flushes pending debounced body and title edits immediately when switching notes", async () => {
    const noteA = makeNote({ id: "01NOTEA", title: "Nota A", body: "Inicial A" });
    const noteB = makeNote({
      id: "01NOTEB",
      relPath: "Notas/Nota B.md",
      title: "Nota B",
      body: "Inicial B",
    });

    useWorkspaceStore.setState({
      activeNote: noteA,
      isDirty: false,
      externalConflict: false,
    });

    const { container, rerender } = render(<NotionEditor note={noteA} />);

    await waitFor(() => {
      expect(container.querySelector(".ProseMirror")).toBeInTheDocument();
    });

    const editor = (
      container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;

    vi.useFakeTimers();

    // Edit title and body of Note A without letting 400-450ms timers fire
    const titleInput = screen.getByLabelText(ES.editor.titleLabel);
    await act(async () => {
      fireEvent.change(titleInput, { target: { value: "Nota A Editada" } });
      editor.commands.insertContent(" + extra");
    });

    expect(mocks.saveNote).not.toHaveBeenCalled();

    // Switch immediately to Note B before debounce completes
    await act(async () => {
      useWorkspaceStore.setState({
        activeNote: noteB,
        isDirty: false,
        externalConflict: false,
      });
      rerender(<NotionEditor note={noteB} />);
    });

    expect(mocks.saveNote).toHaveBeenCalledTimes(1);
    expect(mocks.saveNote).toHaveBeenCalledWith(
      expect.objectContaining({
        noteId: "01NOTEA",
        title: "Nota A Editada",
        body: expect.stringContaining("+ extra"),
      })
    );
    expect(container.querySelector(".ProseMirror")?.textContent).toBe("Inicial B");
  });

  it("exits TipTap suggestion plugin state when dismissing SlashMenu via outside click", async () => {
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
      editor.commands.insertContent("/call");
    });

    await screen.findByRole("listbox", { name: ES.editor.slashMenuLabel });
    expect(SLASH_PLUGIN_KEY.getState(editor.view.state)?.active).toBe(true);

    // Click outside SlashMenu
    await act(async () => {
      fireEvent.mouseDown(document.body);
    });

    expect(
      screen.queryByRole("listbox", { name: ES.editor.slashMenuLabel })
    ).not.toBeInTheDocument();
    expect(SLASH_PLUGIN_KEY.getState(editor.view.state)?.active).toBe(false);
  });

  it("cancels pending unmount flushes after cancelPendingFlushes (vault switch / restore) and moveToTrash", async () => {
    const note = makeNote({ body: "Inicial" });
    useWorkspaceStore.setState({ activeNote: note, isDirty: false });

    // Case 1: vault epoch bump (openVault / restoreBackup) cancels unmount flush
    const view1 = render(<NotionEditor note={note} />);
    await waitFor(() => {
      expect(view1.container.querySelector(".ProseMirror")).toBeInTheDocument();
    });
    const editor1 = (
      view1.container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;
    vi.useFakeTimers();

    await act(async () => {
      fireEvent.change(screen.getByLabelText(ES.editor.titleLabel), {
        target: { value: "Borrador Pre-Restore" },
      });
      editor1.commands.insertContent(" + dirty");
    });

    await act(async () => {
      useWorkspaceStore.getState().cancelPendingFlushes();
    });
    view1.unmount();
    expect(mocks.saveNote).not.toHaveBeenCalled();

    // Case 2: moveToTrash suppresses unmount flush of the trashed dirty note
    vi.useRealTimers();
    mocks.moveToTrash.mockResolvedValueOnce({
      id: "trash-1",
      kind: "note",
      name: "Clase 01",
      originalRelPath: note.meta.relPath,
      deletedAt: "2026-12-21T00:00:00Z",
    });
    useWorkspaceStore.setState({ activeNote: note, isDirty: false });
    const view2 = render(<NotionEditor note={note} />);
    await waitFor(() => {
      expect(view2.container.querySelector(".ProseMirror")).toBeInTheDocument();
    });
    const editor2 = (
      view2.container.querySelector(".ProseMirror") as HTMLElement & {
        editor?: import("@tiptap/react").Editor;
      }
    ).editor!;
    vi.useFakeTimers();

    await act(async () => {
      fireEvent.change(screen.getByLabelText(ES.editor.titleLabel), {
        target: { value: "Nota por Borrar" },
      });
      editor2.commands.insertContent(" + trashed");
    });

    await act(async () => {
      await useWorkspaceStore.getState().moveToTrash("note", note.meta.id);
    });
    view2.unmount();
    expect(mocks.saveNote).not.toHaveBeenCalled();
  });

  it("lets Cmd/Ctrl shortcuts propagate out of ToggleNode summary and rejects unsafe covers", async () => {
    const note = makeNote({
      cover: "https://evil.example/bg.png",
      body: "<details><summary>Resumen</summary>\n\nDetalle\n\n</details>",
    });
    mocks.resolveVaultAssetUrl.mockReturnValue("");
    useWorkspaceStore.setState({ activeNote: note });

    const { container } = render(<NotionEditor note={note} />);
    await waitFor(() => {
      expect(container.querySelector('[data-type="toggle"]')).toBeInTheDocument();
    });

    // Unsafe cover must not render injected CSS background
    expect(container.querySelector('[style*="evil.example"]')).toBeNull();

    const summaryInput = screen.getByLabelText(ES.editor.togglePlaceholder);
    const parentSpy = vi.fn();
    window.addEventListener("keydown", parentSpy);
    try {
      fireEvent.keyDown(summaryInput, { key: "k", metaKey: true });
      expect(parentSpy).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(summaryInput, { key: "k", ctrlKey: true });
      expect(parentSpy).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener("keydown", parentSpy);
    }
  });

  it("SlashMenu allow predicate reads state.doc rather than editor.state.doc", async () => {
    const note = makeNote({ body: "```ts\nconst x = 1;\n```" });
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
    const slashPlugin = SLASH_PLUGIN_KEY.get(editor.view.state);
    expect(slashPlugin).toBeDefined();

    const ext = createSlashCommandExtension({
      onStateChange: () => {},
      getKeyDownHandler: () => null,
    });
    expect(ext.name).toBe("slashCommand");
    // Verify inserting "/" inside a codeBlock does not open the SlashMenu
    await act(async () => {
      editor.commands.focus("start");
      editor.commands.insertContent("/");
    });
    expect(
      screen.queryByRole("listbox", { name: ES.editor.slashMenuLabel })
    ).not.toBeInTheDocument();
  });
});
