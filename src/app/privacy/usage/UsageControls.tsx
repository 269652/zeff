"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useT } from "@/components/I18nProvider";
import { Switch } from "@/components/Switch";
import { confirmAction } from "@/components/confirm";
import { clearUsageAction, setUsageRecordingAction } from "./actions";

/** The switch of what Zeff notes about its use — saved on change. */
export function UsageSwitch({ on, demo }: { on: boolean; demo: boolean }) {
  const t = useT();
  const router = useRouter();
  // (what you just chose, until the page says the same)
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [pending, start] = useTransition();
  const checked = chosen ?? on;
  return (
    <Switch
      checked={checked && !demo}
      disabled={pending || demo}
      label={t("Note how Zeff is used")}
      labelOn={t("On — names and counts are noted")}
      labelOff={demo ? t("Off — a demo account's use is never noted") : t("Off — nothing is noted")}
      onChange={(v) => {
        setChosen(v);
        start(async () => {
          await setUsageRecordingAction(v);
          router.refresh();
          setChosen(null);
        });
      }}
    />
  );
}

/** Everything noted, deleted — asked first. */
export function ClearUsageButton({ disabled }: { disabled: boolean }) {
  const t = useT();
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className="btn btn-sm"
      disabled={disabled || pending}
      onClick={() => {
        if (!confirmAction(t("Delete everything Zeff noted about its use in this account? This can't be undone."))) return;
        start(async () => {
          await clearUsageAction();
          router.refresh();
        });
      }}
    >
      {t("Delete everything noted")}
    </button>
  );
}
