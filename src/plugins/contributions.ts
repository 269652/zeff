/**
 * Loads what the built-in plugins register for each other (extension points, see lib/plugin-kit):
 * every plugin's `server.ts`, listed in server.generated.ts by `npm run plugins:index`. The server
 * imports this once at its start (instrumentation-node.ts); the points live on globalThis, so pages
 * and route handlers read them without importing this — never import it from src/, or that entry
 * compiles every plugin's server again (docs/plugins/performance.md). Tests and scripts, which run
 * without the server's start, import it themselves where they read a point. Server only.
 */
import "./server.generated";
