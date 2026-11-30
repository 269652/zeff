"use server";

import { run } from "./shared";

/** A page's speaking address set (slugs.ts) — empty: none again. Its address now. */
export async function setPageSlugAction(pageId: number, slug: string) {
  return run(async () => {
    const s = (await import("../slugs")).claimSlug(Number(pageId), String(slug ?? "").slice(0, 120), { exact: true });
    return { slug: s, href: `/workspace/${s ?? Number(pageId)}` };
  });
}
