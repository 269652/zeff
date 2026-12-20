/**
 * What an agent's tool call is, in words — the chat box's line while it works without saying anything (ui/chat-progress.tsx). Zeff's own
 * tools by what they do; the program's by their kind; anything else by its name made readable. English: the caller translates. Pure.
 */

const ZEFF: [RegExp, string][] = [
  [/_docs$|^view_template_docs$/, "reading how {what} are made"],
  [/^save_flow$/, "saving a flow"],
  [/^save_lambda$/, "saving a function"],
  [/^save_block$/, "saving a block"],
  [/^save_plugin$/, "saving a plugin"],
  [/^repro_test$|^test_report$|^run_test/, "testing it"],
  [/^widget$/, "building a widget"],
  [/^create_database$/, "making a database"],
  [/^create_page$/, "making a page"],
  [/^(add|update)_row$/, "writing a row"],
  [/^(query_database|database_schema|read_page|search)$/, "looking in your Zeff"],
  [/^run_flow$/, "running a flow"],
  [/^kit_gap$/, "noting what the kit lacks"],
];
const WHAT: Record<string, string> = { flow: "flows", lambda: "functions", widget: "widgets", view_template: "views", block: "blocks" };

const PROGRAM: [RegExp, string][] = [
  [/^ToolSearch$/, "looking for the right tool"],
  [/^(Bash|PowerShell)$/, "running a command"],
  [/^(Read|Grep|Glob|LS)$/, "reading files"],
  [/^(Write|Edit|MultiEdit|NotebookEdit)$/, "writing files"],
  [/^WebSearch$|web_search$/, "searching the web"],
  [/^WebFetch$|web_fetch$/, "reading a web page"],
  [/^(Task|Agent)$/, "asking a helper"],
  [/^TodoWrite$/, "planning the steps"],
];

export function stepWords(tool: string): string {
  const zeff = /^(?:mcp__)?zeff__(?:workspace_)?([a-z0-9_]+)$/.exec(tool)?.[1];
  if (zeff) {
    for (const [re, words] of ZEFF) if (re.test(zeff)) return words.replace("{what}", WHAT[zeff.replace(/_docs$/, "")] ?? zeff.replace(/_docs$/, "").replace(/_/g, " "));
    return zeff.replace(/_/g, " ");
  }
  for (const [re, words] of PROGRAM) if (re.test(tool)) return words;
  return tool.replace(/^mcp__[^_]+__/, "").replace(/_/g, " ");
}
