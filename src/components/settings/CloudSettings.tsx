import { open } from "@tauri-apps/plugin-dialog";
import {
  ArrowLeft, Check, ChevronDown, Cloud, CloudOff, Copy, FolderOpen, HardDrive,
  Loader2, LockKeyhole, RefreshCw, Server, ShieldCheck,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ES } from "../../i18n/es";
import { api } from "../../lib/ipc";
import type { SyncPairingCode, SyncPrepareResult, SyncServerInfo, SyncStatus } from "../../lib/types";
import { syncErrorMessage, useSyncStore } from "../../stores/syncStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { CloudDockerGuide } from "./CloudDockerGuide";
import { SyncConflictsView } from "./SyncConflictsView";

const labels = ES.settings.cloud;
const primary = "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md bg-[var(--accent-blue)] px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-95 disabled:opacity-50";
const secondary = "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50";
const field = "min-h-9 w-full min-w-0 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)] disabled:opacity-50";
const subtle = "text-[12px] leading-relaxed text-[var(--text-secondary)]";

interface Props {
  vaultPath: string | null;
  onImported: (path: string) => Promise<boolean>;
  onBack?: () => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const level = Math.min(units.length - 1, Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024)));
  return `${new Intl.NumberFormat("es", { maximumFractionDigits: 1 }).format(bytes / (1024 ** level))} ${units[level]}`;
}

