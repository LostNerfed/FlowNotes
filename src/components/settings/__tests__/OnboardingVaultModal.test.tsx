import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ES } from "../../../i18n/es";

const mockDocumentDir = vi.fn<() => Promise<string>>();
const mockJoin = vi.fn<(...paths: string[]) => Promise<string>>();
const mockOpen = vi.fn();
const mockCheckServer = vi.fn();
const mockJoinServer = vi.fn();
const mockSyncStatus = vi.fn();

vi.mock("@tauri-apps/api/path", () => ({
  documentDir: () => mockDocumentDir(),
  join: (...paths: string[]) => mockJoin(...paths),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: (...args: unknown[]) => mockOpen(...args),
}));
vi.mock("../../../lib/ipc", () => ({
  api: {
    syncCheckServer: (...args: unknown[]) => mockCheckServer(...args),
    syncJoin: (...args: unknown[]) => mockJoinServer(...args),
    syncStatus: (...args: unknown[]) => mockSyncStatus(...args),
  },
}));

import { OnboardingVaultModal } from "../OnboardingVaultModal";
import { LOCAL_SYNC_STATUS } from "../../../stores/syncStore";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("OnboardingVaultModal", () => {
  it("opens a synced space with the owner's account on first run", async () => {
    const labels = ES.settings.cloud;
    mockDocumentDir.mockResolvedValue("/Users/tester/Documents");
    mockJoin.mockImplementation(async (...parts) => parts.join("/"));
    mockSyncStatus.mockResolvedValue(LOCAL_SYNC_STATUS);
    mockCheckServer.mockResolvedValue({ initialized: true, accountEnabled: true });
    mockJoinServer
      .mockRejectedValueOnce("Entrada inválida: invalid_login")
      .mockResolvedValue(LOCAL_SYNC_STATUS);
    mockOpen.mockResolvedValue("/fixture/download");
    const onSelectVault = vi.fn().mockResolvedValue(true);
    render(<OnboardingVaultModal isOpen onSelectVault={onSelectVault} />);

    fireEvent.click(screen.getByRole("button", { name: ES.onboarding.openCloud }));
    fireEvent.change(screen.getByLabelText(labels.server), { target: { value: "https://sync.example.test" } });
    fireEvent.click(screen.getByRole("button", { name: labels.checkConnection }));
    expect(await screen.findByLabelText(labels.accountUser)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: labels.usePairing }));
    expect(screen.getByLabelText(labels.pairing)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: labels.useAccount }));
    fireEvent.change(screen.getByLabelText(labels.accountUser), { target: { value: "propietario" } });
    fireEvent.change(screen.getByLabelText(labels.accountPassword), { target: { value: "fixture-password" } });
    fireEvent.change(screen.getByLabelText(labels.recoveryCode), { target: { value: "fixture-recovery" } });
    fireEvent.click(screen.getByRole("button", { name: labels.chooseDestination }));
    const submit = screen.getByRole("button", { name: labels.signIn });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    expect(await screen.findByRole("alert")).toHaveTextContent(ES.sync.errors.invalidLogin);
    expect(screen.getByLabelText(labels.accountPassword)).toHaveValue("");
    expect(onSelectVault).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(labels.accountPassword), { target: { value: "corrected-password" } });
    fireEvent.click(submit);
    await waitFor(() => expect(mockJoinServer).toHaveBeenCalledWith(
      "https://sync.example.test", "", "fixture-recovery", "/fixture/download",
      { username: "propietario", password: "corrected-password" },
    ));
    await waitFor(() => expect(onSelectVault).toHaveBeenCalledWith("/fixture/download"));
    expect(screen.getByLabelText(labels.accountPassword)).toHaveValue("");
  });

  it("disables the default vault button until documentDir resolves and never submits ~", async () => {
    let resolveDocsDir!: (value: string) => void;
    mockDocumentDir.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveDocsDir = resolve;
        })
    );
    mockJoin.mockImplementation(async (...parts) => parts.join("/"));

    const onSelectVault = vi.fn().mockResolvedValue(true);

    render(<OnboardingVaultModal isOpen={true} onSelectVault={onSelectVault} />);

    const resolvingBtn = screen.getByRole("button", {
      name: ES.onboarding.resolvingDefault,
    });
    expect(resolvingBtn).toBeDisabled();
    expect(screen.queryByText("~/Documents/FlowNotes")).not.toBeInTheDocument();

    fireEvent.click(resolvingBtn);
    expect(onSelectVault).not.toHaveBeenCalled();

    await act(async () => {
      resolveDocsDir("/Users/tester/Documents");
    });

    const readyBtn = await screen.findByRole("button", {
      name: ES.onboarding.useDefault,
    });
    await waitFor(() => expect(readyBtn).toBeEnabled());

    fireEvent.click(readyBtn);

    await waitFor(() =>
      expect(onSelectVault).toHaveBeenCalledWith(
        "/Users/tester/Documents/FlowNotes"
      )
    );
  });

  it("keeps the default button disabled and prompts to choose a folder if documentDir fails", async () => {
    mockDocumentDir.mockRejectedValue(new Error("Not in Tauri"));
    const onSelectVault = vi.fn().mockResolvedValue(true);

    render(<OnboardingVaultModal isOpen={true} onSelectVault={onSelectVault} />);

    const defaultBtn = await screen.findByRole("button", {
      name: ES.onboarding.useDefault,
    });
    expect(defaultBtn).toBeDisabled();
    expect(
      screen.getByText(ES.onboarding.defaultUnavailable)
    ).toBeInTheDocument();

    fireEvent.click(defaultBtn);
    expect(onSelectVault).not.toHaveBeenCalled();
  });
});
