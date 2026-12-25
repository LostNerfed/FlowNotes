import { useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, RefObject } from "react";

export interface AnchoredPopoverPositionInput {
  anchorRect: Pick<DOMRect, "left" | "bottom">;
  popoverWidth: number;
  popoverHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  margin?: number;
  gap?: number;
}

export interface AnchoredPopoverPosition {
  left: number;
  top: number;
  maxHeight: number;
}

const MIN_POPOVER_HEIGHT = 180;

export function computeAnchoredPopoverPosition({
  anchorRect,
  popoverWidth,
  popoverHeight,
  viewportWidth,
  viewportHeight,
  margin = 12,
  gap = 8,
}: AnchoredPopoverPositionInput): AnchoredPopoverPosition {
  const safeViewportHeight = Math.max(viewportHeight, margin * 2 + 1);
  const availableMaxHeight = Math.max(
    MIN_POPOVER_HEIGHT,
    safeViewportHeight - margin * 2
  );
  const effectiveHeight = Math.min(
    Math.max(popoverHeight, MIN_POPOVER_HEIGHT),
    availableMaxHeight
  );
  const left = Math.max(
    margin,
    Math.min(anchorRect.left, viewportWidth - popoverWidth - margin)
  );
  const top = Math.max(
    margin,
    Math.min(anchorRect.bottom + gap, viewportHeight - effectiveHeight - margin)
  );
  const maxHeight = Math.max(
    Math.min(MIN_POPOVER_HEIGHT, safeViewportHeight - top - margin),
    viewportHeight - top - margin
  );

  return {
    left,
    top,
    maxHeight: Math.max(120, Math.min(availableMaxHeight, maxHeight)),
  };
}

export interface UseAnchoredPopoverPositionOptions {
  fallbackWidth?: number;
  fallbackHeight?: number;
  margin?: number;
  gap?: number;
}

function measureNaturalHeight(el: HTMLElement, fallbackHeight: number): number {
  let childrenHeight = 0;
  for (const child of Array.from(el.children)) {
    childrenHeight += (child as HTMLElement).scrollHeight || 0;
  }
  const measured = childrenHeight > 0 ? childrenHeight + 2 : el.scrollHeight;
  return measured > 0 ? measured : fallbackHeight;
}

export function useAnchoredPopoverPosition<T extends HTMLElement>(
  isOpen: boolean,
  anchorRect: DOMRect | null | undefined,
  options: UseAnchoredPopoverPositionOptions = {}
): {
  containerRef: RefObject<T | null>;
  style: CSSProperties | undefined;
} {
  const {
    fallbackWidth = 380,
    fallbackHeight = 480,
    margin = 12,
    gap = 8,
  } = options;
  const containerRef = useRef<T | null>(null);
  const [position, setPosition] = useState<AnchoredPopoverPosition | null>(null);

  useLayoutEffect(() => {
    if (!isOpen || !anchorRect) {
      setPosition(null);
      return;
    }

    const update = () => {
      const viewportWidth =
        typeof window !== "undefined" ? window.innerWidth : 1024;
      const viewportHeight =
        typeof window !== "undefined" ? window.innerHeight : 768;
      const el = containerRef.current;
      const popoverWidth =
        el && el.offsetWidth > 0 ? el.offsetWidth : fallbackWidth;
      const popoverHeight = el
        ? measureNaturalHeight(el, fallbackHeight)
        : fallbackHeight;
      const next = computeAnchoredPopoverPosition({
        anchorRect,
        popoverWidth,
        popoverHeight,
        viewportWidth,
        viewportHeight,
        margin,
        gap,
      });
      setPosition((prev) =>
        prev &&
        prev.left === next.left &&
        prev.top === next.top &&
        prev.maxHeight === next.maxHeight
          ? prev
          : next
      );
    };

    update();

    window.addEventListener("resize", update);
    const el = containerRef.current;
    let resizeObserver: ResizeObserver | undefined;
    if (el && typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(update);
      resizeObserver.observe(el);
      for (const child of Array.from(el.children)) {
        resizeObserver.observe(child);
      }
    }
    let mutationObserver: MutationObserver | undefined;
    if (el && typeof MutationObserver !== "undefined") {
      mutationObserver = new MutationObserver(() => {
        if (resizeObserver) {
          for (const child of Array.from(el.children)) {
            resizeObserver.observe(child);
          }
        }
        update();
      });
      mutationObserver.observe(el, {
        childList: true,
        subtree: true,
        attributes: true,
      });
    }

    return () => {
      window.removeEventListener("resize", update);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [isOpen, anchorRect, fallbackWidth, fallbackHeight, margin, gap]);

  if (!isOpen || !anchorRect) {
    return { containerRef, style: undefined };
  }

  const initialPos =
    position ??
    computeAnchoredPopoverPosition({
      anchorRect,
      popoverWidth: fallbackWidth,
      popoverHeight: fallbackHeight,
      viewportWidth: typeof window !== "undefined" ? window.innerWidth : 1024,
      viewportHeight: typeof window !== "undefined" ? window.innerHeight : 768,
      margin,
      gap,
    });

  return {
    containerRef,
    style: {
      position: "fixed",
      left: `${initialPos.left}px`,
      top: `${initialPos.top}px`,
      maxHeight: `${initialPos.maxHeight}px`,
    },
  };
}
