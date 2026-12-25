import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ES } from "../../../i18n/es";
import { useTabsStore } from "../../../stores/tabsStore";
import { TitlebarTabs } from "../TitlebarTabs";

afterEach(() => {
  cleanup();
});

describe("TitlebarTabs", () => {
  beforeEach(() => {
    useTabsStore.setState({
      tabs: [
        {
          id: "tab-note-1",
          kind: "note",
          title: "Clase 04",
          noteId: "01CLASE04",
          relPath: "Docencia/Clase 04.md",
          closable: true,
        },
        {
          id: "tab-agenda-1",
          kind: "agenda",
          title: ES.tabs.calendarTitle,
          closable: true,
        },
      ],
      activeTabId: "tab-note-1",
      sidePeek: null,
    });
  });

  it("does not render Inicio tab, renders Clase 04 and Calendario, closes the exact tab, and invokes onNewTab", () => {
    const onNewTab = vi.fn();

    render(
      <TitlebarTabs
        sidebarCollapsed={false}
        onExpandSidebar={vi.fn()}
        onNewTab={onNewTab}
      />
    );

    expect(screen.queryByRole("tab", { name: /inicio/i })).not.toBeInTheDocument();

    const claseTab = screen.getByRole("tab", { name: /clase 04/i });
    const calendarTab = screen.getByRole("tab", { name: /calendario/i });

    expect(claseTab.querySelectorAll('svg[viewBox="0 0 8 8"]')).toHaveLength(2);
    expect(calendarTab.querySelectorAll('svg[viewBox="0 0 8 8"]')).toHaveLength(0);
    expect(claseTab).toHaveAttribute("aria-selected", "true");
    expect(calendarTab).toHaveAttribute("aria-selected", "false");

    fireEvent.click(screen.getByRole("button", { name: ES.tabs.newTab }));
    expect(onNewTab).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole("button", { name: /cerrar pestaña clase 04/i })
    );

    expect(screen.queryByRole("tab", { name: /clase 04/i })).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /calendario/i })).toBeInTheDocument();
    expect(useTabsStore.getState().tabs).toHaveLength(1);
    expect(useTabsStore.getState().activeTabId).toBe("tab-agenda-1");
  });

  it("shows expand button and 74px drag spacer only when sidebarCollapsed is true", () => {
    const onExpandSidebar = vi.fn();

    const { container, rerender } = render(
      <TitlebarTabs
        sidebarCollapsed={false}
        onExpandSidebar={onExpandSidebar}
        onNewTab={vi.fn()}
      />
    );

    expect(
      screen.queryByRole("button", { name: ES.sidebar.expand })
    ).not.toBeInTheDocument();
    expect(container.querySelector(".w-\\[74px\\]")).not.toBeInTheDocument();

    rerender(
      <TitlebarTabs
        sidebarCollapsed={true}
        onExpandSidebar={onExpandSidebar}
        onNewTab={vi.fn()}
      />
    );

    expect(container.querySelector(".w-\\[74px\\]")).toBeInTheDocument();
    const expandBtn = screen.getByRole("button", { name: ES.sidebar.expand });
    expect(expandBtn).toBeInTheDocument();
    fireEvent.click(expandBtn);
    expect(onExpandSidebar).toHaveBeenCalledTimes(1);
  });
});
