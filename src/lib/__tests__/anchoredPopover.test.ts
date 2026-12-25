import { describe, expect, it } from "vitest";
import { computeAnchoredPopoverPosition } from "../anchoredPopover";

describe("computeAnchoredPopoverPosition", () => {
  const margin = 12;

  it("keeps popover completely inside viewport when anchor is near the bottom", () => {
    const viewportHeight = 640;
    const pos = computeAnchoredPopoverPosition({
      anchorRect: { left: 180, bottom: 590 },
      popoverWidth: 380,
      popoverHeight: 480,
      viewportWidth: 1280,
      viewportHeight,
      margin,
      gap: 8,
    });

    expect(pos.top).toBeGreaterThanOrEqual(margin);
    expect(pos.top + pos.maxHeight).toBeLessThanOrEqual(viewportHeight - margin);
    expect(pos.top).toBeLessThanOrEqual(viewportHeight - 480 - margin);
  });

  it("clamps top to margin and limits maxHeight when content exceeds viewport height", () => {
    const viewportHeight = 520;
    const pos = computeAnchoredPopoverPosition({
      anchorRect: { left: 120, bottom: 480 },
      popoverWidth: 380,
      popoverHeight: 760,
      viewportWidth: 1024,
      viewportHeight,
      margin,
      gap: 8,
    });

    expect(pos.top).toBe(margin);
    expect(pos.maxHeight).toBe(viewportHeight - margin * 2);
    expect(pos.top + pos.maxHeight).toBeLessThanOrEqual(viewportHeight - margin);
  });

  it("clamps left inside viewport when anchor is near the right edge", () => {
    const viewportWidth = 800;
    const popoverWidth = 380;
    const pos = computeAnchoredPopoverPosition({
      anchorRect: { left: 740, bottom: 120 },
      popoverWidth,
      popoverHeight: 360,
      viewportWidth,
      viewportHeight: 768,
      margin,
      gap: 8,
    });

    expect(pos.left).toBe(viewportWidth - popoverWidth - margin);
    expect(pos.top).toBe(128);
    expect(pos.top + pos.maxHeight).toBeLessThanOrEqual(768 - margin);
  });
});
