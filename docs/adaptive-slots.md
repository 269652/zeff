# Adaptive slots: places on a page that arrange and improve themselves

Status: 2026-12-17, phase 2a built. This is phase 2 of the RSI layer (docs/rsi.md). In the view language the element is
`<adaptive>`, because `<slot>` already means a block's slot.

## The idea

A **slot** is a named place on a page: the side of Today, the top of a ticket, a board's card, an app's start page. It doesn't say
*what* it shows. It says *what it is for*. Any plugin or app may offer **candidates** for it: blocks of the view language, each
saying when it is relevant. The slot then works out three things by itself, declaratively and with no code:

- **which** candidates show now: their conditions, the context of the page, the time of day;
- **in what order and form**: a stack, tabs, a grid, one at a time;
- **how that gets better**: from how the person uses it.

How it gets better runs through the RSI layer. What a slot shows, what the person opens, what they skip or close becomes signals,
situations and rules. Nothing about it is hard-wired.

```html
<adaptive name="ticket.top" about="ticket" max="3" layout="stack" empty="Nothing needs you here.">
  <!-- candidates inline … -->
  <candidate id="review" block="gitlab:mr-status" when="data.mr.open" weight="2" why="Its merge request waits"/>
  <candidate id="qa" block="workspace:qa-findings" when="data.qa.failed" weight="3" why="The check on test failed"/>
  <!-- … and everything plugins offer for "ticket.top" (contributes.slotItems) -->
</adaptive>
```

```json
"slotItems": [
  { "slot": "ticket.top", "id": "deploy", "block": "deploy-state", "when": "data.deploy.running", "weight": 1, "why": "A deploy is running", "about": "ticket" },
  { "slot": "today.side", "id": "standup", "block": "standup-notes", "at": "08:30-10:00", "days": "mon-fri" }
]
```

## How a slot decides

Each candidate gets a score. The highest ones show, up to `max`:

```
score = weight × relevance × learned
```

- **weight**: what the plugin or the page says (default 1).
- **relevance**: whether it fits now. `when` is an expression over the slot's data and is required: if false, the candidate
  is out. `about` names the kind of context it is for (ticket, person, mr, page). It shows only where the slot's own `about` is the same. `at` and `days`
  set the hours and days it belongs to. Fresh data counts more: a candidate whose data changed since the person last saw it
  is raised.
- **learned**: what the RSI layer found out from use. It starts at 1 and stays between ¼ and 4, so it never shuts a
  candidate out completely.

`layout` sets the form:

- `stack` (default): one under the other.
- `tabs`: the best one open, the rest as tabs.
- `grid`: tiles.
- `one`: only the best, with "more" for the rest.
- `rotate`: a different one each visit, for tips.

`why` stays with each candidate. "ⓘ Why here?" shows it together with the score.

## How a slot improves itself

Every slot signals what happened with each candidate. These go through the kernel's `signal()` into the RSI layer:

- `slot.shown`: shown, and for how long it was on screen;
- `slot.used`: opened, clicked, a button in it pressed;
- `slot.closed`: put away with ✕;
- `slot.moved`: dragged to another place;
- `slot.sought`: the person went to that same block elsewhere right after looking at the slot.

From those signals the RSI layer reads new situations:

| Situation | Means | Default rule |
| --- | --- | --- |
| `ignored` | shown often, never used | `when slot:* ignored 10 times => demote` |
| `sought` | looked for elsewhere when the slot didn't show it | `when slot:* sought 3 times => promote` |
| `closed` | put away again and again | `when slot:* closed 3 times => demote, learn` |
| `favoured` | used nearly every time it shows | `when slot:* favoured => promote` |
| `crowded` | more relevant candidates than room, and the person scrolls through them | `when slot:* crowded => propose` (another layout, more room) |
| `missing` | the same thing is opened by hand next to the slot again and again, and no candidate offers it | `when slot:* missing 4 times => automate` (a candidate is built and proposed for review) |

New intents in the RSI language for this:

- `promote` and `demote` change `learned`. Safety: none (only the order changes, and it can be reset).
- `pin` and `hide` are the person's own choice. They always win over what was learned.
- `relayout` proposes another layout or more room.

What a slot learned is kept per account and per slot. The person can always see it and change it: "📌 Pin", "Hide here",
dragging, and "Reset what it learned". A pin or a hide is never overruled.

## Context

A slot says what kind of context it is in with `about` (ticket, person, page). Its candidates read the page's data as any block
does, so the same slot shows what fits the ticket at hand. What it learned is kept per slot, not per single ticket, so what
works on one ticket helps on the next.

## Safety

- A slot only shows blocks. Their buttons do only what a view may do (src/os/rights.ts); everything else takes a click as
  before.
- Learning only changes the order and what is shown, as preferences that can be reset. A new candidate built for `missing` is
  a proposal and only appears once a person applies it.
- Names and numbers only: a slot never records what a block showed.

## Phase 2a (first build)

- View language: `<adaptive name about max layout empty title>` and `<candidate id block when weight why about at days>`. Help
  text in view-template.ts (ADAPTIVE).
- Manifest: `contributes.slotItems`. A plugin's blocks become candidates for any named slot.
- `rsi.slot` (a read a view may do by itself): the ranked candidates with scores and reasons. `rsi.slot.pin`, `rsi.slot.hide`
  and `rsi.slot.reset` take a click.
- Signals `slot.shown`, `slot.used`, `slot.closed`. Situations `ignored`, `favoured`, `closed`. Intents `promote`, `demote`.
  Default rules as above.
- What it learned is worked out from the rules each time a slot is read (×2 promoted, ×½ demoted, between ¼ and 4). It is never
  stored, so it can't run away, and a reset only sets when counting starts.

## Phase 2b (the first slots in use)

- Zeff's own pages: Today's side column is the slot `today.cards`, a ticket's detail view is `ticket.panels` (both drawn by
  the same box as `<adaptive>`). Their candidates come from `hostCandidates(slot)` in src/rsi/slots.ts: the plugins'
  `slotItems` for the slot, with the old `todayCards` and `ticketPanels` counted the same, each shown while its `show` check
  holds and in its hours and days.
- Plugins: team-setup's agents board card is a candidate of `today.cards`, todos-ext's ticket news one of `ticket.panels`.
  The Self Improvement page (introspection-ext) puts what it found into `<adaptive name="self-improvement.insights">`: what
  Zeff can make better (`<improve/>`) first, then where it hurts, what you use, what you never open, routines, ways and hours.
- App list views (cases, finances, news …) stay as they are: a list is not a place for candidates.

## Later

- `sought` and `missing` (they need the trail joined with the slots).
- `crowded` and `relayout`.
- Slots inside every app's start page, so an app arranges itself.
- AI-built candidates for `missing`, through the review queue.
