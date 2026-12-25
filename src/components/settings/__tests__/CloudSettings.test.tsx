import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CloudSettings } from "../CloudSettings";
import { ES } from "../../../i18n/es";
import { LOCAL_SYNC_STATUS, useSyncStore } from "../../../stores/syncStore";
import { useWorkspaceStore } from "../../../stores/workspaceStore";

const mocks = vi.hoisted(() => ({
  getDesktopPlatform: vi.fn(),
  syncStatus: vi.fn(),
  syncCheckServer: vi.fn(),
  syncPrepareInitial: vi.fn(),
  syncConfirmInitial: vi.fn(),
  syncDisconnect: vi.fn(),
  syncJoin: vi.fn(),
  syncCreatePairing: vi.fn(),
}));
vi.mock("../../../lib/ipc", () => ({ api: mocks }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

const labels = ES.settings.cloud;
const path = "/fixture/vault";
const url = "https://sync.example.test";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getDesktopPlatform.mockResolvedValue("macos");
  useWorkspaceStore.setState({ vaultEpoch: 42 });
  useSyncStore.getState().bindVault(null, 0);
  mocks.syncStatus.mockResolvedValue({ ...LOCAL_SYNC_STATUS, vaultPath: path });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("generates and copies a code from the linked space", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  mocks.syncStatus.mockResolvedValue({ ...LOCAL_SYNC_STATUS, mode: "selfHosted", state: "synced", serverUrl: url, vaultPath: path });
  mocks.syncCreatePairing.mockResolvedValue({ code: "fixture-invitation", expiresAt: Math.floor(Date.now() / 1000) + 900 });
  render(<CloudSettings vaultPath={path} onImported={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: labels.manage }));
  fireEvent.click(screen.getByRole("button", { name: labels.generatePairing }));
  expect(await screen.findByLabelText(labels.pairing)).toHaveValue("fixture-invitation");
  fireEvent.click(screen.getByRole("button", { name: labels.copyPairing }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith("fixture-invitation"));
  expect(await screen.findByText(labels.pairingCopied)).toBeVisible();
});

it("imports from a preconfigured server using only the two credential fields", async () => {
  vi.stubEnv("VITE_FLOWNOTES_SYNC_SERVER_URL", url);
  mocks.syncCheckServer.mockResolvedValue({ protocol: 1, instanceId: "fixture", initialized: true, passwordAccess: true });
  mocks.syncJoin.mockResolvedValue({ ...LOCAL_SYNC_STATUS, vaultPath: path });
  const onImported = vi.fn().mockResolvedValue(true);
  render(<CloudSettings vaultPath={null} onImported={onImported} onBack={vi.fn()} />);
  fireEvent.change(await screen.findByLabelText(labels.accountUser), { target: { value: "propietario" } });
  fireEvent.change(screen.getByLabelText(labels.accountPassword), { target: { value: "fixture-password" } });
  expect(screen.queryByLabelText(labels.server)).toBeNull();
  expect(screen.queryByLabelText(labels.recoveryCode)).toBeNull();
  expect(screen.queryByRole("button", { name: labels.chooseDestination })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: labels.signIn }));
  await waitFor(() => expect(onImported).toHaveBeenCalledWith(path));
  expect(mocks.syncJoin).toHaveBeenCalledWith(url, "", "", "", {
    username: "propietario",
    password: "fixture-password",
  });
});

it("opens the code form in a personal installer before password login is configured", async () => {
  vi.stubEnv("VITE_FLOWNOTES_SYNC_SERVER_URL", url);
  mocks.syncCheckServer.mockResolvedValue({ protocol: 1, instanceId: "fixture", initialized: true });
  render(<CloudSettings vaultPath={null} onImported={vi.fn()} onBack={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: labels.usePairing }));
  expect(screen.getByLabelText(labels.pairing)).toBeVisible();
  expect(screen.getByLabelText(labels.recoveryCode)).toBeVisible();
  expect(screen.queryByLabelText(labels.server)).toBeNull();
});

it("leaves Local selected and makes no connection request", async () => {
  render(<CloudSettings vaultPath={path} onImported={vi.fn()} />);
  await waitFor(() => expect(mocks.syncStatus).toHaveBeenCalledOnce());
  expect(screen.getByRole("button", { name: labels.local })).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByLabelText(labels.server)).toBeNull();
  expect(screen.queryByText(labels.dockerGuide.title)).toBeNull();
  expect(mocks.syncCheckServer).not.toHaveBeenCalled();
  expect(mocks.syncPrepareInitial).not.toHaveBeenCalled();
});

it("shows the updated copy for Nube, offline local mode, and backup export", () => {
  expect(ES.settings.cloud.title).toBe("Nube");
  expect(ES.settings.cloud.selfHosted).toBe("Nube");
  expect(ES.settings.cloud.localDescription).toBe("Trabaja de manera local offline.");
  expect(ES.settings.exportZip.description).toBe(
    "Exporta una copia con todos tus cambios hasta el momento.",
  );
});

