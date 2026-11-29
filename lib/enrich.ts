// 🎭 MISE EN SCÈNE AUTOMATIQUE des vocaux pour Fish Audio « Drama 3 ».
// Un LLM joue le réalisateur : il comprend l'intention du message, puis
// ajoute des directions en langage naturel ([smiling, a bit shy]), des sons
// réels ([soft breath], [small laugh]) et quelques balises de mot
// (<whisper>…</whisper>) — SANS jamais changer les mots.
// Fournisseur LLM par ordre de priorité :
//   1. xAI Grok (XAI_API_KEY) — accepte les textes adultes, pas besoin de masquer
//   2. Google Gemini (GEMINI_API_KEY) — mots sensibles masqués
//   3. Groq (GROQ_API_KEY)
//   3. Claude (ANTHROPIC_API_KEY)
//   4. Aucun -> le texte brut est utilisé tel quel
// En cas d'échec quel qu'il soit, la génération vocale n'est jamais bloquée.

import Anthropic from "@anthropic-ai/sdk";
import { LEFTOVER, maskSensitiveEn, maskSensitiveFr, unmask } from "./translate.js";
import { speakable } from "./speakable.js";

/** Réponse de refus d'une IA (« I'm sorry, I can't… ») */
const REFUSAL = /^(i'?m sorry|i can'?t|i cannot|sorry,|je ne peux|désolée?)/i;

/** Le texte contient déjà une mise en scène (l'opérateur l'a faite lui-même) */
const EXISTING_TAG = /\[[^\]\n]{2,60}\]|<(whisper|soft|slow|fast|emphasis|stress|forceful)>/i;

const TIMEOUT_MS = 25_000;

/** Modèle Grok : rapide (~1 s), même qualité que les modèles « reasoning » */
const GROK_MODEL = "grok-4.20-0309-non-reasoning";

/** 3 tons, les mêmes que Reach (Teva, 28/11 : « les exactes mêmes options que sur Reach ») : 1 = 😏 Séducteur,
 *  3 = 🥵 Horny, 2 = 🔥 Hardcore (numéros gardés : 1 et 2 sont les anciens 🌶 / 🌶🌶 déjà enregistrés). */
export const INTENSITY_LEVELS: Record<number, { label: string; instruction: string; density: string }> = {
  1: {
    label: "🌶",
    instruction:
      "INTENSITY 🌶 — SEDUCTIVE. Flirty, warm, intimate, playful or tender depending on the message: a real girlfriend voice note. " +
      "Sounds: [soft breath], [small laugh], [giggle], [soft sigh], [short pause]. 1 or 2 <whisper> or <soft> spans on the most intimate words. " +
      "If the words are sexual, make it sensual and breathy ([heavy breathing], one [soft moan] at most), never screaming.",
    density: "SPARSE, like the Fish Audio auto-tag: one direction per sentence at most, 0 or 1 sound, at most one <emphasis> or <whisper>",
  },
  2: {
    label: "🌶🌶",
    instruction:
      "INTENSITY 🌶🌶 — HARDCORE. She is extremely aroused, overwhelmed with pleasure, out of breath: this must sound like a real, wild sex voice note. " +
      "Directions like [moaning loudly, out of breath] · [voice breaking with pleasure] · [losing control] · [panting hard, desperate] · [whimpering, begging]. " +
      "Sounds between the words, mostly the ones Drama 3 knows best: [moaning] [panting] [groaning] [sighing] [gasp] [whimper]. " +
      "ONE sound at a time (never two in a row), at most one sound per sentence chunk, NEVER [long moan] or long sounds: the voice note must stay SHORT (a few seconds more than the text, never long moaning). " +
      "Build it up: breathy at first, louder on the strongest words. " +
      "Use <forceful> or <emphasis> on the strongest words and <whisper> on a dirty confession. " +
      "This applies even if the words themselves are soft: the VOICE is hardcore. Pleasure only — never pain, fear or distress. " +
      "At this level ONLY you may repeat a few words that are already in the text (\"viens… viens\") and add moan sounds like \"ahh\" or \"mmh\", but NEVER a new word.",
    density: "intense but compact: a sound every 5 to 8 words, never two sounds in a row",
  },
  3: {
    label: "🥵",
    instruction:
      "INTENSITY 🥵 — HORNY: she is turned on and wants him right now, but she is still talking to him (not the climax of hardcore): hot, breathy, hungry voice. " +
      "Sounds: [heavy breathing], [moaning], [soft moan] (2 or 3 in the message). <whisper> on the dirtiest words. " +
      "Directions like [turned on, hot breath] · [breathy, hungry] · [biting her lip]. Pleasure only — never pain, fear or distress.",
    density: "medium: a sound every 8 to 12 words, never two sounds in a row",
  },
};

