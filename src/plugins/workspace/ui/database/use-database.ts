"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/components/Toaster";
import { useT } from "@/components/I18nProvider";
import { pressButtonAction } from "../../actions/details";
import { addRowAction, setCellAction, updateSchemaAction, type DatabaseData } from "../../actions/databases";
import { archivePageAction, restorePageAction } from "../../actions/pages";
import { duplicateRowAction, placeRowAction } from "../../actions/rows";
import { isComputed, newId, TITLE, withCell, type DbSchema } from "../../model";
import { createReloadGate } from "./reload-gate";
import { useLiveJobs } from "../live-jobs";
import { onLiveChange } from "@/lib/live-events";
import { postJson } from "../job/post-json";

/** The views' state and the changes to the database: shared by the page and the blocks. `row`: a row's own page — that row only is read. */
export function useDatabase(initial: DatabaseData | null, dbId: number, row?: number) {
  const t = useT();
  const [data, setData] = useState<DatabaseData | null>(initial);
  const [error, setError] = useState("");
  const dataRef = useRef(data);
  useEffect(() => {
    dataRef.current = data;
  });
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const schemaSaving = useRef<Promise<unknown>>(Promise.resolve());
  const schemaTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // (Which reads may replace what is shown while edits are on their way: reload-gate.ts.)
  const gate = useRef(createReloadGate()).current;
  // One read at a time: asked again while one is on its way (cards at work, the server's change events), one more follows it — never a
  // pile of reads (a slow board takes seconds; the page's server calls go one after another, and your click would wait behind them all).
  const loading = useRef(false);
  const wanted = useRef(false);
  // (how long the last read took: the next one asked for by a change waits at least twice that — a busy server isn't kept busy by one tab)
  const took = useRef(0);
  const reloadRef = useRef<() => Promise<void>>(async () => {});
  const reload = useCallback(async () => {
    if (loading.current) return void (wanted.current = true);
    // (Saves are open: the read waits for the last answer — then one read follows.)
    if (!gate.request()) return;
    loading.current = true;
    const started = performance.now();
    try {
      const ticket = gate.begin();
      const r = await postJson<{ data: DatabaseData }>("/api/workspace/read", { what: "database", dbId, ...(row !== undefined ? { row } : {}) });
      if (r.ok && !gate.accept(ticket)) return;
      if (r.ok) {
        setData(r.data);
        setError("");
      } else setError(r.error);
    } finally {
      took.current = performance.now() - started;
      loading.current = false;
      if (wanted.current) {
        wanted.current = false;
        setTimeout(() => void reloadRef.current(), Math.max(1000, 2 * took.current));
      }
    }
  }, [dbId, gate, row]);
  useEffect(() => {
    reloadRef.current = reload;
  }, [reload]);
  useEffect(() => {
    if (initial) return;
    let live = true;
    void postJson<{ data: DatabaseData }>("/api/workspace/read", { what: "database", dbId, ...(row !== undefined ? { row } : {}) }).then((r) => {
      if (!live) return;
      if (r.ok) {
        setData(r.data);
        setError("");
      } else setError(r.error);
    });
    return () => {
      live = false;
    };
  }, [initial, dbId, row]);

  // The assistant (the chat in the sidebar) changed the workspace: the rows and the schema are read again.
  useEffect(() => {
    const again = () => void reload();
    window.addEventListener("ws-changed", again);
    return () => window.removeEventListener("ws-changed", again);
  }, [reload]);

  // Changes from elsewhere (another tab, an agent through the MCP, the Lage, a todo ticked on the Todos tab): the data is
  // read again — this database only, not the page (an editor being typed in stays as it is). A burst is one read, at most
  // every 1.5 s; in a hidden tab it waits until the tab is shown.
  useEffect(() => {
    const topics = new Set(["workspace", "todos", "attention", "kanban", "work", "sync"]) /* a run that ends: a jobs database settles it as it reloads */;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stale = false;
    const read = () => {
      timer = null;
      if (document.visibilityState === "hidden") return void (stale = true);
      stale = false;
      void reload();
    };
    const onChange = (topic: string) => {
      if (topics.has(topic) && !timer) timer = setTimeout(read, Math.max(1500, 2 * took.current));
    };
    const shown = () => document.visibilityState === "visible" && stale && read();
    const off = onLiveChange(onChange);
    document.addEventListener("visibilitychange", shown);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", shown);
      off();
    };
  }, [reload]);

  // A board of jobs: cards move on without a click (a worker ends, or only ends its turn, which nothing announces).
  useLiveJobs(reload, !!data?.extras?.jobs);

  const reloadSoon = useCallback(() => {
    if (reloadTimer.current) clearTimeout(reloadTimer.current);
    reloadTimer.current = setTimeout(() => void reload(), 600);
  }, [reload]);

  /** Persist the schema now (waits for one in flight). Returns the error, or null. */
  const saveSchema = useCallback(
    async (schema: DbSchema): Promise<string | null> => {
      const run = schemaSaving.current.then(() => updateSchemaAction(dbId, schema));
      schemaSaving.current = run;
      const r = await run;
      if (!r.ok) return r.error;
      await reload();
      return null;
    },
    [dbId, reload],
  );

  /** A view's change: shown at once, saved a moment later. */
  const changeSchema = useCallback(
    (fn: (s: DbSchema) => DbSchema) => {
      const cur = dataRef.current;
      if (!cur) return;
      const next = fn(cur.schema);
      setData({ ...cur, schema: next });
      dataRef.current = { ...cur, schema: next };
      if (schemaTimer.current) clearTimeout(schemaTimer.current);
      schemaTimer.current = setTimeout(() => {
        schemaSaving.current = schemaSaving.current.then(() => updateSchemaAction(dbId, dataRef.current!.schema));
      }, 350);
    },
    [dbId],
  );

  /** The cells written but not yet confirmed ("<row>:<property>"): shown faded until the server answers. */
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  /** Each cell's latest edit: only that one's answer settles it (an earlier one still in flight doesn't). */
  const edits = useRef(new Map<string, number>());

  const set = useCallback(
    (rowId: number, propId: string, value: unknown) => {
      const cur = dataRef.current;
      if (!cur) return;
      const key = `${rowId}:${propId}`;
      gate.startEdit();
      const old = cur.rows.find((r) => r.id === rowId);
      const before = propId === TITLE ? old?.title : old?.cells[propId];
      const n = (edits.current.get(key) ?? 0) + 1;
      edits.current.set(key, n);
      // Shown at once, as it will be stored (typed "12,5" is the number 12.5) …
      const next = { ...cur, rows: withCell(cur.rows, cur.schema.properties, rowId, propId, value) };
      dataRef.current = next;
      setData(next);
      setPending((s) => new Set(s).add(key));
      // … saved after any schema change in flight (a new option must be there first); confirmed, or put back as it was.
      const settle = (r: { ok: boolean; error?: string }) => {
        // (The last open save answered while a read was dropped: read once now, so what the server holds is what is shown.)
        if (gate.endEdit()) reloadSoon();
        if (edits.current.get(key) !== n) return r;
        edits.current.delete(key);
        setPending((s) => {
          const left = new Set(s);
          left.delete(key);
          return left;
        });
        if (!r.ok) {
          toast(r.error || t("Could not save."), { tone: "error" });
          const now = dataRef.current;
          if (now) setData({ ...now, rows: withCell(now.rows, now.schema.properties, rowId, propId, before ?? null) });
        } else if (cur.schema.properties.some(isComputed) || typeof value === "string" && value.trim().startsWith("=") || cur.rows.some((r) => Object.keys(r.cells).some((k) => k.endsWith("=")))) reloadSoon();
        return r;
      };
      schemaSaving.current = schemaSaving.current
        .then(() => setCellAction(rowId, propId, value))
        .then(
          (r) => settle(r as { ok: boolean; error?: string }),
          (e: unknown) => settle({ ok: false, error: e instanceof Error ? e.message : String(e) }),
        );
    },
    [reloadSoon, gate, t],
  );
  const isPending = useCallback((rowId: number, propId: string) => pending.has(`${rowId}:${propId}`), [pending]);
  /** Done when everything written so far is saved. */
  const saved = useCallback(() => schemaSaving.current, []);

  /** A button field pressed: its routine runs on the row, then the rows are read again (what it changed). */
  const press = useCallback(
    async (rowId: number, propId: string) => {
      const r = await pressButtonAction(rowId, propId);
      if (!r.ok) return void toast(r.error, { tone: "error" });
      if (r.status === "failed") toast(r.error || t("Failed."), { tone: "error" });
      else if (r.status === "started") toast(t("The agent is running — it shows in the Code tab."));
      await reload();
    },
    [reload, t],
  );

  const addOption = useCallback(
    (propId: string, name: string): string => {
      const id = newId("o");
      changeSchema((s) => ({
        ...s,
        properties: s.properties.map((p) => (p.id === propId ? { ...p, options: [...(p.options ?? []), { id, name, color: ["gray", "blue", "green", "orange", "purple", "pink", "red", "yellow", "brown"][(p.options?.length ?? 0) % 9], group: p.type === "status" ? ("todo" as const) : undefined }] } : p)),
      }));
      return id;
    },
    [changeSchema],
  );

  const addRow = useCallback(
    async (cells: Record<string, unknown> = {}, title = "", templateId?: number, params?: Record<string, string>): Promise<number | null> => {
      await schemaSaving.current;
      const r = await addRowAction(dbId, { title, cells, templateId, params });
      if (!r.ok) {
        toast(r.error, { tone: "error" });
        return null;
      }
      await reload();
      return r.id;
    },
    [dbId, reload],
  );

  const removeRow = useCallback(
    async (rowId: number) => {
      // Gone from the screen at once: the save and the read after it can take seconds (they wait behind a read on its way).
      // The gate keeps such an earlier read from bringing the row back; a refusal reads it back.
      gate.startEdit();
      const cur = dataRef.current;
      if (cur) {
        dataRef.current = { ...cur, rows: cur.rows.filter((x) => x.id !== rowId) };
        setData(dataRef.current);
      }
      const r = await archivePageAction(rowId).finally(() => gate.endEdit());
      if (!r.ok) toast(r.error, { tone: "error" });
      else
        toast(t("Moved to the trash."), {
          action: {
            label: t("Undo"),
            run: async () => {
              const back = await restorePageAction(rowId);
              if (!back.ok) toast(back.error, { tone: "error" });
              await reload();
            },
          },
        });
      await reload();
    },
    [reload, gate, t],
  );

  const duplicateRow = useCallback(
    async (rowId: number) => {
      const r = await duplicateRowAction(rowId);
      if (!r.ok) toast(r.error, { tone: "error" });
      await reload();
    },
    [reload],
  );

  /** A row placed between two others (the board's manual order): shown at once, then saved. */
  const place = useCallback(
    (rowId: number, after: number | null, before: number | null) => {
      const cur = dataRef.current;
      if (!cur) return;
      const row = cur.rows.find((r) => r.id === rowId);
      if (!row) return;
      const rest = cur.rows.filter((r) => r.id !== rowId);
      const at = before !== null ? rest.findIndex((r) => r.id === before) : after !== null ? rest.findIndex((r) => r.id === after) + 1 : 0;
      rest.splice(at < 0 ? rest.length : at, 0, row);
      setData({ ...cur, rows: rest });
      schemaSaving.current = schemaSaving.current.then(() => placeRowAction(rowId, after, before)).then((r) => {
        if (!r.ok) {
          toast((r as { error: string }).error, { tone: "error" });
          void reload();
        }
        return r;
      });
    },
    [reload],
  );

  void t;
  /** A cell shown as it will be — nothing saved: the card moves at your click; the next read says how it really went. */
  const preview = useCallback((rowId: number, propId: string, value: unknown) => {
    const cur = dataRef.current;
    if (cur) setData({ ...cur, rows: withCell(cur.rows, cur.schema.properties, rowId, propId, value) });
  }, []);
  return { data, error, reload, preview, saveSchema, changeSchema, set, saved, isPending, press, addOption, addRow, removeRow, duplicateRow, place };
}

// ---------------------------------------------------------------------------
// The view area
// ---------------------------------------------------------------------------

export type Api = ReturnType<typeof useDatabase>;
