import { t } from "@/lib/i18n/server";
import { listEnvironments, secretName } from "@/lib/repo-environments";
import { listRepos } from "@/lib/repos";
import type { PluginSecret } from "../secrets";

/**
 * The passwords of the code projects' environments: one for each environment with a login (HTTP basic auth in front of a test server),
 * entered on the Secrets page — the project's settings keep its address and user, never the password (a flow would write it into its run).
 */
export const secrets = (): PluginSecret[] => {
  try {
    return listRepos().flatMap((r) =>
      listEnvironments(r.id)
        .filter((e) => e.user)
        .map((e) => ({ name: secretName(r.id, e.id), label: t("Password: {project} · {env}", { project: r.name, env: e.label }), what: t("HTTP basic auth of {url} (user {user})", { url: e.url, user: e.user ?? "" }) })),
    );
  } catch {
    return [];
  }
};
