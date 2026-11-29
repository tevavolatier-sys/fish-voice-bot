// Interface web du vocal de bienvenue : https://<projet>.vercel.app/api/welcome
// Multi-comptes (15/10/2026) : sélecteur de modèle en haut (Sienna, Lena, Jade) ; chaque action
// reçoit « account » (clé du compte, Sienna par défaut = comportement d'origine).
// GET  → la page (aucune donnée dedans)
// POST → actions, protégées par le mot de passe WELCOME_ADMIN_PASSWORD (Vercel)
import { SIMPLE_PAGE } from "../lib/welcome-simple-page.js";
import { timingSafeEqual } from "node:crypto";
import { abReset, abStats, backfillRevenue, isAbTest } from "../lib/ab.js";
import { fanFirstName, llmProviders } from "../lib/fan-name.js";
import { aiProviders, clearHandwriting, getSelfiePhoto, getSelfieSettings, hasHandwriting, hasSelfiePhoto, makeSelfie, saveHandwriting, saveSelfiePhoto, saveSelfieSettings, selfieGuide, selfieMaskPreview, type SelfieSettings } from "../lib/selfie.js";
import { creditsToday, ensureWebhook, getCreditsCap, getFanSpend, lastCreditsBalance, listWebhooks, requestsThisMonth, setCreditsCap } from "../lib/onlyfans.js";
import { ACCOUNTS, accountByKey, scoped } from "../lib/accounts.js";
import { getRedis } from "../lib/redis.js";
import {
  alertConfigured,
  getPpvAutoSettings,
  pendingCleanups,
  ppvReady,
  producePpvForFan,
  readPpvAutoLog,
  runCleanup,
  savePpvAutoSettings,
  sendAlertVideo,
  type PpvAutoSettings,
} from "../lib/ppv-auto.js";
import { buildPpvForFan } from "../lib/ppv-build.js";
import { cleanFanName } from "../lib/ppv.js";
import {
  MONTHLY_LIMIT,
  uploadTake,
  STOP_AT,
  TAKE_COUNT,
  buildWelcomeVoice,
  chooseTake,
  generateTakes,
  getChosenTake,
  getWelcomeSettings,
  handleNewSub,
  readWelcomeLog,
  saveWelcomeSettings,
  type TakeKind,
  type WelcomeSettings,
  currentAbTest,
  realAudio,
  REAL_FOLLOWUP,
  REAL_UNREADABLE,
  WELCOME_TEXTS,
  accountIdOf,
  followUpAudio,
  unreadableAudio,
} from "../lib/welcome.js";

export const maxDuration = 60;

function authorized(req: Request): boolean {
  const got = req.headers.get("x-admin-key") ?? "";
  // Deux clés valables : le mot de passe de Teva, et la clé d'automatisation (Claude pilote
  // l'interface par script : photo, essais, interrupteurs) — WELCOME_AUTOMATION_KEY sur Vercel
  const keys = [process.env.WELCOME_ADMIN_PASSWORD, process.env.WELCOME_AUTOMATION_KEY].filter((k): k is string => Boolean(k));
  if (!keys.length) return true; // pas de mot de passe voulu (choix de Teva, 07/10/2026)
  return keys.some((want) => got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want)));
}

const kindOf = (v: unknown): TakeKind => (v === "fallback" ? "fallback" : "fixed");

export async function POST(req: Request): Promise<Response> {
  if (!authorized(req)) return Response.json({ ok: false, error: "Mot de passe incorrect." }, { status: 401 });
  const a = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  // Compte choisi dans l'interface (Sienna si absent : comportement d'origine)
  const acc = accountByKey(a.account);
  try {
    switch (a.action) {
      case "load": {
        const [settings, fixed, fallback, used, log, creditsUsed, cap, balance] = await Promise.all([
          getWelcomeSettings(acc),
          getChosenTake("fixed", acc),
          getChosenTake("fallback", acc),
          requestsThisMonth(),
          readWelcomeLog(acc),
          creditsToday().catch(() => 0),
          getCreditsCap().catch(() => 0),
          lastCreditsBalance().catch(() => null),
        ]);
        const current = currentAbTest(settings);
        const abView = isAbTest(a.abView) ? a.abView : current;
        const ab = settings.accountId ? await abStats(settings.accountId, abView) : null;
        const account = { key: acc.key, modelName: acc.modelName, handle: acc.handle, lang: acc.lang, legacy: acc.legacy, acct: acc.acct };
        const accounts = await Promise.all(ACCOUNTS.map(async (x) => ({ key: x.key, modelName: x.modelName, handle: x.handle, lang: x.lang, enabled: (await getWelcomeSettings(x)).enabled })));
        return Response.json({
          ok: true, settings, takes: { fixed, fallback }, used, limit: MONTHLY_LIMIT, stopAt: STOP_AT, log, ab, abView, abCurrent: current,
          account, accounts, linePreview: WELCOME_TEXTS[acc.lang].linePreview, credits: { today: creditsUsed, cap, balance },
        });
      }
      case "capSave": {
        // Plafond journalier GLOBAL de crédits OnlyFansAPI (tous comptes + mass-dm-of)
        return Response.json({ ok: true, cap: await setCreditsCap(Number(a.cap)) });
      }
      case "seqAudio": {
        // Vocaux de la séquence du compte (repli « pseudo illisible », relance), rien n'est envoyé
        const mp3 = a.which === "followup" ? await followUpAudio(acc) : await unreadableAudio(acc);
        return Response.json({ ok: true, audio: mp3.toString("base64") });
      }
      case "webhookList": {
        // Lecture seule : webhooks OnlyFansAPI existants (1 requête)
        const hooks = await listWebhooks();
        return Response.json({ ok: true, hooks: hooks.map((h) => ({ id: h.id, url: h.url, events: h.events, enabled: h.enabled, scope: (h as unknown as { account_scope?: unknown }).account_scope ?? null, accounts: (h as unknown as { account_ids?: unknown; accounts?: unknown }).account_ids ?? (h as unknown as { accounts?: unknown }).accounts ?? null })) });
      }
      case "abBackfill": {
        // CA rétroactif des fans du test, par tranches (une fonction Vercel = 60 s max)
        const s = await getWelcomeSettings(acc);
        if (!s.accountId) throw new Error("compte acct_ manquant");
        const t = isAbTest(a.abView) ? a.abView : currentAbTest(s);
        const r = await backfillRevenue(s.accountId, Number(a.offset) || 0, Math.min(40, Number(a.limit) || 30), (id) => getFanSpend(s.accountId, id), t);
        return Response.json({ ok: true, ...r });
      }
      case "abReset": {
        const s = await getWelcomeSettings(acc);
        if (s.accountId) await abReset(s.accountId, isAbTest(a.abView) ? a.abView : currentAbTest(s));
        return Response.json({ ok: true });
      }
      case "save":
        await saveWelcomeSettings(a.settings as Partial<WelcomeSettings>, acc);
        return Response.json({ ok: true });
      case "generate": {
        const kind = kindOf(a.kind);
        const text = String(a.text ?? "");
        await saveWelcomeSettings(kind === "fixed" ? { fixedText: text } : { fallbackText: text }, acc);
        return Response.json({ ok: true, takes: await generateTakes(kind, text, acc) });
      }
      case "choose":
        await chooseTake(kindOf(a.kind), Math.max(0, Math.min(TAKE_COUNT - 1, Number(a.i) || 0)), acc);
        return Response.json({ ok: true });
      case "intro": {
        // Enregistrement « Enchantée » de la modèle (base64), collé devant le prénom
        const b64 = String(a.audio ?? "");
        if (b64.length < 1000 || b64.length > 900_000) throw new Error("Audio invalide (1 s à 600 Ko).");
        await getRedis().set(scoped("welcome:intro", acc), b64);
        return Response.json({ ok: true });
      }
      case "upload": {
        // Vrai enregistrement de la modèle comme prise (fixe ou repli)
        const b64 = String(a.audio ?? "");
        if (b64.length < 1000 || b64.length > 900_000) throw new Error("Audio invalide (1 s à 600 Ko).");
        await uploadTake(kindOf(a.kind), String(a.text ?? ""), b64, acc);
        return Response.json({ ok: true });
      }
      case "test": {
        const { name, mp3 } = await buildWelcomeVoice(String(a.pseudo ?? ""), "", acc);
        return Response.json({ ok: true, name, audio: mp3.toString("base64") });
      }
      case "selfieLoad":
        return Response.json({ ok: true, settings: await getSelfieSettings(acc), hasPhoto: await hasSelfiePhoto(acc), hasHandwriting: await hasHandwriting(acc), providers: aiProviders() });
      case "selfiePhoto": {
        const b64 = String(a.image ?? "");
        if (b64.length < 1000 || b64.length > 5_500_000) throw new Error("Photo invalide (max 4 Mo après réduction).");
        return Response.json({ ok: true, ...(await saveSelfiePhoto(Buffer.from(b64, "base64"), acc)) });
      }
      case "selfieSave": {
        const st = a.settings as Partial<SelfieSettings>;
        if (st?.enabled && !(await hasSelfiePhoto(acc))) throw new Error("Installe d'abord la photo de base avant d'activer le selfie.");
        await saveSelfieSettings(st, acc);
        return Response.json({ ok: true });
      }
      // ── PPV perso automatique ──
      case "ppvLoad": {
        const [settings, log, ready, pending] = await Promise.all([getPpvAutoSettings(acc), readPpvAutoLog(acc), ppvReady(acc), pendingCleanups()]);
        return Response.json({ ok: true, settings, log, ready, pending, alert: alertConfigured() });
      }
      case "ppvSave":
        await savePpvAutoSettings(a.settings as Partial<PpvAutoSettings>, acc);
        return Response.json({ ok: true });
      case "ppvTest": {
        // Fabrique les vidéos pour un prénom et les envoie dans le groupe Telegram d'alerte (rien sur OF)
        const name = cleanFanName(String(a.name ?? ""));
        if (!name) throw new Error("Prénom invalide (lettres, 2 à 20 caractères).");
        const b = await buildPpvForFan(name, acc);
        const who = acc.legacy ? "" : ` (${acc.modelName})`;
        await sendAlertVideo(b.preview.video, `preview-${name}.mp4`, `🧪 TEST — free preview · ${name}${who}`);
        await sendAlertVideo(b.paid1.video, `ppv1-${name}.mp4`, `🧪 TEST — PPV 1 · ${name}${who}`);
        return Response.json({ ok: true, name });
      }
      case "ppvRedo": {
        // Refaire pour un fan du journal (prénom corrigé possible), dossier + alerte comme en vrai
        const s = { accountId: await accountIdOf(acc) };
        const name = cleanFanName(String(a.name ?? ""));
        if (!name) throw new Error("Prénom invalide (lettres, 2 à 20 caractères).");
        const log = await producePpvForFan({
          accountId: s.accountId, fanId: String(a.fan ?? ""), chatId: String(a.fan ?? ""), messageId: "",
          display: String(a.display ?? ""), name: String(a.display ?? ""), username: String(a.username ?? ""),
          amount: Number(a.amount ?? 0) || 0, at: Date.now(),
        }, name, true);
        if (log.status !== "done") throw new Error(log.error ?? "échec");
        return Response.json({ ok: true, listName: log.listName });
      }
      case "ppvBotSetup": {
        // Webhook Telegram du bot d'alerte (bouton « Redo with the right name »)
        const url = `${new URL(req.url).origin}/api/ppv-bot`;
        const r = await fetch(`https://api.telegram.org/bot${process.env.PPV_ALERT_BOT_TOKEN}/setWebhook`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url, secret_token: process.env.CRON_SECRET, allowed_updates: ["message", "callback_query"] }),
        }).then((x) => x.json());
        return Response.json({ ok: Boolean((r as { ok?: boolean }).ok), url, telegram: r });
      }
      case "ppvCleanup":
        return Response.json({ ok: true, ...(await runCleanup()) });
      case "webhookSetup": {
        // Déclare / complète le webhook OnlyFansAPI de ce déploiement (API, pas de console)
        const url = `${new URL(req.url).origin}/api/of-webhook`;
        const r = await ensureWebhook(url, ["subscriptions.new", "messages.received", "transactions.new", "messages.ppv.unlocked", "messages.sent"]);
        return Response.json({ ok: true, url, ...r });
      }
      case "selfieZone": {
        // Aperçu de la zone d'écriture : masque (zone claire, reste assombri) ou liseré rouge
        await saveSelfieSettings(a.settings as Partial<SelfieSettings>, acc);
        const photo = await getSelfiePhoto(acc);
        if (!photo) throw new Error("Aucune photo de base : charge d'abord le selfie.");
        const cfg = await getSelfieSettings(acc);
        const img = a.style === "outline" ? await selfieGuide(photo, cfg) : await selfieMaskPreview(photo, cfg);
        return Response.json({ ok: true, image: img.toString("base64") });
      }
      case "selfieHandwriting": {
        // Échantillon de la vraie écriture de la modèle (base64) ; vide = retirer
        const b64 = String(a.image ?? "");
        if (!b64) { await clearHandwriting(acc); return Response.json({ ok: true, removed: true }); }
        if (b64.length < 1000 || b64.length > 5_500_000) throw new Error("Image invalide (max 4 Mo après réduction).");
        return Response.json({ ok: true, ...(await saveHandwriting(Buffer.from(b64, "base64"), acc)) });
      }
      case "selfieTest": {
        const name = await fanFirstName(String(a.pseudo ?? ""));
        if (!name) return Response.json({ ok: true, name: "", image: null });
        const ai = { model: String(a.model ?? ""), quality: String(a.quality ?? ""), style: String(a.style ?? ""), noReference: Boolean(a.noReference), method: a.method === "edit" ? "edit" as const : a.method === "note" ? "note" as const : undefined };
        const r = await makeSelfie(name, { force: true, mode: a.mode === "text" ? "text" : a.mode === "ai" ? "ai" : undefined, ai }, acc);
        if (!r) throw new Error("Aucune photo de base : charge d'abord le selfie.");
        return Response.json({ ok: true, name, how: r.how, provider: r.provider, note: r.note, aiError: r.aiError, image: r.jpeg.toString("base64") });
      }
      case "retry": {
        const s = await getWelcomeSettings(acc);
        await handleNewSub(s.accountId, String(a.fan ?? ""), String(a.display ?? ""), String(a.username ?? ""), { force: true, account: acc });
        return Response.json({ ok: true });
      }
      default:
        return Response.json({ ok: false, error: "Action inconnue." }, { status: 400 });
    }
  } catch (err) {
    return Response.json({ ok: false, error: String((err as Error)?.message ?? err) }, { status: 500 });
  }
}

