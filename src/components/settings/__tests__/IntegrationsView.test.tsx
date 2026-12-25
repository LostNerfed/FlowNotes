import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ES } from "../../../i18n/es";
import { IntegrationsView } from "../IntegrationsView";

afterEach(() => {
  cleanup();
});

describe("IntegrationsView", () => {
  it("renders nothing when closed", () => {
    render(<IntegrationsView isOpen={false} onClose={vi.fn()} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders the future-update placeholder and calls onClose", () => {
    const onClose = vi.fn();
    render(<IntegrationsView isOpen onClose={onClose} />);

    expect(
      screen.getByRole("dialog", { name: ES.integrations.title }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(ES.integrations.comingSoonBadge),
    ).toBeInTheDocument();
    expect(screen.getByText(ES.integrations.futureTitle)).toBeInTheDocument();
    expect(
      screen.getByText(ES.integrations.futureDescription),
    ).toBeInTheDocument();

    const closeButtons = screen.getAllByRole("button", {
      name: ES.common.close,
    });
    fireEvent.click(closeButtons[0]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
