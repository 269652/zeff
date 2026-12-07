import { t } from "@/lib/i18n/server";
import { backendSecretName, listEnvironments, loginSecretName, secretName } from "@/lib/repo-environments";
import { listRepos } from "@/lib/repos";
import type { PluginSecret } from "../secrets";

/**
 * The passwords of the code projects' environments: one for each environment with a login (HTTP basic auth in front of a test server),
 * entered on the Secrets page — the project's settings keep its address and user, never the password (a flow would write it into its run).
 */
export const secrets = (): PluginSecret[] => {
  const github: PluginSecret = { name: "GITHUB_TOKEN", label: t("GitHub token"), what: t("Reads pull requests, GitHub Actions and deployments of the projects on GitHub (and merges a pull request when you click it). Read access to the repositories; to merge, write access.") };
  try {
    return [github, ...listRepos().flatMap((r) =>
      listEnvironments(r.id)
        .filter((e) => e.user)
        .map((e) => ({ name: secretName(r.id, e.id), label: t("Password: {project} · {env}", { project: r.name, env: e.label }), what: t("HTTP basic auth of {url} (user {user})", { url: e.url, user: e.user ?? "" }) })),
    ), ...listRepos().flatMap((r) =>
      listEnvironments(r.id)
        .filter((e) => e.backend && e.backendUser)
        .map((e) => ({ name: backendSecretName(r.id, e.id), label: t("Password: {project} · {env} · backend", { project: r.name, env: e.label }), what: t("HTTP basic auth of {url} (user {user})", { url: e.backend ?? "", user: e.backendUser ?? "" }) })),
    ), ...listRepos().flatMap((r) =>
      listEnvironments(r.id).flatMap((e) =>
        e.logins.map((l) => ({ name: loginSecretName(r.id, e.id, l.id), label: t("Password: {project} · {env} · {login}", { project: r.name, env: e.label, login: l.label }), what: t("{login} of {url} (user {user})", { login: l.label, url: l.url ?? e.url, user: l.user }) })),
      ),
    )];
  } catch {
    return [github];
  }
};
