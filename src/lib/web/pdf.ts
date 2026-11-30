import { launchChrome } from "./browser";

/**
 * A page of HTML as a PDF (A4) — printed by the same headless Chrome the browser driver starts, with nothing loaded from anywhere: the HTML
 * carries everything (its styles inline). For documents Zeff makes itself (a report a plugin puts together). Server only.
 */
export async function htmlToPdf(html: string, opts: { landscape?: boolean } = {}): Promise<Buffer> {
  const browser = await launchChrome();
  try {
    const context = await browser.newContext({ javaScriptEnabled: false });
    // (nothing from the network: what isn't in the HTML isn't there)
    await context.route("**/*", (route) => (route.request().url().startsWith("data:") ? route.continue() : route.abort()));
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: "load", timeout: 30_000 });
    const pdf = await page.pdf({ format: "A4", landscape: !!opts.landscape, printBackground: true, margin: { top: "16mm", bottom: "16mm", left: "14mm", right: "14mm" } });
    return Buffer.from(pdf);
  } finally {
    await browser.close().catch(() => undefined);
  }
}
