import assert from "node:assert/strict";
import test from "node:test";
import { parseActivity } from "@/plugins/workspace/worker-activity";

const ev = (o: unknown) => JSON.stringify(o);

test("a shell step keeps what its command printed (the end of it), once the result is in; one still running has none", () => {
  const log = [
    "",
    ev({ type: "assistant", message: { content: [{ type: "tool_use", id: "a", name: "Bash", input: { command: "npm install" } }] } }),
    ev({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "a", content: [{ type: "text", text: `${"x".repeat(5000)}\nadded 12 packages` }] }] } }),
    ev({ type: "assistant", message: { content: [{ type: "tool_use", id: "b", name: "Bash", input: { command: "npm test" } }] } }),
  ].join("\n");
  const steps = parseActivity(log);
  const [install, test2] = steps as { kind: "shell"; output?: string }[];
  assert.match(install.output ?? "", /added 12 packages$/);
  assert.ok((install.output ?? "").length <= 3100, "only the end of it is kept");
  assert.equal(test2.output, undefined);
});

test("only the newest commands keep their output", () => {
  const lines = [""];
  for (let i = 0; i < 9; i++) {
    lines.push(ev({ type: "assistant", message: { content: [{ type: "tool_use", id: `c${i}`, name: "Bash", input: { command: `echo ${i}` } }] } }));
    lines.push(ev({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: `c${i}`, content: `out ${i}` }] } }));
  }
  const withOutput = (parseActivity(lines.join("\n")) as { kind: string; output?: string }[]).filter((s) => s.output);
  assert.equal(withOutput.length, 6);
  assert.equal(withOutput[5].output, "out 8");
});