export async function GET(req?: Request): Promise<Response> {
  // Écoute des vrais vocaux (relance Netflix, pseudo illisible) depuis l'interface
  const audio = req ? new URL(req.url).searchParams.get("audio") : null;
  if (audio === "followup" || audio === "unreadable") {
    const buf = await realAudio(audio === "followup" ? REAL_FOLLOWUP : REAL_UNREADABLE);
    return new Response(new Uint8Array(buf), { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "public, max-age=3600" } });
  }
  // Contrôle de santé de l'IA des prénoms (pseudo fixe, rien de secret) : /api/welcome?check=name
  if (req && new URL(req.url).searchParams.get("check") === "name") {
    const name = await fanFirstName("Alex2595839Xxx");
    const llm = llmProviders();
    return Response.json({ name, llm, viaLlm: llm.length > 0 && name === "Alex" });
  }
  // page simple par défaut ; tous les réglages : ?avance=1
  const qs = req ? new URL(req.url).searchParams : new URLSearchParams();
  const page = qs.has("stats") ? PAGE.replace("<body>", '<body class="statsOnly">') : qs.has("avance") ? PAGE : SIMPLE_PAGE;
  return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

const PAGE = /* html */ `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vocal de bienvenue</title>
<style>
:root{--bg:#f4f4f1;--card:#fff;--ink:#1b1b1a;--mute:#6d6d68;--line:#e3e3de;--accent:#c2416b;--soft:#fbeef2;--ok:#1f8a54;--okbg:#e6f6ec;--warn:#b7791f;--warnbg:#fdf3e1;--ko:#c0392b;--kobg:#fdecea}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--card:#1e1e1c;--ink:#ecece8;--mute:#9a9a93;--line:#30302d;--accent:#ec6f97;--soft:#2b1d22;--ok:#4cc286;--okbg:#17301f;--warn:#e2a93b;--warnbg:#332a14;--ko:#ef6b5d;--kobg:#3a1c19}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:860px;margin:0 auto;padding:20px 16px 80px}
h1{font-size:22px;margin:0}h2{font-size:16px;margin:0}h3{font-size:14px;margin:14px 0 4px}
.top{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:16px}
.pill{display:inline-flex;align-items:center;gap:8px;border-radius:999px;padding:6px 12px;font-weight:600;font-size:14px}
.pill.on{background:var(--okbg);color:var(--ok)}.pill.off{background:var(--kobg);color:var(--ko)}
#toggle.off{background:var(--ko);border-color:var(--ko)}#toggle.on{background:var(--ok);border-color:var(--ok)}
.pill i{width:9px;height:9px;border-radius:50%;background:currentColor;display:inline-block}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px;margin-bottom:14px}
.card p.lead{margin:4px 0 0;color:var(--mute);font-size:14px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-top:12px}
.stat{background:var(--bg);border-radius:10px;padding:10px 12px}
.stat b{display:block;font-size:22px;line-height:1.2}.stat span{font-size:12px;color:var(--mute)}
.stat.ok b{color:var(--ok)}.stat.warn b{color:var(--warn)}.stat.ko b{color:var(--ko)}
label{display:block;font-size:13px;color:var(--mute);margin:12px 0 4px}
input,textarea,select{width:100%;font:inherit;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:9px 10px}
textarea{min-height:64px;resize:vertical}
input[type=file]{padding:6px}
button{font:inherit;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:8px;padding:9px 14px;cursor:pointer}
button.main{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600}
button.sm{padding:5px 10px;font-size:13px}
button:disabled{opacity:.5;cursor:default}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.head{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:0 16px}
@media(max-width:600px){.grid2{grid-template-columns:1fr}}
.switch{display:flex;align-items:center;gap:10px;font-size:15px;font-weight:600;margin:0;cursor:pointer}
.switch input{width:22px;height:22px;accent-color:var(--ok)}
.gauge{height:10px;background:var(--line);border-radius:5px;overflow:hidden;margin:8px 0 4px}
.gauge div{height:100%;background:var(--ok)}
.hint{font-size:12.5px;color:var(--mute)}
.msg{font-size:13px;margin-top:8px;min-height:18px}
.ok{color:var(--ok)}.ko{color:var(--ko)}.warn{color:var(--warn)}
.current{background:var(--soft);border-radius:10px;padding:10px 12px;margin-top:10px}
.take{display:flex;gap:10px;align-items:center;border-top:1px solid var(--line);padding:8px 0}
.take audio{flex:1;min-width:0}
audio{width:100%;height:36px}
table{width:100%;border-collapse:collapse;font-size:13px}
td,th{text-align:left;padding:7px 6px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:12px;color:var(--mute);font-weight:600}
.ab-wrap{overflow-x:auto;margin-top:14px}
table.ab{width:100%;border-collapse:collapse;font-size:14px}
table.ab th,table.ab td{padding:7px 8px;border-bottom:1px solid var(--line);text-align:right;white-space:nowrap}
table.ab td:first-child{white-space:normal;min-width:150px}
.chart{margin-top:16px}.chart svg{width:100%;height:auto;display:block}.chart .lg{display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:var(--mute);margin-top:6px}.chart .lg i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px;vertical-align:-1px}
table.ab th:first-child,table.ab td:first-child{text-align:left;color:var(--mute);font-weight:400}
table.ab thead th{color:var(--ink);font-weight:600}
table.ab td b{font-size:16px}
.bar{height:8px;background:var(--line);border-radius:4px;overflow:hidden;margin-top:6px}
.bar div{height:100%}
.tag{display:inline-block;border-radius:6px;padding:2px 8px;font-size:12px;font-weight:600;white-space:nowrap}
.tag.sent{background:var(--okbg);color:var(--ok)}.tag.late{background:var(--warnbg);color:var(--warn)}.tag.error{background:var(--kobg);color:var(--ko)}.tag.control{background:var(--line);color:var(--mute)}
.log-wrap{overflow-x:auto}
details{margin-top:10px}summary{cursor:pointer;color:var(--mute);font-size:13px}
#login{max-width:360px;margin:15vh auto}
.steps{margin:8px 0 0;padding-left:18px;color:var(--mute);font-size:14px}
.steps li{margin:3px 0}
/* page Statistiques (?stats=1) : seulement les tests A/B, rien de modifiable */
body.statsOnly #app > .card:not(#abCard), body.statsOnly #toggle, body.statsOnly #abReset, body.statsOnly #abCard .switch, body.statsOnly #topHint{display:none!important}
</style>
</head>
<body>
<main>
  <div id="login" class="card" hidden>
    <h2>Vocal de bienvenue</h2>
    <label for="pw">Mot de passe</label>
    <input id="pw" type="password" autocomplete="current-password">
    <div class="row" style="margin-top:12px"><button class="main" id="go">Entrer</button></div>
    <div class="msg ko" id="loginMsg"></div>
  </div>

  <div id="app" hidden>
    <div class="top">
      <div><h1>Vocal de bienvenue — <span class="mname">Sienna</span></h1><div class="hint" id="topHint">Chaque nouvel abonné reçoit un vocal de bienvenue avec son prénom.</div></div>
      <div class="row"><select id="acct" style="width:auto;font-weight:600" title="Modèle (compte OnlyFans)"></select><span class="pill" id="pill"><i></i><span id="pillText"></span></span><button class="main" id="toggle" style="min-width:110px">…</button><button id="refresh">↻ Actualiser</button></div>
    </div>

    <div class="card">
      <div class="head"><h2>Aujourd'hui</h2><span class="hint" id="lastSent"></span></div>
      <div class="stats">
        <div class="stat ok"><b id="stSent">0</b><span>vocaux envoyés</span></div>
        <div class="stat warn"><b id="stLate">0</b><span>trop tard, pas envoyés</span></div>
        <div class="stat ko"><b id="stErr">0</b><span>échecs</span></div>
        <div class="stat"><b id="stAvg">–</b><span>délai moyen d'envoi</span></div>
      </div>
      <div class="hint" id="blockers" style="margin-top:10px"></div>
    </div>

    <div class="card">
      <h2>Séquence envoyée</h2>
      <p class="lead">Ce que reçoit un fan (hors groupe témoin), dans l’ordre :</p>
      <ol style="margin:6px 0 10px;padding-left:20px">
        <li><b>Entre <span data-seq="min"></span> et <span data-seq="max"></span> s</b> après l’abonnement : vocal « <span class="linePrev">Coucou {prénom}… Bienvenue sur ma page !</span> » (Drama 3), ou si le pseudo est illisible, <span class="legacyOnly">le vrai vocal</span><span class="newOnly">le vocal de repli (carte « Vocal de repli »)</span> :<br><span id="seqUnreadable"><audio controls preload="none" src="?audio=unreadable"></audio></span></li>
        <li><b><span data-seq="fmin"></span>-<span data-seq="fmax"></span> s</b> plus tard : la relance Netflix (<span class="legacyOnly">vrai vocal</span><span class="newOnly">voix Fish, texte ci-dessous</span>) :<br><span id="seqFollow"><audio controls preload="none" src="?audio=followup"></audio></span></li>
      </ol>
      <div class="newOnly"><label for="followUpText">Texte de la relance (langue de la modèle, tags acceptés)</label><textarea id="followUpText"></textarea></div>
      <div class="grid2">
        <div><label for="sendMinSec">1er vocal : délai min (s)</label><input id="sendMinSec" type="number" min="0" max="110"></div>
        <div><label for="sendMaxSec">1er vocal : délai max (s)</label><input id="sendMaxSec" type="number" min="0" max="110"></div>
        <div><label for="followUpMinSec">Relance : écart min (s)</label><input id="followUpMinSec" type="number" min="0" max="60"></div>
        <div><label for="followUpMaxSec">Relance : écart max (s)</label><input id="followUpMaxSec" type="number" min="0" max="60"></div>
      </div>
      <div class="row" style="margin-top:12px"><label class="switch" style="margin:0"><input type="checkbox" id="followUpEnabled"> Relance Netflix active</label>
        <button class="main" id="seqSave">Enregistrer</button><span class="msg" id="seqMsg" style="margin:0"></span></div>
    </div>

    <div class="card" id="abCard">
      <div class="head"><h2>Tests du message de bienvenue</h2>
        <label class="switch"><input type="checkbox" id="abEnabled"> <span id="abLabel">Test</span></label></div>
      <div class="row" style="margin:6px 0 4px">
        <label for="abView" style="margin:0">Afficher</label>
        <select id="abView" style="width:auto"><option value="abc">Test 1 : ⅓ vocal · ⅓ rien · ⅓ selfie</option><option value="v90">Test 2 : 90 % vocal + relance Netflix · 10 % rien</option><option value="v80">Test 3 : 80 % vocal avec prénom + photo · 20 % texte + photo · sans relance Netflix</option></select>
        <button type="button" id="abUse" class="secondary" style="width:auto">Utiliser ce test pour les nouveaux abonnés</button> <span class="hint" id="abCurrent"></span>
      </div>
      <p class="lead" id="abLead"></p>
      <div class="stats" id="abStats"></div>
      <div class="ab-wrap"><table id="abTable" class="ab"></table></div>
      <div class="chart" id="abChart"></div>
      <div class="hint" id="abHint" style="margin-top:10px"></div>
      <div class="row" style="margin-top:10px"><button class="sm" id="abReset">Remettre le test à zéro</button></div>
    </div>

    <div class="card">
      <div class="head"><h2>Réglages</h2>
        <label class="switch"><input type="checkbox" id="enabled"> <span id="enabledLabel">Envoi automatique</span></label></div>
      <div class="grid2">
        <div>
          <label for="maxDelaySec">Délai maximum après l'abonnement (secondes)</label>
          <input id="maxDelaySec" type="number" min="10" max="3600" step="10">
          <div class="hint">Passé ce délai, le vocal n'est <b>pas</b> envoyé (le fan est déjà passé à autre chose). 120 = 2 minutes.</div>
        </div>
        <div>
          <label for="delayMax">Attente « naturelle » avant l'envoi (secondes, 0 à 30)</label>
          <input id="delayMax" type="number" min="0" max="30">
          <div class="hint">Tirée au hasard entre 0 et cette valeur, pour ne pas répondre à la seconde près.</div>
        </div>
      </div>
      <label for="caption">Texte envoyé avec le vocal (facultatif)</label>
      <input id="caption" placeholder="vide = vocal seul">
      <details><summary>Avancé : compte OnlyFansAPI</summary>
        <label for="accountId">Identifiant du compte (acct_…)</label>
        <input id="accountId" placeholder="acct_xxxxxxxx">
      </details>
      <div class="row" style="margin-top:14px"><button class="main" id="save">Enregistrer</button><span class="msg" id="saveMsg" style="margin:0"></span></div>
    </div>

    <div class="card">
      <h2>Crédits OnlyFansAPI aujourd'hui (tous comptes)</h2>
      <p class="lead">Compteur commun à Sienna, Lena, Jade et au site mass-dm-of. Au-delà du plafond, les vocaux de bienvenue et le PPV auto s'arrêtent jusqu'à minuit UTC.</p>
      <div class="head" style="margin-top:6px"><span id="credToday"></span><span class="hint" id="credBal"></span></div>
      <div class="gauge"><div id="credGauge"></div></div>
      <div class="row" style="margin-top:8px"><label for="capInput" style="margin:0">Plafond journalier</label><input id="capInput" type="number" min="1" step="100" style="width:140px"><button class="sm" id="capSave">Enregistrer</button><span class="msg" id="capMsg" style="margin:0"></span></div>
    </div>

    <div class="card">
      <h2>Requêtes OnlyFansAPI ce mois</h2>
      <div class="head" style="margin-top:6px"><span id="quota"></span><span class="hint" id="quotaLeft"></span></div>
      <div class="gauge"><div id="gauge"></div></div>
      <div class="hint" id="quotaHint"></div>
    </div>

    <div class="card">
      <h2>Tester avec un pseudo</h2>
      <p class="lead">Fabrique le vocal exactement comme pour un vrai fan (rien n'est envoyé).</p>
      <div class="row" style="margin-top:10px">
        <input id="pseudo" placeholder="Alex2595839Xxx" style="flex:1;min-width:160px">
        <button class="main" id="test">▶ Écouter</button>
      </div>
      <div class="msg" id="testMsg"></div>
      <div id="testAudio"></div>
    </div>

    <div class="card legacyOnly" data-kind="fixed">
      <h2>Partie fixe : « moi c'est Sienna, bienvenue »</h2>
      <p class="lead">Dite après « Enchantée Prénom… », la même pour tous. Soit un vrai enregistrement de Sienna (le mieux), soit une prise Fish.</p>
      <div class="current" data-current></div>
      <h3>Remplacer par un vrai enregistrement</h3>
      <div class="row"><input type="file" accept="audio/*" data-file style="flex:1;min-width:200px"><button data-upload>Installer</button></div>
      <h3>Ou générer avec la voix Fish</h3>
      <label>Texte (tags acceptés au début : [soft tone], [whispering]…)</label>
      <textarea data-text></textarea>
      <div class="row" style="margin-top:10px"><button data-gen>Générer 5 prises</button></div>
      <div class="msg" data-msg></div>
      <div data-takes></div>
    </div>

    <div class="card" id="selfieCard">
      <div class="head"><h2>Selfie « papier avec le prénom »</h2>
        <label class="switch"><input type="checkbox" id="sfEnabled"> <span id="sfLabel">Selfie</span></label></div>
      <p class="lead">Groupe « selfie » du test : la photo d'elle avec le papier, le prénom du fan écrit dessus, envoyée SEULE avec le texte ci-dessous (pas de vocal). Pseudo illisible ou IA en panne → le vocal part à la place.</p>
      <div class="grid2">
        <div>
          <label>Photo de base (elle + papier blanc vide)</label>
          <div class="row"><input type="file" id="sfFile" accept="image/*" style="flex:1"><button class="sm" id="sfUpload">Installer</button></div>
          <div class="hint" id="sfPhotoState"></div>
        </div>
        <div>
          <label>Vraie écriture de la modèle (facultatif : un mot écrit par elle au feutre, l'IA copie son écriture)</label>
          <div class="row"><input type="file" id="sfHwFile" accept="image/*" style="flex:1"><button class="sm" id="sfHwUpload">Installer</button><button class="sm" id="sfHwClear">Retirer</button></div>
          <div class="hint" id="sfHwState"></div>
        </div>
        <div>
          <label>Méthode</label>
          <select id="sfMode"><option value="ai">IA (vrai inpainting : OpenAI avec masque, sinon Gemini)</option><option value="text">Texte posé (1 s, sans IA, fait faux)</option></select>
          <div class="hint" id="sfProviders"></div>
          <label class="switch" style="margin-top:8px"><input type="checkbox" id="sfFallback"> Si l'IA échoue : poser le texte quand même (sinon pas de selfie)</label>
          <label for="sfPrompt">Consigne IA en plus (facultatif)</label>
          <input id="sfPrompt" placeholder="ex. écris aussi « Bienvenue » au-dessus">
          <label for="sfCaption">Texte envoyé sous le selfie ({prenom} = prénom du fan)</label>
          <textarea id="sfCaption" style="min-height:70px"></textarea>
        </div>
      </div>
      <label>Zone d'écriture sur la feuille (liseré rouge montré à l'IA : le prénom reste dedans, loin de la main)</label>
      <div class="grid2">
        <div><label>Haut-gauche (x, y en %)</label><div class="row"><input data-z="0,0" type="number" min="0" max="100"><input data-z="0,1" type="number" min="0" max="100"></div></div>
        <div><label>Haut-droit</label><div class="row"><input data-z="1,0" type="number" min="0" max="100"><input data-z="1,1" type="number" min="0" max="100"></div></div>
        <div><label>Bas-droit</label><div class="row"><input data-z="2,0" type="number" min="0" max="100"><input data-z="2,1" type="number" min="0" max="100"></div></div>
        <div><label>Bas-gauche</label><div class="row"><input data-z="3,0" type="number" min="0" max="100"><input data-z="3,1" type="number" min="0" max="100"></div></div>
      </div>
      <div class="row" style="margin-top:8px"><button class="sm" id="sfZone">Voir la zone sur la photo</button></div>
      <details><summary>Réglages du texte posé (position du prénom sur le papier)</summary>
        <div class="grid2">
          <div><label>Centre horizontal (% largeur)</label><input id="sfX" type="number" min="0" max="100"></div>
          <div><label>Centre vertical (% hauteur)</label><input id="sfY" type="number" min="0" max="100"></div>
          <div><label>Inclinaison (°)</label><input id="sfAngle" type="number" min="-45" max="45" step="0.5"></div>
          <div><label>Taille (% largeur)</label><input id="sfSize" type="number" min="3" max="60"></div>
          <div><label>Largeur max du prénom (% largeur)</label><input id="sfMaxW" type="number" min="5" max="100"></div>
        </div>
      </details>
      <div class="row" style="margin-top:12px"><button class="main" id="sfSave">Enregistrer</button>
        <input id="sfPseudo" placeholder="Pseudo test (Alex2595839Xxx)" style="flex:1;min-width:160px">
        <button id="sfTest">🖼️ Essayer</button></div>
      <div class="msg" id="sfMsg"></div>
      <div id="sfOut" style="margin-top:8px"></div>
    </div>

    <div class="card" data-kind="fallback">
      <h2>Vocal de repli : pseudo illisible</h2>
      <p class="lead">Envoyé tel quel quand aucun prénom n'est lisible (« u48392011 », « xkq77 »…).<span class="newOnly"> Sans prise installée, le texte ci-dessous est dit par la voix Fish de la modèle.</span></p>
      <div class="current" data-current></div>
      <h3>Remplacer par un vrai enregistrement</h3>
      <div class="row"><input type="file" accept="audio/*" data-file style="flex:1;min-width:200px"><button data-upload>Installer</button></div>
      <h3>Ou générer avec la voix Fish</h3>
      <label>Texte</label>
      <textarea data-text></textarea>
      <div class="row" style="margin-top:10px"><button data-gen>Générer 5 prises</button></div>
      <div class="msg" data-msg></div>
      <div data-takes></div>
    </div>

    <div class="card">
      <div class="head"><h2>Journal des envois</h2>
        <select id="filter" style="width:auto"><option value="">Tout</option><option value="sent">Envoyés</option><option value="control">Sans vocal (test)</option><option value="late">Trop tard</option><option value="error">Échecs</option></select></div>
      <div class="log-wrap" style="margin-top:10px"><table id="log"></table></div>
      <div class="hint" style="margin-top:8px">« Renvoyer » force l'envoi maintenant, même si le délai est dépassé.</div>
    </div>
  </div>
</main>
<script>
const $ = (s, el = document) => el.querySelector(s);
let KEY = "";
try { KEY = localStorage.getItem("welcomeKey") || ""; } catch {}
// Modèle affichée (compte OnlyFans) : retenue dans le navigateur
let ACCT = "sienna";
try { ACCT = localStorage.getItem("welcomeAccount") || "sienna"; } catch {}

async function call(action, data = {}) {
  const r = await fetch(location.pathname, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-admin-key": KEY },
    body: JSON.stringify({ action, account: ACCT, ...data }),
  });
  const j = await r.json().catch(() => ({ ok: false, error: "Erreur " + r.status + (r.status === 413 ? " : fichier trop lourd pour le serveur" : r.status === 504 ? " : délai dépassé" : "") }));
  if (r.status === 401) { showLogin(KEY ? "Mot de passe incorrect." : ""); throw new Error(j.error); }
  if (!j.ok) throw new Error(j.error || "Erreur");
  return j;
}
function showLogin(msg) { $("#app").hidden = true; $("#login").hidden = false; $("#loginMsg").textContent = msg || ""; }
function say(el, text, cls) { el.textContent = text; el.className = "msg " + (cls === true ? "ok" : cls === false ? "ko" : cls || ""); }
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const player = (b64, type = "audio/mpeg") => '<audio controls preload="none" src="data:' + type + ';base64,' + b64 + '"></audio>';
const fmtSec = (s) => s == null ? "–" : s < 60 ? Math.round(s) + " s" : Math.floor(s / 60) + " min " + Math.round(s % 60) + " s";
const fileB64 = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result.split(",")[1]); r.onerror = rej; r.readAsDataURL(f); });
// Photo réduite dans le navigateur (1280 px max, JPEG) : Vercel refuse les corps de requête > 4,5 Mo
const imageB64 = (f) => new Promise((res, rej) => {
  const img = new Image();
  const url = URL.createObjectURL(f);
  img.onload = () => {
    const k = Math.min(1, 1280 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(url);
    res(c.toDataURL("image/jpeg", 0.9).split(",")[1]);
  };
  img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("Image illisible")); };
  img.src = url;
});

$("#go").onclick = () => { KEY = $("#pw").value; try { localStorage.setItem("welcomeKey", KEY); } catch {} load(); };
$("#pw").onkeydown = (e) => { if (e.key === "Enter") $("#go").click(); };
$("#refresh").onclick = () => load();
$("#acct").onchange = () => { ACCT = $("#acct").value; try { localStorage.setItem("welcomeAccount", ACCT); } catch {} $("#testAudio").innerHTML = ""; $("#sfOut").innerHTML = ""; $("#seqUnreadable").innerHTML = ""; $("#seqFollow").innerHTML = ""; document.querySelectorAll("[data-takes]").forEach((x) => x.innerHTML = ""); load(); };
$("#capSave").onclick = async (e) => {
  e.target.disabled = true;
  try { const r = await call("capSave", { cap: Number($("#capInput").value) }); say($("#capMsg"), "Plafond : " + r.cap.toLocaleString("fr-FR") + " ✓", true); load(); } catch (err) { say($("#capMsg"), err.message, false); }
  e.target.disabled = false;
};
// Vocaux de la séquence pour Lena / Jade (générés à la demande, rien n'est envoyé)
function seqPlayer(which) {
  return '<button class="sm" data-seqaudio="' + which + '">▶ Écouter</button>';
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest && e.target.closest("[data-seqaudio]");
  if (!b) return;
  const box = b.parentElement;
  b.disabled = true; b.textContent = "Fabrication… (10-20 s)";
  try { const r = await call("seqAudio", { which: b.dataset.seqaudio }); box.innerHTML = player(r.audio); $("audio", box).play().catch(() => {}); }
  catch (err) { b.disabled = false; b.textContent = "▶ Écouter"; alert(err.message); }
});
// Bouton ON/OFF en haut : enregistre tout de suite, sans passer par « Enregistrer »
$("#toggle").onclick = async (e) => {
  const on = !DATA.settings.enabled;
  if (on && DATA.account.legacy && (!DATA.takes.fixed || !DATA.takes.fallback)) return alert("Installe d'abord la partie fixe ET le vocal de repli.");
  if (on && !DATA.account.legacy && !confirm("Activer l'envoi automatique pour " + DATA.account.modelName + " ? Ses nouveaux abonnés recevront le vocal.")) return;
  e.target.disabled = true;
  try { await call("save", { settings: { enabled: on } }); } catch (err) { alert(err.message); }
  await load(); e.target.disabled = false;
};
$("#filter").onchange = () => renderLog(DATA.log);
$("#enabled").onchange = () => { $("#enabledLabel").textContent = $("#enabled").checked ? "Envoi automatique : ACTIF" : "Envoi automatique : ARRÊTÉ"; };
$("#abEnabled").onchange = async (e) => {
  const on = e.target.checked;
  e.target.disabled = true;
  try { await call("save", { settings: { abEnabled: on } }); } catch (err) { alert(err.message); }
  await load(); e.target.disabled = false;
};
const SEQ = ["sendMinSec", "sendMaxSec", "followUpMinSec", "followUpMaxSec"];
function renderSeq(s) {
  for (const k of SEQ) if (document.activeElement !== $("#" + k)) $("#" + k).value = s[k];
  $("#followUpEnabled").checked = s.followUpEnabled;
  document.querySelectorAll("[data-seq]").forEach((e) => { e.textContent = { min: s.sendMinSec, max: s.sendMaxSec, fmin: s.followUpMinSec, fmax: s.followUpMaxSec }[e.dataset.seq]; });
}
$("#seqSave").onclick = async (e) => {
  const st = { followUpEnabled: $("#followUpEnabled").checked };
  if (!DATA.account.legacy) st.followUpText = $("#followUpText").value;
  for (const k of SEQ) st[k] = Number($("#" + k).value);
  e.target.disabled = true;
  try { await call("save", { settings: st }); say($("#seqMsg"), "Enregistré ✓", true); load(); } catch (err) { say($("#seqMsg"), err.message, false); }
  e.target.disabled = false;
};
$("#abView").onchange = () => { try { localStorage.setItem("abView", $("#abView").value); } catch {} load(); };
$("#abReset").onclick = async () => {
  if (!confirm("Effacer tous les fans du test A/B et repartir de zéro ?")) return;
  try { await call("abReset", { abView: $("#abView").value }); } catch (err) { alert(err.message); }
  load();
};
const pct = (r) => r == null ? "–" : Math.round(r * 100) + " %";
const eur = (x) => x == null ? "–" : (Math.round(x * 100) / 100).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " $";
// Courbe du reply rate par jour d'abonnement : une ligne par groupe + la moyenne (noir épais),
// barres du nombre de fans par jour, valeurs au survol, jour en cours en pointillé
function renderAbChart(daily, two) {
  const box = $("#abChart");
  const days = Object.keys(daily || {}).sort();
  if (!days.length) { box.innerHTML = ""; return; }
  const G = two ? [["voice", "Vocal + relance", "#3b82f6"], ["none", "Rien", "#9ca3af"]] : [["voice", "Vocal seul", "#3b82f6"], ["none", "Rien", "#9ca3af"], ["selfie", "Selfie seul", "#e0457b"]];
  const today = new Date().toISOString().slice(0, 10);
  const avg = days.map((d) => { const n = G.reduce((a, [k]) => a + daily[d][k].n, 0), r = G.reduce((a, [k]) => a + daily[d][k].r, 0); return { n, r }; });
  const W = 720, H = 300, L = 44, R = 16, T = 16, B = 74, BAR = 40;
  const plotH = H - T - B;
  const x = (i) => L + (days.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (days.length - 1));
  const rates = days.flatMap((d, i) => [...G.map(([k]) => (daily[d][k].n >= 5 ? daily[d][k].r / daily[d][k].n : null)), avg[i].n ? avg[i].r / avg[i].n : null]).filter((v) => v != null);
  const max = Math.max(0.1, Math.ceil((Math.max(...rates, 0) + 0.05) * 10) / 10);
  const y = (v) => T + plotH * (1 - v / max);
  const maxN = Math.max(...avg.map((a) => a.n), 1);
  const fg = "currentColor";
  let svg = '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Reply rate par jour d’abonnement">';
  // grille
  for (let k = 0; k <= 5; k++) { const v = (max * k) / 5, yy = y(v); svg += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + yy + '" y2="' + yy + '" stroke="' + fg + '" stroke-opacity=".1"/><text x="' + (L - 8) + '" y="' + (yy + 4) + '" font-size="11" text-anchor="end" fill="' + fg + '" fill-opacity=".55">' + Math.round(v * 100) + ' %</text>'; }
  // jour en cours (incomplet)
  const ti = days.indexOf(today);
  if (ti >= 0 && days.length > 1) { const x0 = x(ti) - (W - L - R) / (days.length - 1) / 2; svg += '<rect x="' + x0 + '" y="' + T + '" width="' + (W - R - x0) + '" height="' + plotH + '" fill="' + fg + '" fill-opacity=".04"/><text x="' + (W - R - 4) + '" y="' + (T + 12) + '" font-size="10" text-anchor="end" fill="' + fg + '" fill-opacity=".5">en cours</text>'; }
  // barres : fans par jour
  const by = H - B + 26;
  days.forEach((d, i) => { const h = (BAR * avg[i].n) / maxN; svg += '<rect x="' + (x(i) - 9) + '" y="' + (by + BAR - h) + '" width="18" height="' + h + '" rx="2" fill="' + fg + '" fill-opacity=".18"><title>' + d + " : " + avg[i].n + " fans</title></rect>"; });
  svg += '<text x="' + (L - 8) + '" y="' + (by + BAR - 2) + '" font-size="10" text-anchor="end" fill="' + fg + '" fill-opacity=".5">fans</text>';
  // axe des dates
  days.forEach((d, i) => { if (days.length <= 14 || i % Math.ceil(days.length / 14) === 0) svg += '<text x="' + x(i) + '" y="' + (H - B + 16) + '" font-size="11" text-anchor="middle" fill="' + fg + '" fill-opacity=".6">' + d.slice(8, 10) + "/" + d.slice(5, 7) + "</text>"; });
  const line = (pts, color, w, dashLast) => {
    let out = "";
    for (let k = 1; k < pts.length; k++) {
      const [i0, v0] = pts[k - 1], [i1, v1] = pts[k];
      const dash = dashLast && days[i1] === today ? ' stroke-dasharray="5 4"' : "";
      out += '<line x1="' + x(i0) + '" y1="' + y(v0) + '" x2="' + x(i1) + '" y2="' + y(v1) + '" stroke="' + color + '" stroke-width="' + w + '" stroke-linecap="round"' + dash + "/>";
    }
    return out;
  };
  for (const [k, l, c] of G) {
    const pts = days.map((d, i) => [i, daily[d][k]]).filter(([, g]) => g.n >= 5).map(([i, g]) => [i, g.r / g.n, g]);
    svg += line(pts, c, 2, true);
    for (const [i, v, g] of pts) svg += '<circle cx="' + x(i) + '" cy="' + y(v) + '" r="3.5" fill="' + c + '"><title>' + l + " · " + days[i] + " : " + Math.round(v * 100) + " % (" + g.r + "/" + g.n + ")</title></circle>";
  }
  // moyenne (tous groupes) en noir, avec la valeur affichée
  const ap = avg.map((a, i) => [i, a.n ? a.r / a.n : null, a]).filter(([, v]) => v != null);
  svg += line(ap, "#111", 3.5, true);
  for (const [i, v, a] of ap) svg += '<circle cx="' + x(i) + '" cy="' + y(v) + '" r="5" fill="#111" stroke="#fff" stroke-width="1.5"><title>Moyenne · ' + days[i] + " : " + Math.round(v * 100) + " % (" + a.r + "/" + a.n + ")</title></circle>" +
    '<text x="' + x(i) + '" y="' + (y(v) - 10) + '" font-size="12" font-weight="700" text-anchor="middle" fill="' + fg + '">' + Math.round(v * 100) + " %</text>";
  svg += "</svg>";
  const rows = days.slice().reverse().map((d) => { const i = days.indexOf(d), a = avg[i]; const cell = (g) => g.n ? Math.round((g.r / g.n) * 100) + " % <span class=hint>(" + g.n + ")</span>" : "–"; return "<tr><td>" + d.slice(8, 10) + "/" + d.slice(5, 7) + (d === today ? " <span class=hint>en cours</span>" : "") + "</td><td><b>" + cell(a) + "</b></td>" + G.map(([k]) => "<td>" + cell(daily[d][k]) + "</td>").join("") + "</tr>"; }).join("");
  box.innerHTML = '<div style="font-weight:600;margin-bottom:4px">Reply rate par jour d’abonnement</div><div class="hint" style="margin-bottom:8px">Part des fans abonnés ce jour-là qui ont répondu (à ce jour). Ligne noire = moyenne tous groupes. Jour en cours en pointillé (incomplet). Barres = nombre de fans.</div>' + svg +
    '<div class="lg"><span><i style="background:#111"></i><b>Moyenne</b></span>' + G.map(([, l, c]) => '<span><i style="background:' + c + '"></i>' + l + "</span>").join("") + "</div>" +
    '<div class="ab-wrap" style="margin-top:10px"><table class="ab"><thead><tr><th>Jour</th><th>Moyenne</th>' + G.map(([, l]) => "<th>" + l + "</th>").join("") + "</tr></thead><tbody>" + rows + "</tbody></table></div>";
}

const AB_LEAD = {
  abc: "Trois groupes au hasard (⅓ chacun) : vocal seul, rien, selfie seul (+ son texte). On compare qui a écrit dans les 72 h. Les chatters ne voient rien.",
  v80: "8 nouveaux abonnés sur 10 reçoivent le vocal avec leur prénom (« {LINE} », ou le vocal « pseudo illisible ») puis, 5-6 s après, une photo sexy (Sienna : sa vidéo de bienvenue) avec un petit texte ; 2 sur 10 pas de vocal : un petit texte « bienvenue sur ma page » propre à chaque créatrice, puis la même photo (la séquence Venuz est en pause). Un seul welcome par abonné. On compare réponses et ventes dans les 72 h, et la LTV.",
  v90: "9 nouveaux abonnés sur 10 reçoivent le vocal de bienvenue (« {LINE} », ou le vocal « pseudo illisible ») puis, 5-6 s après, la relance Netflix ; 1 sur 10 rien (groupe témoin). On compare qui a écrit et ce qu’ils dépensent dans les 72 h.",
};
$("#abUse").onclick = async (e) => {
  const t = $("#abView").value;
  if (!confirm("Les nouveaux abonnés de " + DATA.account.modelName + " passent sur ce test" + (t === "v80" ? " (sans relance Netflix)" : "") + ". Continuer ?")) return;
  e.target.disabled = true;
  try { await call("save", { settings: Object.assign({ abTest: t, abSwitchAt: 0, abEnabled: true }, t === "v80" ? { followUpEnabled: false } : {}) }); load(); }
  catch (err) { alert(err.message); }
  e.target.disabled = false;
};
function renderAbHeader(d) {
  const s = d.settings;
  if (document.activeElement !== $("#abView")) $("#abView").value = d.abView;
  $("#abLead").textContent = AB_LEAD[d.abView].replace("{LINE}", d.linePreview || "");
  const sw = s.abSwitchAt && d.abCurrent === "abc" ? " · bascule auto vers le test 2 le " + new Date(s.abSwitchAt).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
  $("#abUse").style.display = d.abView === d.abCurrent ? "none" : "";
  // Le test des nouveaux abonnés est marqué « en cours », les autres « plus actif » (Teva, 15/11)
  for (const o of $("#abView").options) { o.textContent = o.textContent.replace(/ — (en cours|plus actif)$/, "") + (o.value === d.abCurrent ? " — en cours" : " — plus actif"); }
  $("#abCurrent").textContent = "Nouveaux abonnés → " + (d.abCurrent === "v80" ? "test 3" : d.abCurrent === "v90" ? "test 2" : "test 1") + sw;
}

function renderAb(ab, on, view) {
  const two = view === "v90" || view === "v80"; // tests 2 et 3 : deux groupes
  const three = view === "v80";
  $("#abLabel").textContent = on ? "Test A/B : EN COURS" : "Test A/B : arrêté (tout le monde reçoit le vocal)";
  if (!ab) { $("#abStats").innerHTML = ""; $("#abTable").innerHTML = ""; $("#abHint").textContent = "Renseigne le compte acct_… pour démarrer."; return; }
  const v = ab.voice, n = ab.none, sf = ab.selfie;
  renderAbChart(ab.daily, two);
  const sign = (x) => (x > 0 ? "+" : "") + x;
  const mins = (m) => m == null ? "–" : m < 60 ? Math.round(m) + " min" : m < 1440 ? (m / 60).toFixed(1).replace(".0", "") + " h" : (m / 1440).toFixed(1).replace(".0", "") + " j";
  const conf = ab.confidence == null ? null : Math.round(ab.confidence * 100);
  $("#abStats").innerHTML =
    '<div class="stat ok"><b>' + pct(v.rate ?? v.soFar) + '</b><span>répondent AVEC ' + (three ? "vocal avec prénom" : two ? "vocal + relance" : "vocal") + ' ' + (v.rate == null && v.soFar != null ? ' <i>(provisoire)</i>' : '') + '</span></div>' +
    '<div class="stat"><b>' + pct(n.rate ?? n.soFar) + '</b><span>répondent ' + (three ? "avec le TEXTE sans vocal" : "SANS rien") + (n.rate == null && n.soFar != null ? ' <i>(provisoire)</i>' : '') + '</span></div>' +
    (two ? "" : '<div class="stat ok"><b>' + pct(sf.rate ?? sf.soFar) + '</b><span>répondent avec SELFIE seul' + (sf.rate == null && sf.soFar != null ? ' <i>(provisoire)</i>' : '') + '</span></div>') +
    (() => { const d = ab.diffPts != null ? ab.diffPts : (v.soFar != null && n.soFar != null ? (v.soFar - n.soFar) * 100 : null); const prov = ab.diffPts == null && d != null;
      return '<div class="stat ' + (d > 0 ? "ok" : d < 0 ? "ko" : "") + '"><b>' + (d == null ? "–" : sign(Math.round(d)) + " pts") + '</b><span>écart' + (ab.ratio ? " (×" + ab.ratio.toFixed(1).replace(".0", "") + ")" : "") + (prov ? " <i>(provisoire)</i>" : "") + '</span></div>'; })() +
    '<div class="stat ' + (conf >= 95 ? "ok" : conf >= 80 ? "warn" : "") + '"><b>' + (conf == null ? "–" : conf + " %") + '</b><span>confiance que l’écart est réel<div class="bar"><div style="width:' + (conf || 0) + '%;background:' + (conf >= 95 ? "var(--ok)" : "var(--warn)") + '"></div></div></span></div>';
  const row = (label, a, b, c = "") => "<tr><td>" + label + "</td><td>" + a + "</td><td>" + b + "</td>" + (two ? "" : "<td>" + c + "</td>") + "</tr>";
  const share = (k, g) => g.done ? "<b>" + g[k] + "</b> <span class=hint>(" + Math.round(g[k] / g.done * 100) + " %)</span>" : "–";
  $("#abTable").innerHTML = "<thead><tr><th></th>" + (three ? "<th>🎙️ Vocal avec prénom (80 %)</th><th>💬 Texte sans vocal (20 %)</th>" : two ? "<th>🎙️ Vocal + relance Netflix (90 %)</th><th>🚫 Rien (10 %)</th>" : "<th>🎙️ Vocal seul</th><th>🚫 Rien</th><th>🖼️ Selfie seul</th>") + "</tr></thead><tbody>" +
    row("Fans terminés (72 h passées)", "<b>" + v.done + "</b>", "<b>" + n.done + "</b>", "<b>" + sf.done + "</b>") +
    row("Ont répondu", share("replied", v), share("replied", n), share("replied", sf)) +
    row("… en moins d’1 h", share("within1h", v), share("within1h", n), share("within1h", sf)) +
    row("… en moins de 24 h", share("within24h", v), share("within24h", n), share("within24h", sf)) +
    row("Délai médian avant la réponse", mins(v.medianMin), mins(n.medianMin), mins(sf.medianMin)) +
    row("Encore dans les 72 h (dont déjà répondu)", v.pending + " (" + v.pendingReplied + ")", n.pending + " (" + n.pendingReplied + ")", sf.pending + " (" + sf.pendingReplied + ")") +
    row("CA total dans les 72 h (tips + achats)", "<b>" + eur(v.revenue) + "</b> <span class=hint>" + v.buyers + " acheteur(s)</span>", "<b>" + eur(n.revenue) + "</b> <span class=hint>" + n.buyers + " acheteur(s)</span>", "<b>" + eur(sf.revenue) + "</b> <span class=hint>" + sf.buyers + " acheteur(s)</span>") +
    row("CA moyen par fan du groupe", "<b>" + eur(v.revPerFan) + "</b>", "<b>" + eur(n.revPerFan) + "</b>", "<b>" + eur(sf.revPerFan) + "</b>") +
    row("LTV totale (depuis l’abonnement, sans limite)", "<b>" + eur(v.ltv) + "</b>", "<b>" + eur(n.ltv) + "</b>", "<b>" + eur(sf.ltv) + "</b>") +
    row("LTV moyenne par fan", "<b>" + eur(v.ltvPerFan) + "</b>", "<b>" + eur(n.ltvPerFan) + "</b>", "<b>" + eur(sf.ltvPerFan) + "</b>") +
    row("Reply rate provisoire (tous les fans du groupe, 72 h finies ou non)", "<b>" + pct(v.soFar) + "</b> <span class=hint>(" + (v.replied + v.pendingReplied) + " / " + (v.done + v.pending) + ")</span>", "<b>" + pct(n.soFar) + "</b> <span class=hint>(" + (n.replied + n.pendingReplied) + " / " + (n.done + n.pending) + ")</span>", "<b>" + pct(sf.soFar) + "</b> <span class=hint>(" + (sf.replied + sf.pendingReplied) + " / " + (sf.done + sf.pending) + ")</span>") +
    "</tbody><tfoot>" + row("Reply rate global, tous fans confondus", "<b>" + pct(ab.all.rate) + "</b> <span class=hint>(" + ab.all.replied + " / " + ab.all.done + " finis)</span> · provisoire <b>" + pct(ab.all.soFar) + "</b> <span class=hint>(" + ab.all.repliedSoFar + " / " + ab.all.total + ")</span>", "") + "</tfoot>";
  const since = ab.since ? "Depuis le " + new Date(ab.since).toLocaleDateString("fr-FR") + ". " : "";
  let verdict;
  if (!v.done && !n.done) verdict = "Aucun fan n’a encore fini ses 72 h : les taux affichés sont provisoires (réponses reçues jusqu’ici).";
  else if (ab.significant === true) verdict = v.rate > n.rate ? "✅ Le vocal fait répondre plus de fans : écart fiable." : "❌ Le vocal ne fait pas mieux (voire moins bien) : écart fiable.";
  else if (ab.significant === false) verdict = "Pas d’écart fiable entre les deux groupes avec " + Math.min(v.done, n.done) + " fans par groupe" + (ab.needPerGroup ? " : encore ~" + ab.needPerGroup + " fans par groupe pour trancher." : ".");
  else verdict = "Trop tôt pour conclure : encore ~" + ab.needPerGroup + " fans terminés par groupe (minimum 30).";
  $("#abHint").textContent = since + verdict + (ab.excluded ? " · " + ab.excluded + " fan(s) hors test (vocal pas parti)." : "");
}

$("#save").onclick = async (e) => {
  const s = { enabled: $("#enabled").checked, accountId: $("#accountId").value, caption: $("#caption").value,
    delayMax: Number($("#delayMax").value), maxDelaySec: Number($("#maxDelaySec").value) };
  if (s.enabled && !s.accountId.trim()) return say($("#saveMsg"), "Pour activer : renseigne le compte acct_… (Avancé).", false);
  if (s.enabled && DATA.account.legacy && (!DATA.takes.fixed || !DATA.takes.fallback)) return say($("#saveMsg"), "Pour activer : installe d'abord la partie fixe ET le vocal de repli.", false);
  e.target.disabled = true;
  try { await call("save", { settings: s }); say($("#saveMsg"), "Enregistré ✓", true); load(); }
  catch (err) { say($("#saveMsg"), err.message, false); }
  e.target.disabled = false;
};

document.querySelectorAll("[data-kind]").forEach((card) => {
  const kind = card.dataset.kind;
  const msg = $("[data-msg]", card);
  $("[data-upload]", card).onclick = async (e) => {
    const f = $("[data-file]", card).files[0];
    if (!f) return say(msg, "Choisis d'abord un fichier audio (mp3, ogg, m4a…).", false);
    if (f.size > 600 * 1024) return say(msg, "Fichier trop gros (max 600 Ko) : raccourcis-le.", false);
    e.target.disabled = true; say(msg, "Installation…", true);
    try { await call("upload", { kind, text: $("[data-text]", card).value.trim(), audio: await fileB64(f) }); say(msg, "Enregistrement installé ✓ Teste avec un pseudo pour vérifier.", true); load(); }
    catch (err) { say(msg, err.message, false); }
    e.target.disabled = false;
  };
  $("[data-gen]", card).onclick = async (e) => {
    const text = $("[data-text]", card).value.trim();
    if (!text) return say(msg, "Écris d'abord le texte.", false);
    e.target.disabled = true; say(msg, "Génération des 5 prises… (10 à 20 s)", true);
    try {
      const r = await call("generate", { kind, text });
      say(msg, "Écoute et choisis ta préférée.", true);
      $("[data-takes]", card).innerHTML = r.takes.map((b, i) =>
        '<div class="take"><b>' + (i + 1) + '</b>' + player(b) + '<button class="sm" data-choose="' + i + '">Choisir</button></div>').join("");
      card.querySelectorAll("[data-choose]").forEach((b) => b.onclick = async () => {
        b.disabled = true;
        try { await call("choose", { kind, i: Number(b.dataset.choose) }); $("[data-takes]", card).innerHTML = ""; say(msg, "Prise " + (Number(b.dataset.choose) + 1) + " installée ✓", true); load(); }
        catch (err) { say(msg, err.message, false); b.disabled = false; }
      });
    } catch (err) { say(msg, err.message, false); }
    e.target.disabled = false;
  };
});

// ── Selfie avec le prénom ──
const sfFields = { x: "#sfX", y: "#sfY", angle: "#sfAngle", size: "#sfSize", maxWidth: "#sfMaxW", prompt: "#sfPrompt", caption: "#sfCaption", mode: "#sfMode" };
async function loadSelfie() {
  let d; try { d = await call("selfieLoad"); } catch { return; }
  const s = d.settings;
  $("#sfEnabled").checked = s.enabled; $("#sfFallback").checked = s.fallback;
  $("#sfLabel").textContent = s.enabled ? "Selfie : ACTIF" : "Selfie : arrêté";
  for (const k in sfFields) if (document.activeElement !== $(sfFields[k])) $(sfFields[k]).value = s[k];
  for (const i of zoneInputs()) { const [p, c] = i.dataset.z.split(",").map(Number); if (document.activeElement !== i) i.value = s.zone[p][c]; }
  $("#sfPhotoState").innerHTML = d.hasPhoto ? "✓ Photo installée" : '<span class="ko">Aucune photo : choisis le selfie et clique « Installer ».</span>';
  $("#sfHwState").innerHTML = d.hasHandwriting ? "✓ Échantillon d'écriture installé : l'IA imite son écriture" : "Aucun échantillon : écriture générique « feutre à la main ».";
  $("#sfProviders").innerHTML = d.providers.length ? "Clés IA présentes : " + d.providers.map((p) => p === "openai" ? "OpenAI (≈ 0,01 $/selfie)" : "Gemini (≈ 0,034 $/selfie)").join(", ") + " — essayées dans cet ordre." : '<span class="ko">Aucune clé IA image sur Vercel (OPENAI_API_KEY ou GEMINI_API_KEY).</span>';
}
const zoneInputs = () => [...document.querySelectorAll("[data-z]")];
const readSelfie = () => {
  const o = { enabled: $("#sfEnabled").checked, fallback: $("#sfFallback").checked, zone: [[0, 0], [0, 0], [0, 0], [0, 0]] };
  for (const k in sfFields) o[k] = $(sfFields[k]).value;
  for (const i of zoneInputs()) { const [p, c] = i.dataset.z.split(",").map(Number); o.zone[p][c] = Number(i.value); }
  return o;
};
$("#sfZone").onclick = async (e) => {
  e.target.disabled = true; say($("#sfMsg"), "Aperçu de la zone…", true);
  try { const r = await call("selfieZone", { settings: readSelfie() }); say($("#sfMsg"), "Le prénom sera écrit dans le cadre rouge.", true); $("#sfOut").innerHTML = '<img src="data:image/jpeg;base64,' + r.image + '" style="max-width:100%;max-height:70vh;border-radius:10px">'; }
  catch (err) { say($("#sfMsg"), err.message, false); }
  e.target.disabled = false;
};
$("#sfEnabled").onchange = async (e) => { e.target.disabled = true; try { await call("selfieSave", { settings: { enabled: e.target.checked } }); } catch (err) { alert(err.message); } await loadSelfie(); e.target.disabled = false; };
$("#sfSave").onclick = async (e) => {
  e.target.disabled = true;
  try { await call("selfieSave", { settings: readSelfie() }); say($("#sfMsg"), "Enregistré ✓", true); loadSelfie(); } catch (err) { say($("#sfMsg"), err.message, false); }
  e.target.disabled = false;
};
$("#sfUpload").onclick = async (e) => {
  const f = $("#sfFile").files[0];
  if (!f) return say($("#sfMsg"), "Choisis d'abord la photo.", false);
  if (f.size > 30 * 1024 * 1024) return say($("#sfMsg"), "Photo trop lourde (max 30 Mo).", false);
  e.target.disabled = true; say($("#sfMsg"), "Envoi de la photo…", true);
  try { const r = await call("selfiePhoto", { image: await imageB64(f) }); say($("#sfMsg"), "Photo installée ✓ (" + Math.round(r.bytes / 1024) + " Ko). Essaie avec un pseudo.", true); loadSelfie(); }
  catch (err) { say($("#sfMsg"), err.message, false); }
  e.target.disabled = false;
};
$("#sfHwUpload").onclick = async (e) => {
  const f = $("#sfHwFile").files[0];
  if (!f) return say($("#sfMsg"), "Choisis d'abord la photo de son écriture.", false);
  e.target.disabled = true; say($("#sfMsg"), "Envoi de l'échantillon…", true);
  try { const r = await call("selfieHandwriting", { image: await imageB64(f) }); say($("#sfMsg"), "Échantillon installé ✓ (" + Math.round(r.bytes / 1024) + " Ko). Essaie avec un pseudo.", true); loadSelfie(); }
  catch (err) { say($("#sfMsg"), err.message, false); }
  e.target.disabled = false;
};
$("#sfHwClear").onclick = async () => { try { await call("selfieHandwriting", { image: "" }); say($("#sfMsg"), "Échantillon retiré.", true); loadSelfie(); } catch (err) { say($("#sfMsg"), err.message, false); } };
$("#sfTest").onclick = async (e) => {
  const pseudo = $("#sfPseudo").value.trim();
  if (!pseudo) return say($("#sfMsg"), "Écris un pseudo.", false);
  e.target.disabled = true; say($("#sfMsg"), "Fabrication du selfie… (jusqu'à 30 s avec l'IA)", true); $("#sfOut").innerHTML = "";
  try {
    await call("selfieSave", { settings: readSelfie() });
    const r = await call("selfieTest", { pseudo, mode: $("#sfMode").value });
    if (!r.image) say($("#sfMsg"), "Pseudo illisible → pas de selfie.", true);
    else {
      say($("#sfMsg"), "Prénom : " + r.name + " · méthode : " + (r.how === "ai" ? "IA " + (r.provider || "") : "texte posé") + (r.note ? " · " + r.note : "") + (r.aiError ? " (IA en échec : " + r.aiError + ")" : ""), r.aiError ? "warn" : true);
      $("#sfOut").innerHTML = '<img src="data:image/jpeg;base64,' + r.image + '" style="max-width:100%;max-height:70vh;border-radius:10px">';
    }
  } catch (err) { say($("#sfMsg"), err.message, false); }
  e.target.disabled = false;
};
$("#sfPseudo").onkeydown = (e) => { if (e.key === "Enter") $("#sfTest").click(); };

$("#test").onclick = async (e) => {
  const pseudo = $("#pseudo").value.trim();
  if (!pseudo) return say($("#testMsg"), "Écris un pseudo.", false);
  e.target.disabled = true; say($("#testMsg"), "Fabrication du vocal… (10 à 20 s)", true); $("#testAudio").innerHTML = "";
  try {
    const r = await call("test", { pseudo });
    say($("#testMsg"), r.name ? "Prénom trouvé : " + r.name : "Pseudo illisible → vocal de repli", true);
    $("#testAudio").innerHTML = player(r.audio);
    $("#testAudio audio").play().catch(() => {});
  } catch (err) { say($("#testMsg"), err.message, false); }
  e.target.disabled = false;
};
$("#pseudo").onkeydown = (e) => { if (e.key === "Enter") $("#test").click(); };

const statusOf = (l) => l.status || (l.ok ? "sent" : "error");
const TAG = { sent: "Envoyé", late: "Trop tard", error: "Échec", control: "Sans vocal (test)" };

function renderLog(log) {
  const f = $("#filter").value;
  const rows = log.map((l, i) => [l, i]).filter(([l]) => !f || statusOf(l) === f);
  const t = $("#log");
  if (!rows.length) { t.innerHTML = '<tr><td class="hint">Rien pour l\\'instant.</td></tr>'; return; }
  t.innerHTML = "<tr><th>Quand</th><th>Fan</th><th>Prénom dit</th><th>Délai</th><th>État</th><th></th></tr>" + rows.map(([l, i]) => {
    const st = statusOf(l);
    const detail = st === "sent" ? (l.manual ? "renvoi manuel" : "") : esc((l.error || "").replace(/^Trop tard : /, ""));
    return \`<tr><td>\${new Date(l.at).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</td>
    <td>\${esc(l.display || l.fan)}\${l.username ? '<div class="hint">@' + esc(l.username) + "</div>" : ""}</td>
    <td>\${l.name ? esc(l.name) : '<span class="hint">repli</span>'}</td>
    <td>\${fmtSec(l.elapsedSec)}\${l.webhookLagSec != null ? '<div class="hint">reçu +' + fmtSec(l.webhookLagSec) + "</div>" : ""}</td>
    <td><span class="tag \${st}">\${TAG[st]}</span>\${l.selfie ? ' <span class="hint">+ selfie ' + (l.selfie === "ai" ? "IA" : "texte") + '</span>' : ""}\${detail ? '<div class="hint">' + detail + "</div>" : ""}\${l.selfieError ? '<div class="hint">selfie : ' + esc(l.selfieError) + "</div>" : ""}\${l.selfieNote ? '<div class="hint">selfie : ' + esc(l.selfieNote) + "</div>" : ""}</td>
    <td>\${st === "sent" ? "" : '<button class="sm" data-retry="' + i + '">' + (st === "control" ? "Envoyer quand même" : "Renvoyer") + '</button>'}</td></tr>\`;
  }).join("");
  t.querySelectorAll("[data-retry]").forEach((b) => b.onclick = async () => {
    const l = log[Number(b.dataset.retry)];
    if (!confirm("Envoyer le vocal maintenant à " + (l.display || l.fan) + " ?")) return;
    b.disabled = true; b.textContent = "Envoi…";
    try { await call("retry", { fan: l.fan, display: l.display, username: l.username }); } catch (err) { alert(err.message); }
    load();
  });
}

let DATA = null;
async function load() {
  try { DATA = await call("load", { abView: (() => { try { return localStorage.getItem("abView") || undefined; } catch { return undefined; } })() }); } catch (err) { if ($("#login").hidden) alert(err.message); return; }
  const d = DATA, s = d.settings;
  $("#login").hidden = true; $("#app").hidden = false;
  // Sélecteur de modèle + parties propres à Sienna (vrais vocaux, partie fixe) ou aux autres comptes
  ACCT = d.account.key;
  $("#acct").innerHTML = d.accounts.map((x) => '<option value="' + x.key + '">' + esc(x.modelName) + " · @" + esc(x.handle) + " " + ({ fr: "🇫🇷", de: "🇩🇪", en: "🇺🇸" }[x.lang] || "") + (x.enabled ? " · ON" : " · OFF") + "</option>").join("");
  $("#acct").value = d.account.key;
  document.querySelectorAll(".mname").forEach((x) => x.textContent = d.account.modelName);
  document.title = "Vocal de bienvenue — " + d.account.modelName;
  document.querySelectorAll(".legacyOnly").forEach((x) => x.hidden = !d.account.legacy);
  document.querySelectorAll(".newOnly").forEach((x) => x.hidden = d.account.legacy);
  document.querySelectorAll(".linePrev").forEach((x) => x.textContent = d.linePreview);
  if (!d.account.legacy) {
    if (!$("#seqUnreadable [data-seqaudio]") && !$("#seqUnreadable audio[src^='data:']")) $("#seqUnreadable").innerHTML = seqPlayer("fallback");
    if (!$("#seqFollow [data-seqaudio]") && !$("#seqFollow audio[src^='data:']")) $("#seqFollow").innerHTML = seqPlayer("followup");
    if (document.activeElement !== $("#followUpText")) $("#followUpText").value = s.followUpText || "";
  } else {
    $("#seqUnreadable").innerHTML = '<audio controls preload="none" src="?audio=unreadable"></audio>';
    $("#seqFollow").innerHTML = '<audio controls preload="none" src="?audio=followup"></audio>';
  }
  const c = d.credits || {};
  $("#credToday").innerHTML = "<b>" + (c.today || 0).toLocaleString("fr-FR") + "</b> / " + (c.cap || 0).toLocaleString("fr-FR") + " crédits aujourd'hui";
  $("#credBal").textContent = c.balance == null ? "" : "Solde : " + c.balance.toLocaleString("fr-FR");
  const cp = c.cap ? Math.min(100, (100 * (c.today || 0)) / c.cap) : 0;
  $("#credGauge").style.width = cp + "%";
  $("#credGauge").style.background = cp >= 100 ? "var(--ko)" : cp > 70 ? "var(--warn)" : "var(--ok)";
  if (document.activeElement !== $("#capInput")) $("#capInput").value = c.cap || "";
  const capped = c.cap && (c.today || 0) >= c.cap;
  const needTakes = d.account.legacy;
  const ready = s.enabled && s.accountId && (!needTakes || (d.takes.fixed && d.takes.fallback)) && d.used < d.stopAt && !capped;
  $("#pill").className = "pill " + (ready ? "on" : "off");
  $("#pillText").textContent = ready ? "En marche : les nouveaux abonnés reçoivent le vocal" : "Arrêté : rien n'est envoyé";
  const why = [];
  if (!s.enabled) why.push("l'envoi automatique est désactivé (Réglages)");
  if (!s.accountId) why.push("le compte acct_… n'est pas renseigné");
  if (needTakes && !d.takes.fixed) why.push("la partie fixe n'est pas installée");
  if (needTakes && !d.takes.fallback) why.push("le vocal de repli n'est pas installé");
  if (d.used >= d.stopAt) why.push("le quota OnlyFansAPI est atteint");
  if (capped) why.push("le plafond journalier de crédits est atteint");
  $("#blockers").innerHTML = why.length ? "⚠️ Pour que ça parte : " + why.join(" · ") + "." : "";
  $("#enabled").checked = s.enabled; $("#enabled").onchange();
  $("#abEnabled").checked = s.abEnabled; renderAbHeader(d); renderAb(d.ab, s.abEnabled, d.abView); renderSeq(s);
  $("#toggle").textContent = s.enabled ? "⏻ ON → couper" : "⏻ OFF → activer";
  $("#toggle").className = "main " + (s.enabled ? "on" : "off");
  $("#accountId").value = s.accountId; $("#caption").value = s.caption;
  $("#delayMax").value = s.delayMax; $("#maxDelaySec").value = s.maxDelaySec;
  for (const kind of ["fixed", "fallback"]) {
    const card = $('[data-kind="' + kind + '"]');
    const ta = $("[data-text]", card);
    if (document.activeElement !== ta) ta.value = kind === "fixed" ? s.fixedText : s.fallbackText;
    const t = d.takes[kind];
    $("[data-current]", card).innerHTML = t
      ? '<div class="hint">✓ En service depuis le ' + new Date(t.at).toLocaleDateString("fr-FR") + (t.text ? ' : « ' + esc(t.text) + ' »' : "") + "</div>" + player(t.audio)
      : '<div class="ko">Rien d\\'installé : charge un enregistrement ou génère des prises.</div>';
  }
  const today = new Date().toDateString();
  const todays = d.log.filter((l) => new Date(l.at).toDateString() === today);
  const n = (st) => todays.filter((l) => statusOf(l) === st).length;
  $("#stSent").textContent = n("sent"); $("#stLate").textContent = n("late"); $("#stErr").textContent = n("error");
  const sent = d.log.filter((l) => statusOf(l) === "sent" && l.elapsedSec != null);
  $("#stAvg").textContent = sent.length ? fmtSec(sent.reduce((a, l) => a + l.elapsedSec, 0) / sent.length) : "–";
  const last = d.log.find((l) => statusOf(l) === "sent");
  $("#lastSent").textContent = last ? "Dernier envoi : " + new Date(last.at).toLocaleString("fr-FR") + " (" + esc(last.display || last.fan) + ")" : "Aucun envoi pour l'instant";
  const pct = Math.min(100, (d.used / d.limit) * 100);
  $("#quota").innerHTML = "<b>" + d.used.toLocaleString("fr-FR") + "</b> / " + d.limit.toLocaleString("fr-FR");
  $("#quotaLeft").textContent = "≈ " + Math.max(0, Math.floor((d.stopAt - d.used) / 2)).toLocaleString("fr-FR") + " vocaux encore possibles ce mois";
  $("#gauge").style.width = pct + "%";
  $("#gauge").style.background = d.used >= d.stopAt ? "var(--ko)" : pct > 70 ? "var(--warn)" : "var(--ok)";
  $("#quotaHint").textContent = d.used >= d.stopAt
    ? "Envois bloqués : seuil de sécurité atteint (" + d.stopAt.toLocaleString("fr-FR") + ")."
    : "2 requêtes par vocal (envoi du fichier + message). Blocage automatique à " + d.stopAt.toLocaleString("fr-FR") + ". Remise à zéro chaque mois.";
  renderLog(d.log);
  loadSelfie();
}
load();
</script>
</body>
</html>`;
