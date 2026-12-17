#!/usr/bin/env node
/**
 * A stand-in for `copilot -s --no-ask-user [--attachment <file>]…` (tests — no Copilot, no cost): reads the prompt from stdin, writes
 * its arguments (one a line) to FAKE_COPILOT_ARGS_FILE and the prompt to FAKE_COPILOT_PROMPT_FILE when set, and prints
 * FAKE_COPILOT_OUTPUT as its answer (the model's text, as `copilot -s` prints it).
 */
import fs from "node:fs";

let prompt = "";
process.stdin.on("data", (d) => (prompt += d));
process.stdin.on("end", () => {
  if (process.env.FAKE_COPILOT_ARGS_FILE) fs.writeFileSync(process.env.FAKE_COPILOT_ARGS_FILE, process.argv.slice(2).join("\n"));
  if (process.env.FAKE_COPILOT_PROMPT_FILE) fs.writeFileSync(process.env.FAKE_COPILOT_PROMPT_FILE, prompt);
  process.stdout.write(process.env.FAKE_COPILOT_OUTPUT ?? "");
});