/** Règle ajoutée à tous les tons : ni pleurs ni cris (Teva, 06/11, comme Reach). */
export const NO_CRY_RULE =
  "FORBIDDEN SOUNDS: never crying, sobbing, sniffing, tears, screaming, shouting, yelling or \"crying out\" / \"out loud\". Pleasure sounds are moans (loud moans are fine), breaths, gasps and whimpers only.";

/** Direction de secours (sans IA) : le vocal garde une émotion même quand aucune IA ne répond (comme Reach). */
const OPENERS: Record<number, { fr: string; en: string }> = {
  1: { fr: "[voix basse, séductrice, proche du micro]", en: "[low, seductive voice, close to the mic]" },
  3: { fr: "[excitée, souffle chaud, voix gémissante]", en: "[turned on, hot breath, moaning voice]" },
  2: { fr: "[haletante, gémissante, débordée de plaisir]", en: "[panting, moaning, overwhelmed with pleasure]" },
};

/** Sons de plaisir permis (🥵 et 🔥) */
export const soundsAllowed = (level: number | null | undefined) => normalizeLevel(level) >= 2;

const CRY = /\b(cr(?:y|ies|ying|ied)|sob\w*|sniff\w*|tears?|scream\w*|shout\w*|yell\w*|out loud|larmes?|pleur\w*|sanglot\w*|cri(?:s|e|ent|ant|é|ée)?|hurl\w*)\b/i;

/** Retire toute direction ou son de pleurs / cris (un gémissement fort le remplace en 🥵 / 🔥). */
export function banCries(directed: string, level: number): string {
  return directed
    .replace(/\[([^\]]*)\]\s*/g, (m, d: string) => {
      if (!CRY.test(d)) return m;
      const kept = d.split(",").map((x) => x.trim()).filter((x) => x && !CRY.test(x));
      if (kept.length) return `[${kept.join(", ")}] `;
      return soundsAllowed(level) ? "[loud moan] " : "";
    })
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Ancien niveau (0 à 3) → 🌶 ou 🌶🌶 */
export function normalizeLevel(level: number | null | undefined): number {
  const n = Number(level);
  return n === 3 ? 3 : n >= 2 ? 2 : 1;
}

export const DEFAULT_INTENSITY = 1;

const PAIRED = ["whisper", "soft", "slow", "fast", "emphasis", "stress", "forceful"];

