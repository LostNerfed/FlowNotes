import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TreeNode } from "../../../lib/types";
import { SidebarTree } from "../SidebarTree";

afterEach(() => {
  cleanup();
});

const SAMPLE_TREE: TreeNode[] = [
  {
    id: null,
    name: "Docencia",
    relPath: "Docencia",
    isFolder: true,
    icon: null,
    favorite: false,
    children: [
      {
        id: "01CLASE04",
        name: "Clase 04",
        relPath: "Docencia/Clase 04.md",
        isFolder: false,
        icon: "📘",
        favorite: false,
        children: [],
      },
    ],
  },
];

describe("SidebarTree", () => {
  it("renders folder and child note, toggles collapse on chevron click", () => {
    render(
      <SidebarTree
        nodes={SAMPLE_TREE}
        onOpenNote={vi.fn()}
        onCreateNote={vi.fn()}
      />
    );

    expect(screen.getByText("Docencia")).toBeInTheDocument();
    expect(screen.getByText("Clase 04")).toBeInTheDocument();

    const toggleButton = screen.getByRole("button", {
      name: /colapsar carpeta docencia/i,
    });
    fireEvent.click(toggleButton);

    expect(screen.queryByText("Clase 04")).not.toBeInTheDocument();

    const expandButton = screen.getByRole("button", {
      name: /expandir carpeta docencia/i,
    });
    fireEvent.click(expandButton);

    expect(screen.getByText("Clase 04")).toBeInTheDocument();
  });

  it("calls onCreateNote with folder relPath when clicking + inside a folder", () => {
    const onCreateNote = vi.fn();
    render(
      <SidebarTree
        nodes={SAMPLE_TREE}
        onOpenNote={vi.fn()}
        onCreateNote={onCreateNote}
      />
    );

    const addButton = screen.getByRole("button", {
      name: /nueva subpágina en docencia/i,
    });
    fireEvent.click(addButton);

    expect(onCreateNote).toHaveBeenCalledTimes(1);
    expect(onCreateNote).toHaveBeenCalledWith("Docencia");
  });

  it("calls onOpenNote with newTab: true on Cmd+Click over a page", () => {
    const onOpenNote = vi.fn();
    render(
      <SidebarTree
        nodes={SAMPLE_TREE}
        onOpenNote={onOpenNote}
        onCreateNote={vi.fn()}
      />
    );

    const noteItem = screen.getByText("Clase 04").closest("[data-tree-node]");
    expect(noteItem).not.toBeNull();

    fireEvent.click(noteItem!, { metaKey: true });

    expect(onOpenNote).toHaveBeenCalledTimes(1);
    expect(onOpenNote).toHaveBeenCalledWith(SAMPLE_TREE[0].children[0], {
      newTab: true,
    });
  });

  it("commits inline rename exactly once when Enter is followed by blur", () => {
    const onRenameNode = vi.fn();
    render(
      <SidebarTree
        nodes={SAMPLE_TREE}
        onOpenNote={vi.fn()}
        onCreateNote={vi.fn()}
        onRenameNode={onRenameNode}
      />
    );

    const optionsBtn = screen.getByRole("button", {
      name: /opciones de clase 04/i,
    });
    fireEvent.click(optionsBtn);

    const renameMenuItem = screen.getByRole("menuitem", { name: /renombrar/i });
    fireEvent.click(renameMenuItem);

    const input = screen.getByDisplayValue("Clase 04");
    fireEvent.change(input, { target: { value: "Clase 05" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.blur(input);

    expect(onRenameNode).toHaveBeenCalledTimes(1);
    expect(onRenameNode).toHaveBeenCalledWith(
      SAMPLE_TREE[0].children[0],
      "Clase 05"
    );
  });

  it("cancels inline rename without calling onRenameNode when Escape is followed by blur", () => {
    const onRenameNode = vi.fn();
    render(
      <SidebarTree
        nodes={SAMPLE_TREE}
        onOpenNote={vi.fn()}
        onCreateNote={vi.fn()}
        onRenameNode={onRenameNode}
      />
    );

    const optionsBtn = screen.getByRole("button", {
      name: /opciones de clase 04/i,
    });
    fireEvent.click(optionsBtn);

    const renameMenuItem = screen.getByRole("menuitem", { name: /renombrar/i });
    fireEvent.click(renameMenuItem);

    const input = screen.getByDisplayValue("Clase 04");
    fireEvent.change(input, { target: { value: "Clase 05" } });
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.blur(input);

    expect(onRenameNode).not.toHaveBeenCalled();
  });
});
