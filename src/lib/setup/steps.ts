import type { ReactNode } from "react";

/**
 * Guided setup steps: what a plugin brings into the setup assistant for what only it knows how to set up — Jira's sign-in and its
 * boards, GitLab's projects, the agents board. A template names the ones it wants, in its order (`guide`: ["jira-connect", …]); the
 * assistant shows them right after its first question, each as a step of its own. The kernel knows none of them: each plugin's are
 * listed in plugins/setup-steps-modules.ts (imported by the page that draws them, so a step's components are the page's own), and a
 * step of a plugin that isn't installed is left out. Server only.
 */
export type SetupStep = {
  /** How a template names it ("jira-connect"). */
  id: string;
  /** Its name in the step list and above it, and what it is for in a line — in the account's language. */
  label: () => string;
  intro: () => string;
  /** The step itself. */
  render: () => Promise<ReactNode> | ReactNode;
  /** Done (✓ in the step list). */
  done?: () => boolean | Promise<boolean>;
  /** What it sets up at once when the template is taken (the agents board made) — before anyone sees the step. */
  start?: () => void | Promise<void>;
  /** What the last step offers once this one was done: where to go on ("Open the agents board"). */
  next?: () => { href: string; label: string } | null | Promise<{ href: string; label: string } | null>;
};
