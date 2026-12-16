import { connection } from "next/server";

/** POST /api/workspace/row-action — a row's suggested action run now (see rowActionRoute). */
export async function POST(req: Request) {
  await connection();
  return (await import("@/plugins/workspace/row-action-route")).rowActionRoute(req);
}
