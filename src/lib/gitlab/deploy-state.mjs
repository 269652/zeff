/**
 * Where a ticket's change stands on its way to the test system, read from GitLab — no AI, nothing changed: its merge requests (by its
 * branch, else by its key in their title or description), whether one is merged into the project's default branch, the test environment
 * (GitLab's environments: one named like test, staging, qa …) and what was last deployed there — and whether that deployment holds the
 * merge (the merge commit, or a commit after it). Without environments in GitLab: the default branch's last pipeline that holds the merge.
 *
 * Self-contained on purpose: the GitLab driver runs it IN a GitLab tab (page.evaluate ships its source — `get` left out, the tab's session
 * fetches); with a token, Zeff calls it with its own `get`. `get(path)` → { status, body } for an /api/v4 path.
 */
export async function deployState({ project, branches = [], ticket = "", env = "", iid = 0 }, get) {
  const fetchGet = async (path) => {
    let r;
    try {
      r = await fetch(path, { credentials: "same-origin", headers: { accept: "application/json" } });
    } catch (e) {
      throw new Error(`${String((e && e.message) || e)} (${path} from ${typeof location === "object" ? location.href : "?"})`);
    }
    let body = null;
    try {
      body = r.ok ? await r.json() : null;
    } catch {
      body = null;
    }
    return { status: r.status, body };
  };
  const ask = get || fetchGet;
  const P = `/api/v4/projects/${encodeURIComponent(project)}`;
  try {
    const proj = await ask(P);
    if (proj.status === 401) return { error: "signin" };
    if (proj.status !== 200 || !proj.body) return { error: `GitLab answered ${proj.status} for the project ${project}.` };
    const main = proj.body.default_branch || "main";
    // Its merge requests: by its branch(es), else by its key
    const seen = new Map();
    const take = (list) => {
      for (const m of Array.isArray(list) ? list : []) if (!seen.has(m.iid)) seen.set(m.iid, m);
    };
    if (iid) {
      const one = (await ask(`${P}/merge_requests/${iid}`)).body;
      if (one && one.iid) take([one]);
    }
    if (!seen.size) for (const b of branches.filter(Boolean)) take((await ask(`${P}/merge_requests?state=all&source_branch=${encodeURIComponent(b)}&per_page=20`)).body);
    if (!seen.size && ticket) {
      const found = (await ask(`${P}/merge_requests?state=all&search=${encodeURIComponent(ticket)}&in=title,description&per_page=30`)).body;
      // (the key as a word — BMG-56 is not BMG-567)
      const word = new RegExp(`(^|[^A-Za-z0-9])${ticket.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^0-9]|$)`, "i");
      take((Array.isArray(found) ? found : []).filter((m) => word.test(`${m.title || ""} ${m.source_branch || ""} ${m.description || ""}`)));
    }
    const mrs = [...seen.values()]
      .filter((m) => m.state !== "closed")
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
      .map((m) => ({ iid: m.iid, state: m.state, title: m.title, url: m.web_url, source: m.source_branch, target: m.target_branch, mergedAt: m.merged_at || null, sha: m.merge_commit_sha || m.squash_commit_sha || null, head: m.sha || null }));
    const merged = mrs.filter((m) => m.state === "merged" && m.target === main);
    // Does a commit hold the merge? The same, or the merge its ancestor (their merge base is the merge itself)
    const holds = async (deployed, sha) => {
      if (!deployed || !sha) return null;
      if (deployed === sha || deployed.startsWith(sha) || sha.startsWith(deployed)) return true;
      const r = await ask(`${P}/repository/merge_base?refs[]=${encodeURIComponent(sha)}&refs[]=${encodeURIComponent(deployed)}`);
      return r.status === 200 && r.body ? r.body.id === sha : null;
    };
    // The test environment: the one asked for, else one named like a test system
    const envs = (await ask(`${P}/environments?per_page=100`)).body;
    const list = Array.isArray(envs) ? envs.filter((e) => e.state !== "stopped") : [];
    const wanted = env ? list.find((e) => e.name.toLowerCase() === env.toLowerCase()) : null;
    const rank = (n) => (/(^|[\/_-])test(ing)?($|[\/_-])/i.test(n) ? 0 : /stag(e|ing)/i.test(n) ? 1 : /\bqa\b|preview|abnahme/i.test(n) ? 2 : 9);
    const testEnv = wanted || list.filter((e) => rank(e.name) < 9).sort((a, b) => rank(a.name) - rank(b.name))[0] || null;
    let deployed = null;
    if (testEnv) {
      const d = (await ask(`${P}/deployments?environment=${encodeURIComponent(testEnv.name)}&status=success&order_by=finished_at&sort=desc&per_page=1`)).body;
      const last = Array.isArray(d) ? d[0] : null;
      if (last) deployed = { sha: last.sha, ref: last.ref, at: last.finished_at || last.updated_at || last.created_at };
    }
    const newest = merged[0] || null;
    let contained = null;
    let pipeline = null;
    if (newest && deployed) contained = await holds(deployed.sha, newest.sha);
    // The pipeline that carries it on: merged — the default branch's oldest since the merge that holds it (the one the merge started);
    // not yet — the open merge request's own (its last commit's)
    const withJobs = async (p) => {
      const jobs = (await ask(`${P}/pipelines/${p.id}/jobs?per_page=100`)).body;
      return {
        id: p.id,
        status: p.status,
        sha: p.sha,
        ref: p.ref,
        url: p.web_url,
        at: p.updated_at,
        jobs: (Array.isArray(jobs) ? jobs : []).map((j) => ({ stage: j.stage, name: j.name, status: j.status, url: j.web_url, allowFailure: !!j.allow_failure })).reverse(),
      };
    };
    if (newest) {
      const ps = (await ask(`${P}/pipelines?ref=${encodeURIComponent(main)}&per_page=20${newest.mergedAt ? `&updated_after=${encodeURIComponent(newest.mergedAt)}` : ""}`)).body;
      const list = (Array.isArray(ps) ? ps : []).slice().reverse();
      for (const p of list) {
        if (await holds(p.sha, newest.sha)) {
          pipeline = await withJobs(p);
          break;
        }
      }
    } else {
      const open = mrs.find((m) => m.state === "opened");
      if (open) {
        const ps = (await ask(`${P}/merge_requests/${open.iid}/pipelines?per_page=1`)).body;
        if (Array.isArray(ps) && ps[0]) pipeline = await withJobs(ps[0]);
      }
    }
    return { project, main, mrs, env: testEnv ? { name: testEnv.name, url: testEnv.external_url || null } : null, deployed, contained, pipeline };
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
}
