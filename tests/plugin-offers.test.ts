import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { setupTempData } from "./helpers";
import { repoPlugin, skipWithoutRepo } from "./plugins-repo";

/**
 * A plugin's offers in the header's 🔔 (contributes.offers, src/rsi/offers.ts): shown while its check holds, its button doing its action as
 * your click (the rights check: os/rights.ts) — gone once done —, put away for good with "Not now"; one naming an action no button may do
 * is not offered but a problem of its plugin's. And the GitLab plugin's: switch GitLab to its API, while it is reached through the Chrome.
 */
const dataDir = setupTempData();
process.env.GITLAB_CDP_ENDPOINT = process.env.CHRONO_CDP_ENDPOINT = "http://127.0.0.1:1";
const dir = path.join(dataDir, "ext-plugins");
process.env.ZEFF_PLUGINS_DIR = dir;

const board = { do: "workspace.agents-board", is: "!board" };
const DEMO = {
  id: "offer-demo",
  name: "Offer demo",
  version: "1.0.0",
  description: "Offers something in the bell.",
  apiVersion: 1,
  contributes: {
    offers: [
      { id: "board", icon: "🤖", title: "Make the agents board", body: "Where the agents' work happens.", label: "Make it", do: "workspace.make-agents-board", show: board, href: "/workspace" },
      { id: "web", title: "Call a web address", label: "Call it", do: "http.request", with: { url: "https://example.invalid" }, show: board },
      { id: "later", title: "Something for later", label: "Do it", do: "workspace.make-agents-board", show: board },
    ],
  },
};

async function install(id: string, from?: string, manifest?: unknown) {
  const to = path.join(dir, id);
  if (from) fs.cpSync(from, to, { recursive: true });
  else {
    fs.mkdirSync(to, { recursive: true });
    fs.writeFileSync(path.join(to, "zeff-plugin.json"), JSON.stringify(manifest));
  }
  const reg = await import("@/lib/ext/registry");
  reg.scanPlugins(true);
  reg.setEnabled(id, true);
}

test("the manifest: an offer's emoji is 💡 unless given, it is asked with nothing unless given, two of one id are refused", async () => {
  const { parseManifest } = await import("@/lib/ext/manifest");
  const r = parseManifest(JSON.stringify({ ...DEMO, contributes: { offers: [{ id: "a", title: "A", label: "Do", do: "workspace.make-agents-board", show: board }] } }));
  assert.ok(r.ok, r.ok ? "" : r.error);
  assert.deepEqual([r.manifest.contributes.offers[0].icon, r.manifest.contributes.offers[0].with, r.manifest.contributes.offers[0].body], ["💡", {}, ""]);
  const twice = parseManifest(JSON.stringify({ ...DEMO, contributes: { offers: [DEMO.contributes.offers[0], DEMO.contributes.offers[0]] } }));
  assert.equal(twice.ok, false);
  const noCheck = parseManifest(JSON.stringify({ ...DEMO, contributes: { offers: [{ id: "a", title: "A", label: "Do", do: "workspace.make-agents-board" }] } }));
  assert.equal(noCheck.ok, false, "an offer says when it holds — or it would be offered for ever");
});

test("in the 🔔 while its check holds: taken with its button (as your click — gone once done), put away with “Not now”; one no button may do isn't offered", async () => {
  await install("offer-demo", undefined, DEMO);
  await import("@/rsi/server");
  const { osAttention } = await import("@/os/notifications");
  const { takeOffer, dismissOffer, shownOffers } = await import("@/rsi/offers");
  const { listProblems } = await import("@/lib/problems");
  const offers = (await osAttention()).filter((a) => a.kind === "offer");
  assert.deepEqual(
    offers.map((a) => [a.key, a.title, a.offer?.icon, a.offer?.label, a.href ?? null, a.notify]),
    [
      ["offer:offer-demo:board", "Make the agents board", "🤖", "Make it", "/workspace", false],
      ["offer:offer-demo:later", "Something for later", "💡", "Do it", null, false],
    ],
  );
  const bad = listProblems({ limit: 50 }).find((p) => p.title.includes("“web”"));
  assert.ok(bad, "the offer no button may do is a problem of its plugin's");
  await assert.rejects(takeOffer("offer:offer-demo:web"), /A button can't do “http\.request”/, "and its action isn't done");
  await assert.rejects(takeOffer("offer:offer-demo:nothing"), /isn't there any more/);

  await dismissOffer("offer:offer-demo:later");
  assert.deepEqual((await shownOffers()).map((a) => a.key), ["offer:offer-demo:board"], "“Not now”: it stays away");
  assert.throws(() => dismissOffer("../x"), /isn't there any more/);

  const said = await takeOffer("offer:offer-demo:board");
  assert.match(said, /is in the Workspace/, "what the action's answer says");
  assert.deepEqual(await shownOffers(), [], "done: its check no longer holds");
  assert.match(await takeOffer("offer:offer-demo:board"), /done already/, "taken twice: not done again");
});

test("the GitLab plugin offers its API while GitLab is reached through the Chrome — not once it is the API", { skip: skipWithoutRepo("gitlab-ext") }, async () => {
  const { parseManifest } = await import("@/lib/ext/manifest");
  const parsed = parseManifest(fs.readFileSync(path.join(repoPlugin("gitlab-ext"), "zeff-plugin.json"), "utf8"));
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
  const offer = parsed.manifest.contributes.offers.find((o) => o.do === "gitlab.make-token");
  assert.ok(offer, "an offer whose button makes Zeff a GitLab token");
  // (Zeff's GitLab part on — its actions: gitlab.setup, gitlab.make-token)
  (await import("@/plugins/state")).setInstalled("gitlab", true);
  await import("@/plugins/gitlab/server");
  await install("gitlab-ext", repoPlugin("gitlab-ext"));
  const { shownOffers } = await import("@/rsi/offers");
  const { updateGitlabSettings } = await import("@/lib/gitlab/store");
  const { updateConnector } = await import("@/lib/connectors/store");
  const key = `offer:gitlab-ext:${offer.id}`;
  const keys = async () => (await shownOffers()).map((a) => a.key);
  updateGitlabSettings({ baseUrl: "https://git.example.test" });
  updateConnector("gitlab", { driver: "cdp", authKind: "token", token: "" });
  assert.ok((await keys()).includes(key), "through the Chrome: offered");
  updateConnector("gitlab", { driver: "api" });
  assert.ok(!(await keys()).includes(key), "the API already: not");
});