it("shows the 1-command Funnel and Domain install guide on macOS without ZIP steps", async () => {
  const guide = labels.dockerGuide;
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });

  render(<CloudSettings vaultPath={path} onImported={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: labels.selfHosted }));
  const summary = screen.getByText(guide.title);
  fireEvent.click(summary);
  expect(await screen.findByText(guide.connectHintMac)).toBeVisible();
  const guideDetails = summary.closest("details");
  expect(guideDetails).not.toBeNull();
  expect(guideDetails).not.toHaveTextContent(/\b(Mac|Windows)\b/i);
  const guideLink = screen.getByRole("link", { name: guide.guideLink });
  expect(guideLink).toHaveAttribute(
    "href",
    "https://github.com/LostNerfed/FlowNotes/blob/main/docs/self-hosted/install.md",
  );
  expect(guideLink).toHaveAttribute("target", "_blank");
  expect(guideLink).toHaveAttribute("rel", "noreferrer");
  expect(screen.getByLabelText(guide.sshCommand)).toHaveValue("ssh USUARIO@IP_DEL_VPS");
  expect(screen.getByLabelText(guide.installCommand)).toHaveValue(
    "curl -fsSL https://raw.githubusercontent.com/LostNerfed/FlowNotes/main/deploy/install.sh | sudo bash -s -- --funnel",
  );
  expect(screen.queryByText(/ZIP/i)).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: guide.domain }));
  fireEvent.change(screen.getByLabelText(guide.domainLabel), {
    target: { value: "https://notas.miapp.com/" },
  });
  expect(screen.getByLabelText(guide.installCommand)).toHaveValue(
    "curl -fsSL https://raw.githubusercontent.com/LostNerfed/FlowNotes/main/deploy/install.sh | sudo bash -s -- --domain notas.miapp.com",
  );
  fireEvent.click(screen.getByRole("button", { name: guide.copyCommand(guide.installCommand) }));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith(
      "curl -fsSL https://raw.githubusercontent.com/LostNerfed/FlowNotes/main/deploy/install.sh | sudo bash -s -- --domain notas.miapp.com",
    ),
  );
  expect(mocks.syncCheckServer).not.toHaveBeenCalled();
});

it("uses PowerShell ssh.exe label on Windows and shows existing-server commands", async () => {
  const guide = labels.dockerGuide;
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { userAgent: "Macintosh", clipboard: { writeText } });
  mocks.getDesktopPlatform.mockResolvedValue("windows");

  render(<CloudSettings vaultPath={path} onImported={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: labels.selfHosted }));
  fireEvent.click(screen.getByText(guide.title));
  expect(await screen.findByText(guide.connectHintWindows)).toBeVisible();
  expect(screen.getByRole("link", { name: guide.guideLink })).toHaveAttribute(
    "href",
    "https://github.com/LostNerfed/FlowNotes/blob/main/docs/windows.md",
  );
  expect(screen.getByLabelText(guide.sshCommand)).toHaveValue("ssh.exe USUARIO@IP_DEL_VPS");
  fireEvent.click(screen.getByText(guide.existingTitle));
  expect(screen.getByLabelText(guide.deviceCode)).toHaveValue(
    "sudo docker compose --project-directory /opt/flownotes-sync exec -T sync flownotes-sync admin pair",
  );
  expect(mocks.syncCheckServer).not.toHaveBeenCalled();
});

it("requires explicit recovery confirmation before starting an initial upload", async () => {
  mocks.syncCheckServer.mockResolvedValue({ protocol: 1, instanceId: "fixture", initialized: false });
  mocks.syncPrepareInitial.mockResolvedValue({ recoveryCode: "fixture-recovery", preview: { fileCount: 2, totalBytes: 300, warnings: [], canMigrate: true } });
  mocks.syncConfirmInitial.mockResolvedValue({ ...LOCAL_SYNC_STATUS, mode: "selfHosted", state: "syncing", serverUrl: url, vaultPath: path });
  render(<CloudSettings vaultPath={path} onImported={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: labels.selfHosted }));
  fireEvent.change(screen.getByLabelText(labels.server), { target: { value: url } });
  fireEvent.click(screen.getByRole("button", { name: labels.checkConnection }));
  fireEvent.change(await screen.findByLabelText(labels.pairing), { target: { value: "pairing-fixture" } });
  fireEvent.click(screen.getByRole("button", { name: labels.link }));
  expect(await screen.findByLabelText(labels.recoveryCode)).toHaveValue("fixture-recovery");
  expect(screen.getByRole("button", { name: labels.startSync })).toBeDisabled();
  expect(mocks.syncConfirmInitial).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("checkbox", { name: labels.recoveryConfirmed }));
  fireEvent.click(screen.getByRole("button", { name: labels.startSync }));
  await waitFor(() => expect(mocks.syncConfirmInitial).toHaveBeenCalledWith(true));
  await waitFor(() => expect(screen.queryByLabelText(labels.recoveryCode)).toBeNull());
});

it("shows pending changes while offline and confirms switching back to Local", async () => {
  mocks.syncStatus.mockResolvedValue({ ...LOCAL_SYNC_STATUS, mode: "selfHosted", state: "offline", pendingCount: 3, serverUrl: url, vaultPath: path });
  mocks.syncDisconnect.mockResolvedValue({ ...LOCAL_SYNC_STATUS, vaultPath: path });
  render(<CloudSettings vaultPath={path} onImported={vi.fn()} />);
  expect(await screen.findByText(ES.sync.state.offline)).toBeVisible();
  expect(screen.getByText("3", { exact: true })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: labels.local }));
  expect(screen.getByText(labels.disconnectPending)).toBeVisible();
  expect(mocks.syncDisconnect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: labels.disconnectConfirm }));
  await waitFor(() => expect(mocks.syncDisconnect).toHaveBeenCalledWith(true));
});
