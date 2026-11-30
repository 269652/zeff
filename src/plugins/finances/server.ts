import { workspaceSources } from "@/plugins/workspace/source-point";
import { workspaceWidgets } from "@/plugins/workspace/widget-point";
import { workspaceMetrics } from "@/plugins/workspace/metric-point";
import { FINANCES_METRICS } from "./metrics";
import { FINANCES_FORMULAS } from "./formulas";
import { workspaceFormulaFunctions } from "@/plugins/workspace/formula-point";
import { DEBTS_SOURCE, RECURRING_SOURCE } from "./source";
import { FINANCES_WIDGETS } from "./widgets";
import { docGeneratorsPoint } from "@/plugins/documents/generators";
import { DEBT_REPORTS } from "./debt-report";
import { docReviewersPoint } from "@/plugins/documents/reviewers";
import { CLAIM_CHECK } from "./claim-check";
import "./todo-settle"; // (a debt down when the todo paying it is done)

/** What Finances registers for other plugins (loaded through plugins/contributions): the cases' debts as a source of the Workspace's pipelines, its widgets. */
workspaceSources.contribute("finances", [DEBTS_SOURCE, RECURRING_SOURCE]);
workspaceWidgets.contribute("finances", FINANCES_WIDGETS);
// Its numbers as Kennzahlen: Tilgungsrate, Schuldenstand, Sparquote … (kennzahl("…") in formulas, @… in pages).
workspaceMetrics.contribute("finances", FINANCES_METRICS);
// Its formula functions: Schulden(@Chris), Forderungen(@Familie), Rate(@Sparkasse) — SUMME(Schulden(@Freunde)).
workspaceFormulaFunctions.contribute("finances", FINANCES_FORMULAS);
// Its reports as documents to make on request (a todo's guided steps: "a list of my debts" → the debts overview as a PDF).
// (as "core:finances": the debts database is the built-in's and its port's (finances-ext) alike — each only does something while that database is there)
docGeneratorsPoint.contribute("core:finances", DEBT_REPORTS);
// Its reader of new letters: what a collection agency claims, compared with the debts app (a todo with an action when they differ).
docReviewersPoint.contribute("core:finances", [CLAIM_CHECK]);
