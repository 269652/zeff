import { extensionPoint } from "@/lib/plugin-kit/extension-point";
import type { QueryView } from "./view-types";

/**
 * Views other built-ins add to the data views (views.ts — what data.views offers and data.query runs): a built-in contributes its own with
 * `questionViews.contribute("<plugin>", [view])` from its server.ts — offered while it is installed, checked and run like
 * the built-in ones (the timeline's: events by entity, kind, source and date). Server only.
 */
export const questionViews = extensionPoint<QueryView[]>("questions.views");
