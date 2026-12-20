# Migration policy: when a built-in becomes a plugin (2026-12-20)

**The 1:1 port programme is frozen.** Phase 5 no longer moves built-ins to plugins one after another. A built-in moves to a plugin
only when:

1. **it is being changed anyway**: a new feature or a repair touching its screens, flows or connector. The change is then made in the
   plugin, not in the built-in; or
2. **it blocks the kernel contract**: it keeps a kernel action, a layer exception (`tests/layers.allow.json`) or service code in `src/lib`
   that a contract change needs gone.

Everything else stays where it is and keeps working. New features are still plugins composed from the kit (AGENTS.md).

**When a move happens, its rules are unchanged:**
- it is 1:1, and the built-in stays until the plugin matches it;
- it is composed from the kit, and the kit is extended generically where it lacks something;
- it is tested red first.

The freeze decides *when* a move happens, not *how*.

**Why:** the refactor ([docs/refactor/00-audit.md](refactor/00-audit.md)) measures first how well an AI builds and repairs plugins.
Moving built-ins while the kit changes under them costs twice. The open list in [what-is-left.md](plugins/what-is-left.md) and
[port-everything-plan.md](plugins/port-everything-plan.md) stays as a record and as the order for moves the rules above trigger.
