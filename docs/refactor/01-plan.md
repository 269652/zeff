# Phase 1 plan: the plugin eval — how well an AI builds, repairs and changes Zeff plugins

The success metric for the whole refactor. Nothing in phases 2, 3, 5, 6 or 7 starts before `evals/baseline.json` exists, and each later
phase reruns it and reports the delta. If pass@1 drops, that phase stops.

## Shape

```
evals/
  README.md              how to run it, what each number means
  tasks/<group>/<id>/    task.json (spec, group, pass checks) + start/ (the plugin folder it starts from; empty for build)
  checks.ts              the pass checks, run outside the AI
  adapters/              claude-code.ts, ollama.ts, (copilot.ts) — prompt + folder in, files out
  run.mts                npx tsx evals/run.mts --adapter claude-code --group all --runs 3 [--task <id>]
  results/<date>-<adapter>.{json,md}
  baseline.json          the committed baseline
```

**How a task runs.** Each run gets its own throwaway data folder, the same way as `scripts/rsi-bench.mts` and `setupTempData`:
`DATABASE_PATH` is set to a temp folder, there is no `.env`, Jira, GitLab or Chrome, and nothing touches `data/` or the live server.
Each run then:
1. copies `start/` into a temp plugin folder;
2. gives the adapter the spec and the kit's current docs: the manifest guide, the view reference, the flow docs and the lambda
   docs, exactly as the builder AI gets them today;
3. lets the model write files.

The checks then run. On a failure the model gets the check's error and may try again, up to 3 tries:
- **pass@1** is the first try;
- **pass@3** is any of three independent runs.

The repair turns measure the repair loop with real error text.

## Tasks (64, written by hand, no private data)

- **Build (24):** a plugin from a natural-language spec, from small to large:
  - a settings card;
  - a database with an app view;
  - a form that writes rows;
  - a flow on a schedule;
  - a lambda that reads a public API (served from a local stub);
  - a Today card;
  - a header bar;
  - a plugin chat.
- **Repair (20):** a real marketplace plugin (public, AGPL), copied with one planted fault:
  - a view element that doesn't exist;
  - a wrong filter;
  - a missing manifest field;
  - a flow action that isn't there;
  - a lambda that throws;
  - a rights violation (a write in a view's `<data do>`);
  - a broken package reference.

  The error and log are given as Zeff records them as a problem. The repair group reuses `rsi/bench.ts`'s fault shapes.
- **Modify (20):** a real plugin plus a change request:
  - add a field and show it;
  - add a filter to a view;
  - add a button bound to an existing action;
  - translate;
  - split a block;
  - add a flow step.

**Pass checks** (machine-checkable, run outside the AI; a task lists the ones that apply):
- `checkPluginFolder` passes;
- the package installs (`installTracked` in the temp account);
- the named pages and blocks render with no errors, and the rendered tree matches the expected text;
- flows run to `done` with the expected output;
- rows appear in the expected database;
- every view action is one a view may do (`os/rights.ts`, click vs auto);
- nothing else in the folder broke: the plugin's other blocks still render.

## Metrics

Per group and over all:
- pass@1 and pass@3;
- median tokens in and out (as the adapter reports them);
- median wall time;
- rollback rate (tries a check took back);
- kit concepts per solution: distinct manifest slots, view elements, filters, flow actions and node kinds used in the final files,
  counted from the files and not asked of the model.

The report names the model and its version, the Zeff commit, and a hash of the docs given. A baseline is only compared with a run
on the same model.

## Baseline runs (need your yes: they cost money and machine time)

| Adapter | Model | Cost | Time |
|---|---|---|---|
| Claude Code CLI (`claude -p`, in the task folder, file tools only, no MCP) | its default model | estimated $40–150 for 64 tasks × 3 runs, depending on size | several hours |
| Ollama | `qwen2.5-coder:14b` (installed here) | free | slow; it loads this machine, and the live Zeff runs on it too |

- Copilot is optional, as a third adapter.
- I'd run a pilot of 10 tasks × 1 run first, to check the tasks are fair and the checks hold. Then the full baseline, overnight.

## Contract, migration, rollback

None. The eval only adds files under `evals/` and a script in `package.json` (`npm run eval:plugins`). It changes no kernel code and
no data, so it is reverted by deleting the folder.

**Tests:** the checks themselves are tested with a stand-in adapter that writes a known-good and a known-bad answer per group. That
runs as an ordinary focused test, `tests/evals-plugins.test.ts`, with no AI.

## Expected result

A baseline with an honest spread. My guess for the current kit:
- Claude Code: pass@1 around 50–70% on build;
- the 14B local model: much lower.

The view group's tokens in will be dominated by the ≈13k-token view reference. Phase 3 is measured against exactly that.

## Decisions I made (say if you want them otherwise)

- **File mode first.** The model writes the plugin folder, the way a plugin author works. "In-app mode" (Zeff's own builder through
  its MCP tools, on a temp server) can be added as a second adapter later.
- **Up to 3 tries with the check's error.** Repair is part of what is measured.
- **Committed results are counts only.** Never a model's text, so nothing in `evals/results/` can carry content.
