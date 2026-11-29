// Test « v80 » (Teva, 15/11) : 80 % des nouveaux abonnés reçoivent SEULEMENT le vocal avec leur prénom, 20 % SEULEMENT
// la séquence de bienvenue normale. La séquence Venuz (Calypso Lab) ne peut pas sauter un fan : elle est mise en pause
// chez Venuz, et c'est ce bot qui envoie la séquence normale aux 20 %, à l'identique (mêmes textes, médias, délais,
// « seulement si pas de réponse »). Copie des séquences Venuz du 15/11/2026.
// Étapes dues dans la fonction (≤ 230 s) : envoyées tout de suite ; les suivantes : file Redis, relue chaque minute
// par /api/seq-cron. Un fan qui a écrit (webhook messages.received → ab.ts) ne reçoit plus la suite.
import type { OfAccount } from "./accounts.js";
import { hasReplied } from "./ab.js";
import { sendChatMessage } from "./onlyfans.js";
import { getRedis } from "./redis.js";

interface SeqStep { delay: number; text: string; media: string[] }

export const SEQUENCES: Partial<Record<OfAccount["key"], SeqStep[]>> = {
  sienna: [
    { delay: 60, text: "coucou toi 🙈 t'as déjà eu des aussi gros seins dans tes mains????", media: ["4682488180"] },
    { delay: 40, text: "moi c'est sienna… et toi c'est quoi ton prénom ? 🥰", media: [] },
    { delay: 300, text: "je suis devant netflix là mdrrr j'ai pas de soutif tu viens te réchauffer contre mes seins ? 😌", media: [] },
  ],
  lena: [
    { delay: 60, text: "hey du 🥰", media: ["4689681936"] },
    { delay: 35, text: "ich bin lena… und wie heißt du? ❤️", media: [] },
    { delay: 480, text: "sitz grad mit nem buch am fenster und langweile mich… schreibst du mir? 😇", media: [] },
  ],
};

/** Groupe vocal (80 %) : juste après le vocal, une photo sexy (Sienna : sa vidéo de bienvenue) avec un petit texte (Teva, 15/11) */
export const AFTER_VOICE: Partial<Record<OfAccount["key"], { text: string; media: string[] }>> = {
  sienna: { text: "Tiens un ptit cadeau de bienvenue, ça te plait? Tu veux les lécher mes tétons toi?", media: ["4682488180"] },
  lena: { text: "Hier ein kleines Selfie, damit du schon mal in Stimmung kommst", media: ["4689681936"] },
};

/** Groupe témoin (20 %) : pas de vocal, un petit texte de bienvenue propre à chaque créatrice, puis la même photo (Teva, 15/11) */
export const TEXT_WELCOME: Partial<Record<OfAccount["key"], string>> = {
  sienna: "coucou toi, bienvenue sur ma page 😊😊❤️!!",
  lena: "hey du, willkommen auf meiner Seite 😊❤️!!",
};

/** Groupe témoin : texte de bienvenue à l'heure prévue, puis la photo (Sienna : la vidéo) 5-6 s après. */
export async function runTextWelcome(a: OfAccount, acct: string, fan: string, waitSec: number, gapSec: number): Promise<number> {
  const text = TEXT_WELCOME[a.key];
  if (!text) throw new Error(`Pas de texte de bienvenue pour ${a.modelName}.`);
  if (waitSec > 0) await sleep(waitSec * 1000);
  await sendChatMessage(acct, fan, text, []);
  const after = AFTER_VOICE[a.key];
  if (!after) return 1;
  await sleep(gapSec * 1000);
  await sendChatMessage(acct, fan, after.text, after.media);
  return 2;
}

const QUEUE = "welcome:seqjobs";
interface Job { acct: string; fan: string; key: OfAccount["key"]; step: number; due: number }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Heure d'envoi de chaque étape (ms) à partir de l'abonnement */
function dueTimes(steps: SeqStep[], since: number): number[] {
  let t = since;
  return steps.map((s) => (t += s.delay * 1000));
}

async function sendStep(job: Pick<Job, "acct" | "fan" | "key" | "step">): Promise<"sent" | "replied" | "done"> {
  const steps = SEQUENCES[job.key];
  const s = steps?.[job.step];
  if (!s) return "done";
  if (job.step > 0 && (await hasReplied(job.acct, job.fan))) return "replied";
  await sendChatMessage(job.acct, job.fan, s.text, s.media);
  return "sent";
}

/**
 * Séquence normale d'un fan : étapes dues avant la fin de la fonction envoyées ici, les autres mises en file.
 * Renvoie le nombre d'étapes envoyées tout de suite.
 */
export async function runSequence(a: OfAccount, acct: string, fan: string, since: number, budgetSec: () => number): Promise<number> {
  const steps = SEQUENCES[a.key];
  if (!steps) throw new Error(`Pas de séquence normale pour ${a.modelName}.`);
  const due = dueTimes(steps, since);
  let sent = 0;
  for (let i = 0; i < steps.length; i++) {
    const wait = due[i] - Date.now();
    if (wait > 0 && wait / 1000 > budgetSec() - 30) {
      await getRedis().zadd(QUEUE, { score: due[i], member: JSON.stringify({ acct, fan, key: a.key, step: i, due: due[i] } satisfies Job) });
      return sent;
    }
    if (wait > 0) await sleep(wait);
    const r = await sendStep({ acct, fan, key: a.key, step: i });
    if (r !== "sent") return sent;
    sent++;
  }
  return sent;
}

/** Cron (chaque minute) : étapes dues de la file ; l'étape suivante est remise en file à son heure. */
export async function runDueSteps(now = Date.now()): Promise<{ sent: number; stopped: number; errors: number }> {
  const r = getRedis();
  const out = { sent: 0, stopped: 0, errors: 0 };
  const due = (await r.zrange<string[]>(QUEUE, 0, now, { byScore: true })) ?? [];
  for (const raw of due) {
    const job = (typeof raw === "string" ? JSON.parse(raw) : raw) as Job;
    if (job.due > now) continue; // (Redis de secours : pas de tri par heure)
    // Un seul cron prend l'étape (zrem renvoie 1 pour le premier)
    if ((await r.zrem(QUEUE, typeof raw === "string" ? raw : JSON.stringify(raw))) !== 1) continue;
    // Trop vieux (cron arrêté longtemps) : on n'envoie plus une relance hors de propos
    if (now - job.due > 30 * 60_000) { out.stopped++; continue; }
    try {
      const res = await sendStep(job);
      if (res !== "sent") { out.stopped++; continue; }
      out.sent++;
      const steps = SEQUENCES[job.key] ?? [];
      if (job.step + 1 < steps.length) {
        const next = job.due + steps[job.step + 1].delay * 1000;
        await r.zadd(QUEUE, { score: next, member: JSON.stringify({ ...job, step: job.step + 1, due: next }) });
      }
    } catch (e) {
      out.errors++;
      console.error("[seq-cron]", job.key, job.fan, e instanceof Error ? e.message : e);
    }
  }
  return out;
}
