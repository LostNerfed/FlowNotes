import { Check, ChevronDown, Copy, ExternalLink, Terminal } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { ES } from "../../i18n/es";
import { api } from "../../lib/ipc";

const labels = ES.settings.cloud.dockerGuide;
const subtle = "text-[12px] leading-relaxed text-[var(--text-secondary)]";
const installScriptUrl =
  "https://raw.githubusercontent.com/LostNerfed/FlowNotes/main/deploy/install.sh";
const githubGuideUrls = {
  windows: "https://github.com/LostNerfed/FlowNotes/blob/main/docs/windows.md",
  default: "https://github.com/LostNerfed/FlowNotes/blob/main/docs/self-hosted/install.md",
} as const;
const projectFlag = "--project-directory /opt/flownotes-sync";

function browserPlatform() {
  const userAgent = navigator.userAgent ?? "";
  if (userAgent.includes("Windows")) return "windows";
  if (userAgent.includes("Macintosh")) return "macos";
  return "other";
}

function sanitizeDomainInput(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "");
  return cleaned || "notas.tudominio.com";
}

function Command({ title, code }: { title: string; code: string }) {
  const [feedback, setFeedback] = useState<"copied" | "failed" | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setFeedback("copied");
    } catch {
      field.current?.focus();
      field.current?.select();
      setFeedback(document.execCommand?.("copy") ? "copied" : "failed");
    }
  };

  return (
    <div className="min-w-0 overflow-hidden rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)]">
      <div className="flex min-h-8 items-center justify-between gap-2 px-2.5">
        <p className="text-[12px] font-medium">{title}</p>
        <button
          type="button"
          aria-label={labels.copyCommand(title)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded px-1.5 py-1 text-[12px] hover:bg-[var(--bg-hover)]"
          onClick={() => void copy()}
        >
          {feedback === "copied" ? (
            <Check className="h-3.5 w-3.5" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
          {feedback === "copied" ? labels.copied : labels.copy}
        </button>
      </div>
      <textarea
        ref={field}
        readOnly
        spellCheck={false}
        wrap="off"
        value={code}
        rows={Math.min(code.split("\n").length, 4)}
        aria-label={title}
        className="block w-full resize-none overflow-auto border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-[11px] leading-5 text-[var(--text-primary)]"
      />
      <span
        role="status"
        className={
          feedback === "failed" ? "block px-2.5 py-1 text-[11px]" : "sr-only"
        }
      >
        {feedback === "copied"
          ? labels.copied
          : feedback === "failed"
            ? labels.copyFailed
            : ""}
      </span>
    </div>
  );
}

export function CloudDockerGuide({
  serverConfigured = false,
}: {
  serverConfigured?: boolean;
}) {
  const domainInputId = useId();
  const [method, setMethod] = useState<"funnel" | "domain">("funnel");
  const [domain, setDomain] = useState("notas.tudominio.com");
  const [platform, setPlatform] = useState(browserPlatform);

  useEffect(() => {
    let active = true;
    void api
      .getDesktopPlatform()
      .then((system) => {
        if (active) setPlatform(system);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const funnel = method === "funnel";
  const windows = platform === "windows";
  const guideUrl = windows ? githubGuideUrls.windows : githubGuideUrls.default;
  const connectHint = windows
    ? labels.connectHintWindows
    : platform === "macos"
      ? labels.connectHintMac
      : labels.connectHintOther;
  const sshCommand = windows
    ? "ssh.exe USUARIO@IP_DEL_VPS"
    : "ssh USUARIO@IP_DEL_VPS";
  const installArg = funnel
    ? "--funnel"
    : `--domain ${sanitizeDomainInput(domain)}`;
  const installCommand = `curl -fsSL ${installScriptUrl} | sudo bash -s -- ${installArg}`;

  return (
    <details className="group/guide border-t border-[var(--border-hairline)] pt-2">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md px-1.5 py-1.5 text-[12px] font-medium hover:bg-[var(--bg-hover)] [&::-webkit-details-marker]:hidden">
        <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
        <span>{labels.title}</span>
        <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)] transition-transform group-open/guide:rotate-180" />
      </summary>
      <div className="space-y-3 pt-2">
        <p className={subtle}>
          {labels.description}{" "}
          <a
            href={guideUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-medium text-[var(--accent-blue)] underline-offset-2 hover:underline"
          >
            <span>{labels.guideLink}</span>
            <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
          </a>
          .
        </p>

        <fieldset className="space-y-1">
          <legend className="text-[12px] font-medium">{labels.connection}</legend>
          <div className="grid grid-cols-2 gap-1 rounded-md bg-[var(--bg-subtle)] p-1">
            {(["funnel", "domain"] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={method === option}
                onClick={() => setMethod(option)}
                className={`min-h-8 rounded-[5px] px-2 text-[12px] font-medium ${
                  method === option
                    ? "bg-[var(--bg-canvas)] shadow-sm"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {labels[option]}
              </button>
            ))}
          </div>
        </fieldset>

        {!funnel && (
          <div className="space-y-1">
            <label htmlFor={domainInputId} className="block text-[12px] font-medium">
              {labels.domainLabel}
            </label>
            <input
              id={domainInputId}
              type="text"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="notas.tudominio.com"
              className="h-8 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-blue)]"
            />
            <span className={`block ${subtle}`}>{labels.domainHint}</span>
          </div>
        )}

        {serverConfigured && <ExistingServerCommands />}

        <ol className="list-decimal space-y-3.5 pl-5">
          <li className="min-w-0 space-y-1.5 pl-1 marker:text-[var(--text-secondary)]">
            <h4 className="text-[12px] font-semibold">{labels.connectTitle}</h4>
            <p className={subtle}>{connectHint}</p>
            <Command title={labels.sshCommand} code={sshCommand} />
          </li>

          <li className="min-w-0 space-y-1.5 pl-1 marker:text-[var(--text-secondary)]">
            <h4 className="text-[12px] font-semibold">{labels.installTitle}</h4>
            <p className={subtle}>
              {funnel ? labels.installFunnelHint : labels.installDomainHint}
            </p>
            <Command title={labels.installCommand} code={installCommand} />
          </li>

          <li className="min-w-0 space-y-1 pl-1 marker:text-[var(--text-secondary)]">
            <h4 className="text-[12px] font-semibold">{labels.linkTitle}</h4>
            <p className={subtle}>{labels.linkHint}</p>
          </li>
        </ol>

        {!serverConfigured && <ExistingServerCommands />}
      </div>
    </details>
  );
}

function ExistingServerCommands() {
  return (
    <details className="rounded-md border border-[var(--border-hairline)] p-2.5 text-[12px]">
      <summary className="cursor-pointer font-medium">
        {labels.existingTitle}
      </summary>
      <div className="space-y-2 pt-2">
        <p className={subtle}>{labels.existingHint}</p>
        <Command
          title={labels.serverStatus}
          code={`sudo docker compose ${projectFlag} ps`}
        />
        <Command
          title={labels.deviceCode}
          code={`sudo docker compose ${projectFlag} exec -T sync flownotes-sync admin pair`}
        />
        <Command
          title={labels.updateServer}
          code={`sudo docker compose ${projectFlag} pull && sudo docker compose ${projectFlag} up -d --wait`}
        />
      </div>
    </details>
  );
}
