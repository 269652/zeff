import { extWorkerMcpServers } from "@/lib/ext/work";
import { extensionPoint } from "@/lib/plugin-kit/extension-point";

/**
 * What a plugin gives an agent testing on a test system with a CMS backend — tools for that kind of backend (the TYPO3 plugin: test
 * content made through TYPO3's own record saving instead of clicking through its forms). The Workspace knows none of them: a kit says
 * for which backend it is there, the lines the agent is told and, if it has a better way, how the test content is made.
 * Only with the QA browser (signed in already — the kits work through it). Server only.
 */
export type TestKitContext = {
  /** The CMS's sign-in: its address, user and kind ("TYPO3" …, the environment's) — never its password. */
  cms: { url: string; user: string; kind?: string | null };
  /** Where the QA browser is taken over (ZEFF_BROWSER_CDP). */
  cdp: string;
};

export type TestKit = {
  /** Unique within its plugin. */
  id: string;
  /** Whether it is there for this backend. */
  applies: (c: TestKitContext) => boolean;
  /** What the agent is told (a section, Markdown). */
  lines: (c: TestKitContext) => string[];
  /** Step 2 of the check (the own test page and its content made) the way this kit makes it — else the general one. */
  makeContent?: (c: TestKitContext) => string;
  /**
   * The same job done by a worker's MCP server, when a plugin that is on gives the workers one by this name (its manifest's
   * `workerMcpServers`): then the agent is told these lines and this step 2 instead — the tools, not the kit's own way.
   * `key` is the name the worker sees the server by ("ext-<plugin>-<name>").
   */
  mcp?: KitMcpWay | KitMcpWay[];
};

/**
 * One way of doing a kit's job with a worker's MCP server. Several: the first whose server is on is taken (the order is the kit's preference —
 * the backend through the browser before a server that writes records). `servers` are all the workers' servers, for a way that names another
 * one beside its own (to look things up with).
 */
export type KitMcpWay = { server: string; lines: (c: TestKitContext, key: string, servers: string[]) => string[]; makeContent?: (c: TestKitContext, key: string, servers: string[]) => string };

export const testKitsPoint = extensionPoint<TestKit[]>("workspace.testKits");

/** The kits of the plugins that are on, for this backend. */
export function testKitsFor(c: TestKitContext, servers: string[] = workerServers()): TestKit[] {
  return testKitsPoint.list().flatMap(({ plugin, impl }) =>
    impl
      .filter((k) => {
        try {
          return k.applies(c);
        } catch (e) {
          console.error(`[workspace] the test kit ${plugin}:${k.id} failed`, e);
          return false;
        }
      })
      .map((k) => {
        // (a plugin's MCP server does its job: the agent is told the tools, not the kit's own way — the first way whose server is on)
        const ways = k.mcp ? (Array.isArray(k.mcp) ? k.mcp : [k.mcp]) : [];
        for (const m of ways) {
          const key = servers.find((s) => s.endsWith(`-${m.server}`));
          if (key) return { ...k, lines: (x: TestKitContext) => m.lines(x, key, servers), makeContent: m.makeContent ? (x: TestKitContext) => m.makeContent!(x, key, servers) : k.makeContent };
        }
        return k;
      }),
  );
}

/** The names the workers see the plugins' MCP servers by ("ext-<plugin>-<name>"). */
function workerServers(): string[] {
  try {
    return Object.keys(extWorkerMcpServers());
  } catch {
    return [];
  }
}
