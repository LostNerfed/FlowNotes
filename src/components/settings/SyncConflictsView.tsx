import { AlertCircle, ArrowLeft, FileText, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ES } from "../../i18n/es";
import { api } from "../../lib/ipc";
import type { SyncConflictDetails, SyncConflictSummary, SyncResolveInput } from "../../lib/types";
import { syncErrorMessage, useSyncStore } from "../../stores/syncStore";

interface Props { onClose: () => void; epoch: number }

export function SyncConflictsView({ onClose, epoch }: Props) {
  const [conflicts, setConflicts] = useState<SyncConflictSummary[]>([]);
  const [detail, setDetail] = useState<SyncConflictDetails | null>(null);
  const [selection, setSelection] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState<SyncResolveInput["resolution"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const request = useRef(0);
  const mounted = useRef(true);
  const busy = useRef(false);
  const current = () => mounted.current && useSyncStore.getState().workspaceEpoch === epoch;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  useEffect(() => {
    const seq = ++request.current;
    setLoading(true);
    setError(null);
    api.syncConflicts().then((items) => {
      if (!current() || seq !== request.current) return;
      setConflicts(items);
      setSelection((previous) => items.some((item) => item.id === previous) ? previous : items[0]?.id ?? null);
    }).catch((err) => {
      if (current() && seq === request.current) setError(syncErrorMessage(err));
    }).finally(() => {
      if (current() && seq === request.current) setLoading(false);
    });
    return () => { ++request.current; };
  }, [epoch, reload]);

  useEffect(() => {
    let cancelled = false;
    setDetail(null);
    setAction(null);
    if (!selection) return;
    api.syncConflictDetails(selection).then((value) => {
      if (!cancelled && current()) setDetail(value);
    }).catch((err) => {
      if (!cancelled && current()) setError(syncErrorMessage(err));
    });
    return () => { cancelled = true; };
  }, [selection, epoch, reload]);

  const resolve = async () => {
    if (!detail || !action || busy.current) return;
    busy.current = true;
    setLoading(true);
    setError(null);
    try {
      const status = await api.syncResolveConflict({
        id: detail.id,
        resolution: action,
        expectedRemoteRevision: detail.remoteRevision,
      });
      if (current()) {
        useSyncStore.getState().acceptStatus(status, epoch);
        setDetail(null);
        setSelection(null);
        setReload((n) => n + 1);
      }
    } catch (err) {
      if (current()) setError(syncErrorMessage(err));
    } finally {
      busy.current = false;
      if (current()) { setLoading(false); setAction(null); }
    }
  };

  return (
    <div className="space-y-3" aria-label={ES.settings.cloud.conflictTitle}>
      <button type="button" onClick={onClose} disabled={loading && Boolean(action)} className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50">
        <ArrowLeft className="h-3.5 w-3.5" />{ES.settings.cloud.title}
      </button>
      <p className="font-semibold text-[var(--text-primary)]">{ES.settings.cloud.conflictTitle}</p>
      <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">{ES.sync.conflictDescription}</p>
      {error && <div role="alert" className="rounded-md bg-[var(--color-red-surface-bg)] p-2 text-[12px] text-[var(--color-red-text)]">{error}
        <button type="button" className="ml-2 underline" disabled={loading} onClick={() => setReload((n) => n + 1)}>{ES.sync.retry}</button>
      </div>}
      {loading && !detail && <div role="status" className="flex items-center gap-2 text-[12px] text-[var(--text-muted)]"><Loader2 className="h-4 w-4 animate-spin" />{ES.common.loading}</div>}
      {!loading && conflicts.length === 0 && <p className="rounded-md border border-[var(--border-hairline)] px-3 py-4 text-center text-[12px] text-[var(--text-secondary)]">{ES.sync.noConflicts}</p>}
      {conflicts.length > 0 && <ul className="max-h-36 space-y-1 overflow-y-auto" aria-label={ES.settings.cloud.conflictTitle}>
        {conflicts.map((item) => <li key={item.id}>
          <button type="button" disabled={loading} onClick={() => setSelection(item.id)} aria-pressed={selection === item.id} className={`flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left text-[12px] ${selection === item.id ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]" : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"}`}>
            <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 break-all">{item.paths.join(" · ") || ES.sync.conflictFile}</span>
          </button></li>)}
      </ul>}
      {detail && <div className="space-y-3 rounded-lg border border-[var(--border-hairline)] p-3">
        <div className="grid gap-2 sm:grid-cols-2">
          {([["conflictLocal", detail.localText], ["conflictRemote", detail.remoteText]] as const).map(([name, value]) => (
            <div key={name} className="min-w-0">
              <h4 className="mb-1.5 text-[12px] font-medium text-[var(--text-secondary)]">{ES.sync[name]}</h4>
              <pre className="h-36 overflow-auto rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5 text-[11px] leading-relaxed whitespace-pre-wrap break-all text-[var(--text-primary)]">{value ?? ES.sync.noVersion}</pre>
            </div>
          ))}
        </div>
        {detail.baseText !== null && <details className="text-[12px] text-[var(--text-secondary)]">
          <summary className="cursor-pointer">{ES.sync.conflictBase}</summary>
          <pre className="mt-2 max-h-28 overflow-auto whitespace-pre-wrap break-all rounded-md bg-[var(--bg-canvas)] p-2 text-[11px]">{detail.baseText}</pre>
        </details>}
        {!action ? <div className="flex flex-wrap gap-2">
          <button type="button" disabled={loading} onClick={() => setAction("local")} className="rounded-md border border-[var(--border-hairline)] px-2.5 py-1.5 text-[12px] font-medium hover:bg-[var(--bg-hover)]">{ES.sync.chooseLocal}</button>
          <button type="button" disabled={loading} onClick={() => setAction("remote")} className="rounded-md border border-[var(--border-hairline)] px-2.5 py-1.5 text-[12px] font-medium hover:bg-[var(--bg-hover)]">{ES.sync.chooseRemote}</button>
        </div> : <div className="space-y-2 rounded-md bg-[var(--bg-subtle)] p-2.5 text-[12px]">
          <p className="flex gap-1.5 font-medium"><AlertCircle className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />{action === "local" ? ES.sync.confirmLocal : ES.sync.confirmRemote}</p>
          <p className="text-[var(--text-secondary)]">{ES.sync.compareHint}</p>
          <div className="flex gap-2">
            <button type="button" disabled={loading} onClick={() => void resolve()} className="rounded-md bg-[var(--accent-blue)] px-3 py-1.5 font-medium text-white disabled:opacity-50">{ES.common.confirm}</button>
            <button type="button" disabled={loading} onClick={() => setAction(null)} className="rounded-md px-2 py-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">{ES.common.cancel}</button>
          </div>
        </div>}
      </div>}
    </div>
  );
}
