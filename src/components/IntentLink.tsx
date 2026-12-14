"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ComponentProps, FocusEvent, MouseEvent, TouchEvent } from "react";

/**
 * A link of the always-there navigation (the header's tabs, the Workspace tree): the page behind it is fetched ahead when you
 * are about to open it — the pointer over it, the keyboard on it, a finger on it — not as soon as it is shown.
 *
 * Why: next/link fetches every link it shows ahead, and again whenever the page's state changed: the header and the tree are
 * some 60 links, so every page opened made the server render 60 others besides — on one thread, while the page's own data
 * waited behind them. Pointing at a link is a tenth of a second or more before the click, enough for the server's few ms.
 */
export function IntentLink({ onMouseEnter, onFocus, onTouchStart, ...props }: ComponentProps<typeof Link>) {
  const router = useRouter();
  const href = typeof props.href === "string" ? props.href : null;
  const ahead = () => {
    if (href) router.prefetch(href);
  };
  return (
    <Link
      prefetch={false}
      {...props}
      onMouseEnter={(e: MouseEvent<HTMLAnchorElement>) => {
        ahead();
        onMouseEnter?.(e);
      }}
      onFocus={(e: FocusEvent<HTMLAnchorElement>) => {
        ahead();
        onFocus?.(e);
      }}
      onTouchStart={(e: TouchEvent<HTMLAnchorElement>) => {
        ahead();
        onTouchStart?.(e);
      }}
    />
  );
}
