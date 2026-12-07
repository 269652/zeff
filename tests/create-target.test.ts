import { test } from "node:test";
import assert from "node:assert/strict";
import { isCreateTicketTodo } from "../src/lib/todos/create-target";

test("a todo to create a ticket is told apart from one about a ticket", () => {
  assert.equal(isCreateTicketTodo("Ticket anlegen: Backup vom Donnerstag bereitstellen"), true);
  assert.equal(isCreateTicketTodo("Story erstellen für die Suche"), true);
  assert.equal(isCreateTicketTodo("Für BMG-605 ein Ticket anlegen, das die Migration nachholt"), true);
  assert.equal(isCreateTicketTodo("Oliver nach dem Backup fragen"), false);
  assert.equal(isCreateTicketTodo("Ticket BMG-605 testen"), false);
  assert.equal(isCreateTicketTodo("Oliver Bescheid geben, dass die Tickets angelegt sind"), false);
});
