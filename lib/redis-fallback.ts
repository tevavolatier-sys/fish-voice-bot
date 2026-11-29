// 🛟 Mode secours de Redis : quand Upstash refuse (limite de requêtes atteinte,
// panne), le bot continue avec une mémoire locale à l'instance au lieu de
// planter. Les données de secours sont temporaires (perdues au redémarrage de
// l'instance), mais les vocaux, les boutons et les réglages du moment marchent.
// Après 10 min, on retente Upstash.

type Val = unknown;
interface Entry { v: Val; exp?: number }

export class MemRedis {
  private kv = new Map<string, Entry>();

  private live(key: string): Entry | undefined {
    const e = this.kv.get(key);
    if (e && e.exp && Date.now() > e.exp) {
      this.kv.delete(key);
      return undefined;
    }
    return e;
  }
  private put(key: string, v: Val, keepExp = true) {
    const old = this.live(key);
    this.kv.set(key, { v, exp: keepExp ? old?.exp : undefined });
  }
  private hash(key: string): Record<string, Val> {
    const e = this.live(key);
    if (e && typeof e.v === "object" && e.v && !Array.isArray(e.v)) return e.v as Record<string, Val>;
    const h: Record<string, Val> = {};
    this.put(key, h);
    return h;
  }
  private list(key: string): Val[] {
    const e = this.live(key);
    if (e && Array.isArray(e.v)) return e.v;
    const l: Val[] = [];
    this.put(key, l);
    return l;
  }

  async get(key: string) { return this.live(key)?.v ?? null; }
  async set(key: string, v: Val, opts?: { nx?: boolean; ex?: number; px?: number }) {
    if (opts?.nx && this.live(key)) return null;
    const ttl = opts?.ex ? opts.ex * 1000 : opts?.px;
    this.kv.set(key, { v, exp: ttl ? Date.now() + ttl : undefined });
    return "OK";
  }
  async del(...keys: string[]) { let n = 0; for (const k of keys.flat()) if (this.kv.delete(k)) n++; return n; }
  async exists(...keys: string[]) { return keys.flat().filter((k) => this.live(k)).length; }
  async expire(key: string, sec: number) { const e = this.live(key); if (!e) return 0; e.exp = Date.now() + sec * 1000; return 1; }
  async incrby(key: string, n: number) { const v = Number(this.live(key)?.v ?? 0) + n; this.put(key, v); return v; }
  async incr(key: string) { return this.incrby(key, 1); }
  async hincrby(key: string, f: string, n: number) { const h = this.hash(key); h[f] = Number(h[f] ?? 0) + n; return h[f]; }
  async hset(key: string, obj: Record<string, Val>) { Object.assign(this.hash(key), obj); return Object.keys(obj).length; }
  async hget(key: string, f: string) { return this.hash(key)[f] ?? null; }
  async hgetall(key: string) { const e = this.live(key); return e && typeof e.v === "object" && !Array.isArray(e.v) ? { ...(e.v as object) } : null; }
  async hdel(key: string, ...f: string[]) { const h = this.hash(key); let n = 0; for (const x of f) if (x in h) { delete h[x]; n++; } return n; }
  async hexists(key: string, f: string) { return f in this.hash(key) ? 1 : 0; }
  async lpush(key: string, ...v: Val[]) { const l = this.list(key); l.unshift(...v.reverse()); return l.length; }
  async rpush(key: string, ...v: Val[]) { const l = this.list(key); l.push(...v); return l.length; }
  async lrange(key: string, a: number, b: number) { const l = this.list(key); return l.slice(a, b < 0 ? l.length + b + 1 : b + 1); }
  async ltrim(key: string, a: number, b: number) { const l = this.lrange(key, a, b); this.put(key, await l); return "OK"; }
  async llen(key: string) { return this.list(key).length; }
  async sadd(key: string, ...m: Val[]) { const l = this.list(key); let n = 0; for (const x of m) if (!l.includes(x)) { l.push(x); n++; } return n; }
  async smembers(key: string) { return [...this.list(key)]; }
  async sismember(key: string, m: Val) { return this.list(key).includes(m) ? 1 : 0; }
  async zadd(key: string, ...items: { score: number; member: Val }[]) {
    const l = this.list(key) as { score: number; member: Val }[];
    for (const it of items.flat()) { const i = l.findIndex((x) => x.member === it.member); if (i >= 0) l.splice(i, 1); l.push(it); }
    l.sort((x, y) => x.score - y.score);
    return items.length;
  }
  async zrange(key: string, a: number, b: number) { const l = this.list(key) as { member: Val }[]; return l.slice(a, b < 0 ? l.length + b + 1 : b + 1).map((x) => x.member); }
  async zcard(key: string) { return this.list(key).length; }
  async zrem(key: string, ...m: Val[]) { const l = this.list(key) as { member: Val }[]; let n = 0; for (const x of m) { const i = l.findIndex((y) => y.member === x); if (i >= 0) { l.splice(i, 1); n++; } } return n; }

  pipeline() {
    const ops: [string, unknown[]][] = [];
    const p: Record<string, unknown> = {};
    const proxy: unknown = new Proxy(p, {
      get: (_t, name: string) =>
        name === "exec"
          ? async () => { const out: unknown[] = []; for (const [n, a] of ops) out.push(await (this as unknown as Record<string, (...x: unknown[]) => Promise<unknown>>)[n](...a)); return out; }
          : (...args: unknown[]) => { ops.push([name, args]); return proxy; },
    });
    return proxy;
  }
  multi() { return this.pipeline(); }
}

const RETRY_MS = 10 * 60_000;
let degradedUntil = 0;
const mem = new MemRedis();
const isLimit = (e: unknown) => /max requests limit|max_requests|ERR max|quota|ECONN|fetch failed|ETIMEDOUT/i.test(String((e as Error)?.message ?? e));

/** Enveloppe le client Upstash : en cas de limite/panne, bascule sur la mémoire locale. */
export function withFallback<T extends object>(real: T): T {
  return new Proxy(real, {
    get(target, name: string) {
      const orig = (target as Record<string, unknown>)[name];
      if (typeof orig !== "function") return orig;
      if (name === "pipeline" || name === "multi") {
        return () => {
          const ops: [string, unknown[]][] = [];
          const rec: unknown = new Proxy({}, {
            get: (_t, m: string) =>
              m === "exec"
                ? async () => {
                    if (Date.now() >= degradedUntil) {
                      try {
                        const rp = (orig as () => Record<string, (...a: unknown[]) => unknown>).call(target);
                        for (const [n, a] of ops) rp[n](...a);
                        return await (rp.exec as () => Promise<unknown>)();
                      } catch (e) {
                        if (!isLimit(e)) throw e;
                        degradedUntil = Date.now() + RETRY_MS;
                        console.error("Redis en mode secours (mémoire locale):", String(e).slice(0, 120));
                      }
                    }
                    const mp = mem.pipeline() as Record<string, (...a: unknown[]) => unknown>;
                    for (const [n, a] of ops) mp[n](...a);
                    return (mp.exec as () => Promise<unknown>)();
                  }
                : (...args: unknown[]) => { ops.push([m, args]); return rec; },
          });
          return rec;
        };
      }
      return async (...args: unknown[]) => {
        const m = (mem as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name];
        if (Date.now() < degradedUntil && m) return m.apply(mem, args);
        try {
          return await (orig as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        } catch (e) {
          if (!isLimit(e) || !m) throw e;
          degradedUntil = Date.now() + RETRY_MS;
          console.error("Redis en mode secours (mémoire locale):", String(e).slice(0, 120));
          return m.apply(mem, args);
        }
      };
    },
  });
}
