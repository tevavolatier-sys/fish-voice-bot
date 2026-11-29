// ============================================================
// CONFIGURATION — à remplir avant le déploiement
// Remplace chaque placeholder par les vraies valeurs.
// Ce fichier ne contient PAS de secrets (les secrets vont dans
// les variables d'environnement Vercel), il peut être commité.
// ============================================================

export interface VoiceModel {
  /** Identifiant interne court (utilisé dans les boutons et les stats) */
  key: string;
  /** Nom affiché dans le clavier Telegram */
  name: string;
  /** reference_id du clone vocal sur fish.audio */
  referenceId: string;
  /**
   * Langue dans laquelle la modèle PARLE. Les opérateurs (Philippines)
   * écrivent en anglais : pour une voix "fr", le bot TRADUIT le texte en
   * français avant la synthèse. Pour une voix "en", le texte part tel quel.
   */
  lang: "fr" | "en" | "de";
  /** Voix de la bibliothèque Fish proposée en plus (pas celle d'une créatrice) */
  community?: boolean;
}

/** Les modèles et leur clone vocal Fish Audio */
// Voix de la bibliothèque publique Fish Audio (pas de clone des créatrices) ;
// toutes adultes. Mise à jour 2026-10-11 : une voix par créatrice Infloww.
export const MODELS: VoiceModel[] = [
  // Mise à jour du 28/11 (Teva : « mets les voix de toutes nos modèles, y compris les nouvelles, trouve d'autres voix
  // communautaires ») : mêmes voix que Reach (Paramètres → Créatrices) quand elles y sont réglées, sinon une voix de la
  // bibliothèque publique Fish (jeune femme adulte, douce / intime ; jamais une personne réelle ni un personnage).
  // 🇺🇸 Anglais
  { key: "lea", name: "Lea", referenceId: "933563129e564b19a115bedd57b7406a", lang: "en" }, // Sarah
  { key: "jade", name: "Jade", referenceId: "106e5e3c22f5471d96a9401095ae50be", lang: "en" }, // Megan
  { key: "marieus", name: "Marie US", referenceId: "b347db033a6549378b48d00acb0d06cd", lang: "en" }, // Selene
  { key: "elena", name: "Elena", referenceId: "0a8247711878473294e556436bef39fb", lang: "en" }, // Féminine ; Elena passée US le 16/11
  { key: "harper", name: "Harper", referenceId: "98655a12fa944e26b274c535e5e03842", lang: "en" }, // E-girl (Reach avait une voix FR : Harper est US)
  { key: "lexie", name: "Lexie", referenceId: "f48d143a59a946ab87c0130fd081f349", lang: "en" }, // Polo (voix de Reach)
  { key: "bella", name: "Bella", referenceId: "52e1cdfca8cd40edb14226204e82cf66", lang: "en" }, // Sultry Feminine Voice
  { key: "madison", name: "Madison", referenceId: "ff82d6154bbc4897b7571b067c6f99f4", lang: "en" }, // Sultry Female Voice
  // 🇫🇷 Français
  { key: "sienna", name: "Sienna", referenceId: "aa13d26cfc6e41f1b1f7a02bf5baa606", lang: "fr" }, // Lucille
  { key: "lisa", name: "Lisa", referenceId: "8569d3f9471941f380ff3710fcc28d29", lang: "fr" }, // Voix Douce et Chaleureuse
  { key: "laura", name: "Lauraa", referenceId: "690813f2df56491b82ee02a22d1c67fd", lang: "fr" }, // « Fille » jeune intime (Teva, 12/11)
  { key: "livia", name: "Livia", referenceId: "25ba86a249424b7988680ac5f9e756ce", lang: "fr" }, // « Voix de E girl » (Reach, 07/11) ; avant Amanda 342e8521…
  { key: "lily", name: "Lily", referenceId: "c100ccdc6297427a90916fd2c63d4966", lang: "fr" }, // « Bonheur » (Teva, 16/11) ; parle aussi espagnol
  { key: "zoe", name: "Zoe", referenceId: "572506209e034356b1dc5e0da153c58d", lang: "fr" }, // « Femme réelle » (voix de Reach)
  { key: "ines", name: "Ines", referenceId: "3de7cbfbd4c84c9ab557ceccf79d4107", lang: "fr" }, // « Extra voix femme » douce, intime
  { key: "lola", name: "Lola", referenceId: "53ac53325ee8454f8671900fdba88582", lang: "fr" }, // « voix coquine »
  { key: "manon", name: "Manon", referenceId: "936d2605a31e4671bebb14663e4f2ecc", lang: "fr" }, // « Sensuelle »
  { key: "marie", name: "Marie", referenceId: "5efc335186f544808d99ad2ff7b0336d", lang: "fr" }, // Voix Féminine Chaleureuse
  { key: "alina", name: "Alina", referenceId: "6dafffa3a0e24661b741fa8743e8246d", lang: "fr" }, // Mariette française
  // 🇩🇪 Allemand
  { key: "lena", name: "Lena", referenceId: "eae52c4a5a534b3e916703071f36b842", lang: "de" }, // Random Frau (choisie le 2026-10-18)
  // 🌍 Voix communautaires Fish (en plus, pour varier ou pour une nouvelle créatrice)
  { key: "c_clemence", name: "Clémence", referenceId: "bdfbdcb27253419ba7e0746af7a154f8", lang: "fr", community: true },
  { key: "c_chuchote", name: "Chuchotée", referenceId: "3932af1a7821415ab4b3c0ef00838fd3", lang: "fr", community: true },
  { key: "c_douce", name: "Douce", referenceId: "b6bcee9810894291b6edd0a641ecd301", lang: "fr", community: true },
  { key: "c_seductive", name: "Seductive", referenceId: "fcfaa39ada23481abb553f2d68b6f7aa", lang: "en", community: true },
  { key: "c_whisper", name: "Whisper", referenceId: "6c112a226566411d93ef966e803f9276", lang: "en", community: true },
  { key: "c_roxie", name: "Roxie", referenceId: "77229f9f5a6a4cb986acb332965adc5c", lang: "en", community: true },
];

