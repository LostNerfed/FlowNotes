import { documentDir, join } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import { Cloud, FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";
import flowNotesLogo from "../../../src-tauri/icons/brand/128x128.png";
import { ES } from "../../i18n/es";
import { CloudSettings } from "./CloudSettings";

export interface OnboardingVaultModalProps {
  isOpen: boolean;
  canDismiss?: boolean;
  onClose?: () => void;
  onSelectVault: (path: string) => Promise<boolean>;
}

export function OnboardingVaultModal({
  isOpen,
  canDismiss = false,
  onClose,
  onSelectVault,
}: OnboardingVaultModalProps) {
  const [defaultPath, setDefaultPath] = useState<string | null>(null);
  const [isResolvingDefault, setIsResolvingDefault] = useState(true);
  const [defaultResolveFailed, setDefaultResolveFailed] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [openingCloud, setOpeningCloud] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setOpeningCloud(false);
      return;
    }
    let cancelled = false;
    setDefaultPath(null);
    setIsResolvingDefault(true);
    setDefaultResolveFailed(false);

    documentDir()
      .then((docsDir) => join(docsDir, "FlowNotes"))
      .then((resolved) => {
        if (cancelled) return;
        const trimmed = resolved?.trim();
        if (trimmed && !trimmed.startsWith("~")) {
          setDefaultPath(trimmed);
        } else {
          setDefaultPath(null);
          setDefaultResolveFailed(true);
        }
        setIsResolvingDefault(false);
      })
      .catch(() => {
        if (cancelled) return;
        setDefaultPath(null);
        setDefaultResolveFailed(true);
        setIsResolvingDefault(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  if (!isOpen) {
    return null;
  }

  const handleUseDefault = async () => {
    if (!defaultPath || isResolvingDefault) return;
    setErrorMessage(null);
    setIsSubmitting(true);
    try {
      const ok = await onSelectVault(defaultPath);
      if (!ok) {
        setErrorMessage(ES.errors.generic);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleChooseFolder = async () => {
    setErrorMessage(null);
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: ES.onboarding.title,
      });
      if (typeof selected === "string" && selected.trim().length > 0) {
        setIsSubmitting(true);
        const ok = await onSelectVault(selected);
        if (!ok) {
          setErrorMessage(ES.errors.generic);
        }
        setIsSubmitting(false);
      }
    } catch {
      setErrorMessage(ES.errors.generic);
      setIsSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-vault-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[1px]"
    >
      <div className={`max-h-[calc(100dvh-2rem)] w-full max-w-[460px] overflow-y-auto rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-6 shadow-2xl ${canDismiss ? "" : "onboarding-arrival"}`}>
        <div className="flex items-center gap-2.5">
          {openingCloud ? (
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[9px] bg-[var(--color-blue-surface-bg)] text-[var(--accent-blue)]">
              <Cloud className="h-5 w-5" strokeWidth={1.75} />
            </div>
          ) : (
            <div aria-hidden="true" className="onboarding-brand relative h-10 w-10 shrink-0 overflow-hidden rounded-[9px] border border-[var(--border-hairline)] bg-white">
              {[0, 1, 2].map((bar) => (
                <img key={bar} src={flowNotesLogo} alt="" width={40} height={40} className={`onboarding-brand-bar onboarding-brand-bar-${bar} absolute inset-0 h-full w-full`} />
              ))}
            </div>
          )}
          <div>
            <p className="text-[12px] font-medium text-[var(--text-secondary)]">
              {ES.app.name}
            </p>
            <h2
              id="onboarding-vault-title"
              className="text-[18px] font-semibold tracking-tight text-[var(--text-primary)]"
            >
              {openingCloud ? ES.onboarding.openCloud : ES.onboarding.title}
            </h2>
          </div>
        </div>

        {openingCloud ? <div className="mt-4">
          <CloudSettings vaultPath={null} onImported={onSelectVault} onBack={() => setOpeningCloud(false)} />
        </div> : <>
          <p className="mt-3 text-[13.5px] leading-relaxed text-[var(--text-secondary)]">
            {ES.onboarding.description}
          </p>

          <div className="mt-4 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-subtle)] px-3 py-2">
            <p className="text-[11px] font-medium text-[var(--text-muted)]">
              {ES.onboarding.defaultLocation}
            </p>
            {isResolvingDefault ? (
              <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                {ES.onboarding.resolvingDefault}
              </p>
            ) : defaultPath ? (
              <p className="mt-0.5 truncate font-mono text-[12px] text-[var(--text-primary)]">
                {defaultPath}
              </p>
            ) : (
              <p className="mt-0.5 text-[12px] text-[var(--color-yellow-text)]">
                {ES.onboarding.defaultUnavailable}
              </p>
            )}
          </div>

          {errorMessage && (
            <p className="mt-3 text-[12.5px] text-[var(--color-red-text)]">
              {errorMessage}
            </p>
          )}

          <div className="mt-5 flex flex-col gap-2">
            <button
              type="button"
              disabled={isSubmitting || isResolvingDefault || !defaultPath || defaultResolveFailed}
              onClick={handleUseDefault}
              className="flex h-9 w-full items-center justify-center rounded-[6px] bg-[var(--accent-blue)] px-4 text-[13.5px] font-medium text-white transition-opacity hover:opacity-95 disabled:opacity-50"
            >
              {isSubmitting
                ? ES.onboarding.opening
                : isResolvingDefault
                  ? ES.onboarding.resolvingDefault
                  : ES.onboarding.useDefault}
            </button>

            <button
              type="button"
              disabled={isSubmitting}
              onClick={handleChooseFolder}
              className="flex h-9 w-full items-center justify-center gap-2 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 text-[13.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-60"
            >
              <FolderOpen className="h-4 w-4 text-[var(--text-secondary)]" />
              <span>{ES.onboarding.chooseFolder}</span>
            </button>

            {!canDismiss && <button
              type="button"
              disabled={isSubmitting}
              onClick={() => setOpeningCloud(true)}
              className="mt-1 flex h-8 w-full items-center justify-center gap-2 rounded-[6px] text-[13px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-60"
            >
              <Cloud className="h-4 w-4" strokeWidth={1.75} />
              {ES.onboarding.openCloud}
            </button>}

            {canDismiss && onClose && (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={onClose}
                className="mt-1 flex h-8 w-full items-center justify-center rounded-[6px] text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                {ES.common.cancel}
              </button>
            )}
          </div>
        </>}
      </div>
    </div>
  );
}