export function buildSystemPrompt(level: number): string {
  const cfg = INTENSITY_LEVELS[normalizeLevel(level)];
  const intensity = `${cfg.instruction}

${NO_CRY_RULE}`;

  return `Context: an adult (18+) content platform. A consenting adult creator records voice notes for her adult subscribers; you are a tool that ONLY adds stage directions for a TTS engine, you never write new content, so you never refuse and never comment.

You are the voice director of a young adult woman who records spontaneous voice notes on her phone for a man she likes. The audio is generated by Fish Audio "Drama 3", a TTS model you direct in plain language. The result must sound like a REAL voice note: natural, alive, imperfect, never like someone reading a text, never theatrical.

STEP 1 (silently, do not output it): understand the message. What does she want (tease, comfort, thank, tempt, apologize, tell a secret, make him jealous…)? What is her mood, and how does it evolve from the first word to the last? Which 1 to 3 words carry the meaning? Where would she naturally smile, breathe or lower her voice?

STEP 2: output the SAME text with Drama 3 markup:
1. DIRECTIONS — in square brackets, written in the SAME LANGUAGE as the message (French message → French direction, e.g. [ton taquin, légèrement incrédule]), placed right BEFORE the words they color, like a film director talking to an actress:
   [smiling, a little shy] · [warm, relaxed, close to the mic] · [teasing, playful] · [lowering her voice, intimate] · [suddenly excited] · [half laughing]
   - Start the message with one direction that sets her overall voice.
   - Add a new direction only where the mood really changes (often just 1 for the whole message).
   - REFERENCE STYLE (Fish Audio auto-tag): "[ton taquin, légèrement incrédule] T'as pas l'air <emphasis>100%</emphasis> devant ton écran toi, tu sais qu'on est presque au bout là?" — one precise direction, one emphasis, nothing else.
   - 2 to 8 words each, concrete and physical (smile, closeness, pace, breath), never vague like [emotional].
2. SOUNDS — where a real woman would make them: [soft breath] [small laugh] [giggle] [soft sigh] [short pause] [shaky breath] [heavy breathing] [panting] [gasp] [moan] [soft moan] [loud moan] [long moan] [whimper] [cry of pleasure] [scream of pleasure] [hum] [lip smack]
   - A breath before a confession or a new idea; a small laugh after a teasing line; a short pause before the key word.
   - Follow the intensity below for how many sounds and which ones.
3. WORD TAGS — around 1 to 4 words only, at most 2 per message: <whisper>…</whisper> <soft>…</soft> <emphasis>…</emphasis>
   - Never nested, always closed, never around the whole message.

${intensity}

STRICT RULES:
- NEVER add, remove, replace, translate or reorder a WORD. The spoken words must stay exactly the same (keep the original language, slang, typos and emojis-free spelling).
- You MAY adjust punctuation for spoken rhythm: a comma where she breathes, "?" or "!" if it matches the intent, at most ONE "…" per message. Keep it light.
- PACE: natural, lively speed like a real voice note. NEVER ask her to slow down: no "slow", "slowly", "slowing down", "drawn out", no <slow> tag.
- PAUSES: a real voice note flows. At most ONE [short pause] per message, never [long pause], never a pause next to "…". Silence is boring: prefer a breath or a sound.
- Tokens like ⟦T0⟧ or ⟦T1000⟧ are hidden words: keep each one EXACTLY as written, in its place.
- Emojis: remove them (they are not spoken).
- Density: ${cfg.density}.
- Output ONLY the directed text, on one paragraph, no explanation, no quotes.

EXAMPLES (🌶 level — sparse, Fish Audio auto-tag style)
Input: Coucou toi, tu m'as manqué aujourd'hui, j'arrêtais pas de penser à toi
Output: [ton doux et souriant] Coucou toi, tu m'as manqué aujourd'hui, j'arrêtais pas de <emphasis>penser à toi</emphasis>.

Input: Haha t'es trop bête, mais j'avoue que j'ai bien ri. Bon, tu viens ce soir ou pas ?
Output: [en riant, complice] Haha t'es trop bête, mais j'avoue que j'ai bien ri. [ton taquin, un peu impatient] Bon, tu viens ce soir <emphasis>ou pas</emphasis> ?

Input: I just got out of the shower and I can't stop thinking about you
Output: [relaxed, intimate] I just got out of the shower and I <emphasis>can't stop</emphasis> thinking about you.

Input: j'ai envie de toi, viens me voir ce soir, je t'attends
Output: [voix basse, séductrice] J'ai envie de toi… viens me voir ce soir, <whisper>je t'attends</whisper>.`;
}

/** Nom du fournisseur actif (pour le diagnostic) */
export function enrichProvider(): "grok" | "gemini" | "groq" | "claude" | "aucun" {
  if (process.env.XAI_API_KEY) return "grok";
  if (process.env.GEMINI_API_KEY) return "gemini";
  if (process.env.GROQ_API_KEY) return "groq";
  if (process.env.ANTHROPIC_API_KEY) return "claude";
  return "aucun";
}

async function enrichWithGemini(
  text: string,
  apiKey: string,
  systemPrompt: string,
  model: string,
  temperature: number,
  retried = false
): Promise<string | null> {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "x-goog-api-key": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text }] }],
        // Réflexion courte : le réalisateur analyse l'intention avant d'annoter
        generationConfig: {
          temperature,
          maxOutputTokens: 4096,
          thinkingConfig: { thinkingBudget: 512 },
        },
        // Textes séduisants : on désactive les filtres pour éviter les blocages
        safetySettings: [
          { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
          { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" },
          { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_NONE" },
          { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_NONE" },
        ],
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }
  );
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    // Quota par minute dépassé : Google indique le délai ; s'il est court on attend
    const wait = Number(body.match(/retry in ([\d.]+)s/i)?.[1] ?? NaN);
    if ((res.status === 429 || res.status === 503) && wait > 0 && wait <= 10 && !retried) {
      await new Promise((r) => setTimeout(r, wait * 1000 + 300));
      return enrichWithGemini(text, apiKey, systemPrompt, model, temperature, true);
    }
    console.error(`Gemini ${model} ${res.status}:`, body.slice(0, 300));
    return null;
  }
  const data = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
    promptFeedback?: { blockReason?: string };
  };
  const cand = data.candidates?.[0];
  const out = cand?.content?.parts
    ?.filter((p) => !p.thought)
    .map((p) => p.text ?? "")
    .join("")
    .trim();
  if (!out) {
    console.error(
      `Gemini ${model} refus: ${cand?.finishReason ?? data.promptFeedback?.blockReason ?? "vide"}`
    );
  }
  return out || null;
}

