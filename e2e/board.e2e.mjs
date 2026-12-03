import assert from "node:assert/strict";
import test from "node:test";
import { SEED, dbAll, open, withPage } from "./helpers.mjs";

/**
 * A board's cards dragged with the mouse (the browser's own drag and drop): a card lands in a column when it is dropped anywhere in
 * the column's lane — also below a short column's box, where the board is taller than that column — and a tall card is dragged too
 * (it follows the cursor as its title only).
 */
const statusOf = (rowId) => JSON.parse(dbAll("select props from ws_pages where id = ?", rowId)[0].props)[SEED.dragStatus];
const column = (page, name) => page.locator(".ws-column", { hasText: name });
/** The database has the row in this column (the page shows a move at once and saves it after — one save after the other). */
async function saved(rowId, want, what) {
  for (let i = 0; i < 60 && statusOf(rowId) !== want; i++) await new Promise((r) => setTimeout(r, 250));
  assert.equal(statusOf(rowId), want, what);
}

/** A card dragged by the mouse to a point of the page. */
async function drag(page, card, to) {
  const from = await card.boundingBox();
  await page.mouse.move(from.x + 30, from.y + 14);
  await page.mouse.down();
  // (a few moves: the browser starts a drag only once the mouse has travelled, and tells the target as it goes)
  await page.mouse.move(from.x + 60, from.y + 30, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.move(to.x + 2, to.y + 2, { steps: 2 });
  await page.mouse.up();
}

test("board: a card dropped below a short column's box — in its lane — lands in that column, a tall card as well", (t) =>
  withPage(t, async (page) => {
    await open(page, `/workspace/${SEED.dragDb}`);
    const short = page.locator(`[data-row="${SEED.dragShort}"]`);
    const tall = page.locator(`[data-row="${SEED.dragTall}"]`);
    await short.waitFor();
    // (put back where a run before left them)
    assert.equal(statusOf(SEED.dragShort), "e2eDragWait", "the seed's short card isn't in its first column — run against a fresh test server");

    const running = await column(page, "Läuft").boundingBox();
    const waiting = await column(page, "Wartet").boundingBox();
    assert.ok(waiting.height > running.height + 150, "the first column should be much taller than the empty one");
    // Well below the empty column's box, level with the lower part of the tall column: the column's lane.
    const below = { x: running.x + running.width / 2, y: running.y + running.height + 120 };
    assert.ok(below.y < waiting.y + waiting.height, "the drop point should be beside the tall column");

    await drag(page, short, below);
    await column(page, "Läuft").getByText("E2E kurze Karte").waitFor({ timeout: 10_000 }).catch(() => {
      throw new Error("The short card dropped below the column “Läuft” didn't land in it.");
    });
    await saved(SEED.dragShort, "e2eDragRun", "the database doesn't have the move");

    // The tall card (dragged as its title only): into the last column, dropped level with where it was picked up.
    const box = await tall.boundingBox();
    assert.ok(box.height > 160, `the tall card should be taller than a title's ghost (it is ${Math.round(box.height)} px)`);
    const done = await column(page, "Geschafft").boundingBox();
    await drag(page, tall, { x: done.x + done.width / 2, y: box.y + box.height - 20 });
    await column(page, "Geschafft").getByText(/E2E hohe Karte/).waitFor({ timeout: 10_000 }).catch(() => {
      throw new Error("The tall card dropped beside the column “Geschafft” didn't land in it.");
    });
    await saved(SEED.dragTall, "e2eDragDone", "the database doesn't have the tall card's move");
    assert.equal(await page.locator(".ws-drag-ghost").count(), 0, "the drag's picture is taken away again");

    // Back, for the next run: each dropped on the first column itself.
    const first = await column(page, "Wartet").boundingBox();
    await drag(page, page.locator(`[data-row="${SEED.dragShort}"]`), { x: first.x + first.width / 2, y: first.y + 20 });
    await column(page, "Wartet").getByText("E2E kurze Karte").waitFor({ timeout: 10_000 });
    await drag(page, page.locator(`[data-row="${SEED.dragTall}"]`), { x: first.x + first.width / 2, y: first.y + 20 });
    await column(page, "Wartet").getByText(/E2E hohe Karte/).waitFor({ timeout: 10_000 });
    await saved(SEED.dragShort, "e2eDragWait", "the short card isn't back");
    await saved(SEED.dragTall, "e2eDragWait", "the tall card isn't back");
  }));
