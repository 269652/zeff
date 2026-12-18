/**
 * Errors that say nothing is wrong with a part — a moment of the framework or the connection, gone with the next load: a tab still on
 * an older build of Zeff talking to the new one (its router state, its Server Actions, its scripts), a load cut off because you went
 * elsewhere, a connection that dropped. Not kept as problems (kernel/problems recordProblem), never handed to the AI or the developer;
 * the page says what to do (reload) itself. Client-safe.
 */
const TRANSIENT: RegExp[] = [
  // a tab of an older build: its router state, its Server Actions, its scripts aren't this build's
  /router state header was sent but could not be parsed/i,
  /Server Action .*was not found on the server|Failed to find Server Action|UnrecognizedActionError/i,
  /ChunkLoadError|Loading (?:CSS )?chunk [\w-]+ failed|Failed to fetch dynamically imported module|error loading dynamically imported module/i,
  // a load cut off — you went elsewhere, the tab closed — or a connection that dropped
  /destination stream closed early|\bAbortError\b|The (?:user|operation) aborted|aborted a request|\bECONNRESET\b|socket hang up|^(?:Error: )?(?:aborted|Connection closed\.?)$/i,
];

/** Whether an error is one of those moments, not a fault of the part it came from. */
export function isTransientError(e: unknown): boolean {
  const text = e instanceof Error ? `${e.name}: ${e.message}` : typeof e === "string" ? e : String((e as { message?: unknown })?.message ?? e ?? "");
  return TRANSIENT.some((r) => r.test(text));
}
