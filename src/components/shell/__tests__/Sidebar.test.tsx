import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ES } from "../../../i18n/es";
import { Sidebar } from "../Sidebar";

afterEach(() => {
  cleanup();
});

function renderSidebar(overrides?: Partial<React.ComponentProps<typeof Sidebar>>) {
  const onOpenTasks = vi.fn();
  const onOpenCalendar = vi.fn();
  const onToggleCollapse = vi.fn();

  const result = render(
    <Sidebar
      collapsed={false}
      vaultName="FlowNotes"
      tree={[]}
      favorites={[]}
      activeNoteId={null}
      activeRelPath={null}
      revealedFolderPath={null}
      isHomeActive={false}
      isTasksActive={false}
      onOpenTasks={onOpenTasks}
      isCalendarActive={false}
      onToggleCollapse={onToggleCollapse}
      onOpenSearch={vi.fn()}
      onOpenHome={vi.fn()}
      onOpenCalendar={onOpenCalendar}
      onOpenNoteByMeta={vi.fn()}
      onOpenNoteByNode={vi.fn()}
      onCreateNote={vi.fn()}
      onCreateFolder={vi.fn()}
      onRenameNode={vi.fn()}
      onDuplicateNode={vi.fn()}
      onMoveToTrash={vi.fn()}
      onMoveNode={vi.fn()}
      onOpenTrash={vi.fn()}
      onOpenIntegrations={vi.fn()}
      onOpenSettings={vi.fn()}
      onPersistTheme={vi.fn()}
      {...overrides}
    />
  );

  return { ...result, onOpenTasks, onOpenCalendar, onToggleCollapse };
}

describe("Sidebar", () => {
  it("renders Buscar, Inicio, and Calendario in exact order with Calendario directly below Inicio", () => {
    const { container, onOpenTasks, onOpenCalendar } = renderSidebar({
      isCalendarActive: true,
    });

    const searchBtn = screen.getByRole("button", { name: new RegExp(ES.sidebar.search) });
    const homeBtn = screen.getByRole("button", { name: ES.sidebar.home });
    const calendarBtn = screen.getByRole("button", { name: ES.sidebar.calendar });

    expect(searchBtn.compareDocumentPosition(homeBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(homeBtn.compareDocumentPosition(calendarBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const tasks = screen.getByRole("button", { name: ES.sidebar.tasks });
    expect(calendarBtn.nextElementSibling).toBe(tasks);
    fireEvent.click(tasks, { metaKey: true });
    expect(onOpenTasks).toHaveBeenCalledWith({ newTab: true });
    expect(homeBtn.nextElementSibling).toBe(calendarBtn);

    expect(calendarBtn).toHaveAttribute("aria-current", "page");
    expect(calendarBtn.className).toContain("bg-[var(--bg-hover)]");

    // Top 38px drag strip contains 74px macOS traffic light spacer and collapse button
    const topStrip = container.querySelector(".h-\\[38px\\]");
    expect(topStrip).toHaveAttribute("data-tauri-drag-region");
    expect(topStrip?.querySelector(".w-\\[74px\\]")).toBeInTheDocument();
    const collapseBtn = screen.getByRole("button", { name: ES.sidebar.collapse });
    expect(topStrip).toContainElement(collapseBtn);
    expect(collapseBtn).toHaveAttribute("data-tauri-drag-region", "false");

    fireEvent.click(calendarBtn);
    expect(onOpenCalendar).toHaveBeenCalledTimes(1);
    expect(onOpenCalendar).toHaveBeenCalledWith({ newTab: false });
  });

  it("renders Integraciones button and invokes onOpenIntegrations", () => {
    const onOpenIntegrations = vi.fn();
    renderSidebar({ onOpenIntegrations });

    const btn = screen.getByRole("button", {
      name: new RegExp(ES.sidebar.integrations),
    });
    fireEvent.click(btn);
    expect(onOpenIntegrations).toHaveBeenCalledTimes(1);
  });
});
