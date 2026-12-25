import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((path: string) => `asset://localhost/${encodeURIComponent(path)}`),
  invoke: vi.fn(),
}));

import { resolveVaultAssetUrl } from "../ipc";

describe("resolveVaultAssetUrl", () => {
  it("resolves validated .flownotes/assets paths via convertFileSrc", () => {
    const resolved = resolveVaultAssetUrl(
      ".flownotes/assets/diagrama-abc.png",
      "/Users/tester/Vault"
    );
    expect(resolved).toBe(
      `asset://localhost/${encodeURIComponent("/Users/tester/Vault/.flownotes/assets/diagrama-abc.png")}`
    );

    const withDotSlash = resolveVaultAssetUrl(
      "./.flownotes/assets/sub/mi%20foto.png",
      "/Users/tester/Vault/"
    );
    expect(withDotSlash).toBe(
      `asset://localhost/${encodeURIComponent("/Users/tester/Vault/.flownotes/assets/sub/mi%20foto.png")}`
    );
  });

  it("rejects external schemes, arbitrary local paths, traversal, and backslash escapes", () => {
    const unsafe = [
      "",
      "https://evil.example/a.png",
      "http://evil.example/a.png",
      "file:///etc/passwd",
      "asset://localhost/etc/passwd",
      "javascript:alert(1)",
      "data:image/svg+xml,<svg onload=alert(1)>",
      "//evil.example/a.png",
      "/etc/passwd",
      ".flownotes/history/01NOTE/1000.md",
      ".flownotes/assets/../history/1000.md",
      ".flownotes/assets/%2e%2e/secret.txt",
      ".flownotes/assets/%2fetc%2fpasswd",
      ".flownotes\\assets\\pic.png",
      ".flownotes/assets/bad%ZZ.png",
    ];
    for (const candidate of unsafe) {
      expect(resolveVaultAssetUrl(candidate, "/Users/tester/Vault")).toBe("");
    }
    expect(resolveVaultAssetUrl(".flownotes/assets/pic.png", null)).toBe("");
  });
});
