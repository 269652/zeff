/**
 * The app's server actions, by domain in actions/ (each file "use server"). This file only re-exports them: a "use server"
 * file may export nothing but its own async functions, so it has no directive of its own.
 *
 * Don't import from this barrel: a component that takes one action through it puts every domain's actions — and everything
 * they reach (the integrations' servers, the sync world) — into its page's server graph (docs/plugins/performance.md).
 * Import the action from its own file (`@/app/actions/<domain>`) instead.
 */
export * from "./actions/entries";
export * from "./actions/report-settings";
export * from "./actions/services";
export * from "./actions/mail";
export * from "./actions/sync";
export * from "./actions/contexts";
export * from "./actions/plugins";


export * from "./actions/setup-templates";
