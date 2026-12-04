import fs from "node:fs";
import { isInstalled } from "@/plugins/state";
import { shotFile } from "@/plugins/workspace/job-shots";

const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };

/** GET /api/workspace/job-shots/:row/:name — a screenshot of a job's newest test run (only one of its own, only pictures). */
export async function GET(_req: Request, { params }: { params: Promise<{ row: string; name: string }> }) {
  if (!isInstalled("workspace")) return new Response("Plugin not installed", { status: 404 });
  const { row, name } = await params;
  const ext = /\.(png|jpe?g|webp)$/i.exec(name)?.[1]?.toLowerCase();
  const file = ext && /^\d+$/.test(row) ? shotFile(Number(row), decodeURIComponent(name)) : null;
  if (!file || !fs.existsSync(/*turbopackIgnore: true*/ file)) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(fs.readFileSync(/*turbopackIgnore: true*/ file)), {
    headers: { "Content-Type": TYPES[ext!], "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=300", "Content-Security-Policy": "default-src 'none'; sandbox" },
  });
}
