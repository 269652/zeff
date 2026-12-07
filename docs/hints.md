# Hints: a note on the page it is about

A flow can leave you a short note **on the page it concerns** — "this view waits 4 s for its data each time it loads" on the
page that waits, not in a list somewhere else. It shows in the page's corner until you close it or it runs out. A hint says
something and may offer one link to a page of Zeff; it never does anything by itself.

It is a kernel capability (`src/lib/hints`, the flow actions `hint.put` and `hint.clear`): any plugin's flow can use it, and
none is named in it.

## For a flow

```json
{ "id": "h", "kind": "action", "action": "hint.put",
  "input": { "key": "habits.slow.12", "page": "/workspace/[id]", "ref": "12",
             "text": "This page waits about 4 s for “finance.balances” each time it loads.",
             "href": "/workspace/introspection", "label": "Introspection", "days": 14 } }
```

| Input | |
| --- | --- |
| `key` | The flow's own name for this hint (letters, digits, `. _ : -`). Put again with the same key it is the same hint with a new text. |
| `page` | The page's route, as [what Zeff notes about its use](usage.md) names it: `/todos`, `/settings/gmail`, `/workspace/[id]`. |
| `ref` | Which one of several: a Workspace page's number. Without it the hint shows on every page of that route. |
| `text` | One short line, at most 300 characters. |
| `href`, `label` | Optionally one link — to a page of Zeff only (`/…`); another site's address is dropped. |
| `days` | How long it shows: 14 by default, 90 at most. |

It answers `{ id, shown }` — `shown: false` when you closed this hint before. `hint.clear` with the `key` takes a hint back
(what it pointed at is over).

The flow needs the permission **`hints`** (`"permissions": { "hints": true }`; a package asks for it under `requested`, and
you see it before you switch the package on). A dry run leaves no hint.

A hint only says something. When the flow wants your answer (take it on or not), it puts a **proposal** instead
(`proposal.put` with `page` and `ref`, permission `proposals`). The proposal waits in the review queue, and the hint on its page
(key `proposal.<id>`) leads there. It goes away by itself once you decided the proposal.

## What you can count on

- **Closed stays closed.** A hint you closed doesn't come back when its flow puts it again — a flow that looks every week
  can't nag.
- **Three at most** on a page, the newest first.
- **Nothing happens by itself.** A hint is text and at most one link inside Zeff.
- **It runs out.** After its days it is gone; one that ran out more than 90 days ago is removed — also a closed one, once
  its flow has stopped putting it.

## Where it is

`page_hints` in the account's database (`key`, `page`, `ref`, `text`, `href`, `label`, `source` — the flow that put it —,
`created_at`, `expires_at`, `dismissed_at`). The page asks `POST /api/hints` once when it opens
(`src/components/PageHints.tsx`).
