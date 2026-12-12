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
};

export const testKitsPoint = extensionPoint<TestKit[]>("workspace.testKits");

/** The kits of the plugins that are on, for this backend. */
export function testKitsFor(c: TestKitContext): TestKit[] {
  return testKitsPoint.list().flatMap(({ plugin, impl }) =>
    impl.filter((k) => {
      try {
        return k.applies(c);
      } catch (e) {
        console.error(`[workspace] the test kit ${plugin}:${k.id} failed`, e);
        return false;
      }
    }),
  );
}