/** Drapeau affiché à côté du nom : la langue que la voix va parler */
export const LANG_FLAG: Record<VoiceModel["lang"], string> = { fr: "🇫🇷", en: "🇺🇸", de: "🇩🇪" };

/** Nom + drapeau, pour les boutons et les légendes */
export function modelLabel(m: VoiceModel): string {
  return `${m.name} ${LANG_FLAG[m.lang]}`;
}

/**
 * Opérateurs autorisés individuellement (accès en chat privé avec le bot).
 * L'ID Telegram s'obtient en écrivant à @userinfobot.
 * Le nom sert uniquement à l'affichage dans /stats.
 */
export const OPERATORS: { id: number; name: string }[] = [
  // { id: 123456789, name: "Prénom" },
];

/**
 * Groupes Telegram autorisés : tout membre du groupe peut utiliser le bot
 * DANS ce groupe (les stats restent comptées par personne).
 * L'ID d'un groupe est un nombre négatif, ex. -1001234567890.
 */
export const ALLOWED_GROUP_IDS: number[] = [
  // "VOICE BOT - French Influence Agency" (supergroupe — l'ancien groupe
  // -5405936450 a été converti par Telegram, son ID a changé)
  -1004454486728,
];

/** ID Telegram de l'admin (seul autorisé à utiliser /stats) */
export const ADMIN_ID = 8202292569; // @chattingtev

/** Limite de caractères par génération */
export const MAX_CHARS = 800;

/**
 * Voix réellement utilisables : celles dont le reference_id a été rempli.
 * Les modèles encore en placeholder n'apparaissent pas dans le clavier.
 */
export const ACTIVE_MODELS: VoiceModel[] = MODELS.filter(
  (m) => !m.referenceId.startsWith("REFERENCE_ID_")
);

/**
 * Lecteurs (ex. le CEO) : utilisent le bot, voient /stats et /credits et
 * reçoivent les rapports, sans pouvoir rien régler. IDs Telegram dans la
 * variable Vercel VIEWER_IDS, séparés par des virgules.
 */
export const VIEWER_IDS: number[] = (process.env.VIEWER_IDS ?? "")
  .split(",")
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isSafeInteger(n) && n > 0);

/** Admin ou lecteur : peut regarder les stats et reçoit les rapports */
export function canView(userId: number | undefined): boolean {
  return userId === ADMIN_ID || (userId !== undefined && VIEWER_IDS.includes(userId));
}

const allowedUsers = new Set<number>(OPERATORS.map((o) => o.id));
allowedUsers.add(ADMIN_ID);
for (const id of VIEWER_IDS) allowedUsers.add(id);

const allowedGroups = new Set<number>(ALLOWED_GROUP_IDS);

/** Autorisé si l'utilisateur est whitelisté, ou si le message vient d'un groupe autorisé */
export function isAllowed(userId: number, chatId?: number): boolean {
  if (allowedUsers.has(userId)) return true;
  if (chatId !== undefined && allowedGroups.has(chatId)) return true;
  return false;
}

export function modelByKey(key: string): VoiceModel | undefined {
  return ACTIVE_MODELS.find((m) => m.key === key);
}

export function operatorName(userId: number | string): string {
  const id = Number(userId);
  if (id === ADMIN_ID) return "Admin";
  if (VIEWER_IDS.includes(id)) return "CEO";
  return OPERATORS.find((o) => o.id === id)?.name ?? String(userId);
}
