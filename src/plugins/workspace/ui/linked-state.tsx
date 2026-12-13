"use client";

import { createContext, useContext } from "react";

/**
 * A view's state set by the address it is shown at, as ?s.<name>=<value> does — for a page shown under an address of its own
 * (/todos: the Todos plugin's page, on its Todos tab; /todos?todos=done on Done). What the address itself says (?s.…) wins; what
 * you then choose in the view wins over both. The views of the page read it (view-template.tsx), its blocks too, as they read ?s.….
 */
const Linked = createContext<Readonly<Record<string, string>>>({});

export function LinkedState({ state, children }: { state: Record<string, string>; children: React.ReactNode }) {
  return <Linked.Provider value={state}>{children}</Linked.Provider>;
}

export const useLinkedState = () => useContext(Linked);