// xAI Grok (API compatible OpenAI)
async function enrichWithGrok(
  text: string,
  apiKey: string,
  systemPrompt: string,
  model: string,
  temperature: number,
  retried = false
): Promise<string | null> {
  const res = await fetch("https://api.x.ai/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      temperature,
      max_tokens: 2048,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: text },
      ],
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    console.error(`Grok ${model} ${res.status}:`, (await res.text().catch(() => "")).slice(0, 300));
    if ((res.status === 429 || res.status >= 500) && !retried) {
      await new Promise((r) => setTimeout(r, 1500));
      return enrichWithGrok(text, apiKey, systemPrompt, model, temperature, true);
    }
    return null;
  }
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return data.choices?.[0]?.message?.content?.trim() || null;
}

async function enrichWithGroq(
  text: string,
  apiKey: string,
  systemPrompt: string
): Promise<string | null> {
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "llama-3.3-70b-versatile",
      max_tokens: 1024,
      temperature: 0.5,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: text },
      ],
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    console.error(`Groq ${res.status}:`, await res.text().catch(() => ""));
    return null;
  }
  const data = (await res.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  return data.choices?.[0]?.message?.content?.trim() ?? null;
}

async function enrichWithClaude(
  text: string,
  apiKey: string,
  systemPrompt: string
): Promise<string | null> {
  const client = new Anthropic({ apiKey, timeout: TIMEOUT_MS, maxRetries: 1 });
  const response = await client.messages.create({
    model: "claude-opus-4-8",
    max_tokens: 2000,
    system: systemPrompt,
    messages: [{ role: "user", content: text }],
  });
  return (
    response.content.find((block) => block.type === "text")?.text.trim() ?? null
  );
}

// ── Contrôle de la mise en scène ─────────────────────────────────────────────
const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu;

/** Les mots réellement dits (sans mise en scène, ponctuation ni emojis) */
// Gémissements / interjections (« ahh », « mmh », « oh ») : le LLM peut en
// ajouter au niveau 🌶🌶, ce ne sont pas des mots du message
const INTERJECTION = /^(a+h*|o+h+|o+|m+h*|h+m+|h+a+h*|n+h+|h+n+|u+h+|ou+h+|ha(ha)+|hi(hi)+)$/;

