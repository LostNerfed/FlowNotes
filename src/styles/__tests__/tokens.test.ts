import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

describe("Notion design tokens", () => {
  it("defines exact Notion Light and Dark core surface tokens and all 9 semantic pastel colors", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../tokens.css"), "utf8");
    expect(css).toContain("--bg-canvas: #FFFFFF");
    expect(css).toContain("--bg-sidebar: #F6F5F1");
    expect(css).toContain("--text-primary: #262522");
    expect(css).toContain("--border-hairline: #D8D6D0");
    expect(css).toContain("--accent-blue: #2383E2");
    expect(css).toContain('[data-theme="dark"]');
    expect(css).toContain("--bg-canvas: #191919");
    expect(css).toContain("--bg-sidebar: #202020");
    expect(css).toContain("--text-primary: #E6E6E6");
    for (const color of ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"]) {
      expect(css).toContain(`--color-${color}-text:`);
      expect(css).toContain(`--color-${color}-tag-bg:`);
      expect(css).toContain(`--color-${color}-surface-bg:`);
    }
  });

  it("defines all Light and Dark surface tokens and typography variables", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../tokens.css"), "utf8");
    for (const token of [
      "--bg-canvas:",
      "--bg-sidebar:",
      "--bg-elevated:",
      "--bg-hover:",
      "--bg-subtle:",
      "--border-hairline:",
      "--text-primary:",
      "--text-secondary:",
      "--text-muted:",
      "--accent-blue:",
      "--font-sans:",
      "--font-serif:",
      "--font-mono:",
    ]) {
      expect(css).toContain(token);
    }
  });
});

it("keeps normal text legible on light surfaces", () => {
  const css = fs.readFileSync(path.resolve(__dirname, "../tokens.css"), "utf8");
  function luminance(token: string) {
    const hex = css.match(new RegExp(token + ": #([A-Fa-f0-9]{6})"))![1];
    const [r, g, b] = hex.match(/../g)!.map(pair => {
      const value = parseInt(pair, 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  for (const fg of ["--text-primary", "--text-secondary", "--text-muted"]) {
    for (const bg of ["--bg-canvas", "--bg-sidebar"]) {
      expect((luminance(bg) + 0.05) / (luminance(fg) + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  }
  expect((luminance("--color-yellow-tag-bg") + 0.05) / (luminance("--color-yellow-text") + 0.05)).toBeGreaterThanOrEqual(4.5);
});
