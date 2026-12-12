import { connection } from "next/server";
import { getSqlite } from "@/db";

/** Whether Zeff is up and its database answers (Docker asks every few seconds — docker/team/compose.yaml). Says nothing else. */
export async function GET() {
  await connection();
  try {
    getSqlite().prepare("select 1 as ok").get();
    return Response.json({ ok: true });
  } catch (e) {
    console.error("[health]", e instanceof Error ? e.message : e);
    return Response.json({ ok: false }, { status: 503 });
  }
}