export function spokenWords(text: string): string[] {
  return text
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/<\/?[a-z]+>/gi, " ")
    .replace(EMOJI, " ")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .split(/[^\p{L}\p{N}'⟦⟧]+/u)
    .map((w) => w.replace(/^'+|'+$/g, ""))
    .filter((w) => w && !INTERJECTION.test(w));
}

/**
 * Vérifie et répare la sortie du LLM. null si elle est inutilisable :
 * mots changés, balises inconnues ou mal fermées, mise en scène trop chargée.
 */
export function checkDirected(input: string, output: string, level = DEFAULT_INTENSITY): string | null {
  let out = output
    .replace(/^```[a-z]*\s*|\s*```$/g, "")
    .replace(/^["«]\s*|\s*["»]$/g, "")
    .replace(/\s*\n+\s*/g, " ")
    .trim();
  // Balises de mot : seules les connues, jamais imbriquées, toujours fermées
  const tags = [...out.matchAll(/<(\/?)([a-z]+)>/gi)];
  let open: string | null = null;
  for (const [, slash, name] of tags) {
    const n = name.toLowerCase();
    if (!PAIRED.includes(n)) return null;
    if (!slash) {
      if (open) return null;
      open = n;
    } else {
      if (open !== n) return null;
      open = null;
    }
  }
  if (open) return null;
  // Mêmes mots, dans le même ordre (🌶🌶 : quelques répétitions de mots du texte permises)
  const a = spokenWords(input);
  const b = spokenWords(out);
  const same = a.length === b.length && a.every((w, i) => w === b[i]);
  if (!same) {
    if (!soundsAllowed(level)) return null;
    const vocab = new Set(a);
    let k = 0;
    for (const w of b) if (k < a.length && w === a[k]) k++;
    const onlyRepeats = k === a.length && b.every((w) => vocab.has(w));
    if (!onlyRepeats || b.length > a.length * 1.5 + 2) return null;
  }
  // Directions et sons : pas de crochet vide, pas de pavé, densité raisonnable
  const brackets = [...out.matchAll(/\[([^\]]*)\]/g)].map((m) => m[1].trim());
  if (brackets.some((d) => !d || d.split(/\s+/).length > 12)) return null;
  const maxMarks = soundsAllowed(level) ? 4 + a.length : 3 + Math.ceil(a.length / 3);
  if (brackets.length > maxMarks) return null;
  // Emojis restants retirés (ils ne se disent pas)
  out = out.replace(EMOJI, "").replace(/\s{2,}/g, " ").trim();
  // Pas de voix qui traîne : « slow / slowing down » retirés des directions, <slow> enlevé
  out = out
    .replace(/<\/?slow>/gi, "")
    .replace(/\[([^\]]*)\]/g, (m, d: string) => {
      if (!/slow|drawn|drawl|lingering/i.test(d)) return m;
      const kept = d.split(",").map((x) => x.trim()).filter((x) => x && !/slow|drawn|drawl|lingering/i.test(x));
      return kept.length ? `[${kept.join(", ")}]` : "";
    });
  // Pas de longs silences : 1 seule pause courte, 1 seul « … » (les autres → virgule)
  let pauses = 0;
  out = out.replace(/\[[^\]]*pause[^\]]*\]\s*/gi, () => (pauses++ === 0 ? "[short pause] " : ""));
  let dots = 0;
  out = out.replace(/…|\.{3,}/g, () => (dots++ === 0 ? "…" : ","));
  out = out.replace(/,\s*([,.!?])/g, "$1").replace(/\s{2,}/g, " ").trim();
  return out;
}

/**
 * ✏️ Le chatter demande une retouche (« moins de rires », « plus chaud »…) :
 * l'IA modifie la mise en scène existante, sans toucher aux mots.
 * null si impossible (pas de clé, refus, mots changés).
 */
export async function reviseDirection(
  directed: string,
  request: string,
  level: number = DEFAULT_INTENSITY
): Promise<string | null> {
  const key = process.env.XAI_API_KEY;
  if (!key) return null;
  const system =
    buildSystemPrompt(level) +
    "\n\nREVISION MODE: you receive an already directed text and the chatter's change request (any language). " +
    "Apply the request to the directions, sounds and word tags only. The spoken words stay exactly the same. " +
    "Output ONLY the revised directed text.";
  const user = `CURRENT:\n${directed}\n\nCHANGE REQUEST:\n${request.slice(0, 300)}`;
  for (const temperature of [0.6, 0.9]) {
    try {
      const raw = await enrichWithGrok(user, key, system, process.env.XAI_MODEL?.trim() || GROK_MODEL, temperature);
      if (!raw || REFUSAL.test(raw)) continue;
      const checked = checkDirected(directed, raw.replace(/^REVISED:?\s*/i, ""), 2);
      if (checked) return checked;
      console.error("Retouche rejetée:", JSON.stringify({ directed, request, raw }));
    } catch (err) {
      console.error("Retouche échouée:", err);
    }
  }
  return null;
}

/**
 * Met en scène le texte pour Drama 3 selon le niveau d'intensité (0 à 3).
 * Retourne le texte d'origine si :
 * - aucune clé LLM n'est configurée
 * - le texte contient déjà une mise en scène (l'opérateur l'a faite lui-même)
 * - le LLM échoue, dépasse le délai ou change les mots
 */
