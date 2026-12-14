import type { ReactNode } from "react";

/**
 * One colour code for the whole Monitor: green ok, blue running, amber retry/duplicate/warning, red failed/dead,
 * grey idle, violet ⚡ chaos. Colour never carries meaning alone: every badge also has a word.
 */
export type Tone = "ok" | "running" | "warn" | "bad" | "idle" | "chaos";

export const TONE_BADGE: Record<Tone, string> = {
  ok: "bg-emerald-100 text-emerald-800",
  running: "bg-blue-100 text-blue-800",
  warn: "bg-amber-100 text-amber-900",
  bad: "bg-red-100 text-red-800",
  idle: "bg-slate-100 text-slate-700",
  chaos: "bg-violet-100 text-violet-800",
};

export const TONE_DOT: Record<Tone, string> = {
  ok: "bg-emerald-500",
  running: "bg-blue-500",
  warn: "bg-amber-500",
  bad: "bg-red-500",
  idle: "bg-slate-400",
  chaos: "bg-violet-500",
};

export function Panel({
  title,
  label,
  aside,
  className = "",
  bodyClassName = "",
  children,
}: {
  title: ReactNode;
  /** Accessible region name (defaults to the title when it is a string). */
  label?: string;
  aside?: ReactNode;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={label ?? (typeof title === "string" ? title : undefined)}
      className={`flex min-w-0 flex-col rounded-lg border border-slate-200 bg-white ${className}`}
    >
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-2.5">
        <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
        {aside ? <div className="text-xs text-slate-500">{aside}</div> : null}
      </div>
      <div className={`min-h-0 flex-1 px-4 py-3 ${bodyClassName}`}>{children}</div>
    </section>
  );
}

export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={`inline-block rounded px-1.5 py-0.5 text-xs font-medium ${TONE_BADGE[tone]}`}>
      {children}
    </span>
  );
}

export function Dot({ tone, pulse = false }: { tone: Tone; pulse?: boolean }) {
  return (
    <span
      aria-hidden
      className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${TONE_DOT[tone]} ${pulse ? "animate-pulse" : ""}`}
    />
  );
}

/** A labelled figure: label · value · optional note. Fixed height so changing values never shift the layout. */
export function Stat({
  label,
  value,
  note,
  tone,
  testId,
  dataValue,
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  tone?: Tone;
  testId?: string;
  dataValue?: number;
}) {
  return (
    <div className="min-w-0" data-testid={testId} data-value={dataValue}>
      <div className="truncate text-xs text-slate-500">{label}</div>
      <div className="flex items-center gap-1.5 text-xl font-semibold tabular-nums text-slate-900">
        {tone ? <Dot tone={tone} /> : null}
        <span className="truncate">{value}</span>
      </div>
      <div className="h-4 truncate text-xs text-slate-500">{note ?? ""}</div>
    </div>
  );
}
