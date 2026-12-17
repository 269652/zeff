import { collectionProviders } from "@/lib/items/point";
import "@/lib/items/tickets"; // registers the own keys' (KB-…, WS-…) hover cards for jira/store's getTicketCards (the slot in lib/jira/ticket-card-shared.ts)
import { workspaceCollections } from "./collections";
import { apiPoint } from "@/lib/plugins/api-point";
import { WORKSPACE_API } from "./api";
import { proposalSources } from "@/lib/proposals/point";
import { CHANGE_PROPOSALS } from "./change-proposals";
import "./routine-reports"; // (an agent's reports become final when its todo is ticked off)
import "./routine-agent"; // (an agent routine's permissions: guards and the tools approved for its worker)
import "./data-views/flow-actions"; // (data.views, data.query, data.answer: the views over Zeff's own data, for lambdas and flows)
import { workspaceWidgets } from "./widget-point";
import { workspaceMetrics } from "./metric-point";
import fs from "node:fs";
import path from "node:path";
import { isEnabled, scanPlugins } from "@/lib/ext/registry";
import { workspacePackages } from "./packages-point";
import type { WorkspacePackage } from "./packages";
import { CORE_METRICS } from "./metrics-core";
import { listOutputs, getOutput } from "./widget-outputs";
import type { MetricProvider } from "./metric-point";

/** The numbers widgets published (zeff.publish) as Kennzahlen: in formulas (kennzahl("name")), on the Kennzahlen page, in Today. */
function widgetOutputMetrics(): MetricProvider[] {
  try {
    return listOutputs({ values: false })
      .filter((o) => o.kind === "number")
      .map((o) => ({
        label: o.label,
        unit: o.unit,
        what: o.widget ? `Published by the widget „${o.widget}“` : "Published by a widget",
        read: () => {
          const v = getOutput(o.key)?.value;
          return typeof v === "number" && Number.isFinite(v) ? v : null;
        },
        ...(o.pageId ? { href: () => `/workspace/${o.pageId}` } : {}),
      }));
  } catch {
    return [];
  }
}
import { dayListMetrics } from "./day-lists";
import { OVERVIEW_METRICS } from "./metrics-overview";
import { METRICS_WIDGET } from "./widgets-metrics";
import "./metrics"; // (kennzahl() in formulas reads the Kennzahlen)
import { WORKSPACE_WIDGETS } from "./widgets-workspace";
import { OVERVIEW_WIDGETS } from "./widgets-overview";
import "./chat-conversation";
import { startScheduleTimer } from "@/lib/ext/schedules";
import { setExternalSources, workspaceSources } from "./source-point";
import { externalFieldTypes, externalSources } from "./ext-functions";
import { setExternalFieldTypes } from "./field-point";
import { workspaceFieldTypes } from "./field-point";
import { CORE_FIELD_TYPES } from "./field-types";
import { ROUTINES_SOURCE, RUNS_SOURCE } from "./automation-databases";
import { TASKS_SOURCE } from "./task-source";
import { onTodoDone } from "@/lib/todos/done-hooks";
import { blockTodoDone } from "./task-lists";
import { todoDone } from "./todo-engine";
// What external plugins bring to the extension points from their manifests (formula functions, Kennzahlen, row badges, tab menus).
import "./ext-points";
import "./kit-proposals"; // (what flows propose: a group of the review queue per app — lib/proposals)
import { refCardProviders } from "@/lib/refs/point";
import { PAGE_REF_CARD } from "./ref-card";
import { accountTag, scheduledTasks } from "@/lib/plugin-kit/scheduled-tasks";
import { quietAt } from "@/lib/sync/registry";

/** What Workspace registers for other plugins (loaded through plugins/contributions). */
collectionProviders.contribute("workspace", workspaceCollections);
// Its methods for plugins and agents — and offered to the AI as auto actions ("zeff-do").
apiPoint.contribute("workspace", WORKSPACE_API);
// What the assistant may only propose (a prompt page, a board's agents): the review queue lists it, a person applies it (change-proposals.ts).
proposalSources.contribute("workspace", [CHANGE_PROPOSALS]);
workspaceWidgets.contribute("workspace", [...WORKSPACE_WIDGETS, ...OVERVIEW_WIDGETS, METRICS_WIDGET]);
// Zeff's own numbers as Kennzahlen: the hours booked, the todos, the mails, the meetings.
// (With each day list's: how much of it was done, what is open today — day-lists.ts.)
workspaceMetrics.contribute("workspace", () => [...CORE_METRICS, ...OVERVIEW_METRICS, ...dayListMetrics(), ...widgetOutputMetrics()]);
// Its automations and their runs as rows (the databases "Automations" and "Automation runs").
workspaceSources.contribute("workspace", [ROUTINES_SOURCE, RUNS_SOURCE, TASKS_SOURCE]);
setExternalSources(externalSources);
// The functions plugins run on their own (manifest schedules).
startScheduleTimer();
setExternalFieldTypes(externalFieldTypes);
// A todo closed in the engine ticks the row or the list item it came from.
onTodoDone((id) => (todoDone(id), blockTodoDone(id)));
workspaceFieldTypes.contribute("workspace", CORE_FIELD_TYPES);