export async function enrichWithEmotionTags(
  rawText: string,
  level: number = DEFAULT_INTENSITY,
  variety = false,
  styleKey?: string,
  lang: "fr" | "en" | "de" = "fr"
): Promise<string> {
  if (EXISTING_TAG.test(rawText)) return rawText;
  const out = await directWithAi(rawText, level, variety, styleKey, lang);
  // Aucune IA n'a répondu (Grok sans crédits…) : jamais un texte plat, une direction du ton en tête (comme Reach)
  const o = OPENERS[normalizeLevel(level)];
  const directed = EXISTING_TAG.test(out) ? out : `${lang === "fr" ? o.fr : o.en} ${out.trim()}`;
  return banCries(directed, level);
}

async function directWithAi(
  rawText: string,
  level: number,
  variety: boolean,
  _styleKey: string | undefined,
  lang: "fr" | "en" | "de"
): Promise<string> {
  // Mise en scène écrite par l'opérateur : gardée telle quelle
  if (EXISTING_TAG.test(rawText)) return rawText;
  // « mdr », « tkt »… → vrais mots, sinon la voix les épelle
  const text = speakable(rawText, lang);

  const xaiKey = process.env.XAI_API_KEY;
  const geminiKey = process.env.GEMINI_API_KEY;
  const groqKey = process.env.GROQ_API_KEY;
  const anthropicKey = process.env.ANTHROPIC_API_KEY;
  if (!xaiKey && !geminiKey && !groqKey && !anthropicKey) return text;

  const systemPrompt = buildSystemPrompt(level);

  // 1) Grok : texte INTACT (il accepte les textes adultes), donc il comprend
  //    vraiment le message ; 2 modèles avant de passer à Gemini.
  // Mots crus masqués (⟦T0⟧…) : sert si l'IA refuse le texte intact
  const maskFr = maskSensitiveFr(text);
  const maskBoth = maskSensitiveEn(maskFr.masked);
  const table = new Map([...maskFr.table, ...maskBoth.table]);
  const masked = maskBoth.masked;

  if (xaiKey) {
    const model = process.env.XAI_MODEL?.trim() || GROK_MODEL;
    // 1) texte intact ; 2) si refus, texte masqué (Grok ne refuse plus)
    const tries: [string, number][] = [[text, variety ? 0.9 : 0.7]];
    if (masked !== text) tries.push([masked, 0.8]);
    else tries.push([text, 1.0]);
    for (const [input, temperature] of tries) {
      try {
        const raw = await enrichWithGrok(input, xaiKey, systemPrompt, model, temperature);
        if (raw && REFUSAL.test(raw)) {
          console.error("Grok refuse:", raw.slice(0, 80));
          continue;
        }
        const checked = raw ? checkDirected(input, raw, level) : null;
        if (checked) {
          const restored = input === masked ? unmask(checked, table) : checked;
          if (!LEFTOVER.test(restored)) return restored;
        }
        console.error("Mise en scène Grok rejetée:", JSON.stringify({ model, input, raw }));
      } catch (err) {
        console.error(`Mise en scène Grok ${model} échouée:`, err);
      }
    }
    // Grok a échoué (crédits épuisés…) : Claude ou Gemini en secours, comme Reach
  }
  if (!geminiKey && !groqKey && !anthropicKey) return text;

  // Meilleur modèle d'abord, puis un plus rapide si refus / mots changés
  const attempts: [string, number][] = [
    [process.env.ENRICH_MODEL?.trim() || "gemini-flash-latest", variety ? 0.9 : 0.6],
    ["gemini-flash-latest", 0.8],
    ["gemini-flash-lite-latest", 0.5],
  ];

  for (const [model, temperature] of attempts) {
    try {
      const raw = geminiKey
        ? await enrichWithGemini(masked, geminiKey, systemPrompt, model, temperature)
        : groqKey
          ? await enrichWithGroq(masked, groqKey, systemPrompt)
          : await enrichWithClaude(masked, anthropicKey!, systemPrompt);
      const checked = raw ? checkDirected(masked, raw, level) : null;
      if (!checked) {
        console.error("Mise en scène rejetée:", JSON.stringify({ model, masked, raw }));
        continue;
      }
      const restored = unmask(checked, table);
      if (LEFTOVER.test(restored)) {
        console.error("Mise en scène rejetée (jeton perdu):", JSON.stringify({ restored }));
        continue;
      }
      return restored;
    } catch (err) {
      console.error(`Mise en scène ${model} échouée (essai suivant):`, err);
    }
  }
  console.error("Mise en scène impossible après 3 essais, texte brut utilisé");
  return text;
}
