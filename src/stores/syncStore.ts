import { create } from "zustand";
import { ES } from "../i18n/es";
import { api } from "../lib/ipc";
import type { SyncStatus } from "../lib/types";

export const LOCAL_SYNC_STATUS: SyncStatus = {
  mode: "local",
  state: "local",
  pendingCount: 0,
  conflictsCount: 0,
  lastSyncedAt: null,
  serverUrl: null,
  usage: null,
  devicesCount: null,
  errorCode: null,
};

export function syncErrorMessage(error: unknown): string {
  // Only show controlled messages. Transport and import errors can contain user data.
  const code = typeof error === "string"
    ? error.toLowerCase()
    : error && typeof error === "object" && "code" in error
      ? String(error.code).toLowerCase()
      : error instanceof Error ? error.message.toLowerCase() : "";
  const text = ES.sync.errors;
  if (/stale_content|stale_head|conflict|conflicto|changed|cambió/.test(code)) return text.conflict;
  if (/\binvalid_login\b/.test(code)) return text.invalidLogin;
  if (/\baccount_unavailable\b/.test(code)) return text.accountUnavailable;
  if (/\binvalid_account_password\b/.test(code)) return text.invalidAccountPassword;
  if (/\bdifferent_sync_server\b/.test(code)) return text.differentServer;
  if (/\bpairing_owner_required\b/.test(code)) return text.pairingOwnerRequired;
  if (/\bpairing_server_update\b/.test(code)) return text.pairingServerUpdate;
  if (/429|rate_limited/.test(code)) return text.rateLimited;
  if (/401|403|unauthor|revok|revoc|pair|token|caduc/.test(code)) return text.unauthorized;
  if (/protocol|incompat/.test(code)) return text.incompatible;
  if (/invalid_url|https|hostname|certificate|certific/.test(code)) return text.invalidUrl;
  if (/keychain|keyring|keychain|credential_store|llavero|secret_store/.test(code)) return text.storage;
  if (/recovery|recuperaci|incorrect_key|decrypt|descifra/.test(code)) return text.recovery;
  if (/destination|destino|nonempty|vacía/.test(code)) return text.destination;
  if (/quota|507|cuota|disk_full|espacio insuficiente/.test(code)) return text.quota;
  if (/integrity|hash mismatch|integridad|tamper/.test(code)) return text.integrity;
  if (/offline|timeout|network|connection|conexi|transport|red/.test(code)) return text.offline;
  return text.generic;
}

interface SyncStore {
  status: SyncStatus;
  vaultPath: string | null;
  workspaceEpoch: number;
  loading: boolean;
  error: string | null;
  bindVault: (path: string | null, epoch: number) => void;
  refreshStatus: () => Promise<void>;
  handleStatusEvent: (status: SyncStatus) => void;
  acceptStatus: (status: SyncStatus, epoch: number) => void;
}

let requestSeq = 0;

export const useSyncStore = create<SyncStore>((set, get) => ({
  status: LOCAL_SYNC_STATUS,
  vaultPath: null,
  workspaceEpoch: 0,
  loading: false,
  error: null,

  bindVault(path, epoch) {
    if (path === get().vaultPath && epoch === get().workspaceEpoch) return;
    requestSeq += 1;
    set({
      vaultPath: path, workspaceEpoch: epoch,
      status: LOCAL_SYNC_STATUS, loading: Boolean(path), error: null,
    });
  },

  async refreshStatus() {
    const { vaultPath, workspaceEpoch } = get();
    if (!vaultPath) return;
    const sequence = ++requestSeq;
    try {
      const status = await api.syncStatus();
      if (get().workspaceEpoch !== workspaceEpoch || get().vaultPath !== vaultPath || sequence !== requestSeq) return;
      if (status.vaultPath && status.vaultPath !== vaultPath) return;
      set({ status, error: null });
    } catch (err) {
      if (get().workspaceEpoch === workspaceEpoch && sequence === requestSeq) {
        set({ error: syncErrorMessage(err) });
      }
    } finally {
      if (get().workspaceEpoch === workspaceEpoch && sequence === requestSeq) {
        set({ loading: false });
      }
    }
  },

  handleStatusEvent(status) {
    if (!get().vaultPath) return;
    if (status.vaultPath && status.vaultPath !== get().vaultPath) return;
    // The native worker has its own epoch. Ask it for the active vault's status
    // rather than adopting events queued for a previous session.
    void get().refreshStatus();
  },

  acceptStatus(status, epoch) {
    if (epoch !== get().workspaceEpoch) return;
    if (status.vaultPath && status.vaultPath !== get().vaultPath) return;
    requestSeq += 1;
    set({ status, loading: false, error: null });
  },
}));
