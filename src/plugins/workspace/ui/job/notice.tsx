import type { ReactNode } from "react";

/** The tones a job card speaks in: amber — it waits for you —, sky — a plan —, indigo — at work —, red — something is out of reach —, emerald — done, zinc — quiet. */
export type Tone = "amber" | "sky" | "indigo" | "red" | "emerald" | "zinc";

const BOX: Record<Tone, string> = {
  amber: "bg-amber-50 ring-amber-300 dark:bg-amber-950/40 dark:ring-amber-800",
  sky: "bg-sky-50 ring-sky-200 dark:bg-sky-950/40 dark:ring-sky-900",
  indigo: "bg-indigo-50 ring-indigo-200 dark:bg-indigo-950/40 dark:ring-indigo-900",
  red: "bg-red-50 ring-red-200 dark:bg-red-950/30 dark:ring-red-900",
  emerald: "bg-emerald-50 ring-emerald-200 dark:bg-emerald-950/30 dark:ring-emerald-900",
  zinc: "bg-zinc-50 ring-zinc-200 dark:bg-zinc-900 dark:ring-zinc-800",
};
/** The headline colour of a tone, and the body colour. */
export const HEAD: Record<Tone, string> = {
  amber: "text-amber-800 dark:text-amber-300",
  sky: "text-sky-800 dark:text-sky-300",
  indigo: "text-indigo-800 dark:text-indigo-300",
  red: "text-red-800 dark:text-red-300",
  emerald: "text-emerald-800 dark:text-emerald-300",
  zinc: "text-zinc-700 dark:text-zinc-200",
};
export const BODY: Record<Tone, string> = {
  amber: "text-amber-900 dark:text-amber-200",
  sky: "text-sky-900 dark:text-sky-200",
  indigo: "text-indigo-900 dark:text-indigo-200",
  red: "text-red-800 dark:text-red-300",
  emerald: "text-emerald-800 dark:text-emerald-300",
  zinc: "text-zinc-600 dark:text-zinc-300",
};
const SIZE = { md: "rounded-md p-2 text-sm", sm: "rounded-md p-1.5 text-xs", xs: "rounded px-1.5 py-1 text-[11px]" } as const;

/** A coloured box on the card: what waits for you, what is going on, what is out of reach. One look for all of them. */
export function Notice({ tone, size = "md", className = "", children, ...rest }: { tone: Tone; size?: keyof typeof SIZE; className?: string; children: ReactNode } & Omit<React.HTMLAttributes<HTMLDivElement>, "className" | "children">) {
  return (
    <div className={`min-w-0 ring-1 ${SIZE[size]} ${BOX[tone]} ${className}`} {...rest}>
      {children}
    </div>
  );
}

/** The box's headline. */
export function NoticeTitle({ tone, children, className = "" }: { tone: Tone; children: ReactNode; className?: string }) {
  return <div className={`font-medium [overflow-wrap:anywhere] ${HEAD[tone]} ${className}`}>{children}</div>;
}

/** The small button of a box that is out of reach: ask again. */
export function AskAgain({ asking, onClick, label, busyLabel }: { asking: boolean; onClick: () => void; label: string; busyLabel: string }) {
  return (
    <button type="button" disabled={asking} aria-busy={asking || undefined} onClick={onClick} className="ml-auto cursor-pointer rounded px-1.5 ring-1 ring-red-300 hover:bg-red-100 focus-visible:ring-2 disabled:cursor-wait dark:ring-red-800 dark:hover:bg-red-900/40">
      {asking ? busyLabel : `↻ ${label}`}
    </button>
  );
}

/** A tab-like chip that folds something open (▸ / ▾ with its label). */
export function Fold({ open, onToggle, children, className = "", title }: { open: boolean; onToggle: () => void; children: ReactNode; className?: string; title?: string }) {
  return (
    <button type="button" aria-expanded={open} onClick={onToggle} title={title} className={`flex min-w-0 items-center gap-1 text-left ${className}`}>
      <span aria-hidden className="shrink-0">
        {open ? "▾" : "▸"}
      </span>
      {children}
    </button>
  );
}
