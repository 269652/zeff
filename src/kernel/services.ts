/**
 * Services: places in the kernel that one plugin fills (`contributes.services`), each with a fixed shape — what the rest of Zeff calls
 * stays the same whichever plugin answers (a built-in, or a port of it). Its answer is checked against the shape (workspace/ext-services.ts).
 * Data only, importing nothing (the manifest's schema names them; the contract re-exports them).
 */
export const KERNEL_SERVICES = {
  "web.search": { input: "{ query: text, count?: 1–10, site?: domain, language?: de|en|… }", output: "{ hits: [{ title, url, snippet }] }" },
  "bank.statement": { input: "{ csv: text, name?: the file's name }", output: "{ account, bookings: [{ date: YYYY-MM-DD, amount (out < 0), currency?, text, counterparty?, iban?, reference? }] } — throws when it is no statement" },
  "data.ask": {
    input: "{ question: text, history: [{ role: user|assistant, text }], via: chat|mcp }",
    output: "{ kind: \"text\", why? } — not a question about the data — or { kind: \"structured\", answer: { answer (citing [n]), sources: [{ n, title, url, heading, excerpt }], queries: [data.query's results], model, durationMs } }",
  },
} as const;
export type KernelService = keyof typeof KERNEL_SERVICES;
