// Cron Vercel (chaque minute) : étapes dues de la séquence de bienvenue normale du test v80 (lib/welcome-seq.ts).
// N'envoie que ce qui est déjà en file ; appel autorisé par le cron Vercel (CRON_SECRET) ou ?key=<ONLYFANS_WEBHOOK_SECRET>.
import { runDueSteps } from "../lib/welcome-seq.js";

export const maxDuration = 60;

export async function GET(req: Request): Promise<Response> {
  const cron = process.env.CRON_SECRET;
  const key = new URL(req.url).searchParams.get("key") ?? "";
  const ok = (cron && req.headers.get("authorization") === `Bearer ${cron}`)
    || (key && key === process.env.ONLYFANS_WEBHOOK_SECRET)
    || (!cron && /vercel-cron/i.test(req.headers.get("user-agent") ?? ""));
  if (!ok) return new Response("non autorisé", { status: 401 });
  return Response.json({ ok: true, ...(await runDueSteps()) });
}