function lastSync(timestamp: string | null): string {
  if (!timestamp) return labels.never;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return labels.never;
  return new Intl.DateTimeFormat("es", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function StatePill({ status }: { status: SyncStatus }) {
  const positive = status.state === "synced";
  const caution = ["offline", "conflict", "error"].includes(status.state);
  const color = positive ? "bg-[var(--color-green-surface-bg)] text-[var(--color-green-text)]"
    : caution ? "bg-[var(--color-yellow-surface-bg)] text-[var(--color-yellow-text)]"
    : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]";
  const spinner = status.state === "syncing" || status.state === "connecting";
  return <span role="status" className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-1 text-[11px] font-medium ${color}`}>
    {spinner ? <Loader2 className="h-3 w-3 animate-spin" /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />}
    {ES.sync.state[status.state]}
  </span>;
}

export function CloudSettings({ vaultPath, onImported, onBack }: Props) {
  const presetServer = (import.meta.env.VITE_FLOWNOTES_SYNC_SERVER_URL ?? "").trim();
  const status = useSyncStore((s) => s.status);
  const statusError = useSyncStore((s) => s.error);
  const epoch = useWorkspaceStore((s) => s.vaultEpoch);
  const importOnly = Boolean(onBack);
  const [wantsCloud, setWantsCloud] = useState(importOnly);
  const [url, setUrl] = useState(presetServer);
  const [manualAddress, setManualAddress] = useState(false);
  const [checked, setChecked] = useState<SyncServerInfo | null>(null);
  const actionMode = checked?.initialized ? "join" : "link";
  const [usePairing, setUsePairing] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [pairCode, setPairCode] = useState("");
  const useAccount = Boolean(checked?.initialized && (checked.accountEnabled || checked.passwordAccess) && !usePairing);
  const passwordOnly = useAccount && checked?.passwordAccess === true;
  const presetImport = importOnly && Boolean(presetServer) && !manualAddress;
  const usePreset = Boolean(presetServer) && wantsCloud && status.mode !== "selfHosted" && !manualAddress;
  const hasAuthorization = useAccount ? Boolean(username.trim() && password) : Boolean(pairCode.trim());
  const [recoveryInput, setRecoveryInput] = useState("");
  const [destination, setDestination] = useState("");
  const [prepared, setPrepared] = useState<SyncPrepareResult | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [copyMessage, setCopyMessage] = useState<string | null>(null);
  const [issuedPairing, setIssuedPairing] = useState<SyncPairingCode | null>(null);
  const [pairingMessage, setPairingMessage] = useState<string | null>(null);
  const [manage, setManage] = useState(false);
  const [settingPassword, setSettingPassword] = useState(false);
  const [passwordConfirmation, setPasswordConfirmation] = useState("");
  const [passwordSaved, setPasswordSaved] = useState(false);
  const [changingAddress, setChangingAddress] = useState(false);
  const [newAddress, setNewAddress] = useState("");
  const canSetPassword = Boolean(username.trim()) && password.length >= 12 && password === passwordConfirmation;
  const [disconnect, setDisconnect] = useState(false);
  const [conflicts, setConflicts] = useState(false);
  const mounted = useRef(true);
  const working = useRef(false);
  const recoveryRef = useRef<HTMLTextAreaElement>(null);
  const pairingRef = useRef<HTMLInputElement>(null);
  const linked = status.mode === "selfHosted";
  const setupPending = linked && status.state === "initializing";
  const isCurrent = () => mounted.current && useWorkspaceStore.getState().vaultEpoch === epoch;
  const disabled = Boolean(busy);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const store = useSyncStore.getState();
    store.bindVault(vaultPath, epoch);
    void store.refreshStatus();
  }, [vaultPath, epoch]);

  useEffect(() => {
    if (!usePreset) return;
    let cancelled = false;
    setBusy("check");
    api.syncCheckServer(presetServer).then(
      (info) => { if (!cancelled) setChecked(info); },
      (error) => { if (!cancelled) setMessage(syncErrorMessage(error)); },
    ).finally(() => { if (!cancelled) setBusy(null); });
    return () => { cancelled = true; };
  }, [usePreset, presetServer, epoch]);

  useEffect(() => {
    if (!issuedPairing) return;
    const timer = setTimeout(() => {
      setIssuedPairing(null);
      setPairingMessage(labels.pairingExpired);
    }, Math.max(0, issuedPairing.expiresAt * 1000 - Date.now()));
    return () => clearTimeout(timer);
  }, [issuedPairing]);

  const run = async (name: string, work: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(name);
    setMessage(null);
    try { await work(); }
    catch (err) { if (isCurrent()) setMessage(syncErrorMessage(err)); }
    finally { working.current = false; if (isCurrent()) setBusy(null); }
  };

  const accept = (next: SyncStatus) => {
    if (isCurrent()) useSyncStore.getState().acceptStatus(next, epoch);
  };

  const check = () => run("check", async () => {
    const info = await api.syncCheckServer(url.trim());
    if (!isCurrent()) return;
    setChecked(info);
  });

  const clearAccess = () => {
    setUsername("");
    setPassword("");
    setPairCode("");
    setRecoveryInput("");
    setUsePairing(false);
  };

  const prepare = (resume = false) => run("prepare", async () => {
    const next = await api.syncPrepareInitial(resume ? status.serverUrl ?? url : url.trim(), resume ? "" : pairCode.trim());
    if (!isCurrent()) return;
    setPrepared(next);
    setConfirmed(false);
    setPairCode("");
    await useSyncStore.getState().refreshStatus();
  });

  const confirm = () => run("confirm", async () => {
    if (!confirmed) return;
    const next = await api.syncConfirmInitial(true);
    if (!isCurrent()) return;
    accept(next);
    setPrepared(null);
    setConfirmed(false);
    setWantsCloud(false);
    setCopyMessage(null);
  });

  const chooseDestination = () => run("folder", async () => {
    const chosen = await open({ directory: true, multiple: false, title: labels.destination });
    if (typeof chosen === "string" && isCurrent()) setDestination(chosen);
  });

  const join = () => run("join", async () => {
    const workspace = useWorkspaceStore.getState();
    if (workspace.isDirty || workspace.isSaving || workspace.externalConflict) {
      setMessage(labels.joinSaveBlocked);
      return;
    }
    const credentials = useAccount ? { username: username.trim(), password } : undefined;
    if (credentials) setPassword("");
    const imported = await api.syncJoin(url.trim(), useAccount ? "" : pairCode.trim(), passwordOnly ? "" : recoveryInput.trim(), destination.trim(), credentials);
    if (!isCurrent()) return;
    clearAccess();
    const latest = useWorkspaceStore.getState();
    if (latest.isDirty || latest.isSaving || latest.externalConflict) { setMessage(labels.joinSaveBlocked); return; }
    const opened = await onImported(imported.vaultPath ?? destination.trim());
    if (isCurrent() && !opened) setMessage(ES.errors.generic);
  });

  const savePassword = () => run("password", async () => {
    if (!canSetPassword) return;
    const request = { username: username.trim(), password };
    setPassword("");
    setPasswordConfirmation("");
    await api.syncEnablePasswordAccess(request);
    if (!isCurrent()) return;
    setSettingPassword(false);
    setPasswordSaved(true);
  });

  const saveAddress = () => run("address", async () => {
    const next = await api.syncChangeServer(newAddress.trim());
    if (!isCurrent()) return;
    accept(next);
    setChangingAddress(false);
  });

  const generatePairing = () => run("pairing", async () => {
    setPairingMessage(null);
    const code = await api.syncCreatePairing();
    if (isCurrent()) setIssuedPairing(code);
  });

  const copyPairing = async () => {
    if (!issuedPairing || issuedPairing.expiresAt * 1000 <= Date.now()) return;
    try {
      await navigator.clipboard.writeText(issuedPairing.code);
      if (isCurrent()) setPairingMessage(labels.pairingCopied);
    } catch {
      if (!isCurrent()) return;
      pairingRef.current?.focus();
      pairingRef.current?.select();
      const copied = pairingRef.current && document.execCommand?.("copy");
      setPairingMessage(copied ? labels.pairingCopied : labels.pairingCopyFailed);
    }
  };

  const disconnectLocal = (keepPending: boolean) => run("disconnect", async () => {
    const next = await api.syncDisconnect(keepPending);
    if (!isCurrent()) return;
    accept(next);
    setDisconnect(false);
    setManage(false);
    setWantsCloud(false);
    setPrepared(null);
    setIssuedPairing(null);
    setPairingMessage(null);
    clearAccess();
  });

  const copyRecovery = async () => {
    if (!prepared) return;
    try {
      await navigator.clipboard.writeText(prepared.recoveryCode);
      if (isCurrent()) setCopyMessage(labels.copied);
    } catch {
      recoveryRef.current?.select();
      if (isCurrent()) setCopyMessage(labels.copyFailed);
    }
  };

  return <section aria-label={labels.title} className={importOnly ? "space-y-3" : "space-y-3 border-t border-[var(--border-hairline)] pt-4"}>
    {!importOnly && <div className="flex items-center justify-between gap-2">
      <div className="flex items-center gap-1.5">
        <Cloud className="h-4 w-4 text-[var(--text-secondary)]" strokeWidth={1.75} />
        <h3 className="text-[12px] font-medium text-[var(--text-secondary)]">{labels.title}</h3>
      </div>
      {linked && <StatePill status={status} />}
    </div>}
    {conflicts && linked ? <SyncConflictsView epoch={epoch} onClose={() => setConflicts(false)} /> : <div className="space-y-3 rounded-[8px] border border-[var(--border-hairline)] p-3">
      {!importOnly && <div className="grid grid-cols-2 gap-1 rounded-md bg-[var(--bg-subtle)] p-1">
        <button type="button" disabled={disabled} aria-pressed={!linked && !wantsCloud} onClick={() => {
          if (linked) setDisconnect(true);
          else {
            setWantsCloud(false);
            clearAccess();
            setMessage(null);
          }
        }}
          className={`flex h-8 items-center justify-center gap-1.5 rounded-[5px] text-[12px] font-medium ${!linked && !wantsCloud ? "bg-[var(--bg-canvas)] shadow-sm text-[var(--text-primary)]" : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"}`}>
          <HardDrive className="h-3.5 w-3.5" strokeWidth={1.75} />{labels.local}
        </button>
        <button type="button" disabled={disabled} aria-pressed={linked || wantsCloud} onClick={() => { setWantsCloud(true); setMessage(null); setDisconnect(false); }}
          className={`flex h-8 items-center justify-center gap-1.5 rounded-[5px] text-[12px] font-medium ${linked || wantsCloud ? "bg-[var(--bg-canvas)] shadow-sm text-[var(--text-primary)]" : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"}`}>
          <Cloud className="h-3.5 w-3.5" strokeWidth={1.75} />{labels.selfHosted}
        </button>
      </div>}
      {!linked && !wantsCloud && <p className={subtle}>{labels.localDescription}</p>}
      {!linked && wantsCloud && !prepared && <>
        <p className={subtle}>{importOnly ? labels.openCloudDescription : labels.cloudDescription}</p>
        {!usePreset && <div className="space-y-1.5">
          <label htmlFor="cloud-server" className="block text-[12px] font-medium">{labels.server}</label>
          <div className="flex gap-2">
            <input id="cloud-server" type="url" value={url} disabled={disabled} onChange={(e) => {
              setUrl(e.target.value);
              setChecked(null);
              clearAccess();
              setMessage(null);
            }} placeholder={labels.serverPlaceholder} autoComplete="off" spellCheck={false} className={field} />
            <button type="button" className={secondary} disabled={disabled || !url.trim()} onClick={() => void check()}>{busy === "check" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Server className="h-3.5 w-3.5" />}{labels.checkConnection}</button>
          </div>
          {checked && <p role="status" className="flex items-center gap-1 text-[12px] text-[var(--color-green-text)]"><Check className="h-3.5 w-3.5" />{checked.initialized ? labels.existing : labels.ready}</p>}
        </div>}
        {usePreset && !checked && <button type="button" className={secondary} disabled={disabled} onClick={() => void check()}>{busy === "check" ? labels.checking : labels.checkConnection}</button>}
        {presetImport && checked && !checked.passwordAccess && !usePairing && <>
          <p className={subtle}>{labels.passwordAccessWait}</p>
          {checked.initialized && <button type="button" className={secondary} disabled={disabled} onClick={() => setUsePairing(true)}>{labels.usePairing}</button>}
        </>}
        {importOnly && !presetImport && checked && !checked.initialized && <p className={subtle}>{labels.waitForFirstUpload}</p>}
        {checked && (presetImport ? checked.initialized && (checked.passwordAccess || usePairing) : !importOnly || checked.initialized) && <>
          {useAccount ? <>
            <div className="space-y-1">
              <label htmlFor="cloud-user" className="block text-[12px] font-medium">{labels.accountUser}</label>
              <input id="cloud-user" value={username} disabled={disabled} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={64} className={field} />
            </div>
            <div className="space-y-1">
              <label htmlFor="cloud-password" className="block text-[12px] font-medium">{labels.accountPassword}</label>
              <input id="cloud-password" type="password" value={password} disabled={disabled} onChange={(e) => setPassword(e.target.value)} autoComplete="off" maxLength={512} className={field} />
            </div>
          </> : <div className="space-y-1">
            <label htmlFor="cloud-pair" className="block text-[12px] font-medium">{labels.pairing}</label>
            <input id="cloud-pair" type="password" value={pairCode} disabled={disabled} onChange={(e) => setPairCode(e.target.value)} placeholder={labels.pairPlaceholder} autoComplete="off" className={field} />
            <p className={subtle}>{checked.initialized ? labels.importPairingHint : labels.pairingHint}</p>
          </div>}
          {actionMode === "join" && !passwordOnly && <>
            <p className={subtle}>{labels.importDescription}</p>
            <label htmlFor="cloud-recovery" className="block text-[12px] font-medium">{labels.recoveryCode}</label>
            <input id="cloud-recovery" type="password" value={recoveryInput} disabled={disabled} onChange={(e) => setRecoveryInput(e.target.value)} autoComplete="off" className={field} />
            <p className={subtle}>{labels.recoveryHint}</p>
            <p className="text-[12px] font-medium">{labels.destination}</p>
            <button type="button" className={`${secondary} w-full justify-start`} disabled={disabled} onClick={() => void chooseDestination()}>
              <FolderOpen className="h-3.5 w-3.5" /><span className="min-w-0 truncate">{destination || labels.chooseDestination}</span>
            </button>
          </>}
          <button type="button" className={`${primary} w-full`} disabled={disabled || !hasAuthorization || (actionMode === "link" ? !vaultPath : !passwordOnly && (!recoveryInput.trim() || !destination))} onClick={() => actionMode === "link" ? void prepare() : void join()}>
            {busy === "prepare" || busy === "join" ? <Loader2 className="h-4 w-4 animate-spin" /> : <LockKeyhole className="h-3.5 w-3.5" />}
            {actionMode === "link" ? labels.link : useAccount ? labels.signIn : labels.import}
          </button>
          {checked.initialized && (checked.passwordAccess || (!presetImport && checked.accountEnabled) || (presetImport && usePairing)) && <button
            type="button"
            className="mx-auto block rounded-md px-2 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            disabled={disabled}
            onClick={() => {
              setUsePairing(!usePairing);
              setPassword("");
              setPairCode("");
              setMessage(null);
            }}
          >{useAccount ? labels.usePairing : labels.useAccount}</button>}
        </>}
        {usePreset && !importOnly && <button type="button" className={secondary} disabled={disabled} onClick={() => {
          setManualAddress(true);
          setChecked(null);
          clearAccess();
        }}>{labels.changeServer}</button>}
      </>}
      {prepared && <div className="space-y-3">
        <div className="flex items-start gap-2 text-[var(--text-primary)]">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[var(--accent-blue)]" />
          <div><p className="font-semibold">{labels.recoveryTitle}</p><p className={subtle}>{labels.recoveryDescription}</p></div>
        </div>
        <div>
          <p className="mb-1.5 text-[12px] font-medium">{labels.preview} · {labels.files(prepared.preview.fileCount)} · {formatBytes(prepared.preview.totalBytes)}</p>
          {prepared.preview.warnings.length > 0 && <ul className="mb-2 space-y-1 rounded-md bg-[var(--color-yellow-surface-bg)] p-2 text-[11px] text-[var(--color-yellow-text)]">{prepared.preview.warnings.map((warning, i) => <li key={i} className="break-words">{warning}</li>)}</ul>}
          <textarea ref={recoveryRef} readOnly autoComplete="off" spellCheck={false} aria-label={labels.recoveryCode} value={prepared.recoveryCode} rows={2}
            className={`${field} resize-none font-mono break-all`} />
          <button type="button" className={`${secondary} mt-1`} onClick={() => void copyRecovery()}><Copy className="h-3.5 w-3.5" />{labels.copyRecovery}</button>
          {copyMessage && <p role="status" className="mt-1 text-[11px] text-[var(--text-secondary)]">{copyMessage}</p>}
        </div>
        <p className="rounded-md bg-[var(--color-yellow-surface-bg)] px-2.5 py-2 text-[12px] leading-relaxed text-[var(--color-yellow-text)]">{labels.recoveryNoReset}</p>
        <label className="flex items-start gap-2 text-[12px]"><input type="checkbox" checked={confirmed} disabled={disabled} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5 accent-[var(--accent-blue)]" />{labels.recoveryConfirmed}</label>
        <div className="flex gap-2">
          <button type="button" className={primary} disabled={!confirmed || disabled || prepared.preview.canMigrate === false} onClick={() => void confirm()}>{labels.startSync}</button>
          <button type="button" className={secondary} disabled={disabled} onClick={() => void disconnectLocal(true)}>{labels.cancelSetup}</button>
        </div>
      </div>}
      {setupPending && !prepared && <>
        <p className={subtle}>{labels.setupPending}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={primary} onClick={() => void prepare(true)} disabled={disabled}>{labels.continueSetup}</button>
          <button type="button" className={secondary} onClick={() => void disconnectLocal(true)} disabled={disabled}>{labels.cancelSetup}</button>
        </div>
      </>}
      {linked && !setupPending && !prepared && <>
        <div className="flex items-center gap-2 rounded-md bg-[var(--bg-subtle)] px-2.5 py-2 text-[12px]">
          {status.state === "offline" ? <CloudOff className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" /> : <Server className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />}
          <span className="truncate font-medium" title={status.serverUrl ?? ""}>{status.serverUrl}</span>
          <LockKeyhole className="ml-auto h-3.5 w-3.5 shrink-0 text-[var(--color-green-text)]" aria-label={labels.privacy} />
        </div>
        {status.state === "offline" && <p className={subtle}>{ES.sync.offlineDescription}</p>}
        {status.state === "paused" && <p className={subtle}>{ES.sync.pausedDescription}</p>}
        <dl className="space-y-2 text-[12px]">
          <div className="flex justify-between gap-2"><dt className="text-[var(--text-secondary)]">{labels.lastSuccess}</dt><dd className="text-right text-[var(--text-primary)]">{lastSync(status.lastSyncedAt)}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-[var(--text-secondary)]">{labels.pending}</dt><dd className="font-medium tabular-nums text-[var(--text-primary)]">{status.pendingCount}</dd></div>
          {status.devicesCount !== null && <div className="flex justify-between gap-2"><dt className="text-[var(--text-secondary)]">{labels.devices}</dt><dd>{status.devicesCount}</dd></div>}
          {status.usage && <div>
            <div className="mb-1.5 flex justify-between gap-2"><dt className="text-[var(--text-secondary)]">{labels.storage}</dt><dd>{formatBytes(status.usage.bytesUsed)} / {formatBytes(status.usage.quotaBytes)}</dd></div>
            <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
              <div className="h-full rounded-full bg-[var(--accent-blue)]" style={{ width: `${status.usage.quotaBytes ? Math.min(100, Math.max(0, 100 * status.usage.bytesUsed / status.usage.quotaBytes)) : 0}%` }} />
            </div>
          </div>}
        </dl>
        {status.conflictsCount > 0 && <button type="button" disabled={disabled} onClick={() => setConflicts(true)} className="flex w-full justify-between rounded-md bg-[var(--color-yellow-surface-bg)] px-2.5 py-2 text-left text-[12px] font-medium text-[var(--color-yellow-text)]"><span>{labels.conflictCount(status.conflictsCount)}</span><span>{labels.conflictTitle} →</span></button>}
        <div className="flex flex-wrap items-center gap-2">
          {status.state === "paused" ? <button type="button" className={primary} disabled={disabled} onClick={() => void run("resume", async () => accept(await api.syncResume()))}>{labels.resume}</button> :
            <button type="button" className={primary} disabled={disabled || status.state === "syncing"} onClick={() => void run("sync", async () => accept(await api.syncNow()))}><RefreshCw className={`h-3.5 w-3.5 ${busy === "sync" || status.state === "syncing" ? "animate-spin" : ""}`} />{labels.syncNow}</button>}
          {status.state !== "paused" && <button type="button" className={secondary} disabled={disabled} onClick={() => void run("pause", async () => accept(await api.syncPause()))}>{labels.pause}</button>}
          <button type="button" aria-expanded={manage} disabled={disabled} className="ml-auto flex items-center gap-1.5 rounded-md px-1.5 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]" onClick={() => setManage((value) => !value)}>{manage ? labels.closeManage : labels.manage}<ChevronDown className={`h-3 w-3 transition-transform ${manage ? "rotate-180" : ""}`} /></button>
        </div>
        {manage && <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
          <button type="button" className={secondary} disabled={disabled || status.state === "offline"} onClick={() => void generatePairing()}>
            {busy === "pairing" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {labels.generatePairing}
          </button>
          {issuedPairing && <div className="space-y-1.5">
            <label htmlFor="cloud-issued-pairing" className="block text-[12px] font-medium">{labels.pairing}</label>
            <div className="flex gap-2">
              <input ref={pairingRef} id="cloud-issued-pairing" className={`${field} font-mono`} readOnly value={issuedPairing.code} />
              <button type="button" className={`${secondary} shrink-0`} onClick={() => void copyPairing()}><Copy className="h-3.5 w-3.5" />{labels.copyPairing}</button>
            </div>
            <p className={subtle}>{labels.pairingValidUntil(new Intl.DateTimeFormat("es", { hour: "numeric", minute: "2-digit" }).format(issuedPairing.expiresAt * 1000))}</p>
          </div>}
          {pairingMessage && <p role="status" className={subtle}>{pairingMessage}</p>}
          <button type="button" className={secondary} disabled={disabled} onClick={() => {
            setSettingPassword(!settingPassword);
            setPasswordSaved(false);
            clearAccess();
            setPasswordConfirmation("");
          }}>{settingPassword ? ES.common.cancel : labels.configurePasswordAccess}</button>
          {settingPassword && <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void savePassword(); }}>
            <p className={subtle}>{labels.passwordAccessHint}</p>
            <label className="block text-[12px]">{labels.accountUser}<input className={field} value={username} autoComplete="username" maxLength={64} disabled={disabled} onChange={(event) => setUsername(event.target.value)} /></label>
            <label className="block text-[12px]">{labels.accountPassword}<input className={field} type="password" value={password} autoComplete="new-password" maxLength={256} disabled={disabled} onChange={(event) => setPassword(event.target.value)} /></label>
            <label className="block text-[12px]">{labels.confirmAccountPassword}<input className={field} type="password" value={passwordConfirmation} autoComplete="new-password" maxLength={256} disabled={disabled} onChange={(event) => setPasswordConfirmation(event.target.value)} /></label>
            <button type="submit" className={primary} disabled={disabled || !canSetPassword}>{labels.savePasswordAccess}</button>
          </form>}
          {passwordSaved && <p role="status" className={subtle}>{labels.passwordAccessReady}</p>}
          <button type="button" className={secondary} disabled={disabled} onClick={() => {
            setNewAddress(status.serverUrl ?? "");
            setChangingAddress(!changingAddress);
          }}>{changingAddress ? ES.common.cancel : labels.changeServer}</button>
          {changingAddress && <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); if (newAddress.trim()) void saveAddress(); }}>
            <p className={subtle}>{labels.changeServerHint}</p>
            <label className="block text-[12px]">{labels.server}<input type="url" className={field} disabled={disabled} value={newAddress} onChange={(event) => setNewAddress(event.target.value)} /></label>
            <button type="submit" className={primary} disabled={disabled || !newAddress.trim()}>{labels.saveServer}</button>
          </form>}
          <button type="button" className={secondary} disabled={disabled} onClick={() => setDisconnect(true)}>{labels.disconnect}</button>
          <CloudDockerGuide serverConfigured />
        </div>}
      </>}
      {!importOnly && !linked && wantsCloud && !prepared && <CloudDockerGuide />}
      {disconnect && linked && <div role="alert" className="space-y-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-3">
        <p className="text-[12px] font-semibold">{labels.disconnectTitle}</p>
        <p className={subtle}>{labels.disconnectDescription}</p>
        {status.pendingCount > 0 && <p className={subtle}>{labels.disconnectPending}</p>}
        {status.conflictsCount > 0 && <p className={subtle}>{labels.disconnectConflict}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondary} disabled={disabled} onClick={() => void disconnectLocal(true)}>{labels.disconnectConfirm}</button>
          <button type="button" className="rounded-md px-2 text-[12px] text-[var(--text-secondary)]" disabled={disabled} onClick={() => setDisconnect(false)}>{ES.common.cancel}</button>
        </div>
      </div>}
      {(message || (linked && status.errorCode) || statusError) && <p role="alert" className="rounded-md bg-[var(--color-red-surface-bg)] px-2.5 py-2 text-[12px] leading-relaxed text-[var(--color-red-text)]">{message || (status.errorCode ? syncErrorMessage(status.errorCode) : statusError)}</p>}
    </div>}
    {onBack && <button
      type="button"
      disabled={disabled}
      onClick={onBack}
      className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
    >
      <ArrowLeft className="h-3.5 w-3.5" />
      {ES.onboarding.back}
    </button>}
  </section>;
}
