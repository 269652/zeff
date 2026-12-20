# Phase 3 plan: a smaller view language, built for the RSI layer (instead of TSX)

**Decided (2026-12-20):** no TypeScript in the app layer. The view language stays: closed, declarative, analysable. Imperative code
stays in widgets (sandboxed iframe, explicit grants). The phase is about cutting concepts and making the language editable by RSI
node by node. It still waits for the phase 1 baseline: each step below reports its eval delta.

## What is true today (checked against the code)

- **The text parses to a JSON tree** (`card-template.ts` `parseTemplate` → `TNode`: text / out / tag / if / each).
  - Nodes carry a `line`, but no stable id.
- **Two expression grammars:**
  - views translate `{{ … }}` into the formula language and use its cached parse (`view-template.ts:600` → `formula.ts` `evalFormula`,
    `parsedFormulas`);
  - flows use their own uncached `evalExpr` (`flows/expr.ts`, 240 lines).
- **Filters are half shared already:**
  - 109 view filters and 77 flow filters;
  - `view-filters.ts` lists where a name means something else (`FILTER_DIFFERENCES`) and what views refuse (`NOT_IN_VIEWS`);
  - `tests/pipes.test.ts` holds this.
- **Errors carry a line,** but no expected form and no suggestion.
- **Usage:** 140 of 179 elements are used in the marketplace. The builder reference is ≈13.4k tokens.

## Steps (each a small commit series, red first)

1. **Usage census:** a script and a committed report counting every element, attribute, filter and formula function across:
   - `zeff-plugins` (all package templates and flows);
   - the built-ins' templates.

   It is the input to steps 4 and 5, and rerun by each later step.
2. **Stable node ids and a printer:**
   - Every tag node gets an `id`, assigned on save (short, unique within its template, kept across edits) and written back as an
     attribute (`#k3`).
   - A printer turns the tree into text again.
   - Test: a round trip (text → tree → text) is identical for every template in both repos.
   - Problems, timings and clicks get attributed to `<template>#<id>`, and RSI patches one node (`patch` by id) instead of the whole
     template.
3. **Repairable errors.** Each error gains:
   - `expected` (the element's or filter's signature from the registry);
   - `didYouMean` (the closest registry names);
   - its node id.

   The same applies to flow expressions. The repair benchmark (`rsi/bench.ts`) gets a planted typo for it.
4. **One expression grammar:**
   - Flows move onto the formula grammar.
   - `evalExpr` stays as a thin wrapper until the census shows every flow expression in both repos gives the same value through the
     formula grammar. That is a test over all 227 marketplace flows plus the built-ins.
   - Where it differs (the `FILTER_DIFFERENCES` names), a codemod rewrites the expression; old meanings never change under what was
     written (1:1).
5. **One filter registry:**
   - Each filter has a name, a type signature, a one-line doc, and where it may run (view / flow / both, with the `NOT_IN_VIEWS`
     reasons).
   - The guide is generated from it.
   - Rare elements and filters from the census become **aliases** of a common one, still parsed, so the contract keeps its names.
     Removing a name is a contract break: version 2, your approval, later.
6. **A guide of at most 3k tokens:**
   - It is generated from the registry, with examples taken from real plugins.
   - Anything beyond the core is fetched by name (`workspace_view_template_docs` with `tags`, as today).
   - A test fails when the generated guide passes the budget.
7. **Less author overhead:**
   - test skeletons generated for the 100% coverage rule (a test per function, flow and block);
   - validation on save with the located errors from step 3.
8. **Later, only if the eval asks for it:** dependency-aware rendering. Nodes record which data they read, which allows fine-grained
   redraw; the cache stays keyed by text hash.

## Contract, migration, rollback

- **Contract:** additions only (node ids, error fields, aliases). Same contract version. No removals in this phase.
- **Data:** templates in account databases get ids on their next save. Nothing is rewritten in bulk, and the old text without ids
  keeps working.
- **Codemods:** applied to the plugin repo in its own commits. Each plugin's existing tests must pass before and after. A plugin's
  version is raised so installed copies update.
- **Rollback:** every step is revertible on its own. Ids and aliases are additive, and the grammar switch keeps `evalExpr` until it
  is proven.

## Expected eval delta

- **Builder context:** ≈13.4k tokens of view reference down to ≤3k.
- **Pass rates:** pass@1 on the build tasks equal or better; repair pass@1 better (located errors with suggestions).
- **Concepts per solution:** fewer (one grammar, one filter set).

## Still open (needs your answer before phase 1 starts)

- The migration policy (phase 8): freeze the 1:1 port. That changes AGENTS.md and the README.
- Phase 4: defer, or a typed read layer only.
- Full `npm test` and the typecheck at each phase's end, despite the standing rule not to run them on this machine.
