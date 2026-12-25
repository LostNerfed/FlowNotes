import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ES } from "../../../i18n/es";
import type { NoteDocument } from "../../../lib/types";
import { Topbar } from "../Topbar";

afterEach(() => {
  cleanup();
});

const SAMPLE_NOTE: NoteDocument = {
  meta: {
    id: "01CLASE04",
    relPath: "Docencia/2026/Clase 04.md",
    title: "Clase 04",
    icon: "📘",
    cover: null,
    tags: [],
    favorite: false,
    fullWidth: false,
    fontStyle: "sans",
    createdAt: "2026-12-20T00:00:00Z",
    updatedAt: "2026-12-20T00:00:00Z",
  },
  body: "Contenido",
};

describe("Topbar", () => {
  it("uses ES.topbar.breadcrumbsLabel for nav aria-label and invokes onSelectFolder when clicking folder breadcrumbs", () => {
    const onSelectFolder = vi.fn();

    render(
      <Topbar
        activeTabKind="note"
        activeNote={SAMPLE_NOTE}
        onNavigateHome={vi.fn()}
        onSelectFolder={onSelectFolder}
        onToggleFavorite={vi.fn()}
        onOpenHistory={vi.fn()}
        onChangeFontStyle={vi.fn()}
        onToggleFullWidth={vi.fn()}
        onExportMarkdown={vi.fn()}
        onMoveToTrash={vi.fn()}
      />
    );

    const nav = screen.getByRole("navigation", {
      name: ES.topbar.breadcrumbsLabel,
    });
    expect(nav).toBeInTheDocument();

    const docenciaBtn = screen.getByRole("button", { name: "Docencia" });
    const yearBtn = screen.getByRole("button", { name: "2026" });

    fireEvent.click(docenciaBtn);
    expect(onSelectFolder).toHaveBeenNthCalledWith(1, "Docencia");

    fireEvent.click(yearBtn);
    expect(onSelectFolder).toHaveBeenNthCalledWith(2, "Docencia/2026");

    expect(
      screen.queryByRole("button", { name: ES.sidebar.expand })
    ).not.toBeInTheDocument();
  });
});
