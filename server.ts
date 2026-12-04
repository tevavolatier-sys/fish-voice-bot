// Serveur Node pour héberger le bot hors Vercel (Render).
// Chaque fichier api/<nom>.ts reste tel quel : /api/<nom> appelle son export GET ou POST.
// Les crons de vercel.json tournent ici : seq-cron chaque minute, daily-report à 19:00 UTC.
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { existsSync } from "node:fs";
import { join } from "node:path";

const PORT = Number(process.env.PORT ?? 3000);
const ROOT = import.meta.dirname;

type Handler = (req?: Request) => Promise<Response>;

async function loadHandler(name: string, method: string): Promise<Handler | null> {
  if (!/^[a-z0-9-]+$/.test(name)) return null;
  const file = join(ROOT, "api", `${name}.ts`);
  if (!existsSync(file)) return null;
  const mod = await import(`./api/${name}.ts`);
  const fn = mod[method] ?? (method === "HEAD" ? mod.GET : undefined);
  return typeof fn === "function" ? fn : null;
}

function toRequest(req: IncomingMessage, body: Buffer | undefined): Request {
  const proto = (req.headers["x-forwarded-proto"] as string) ?? "http";
  const url = `${proto}://${req.headers.host ?? "localhost"}${req.url ?? "/"}`;
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
    else if (v != null) headers.set(k, v);
  }
  return new Request(url, { method: req.method, headers, body: body?.length ? body : undefined });
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

async function send(res: ServerResponse, r: Response) {
  const headers: Record<string, string | string[]> = {};
  r.headers.forEach((v, k) => {
    if (k === "set-cookie") return;
    headers[k] = v;
  });
  const cookies = r.headers.getSetCookie?.() ?? [];
  if (cookies.length) headers["set-cookie"] = cookies;
  res.writeHead(r.status, headers);
  res.end(Buffer.from(await r.arrayBuffer()));
}

createServer(async (req, res) => {
  try {
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/" || path === "/health") {
      res.writeHead(200, { "content-type": "text/plain" }).end("ok");
      return;
    }
    const m = path.match(/^\/api\/([a-z0-9-]+)\/?$/);
    const method = req.method ?? "GET";
    const fn = m ? await loadHandler(m[1], method) : null;
    if (!fn) {
      res.writeHead(404).end("not found");
      return;
    }
    const body = method === "GET" || method === "HEAD" ? undefined : await readBody(req);
    await send(res, await fn(toRequest(req, body)));
  } catch (e) {
    console.error("[server]", e);
    if (!res.headersSent) res.writeHead(500);
    res.end("error");
  }
}).listen(PORT, () => console.log(`voice bot sur le port ${PORT}`));

// --- Crons (remplacent ceux de vercel.json) ---
async function runCron(name: string) {
  try {
    const fn = await loadHandler(name, "GET");
    if (!fn) return;
    const r = await fn(
      new Request(`http://localhost:${PORT}/api/${name}`, {
        headers: { authorization: `Bearer ${process.env.CRON_SECRET ?? ""}` },
      }),
    );
    if (!r.ok) console.error(`[cron ${name}] ${r.status}`);
  } catch (e) {
    console.error(`[cron ${name}]`, e);
  }
}

let seqBusy = false;
setInterval(async () => {
  if (seqBusy) return;
  seqBusy = true;
  await runCron("seq-cron");
  seqBusy = false;
}, 60_000);

let lastReport = "";
setInterval(() => {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  if (now.getUTCHours() === 19 && lastReport !== day) {
    lastReport = day;
    void runCron("daily-report");
  }
}, 30_000);
