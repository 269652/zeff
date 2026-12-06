import { createContext, Fragment, useContext, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { parseMarkdown, type MdBlock, type MdInline } from "@/lib/markdown";
import { useT } from "@/components/I18nProvider";
import type { T } from "@/lib/i18n/shared";

const MathTex = dynamic(() => import("@/components/MathTex").then((m) => m.MathTex));

/**
 * How the plain words of a Markdown text show — the references in them as links with their cards, say (a chat sets it: tickets, todos,
 * merge requests, people). Not set: as they are. Code, links and images are never touched.
 */
export const MarkdownWords = createContext<((text: string) => ReactNode) | null>(null);

function Words({ v }: { v: string }) {
  const as = useContext(MarkdownWords);
  return <>{as ? as(v) : v}</>;
}

/**
 * A context message's Markdown as elements (no raw HTML, so pasted content can't run
 * scripts). `image` turns an image reference ("attachment:12", "paste:…", a URL) into a
 * src to show, or null to show its alt text instead.
 */
export function Markdown({ text, image, className = "" }: { text: string; image?: (target: string) => string | null; className?: string }) {
  const t = useT();
  const resolve = image ?? ((target: string) => (/^https?:/i.test(target) ? target : null));
  return <div className={`space-y-2 text-sm leading-relaxed ${className}`}>{blocks(parseMarkdown(text), resolve, t)}</div>;
}

function blocks(bs: MdBlock[], img: (target: string) => string | null, t: T) {
  return bs.map((b, i) => <Fragment key={i}>{block(b, img, t)}</Fragment>);
}

function block(b: MdBlock, img: (target: string) => string | null, t: T) {
  switch (b.t) {
    case "p":
      return <p>{inline(b.c, img, t)}</p>;
    case "h": {
      const cls = b.level <= 2 ? "text-base font-semibold" : "text-sm font-semibold";
      return <p className={cls}>{inline(b.c, img, t)}</p>;
    }
    case "quote":
      return <blockquote className="space-y-2 border-l-2 border-zinc-300 pl-3 text-zinc-600 dark:border-zinc-600 dark:text-zinc-400">{blocks(b.c, img, t)}</blockquote>;
    case "list": {
      const items = b.items.map((it, i) => (
        <li key={i}>
          {inline(it.c, img, t)}
          {it.sub.map((s, k) => (
            <Fragment key={k}>{block(s, img, t)}</Fragment>
          ))}
        </li>
      ));
      return b.ordered ? <ol className="ml-5 list-decimal space-y-0.5">{items}</ol> : <ul className="ml-5 list-disc space-y-0.5 [&_ul]:list-[circle] [&_ul_ul]:list-[square]">{items}</ul>;
    }
    case "code":
      return <pre tabIndex={0} className="overflow-x-auto rounded bg-zinc-100 p-2 font-mono text-xs dark:bg-zinc-900">{b.v}</pre>;
    case "table":
      return (
        <div className="overflow-x-auto">
          <table className="border-collapse text-xs">
            <thead>
              <tr>
                {b.head.map((c, i) => (
                  <th scope="col" key={i} className="border border-zinc-200 px-2 py-1 text-left font-semibold dark:border-zinc-700">{inline(c, img, t)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((c, k) => (
                    <td key={k} className="border border-zinc-200 px-2 py-1 align-top dark:border-zinc-700">{inline(c, img, t)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "math":
      return <MathTex tex={b.v} display />;
    case "hr":
      return <hr className="border-zinc-200 dark:border-zinc-700" />;
  }
}

function inline(c: MdInline[], img: (target: string) => string | null, t: T): React.ReactNode {
  return c.map((n, i) => {
    switch (n.t) {
      case "text":
        return <Words key={i} v={n.v} />;
      case "br":
        return <br key={i} />;
      case "strong":
        return <strong key={i}>{inline(n.c, img, t)}</strong>;
      case "em":
        return <em key={i}>{inline(n.c, img, t)}</em>;
      case "del":
        return <del key={i}>{inline(n.c, img, t)}</del>;
      case "code":
        return <code key={i} className="rounded bg-zinc-100 px-1 font-mono text-[0.85em] dark:bg-zinc-800">{n.v}</code>;
      case "math":
        return <MathTex key={i} tex={n.v} />;
      case "link":
        return (
          <a key={i} href={n.href} target="_blank" rel="noreferrer" className="text-indigo-600 underline decoration-indigo-300 hover:decoration-indigo-600 dark:text-indigo-400">
            {/* (a link's words stay words: no link in a link) */}
            <MarkdownWords.Provider value={null}>{inline(n.c, img, t)}</MarkdownWords.Provider>
          </a>
        );
      case "img": {
        const src = img(n.src);
        if (!src) return <span key={i} className="text-zinc-400">[{n.alt || t("image")}]</span>;
        return (
          <a key={i} href={src} target="_blank" rel="noreferrer" className="my-1 block w-fit">
            {/* eslint-disable-next-line @next/next/no-img-element -- pasted images, stored locally */}
            <img src={src} alt={n.alt} className="max-h-80 max-w-full rounded border border-zinc-200 dark:border-zinc-700" />
          </a>
        );
      }
    }
  });
}