// The Workspace apps external plugins bring (contributes.workspacePackages: package files in the plugin's folder) — of the plugins
// switched on, read when the templates are listed.
workspacePackages.contribute("workspace", () => {
  try {
    const out: WorkspacePackage[] = [];
    for (const p of scanPlugins().plugins) {
      if (!isEnabled(p.id)) continue;
      for (const file of p.manifest.contributes.workspacePackages ?? []) {
        const full = path.resolve(p.dir, file);
        if (!full.startsWith(path.resolve(p.dir) + path.sep) || !fs.existsSync(full)) continue;
        const pkg = JSON.parse(fs.readFileSync(full, "utf8")) as WorkspacePackage;
        if (pkg?.format === 1 && Array.isArray(pkg.items)) out.push({ ...pkg, description: pkg.description ?? `From the plugin „${p.manifest.name}“` });
      }
    }
    return out;
  } catch {
    return [];
  }
});
// A page or a row named in a text: its hover card.
refCardProviders.contribute("workspace", [PAGE_REF_CARD]);

// Its clock work, once a minute in every account (the sync scheduler runs the point): the automations due,
// the engines fed, the folders' numbers taken — each its own task, so one failing never stops the others.
scheduledTasks.contribute("workspace", [
  // The flows' watch triggers (a sync kept close to live): every few seconds the watches that are due — a cheap question to a lambda,
  // a run only when it says something changed. Not in safe mode.
  {
    id: "watches",
    fast: true,
    safeModeOff: true,
    run: async () => {
      await (await import("./flows/engine")).runDueWatches();
    },
  },
  // The plugins' probes that are due (src/rsi/probes.ts): what they set up checked — one that stops holding is a problem.
  {
    id: "probes",
    run: async () => {
      await (await import("@/rsi/probes")).runDueProbes();
    },
  },
  // Repairs on trial (src/rsi/auto-fix.ts): those that came back rolled back, those quiet a week kept, one new one started — every 5 minutes.
  {
    id: "auto-fix",
    safeModeOff: true,
    run: async () => {
      const { currentAccountId } = await import("@/db/accounts");
      const account = currentAccountId();
      const last = ((globalThis as { __zeffAutoFixAt?: Map<string, number> }).__zeffAutoFixAt ??= new Map());
      if (Date.now() - (last.get(account) ?? 0) < 5 * 60000) return;
      last.set(account, Date.now());
      await (await import("@/rsi/auto-fix")).autoFixRound({ account });
    },
  },
  // The pipelines with a clock that are due (their AI outside the quiet hours).
  {
    id: "pipelines",
    safeModeOff: true,
    run: async () => {
      (await import("./pipeline")).runDuePipelines({ ai: !quietAt() });
    },
  },
  // The routines (automations and agents) with a clock that are due; agents' runs follow their workers. The flows with a clock, and the runs whose wait is over.
  {
    id: "routines",
    safeModeOff: true,
    run: async () => {
      await (await import("./routine-triggers")).runDueRoutines();
      (await import("./routine-agent")).syncAgentRuns();
      await (await import("./flows/engine")).runDueFlows();
    },
  },
  // The todo lists that feed the Todo engine (rows and list items), brought together with their todos.
  {
    id: "todo engine",
    run: async () => {
      (await import("./todo-engine")).syncTodoEngine();
      (await import("./task-lists")).syncTaskListsEngine();
    },
  },
  // Rows that come back by themselves (the repeating rules) that are due.
  {
    id: "repeating rows",
    run: async () => {
      (await import("./recurring")).runDueRecurrences();
    },
  },
  // The agents of the jobs databases that take their Ready column by themselves (when switched on): ended jobs settled, the next taken.
  // (and soon after a worker's change — its turn over, its run ended: taken in then, not on the next minute)
  {
    id: "agent jobs",
    after: ["work"],
    run: async () => {
      (await import("./jobs")).runAutoJobs();
    },
  },
  // The Kennzahlen's value of the day into their history — and a todo for one that crossed a threshold (once a day).
  {
    id: "kennzahlen",
    run: async () => {
      const r = await (await import("./metrics")).snapshotMetrics();
      if (r.alerts.length) console.log(`[kennzahlen${await accountTag()}] beyond a threshold: ${r.alerts.join(", ")}`);
    },
  },
]);
import "./jobs-toggles"; // (the planning step of a jobs database, as a switch in its view bar)
