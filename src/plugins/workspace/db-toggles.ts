import { extensionPoint } from "@/lib/plugin-kit/extension-point";

/**
 * A slot in a database's view bar that other plugins fill: a switch about this database that belongs to them — "In Meine Lage" on a
 * Jira board's database (the Jira briefing plugin), say. The Workspace knows none of them: each contribution says for which databases
 * it is there, whether it is on, and what switching it does. Server only.
 */
export type DbToggle = {
  /** Unique within its plugin ("meine-lage"). */
  id: string;
  /** What the switch says, in the user's language (t()). */
  label: () => string;
  /** Its tooltip. */
  tip?: () => string;
  /** Whether it is there for this database. */
  applies: (dbId: number) => boolean;
  /** Whether it is on now. */
  get: (dbId: number) => boolean;
  /** Switched: what follows (may take a moment — the database is read again after). */
  set: (dbId: number, on: boolean) => Promise<void> | void;
};

export const dbTogglesPoint = extensionPoint<DbToggle[]>("workspace.dbToggles");

export type DbToggleView = { id: string; label: string; tip?: string; on: boolean };

const keyOf = (plugin: string, id: string) => `${plugin}:${id}`;

/** The switches the installed plugins put on this database. */
export function togglesFor(dbId: number): DbToggleView[] {
  return dbTogglesPoint.list().flatMap(({ plugin, impl }) =>
    impl.flatMap((x) => {
      try {
        return x.applies(dbId) ? [{ id: keyOf(plugin, x.id), label: x.label(), ...(x.tip ? { tip: x.tip() } : {}), on: !!x.get(dbId) }] : [];
      } catch (e) {
        console.error(`[workspace] the switch ${keyOf(plugin, x.id)} failed`, e);
        return [];
      }
    }),
  );
}

/** One switched (its id as togglesFor gives it). */
export async function setToggle(id: string, dbId: number, on: boolean): Promise<void> {
  for (const { plugin, impl } of dbTogglesPoint.list())
    for (const x of impl)
      if (keyOf(plugin, x.id) === id) {
        if (!x.applies(dbId)) throw new Error("That switch isn't there for this database.");
        await x.set(dbId, on);
        return;
      }
  throw new Error("No such switch.");
}

/**
 * A button in the same slot that opens a small form in a lightbox — "Project: BMG GSB 11" on a Jira board, say: set something up for
 * this database without leaving it. The form is declared (fields), the Workspace draws it; what it does is the plugin's.
 */
export type DbFormField = { name: string; label: string; type: "text" | "select" | "textarea" | "composer"; value?: string; placeholder?: string; options?: { value: string; label: string }[]; help?: string; /** type "composer": what it is put together from. */ composer?: DbComposer };

/**
 * A field that is put together by dragging (a team of agents from presets, say): presets on the left, slots on the right that take them —
 * each item opened to change its fields, items reordered by dragging. Its value: the items as JSON ({ key?, slot, preset, values }[] —
 * `key`: an item that was there already keeps it).
 */
export type DbComposer = {
  presets: { id: string; label: string; icon?: string; slot: string; hint?: string; values: Record<string, string> }[];
  slots: { id: string; label: string; hint?: string; min?: number; max?: number }[];
  /** An item's fields (`slots`: only on items in these). `title`: its name on the item, when it has one. */
  fields: { name: string; label: string; type: "text" | "textarea" | "select"; options?: { value: string; label: string }[]; placeholder?: string; slots?: string[] }[];
};
export type ComposerItem = { key?: string; slot: string; preset: string; values: Record<string, string> };
export type DbForm = {
  id: string;
  /** The button's words ("Project: BMG GSB 11"). */
  label: (dbId: number) => string;
  tip?: () => string;
  applies: (dbId: number) => boolean;
  /** The lightbox: its title and fields as they stand now. */
  form: (dbId: number) => { title: string; intro?: string; submit: string; fields: DbFormField[] };
  /** Sent: what it does — its answer is said (a sentence), an error is shown in the form. */
  send: (dbId: number, values: Record<string, string>) => Promise<string | void> | string | void;
};

export const dbFormsPoint = extensionPoint<DbForm[]>("workspace.dbForms");

export type DbFormView = { id: string; label: string; tip?: string; title: string; intro?: string; submit: string; fields: DbFormField[] };

export function formsFor(dbId: number): DbFormView[] {
  return dbFormsPoint.list().flatMap(({ plugin, impl }) =>
    impl.flatMap((x) => {
      try {
        if (!x.applies(dbId)) return [];
        const f = x.form(dbId);
        return [{ id: keyOf(plugin, x.id), label: x.label(dbId), ...(x.tip ? { tip: x.tip() } : {}), title: f.title, ...(f.intro ? { intro: f.intro } : {}), submit: f.submit, fields: f.fields }];
      } catch (e) {
        console.error(`[workspace] the form ${keyOf(plugin, x.id)} failed`, e);
        return [];
      }
    }),
  );
}

export async function sendForm(id: string, dbId: number, values: Record<string, string>): Promise<string | void> {
  for (const { plugin, impl } of dbFormsPoint.list())
    for (const x of impl)
      if (keyOf(plugin, x.id) === id) {
        if (!x.applies(dbId)) throw new Error("That form isn't there for this database.");
        return x.send(dbId, values);
      }
  throw new Error("No such form.");
}
