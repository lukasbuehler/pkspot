/**
 * Account emails about age decisions: a suspension (declared or reported
 * under 13), one reminder 7 days before deletion, the deletion, the end of a
 * suspension, and 18+ features turned off by a residence lock.
 *
 * They are service messages about the account itself, so they are sent even
 * when notifications are off, and there is no setting to stop them. They go
 * only to a verified login email. They are plain text: no tracking, no
 * marketing, and no link other than the in-app account page (data download
 * and deletion). Under-13 notices are written neutrally, so they work for
 * whoever reads them, and give parents a data-rights contact; PK Spot does
 * not review ages by hand. Nothing here stores the address.
 */

export type AgeEmailKind =
  | "held_declared"
  | "held_platform"
  | "deletion_reminder"
  | "deleted"
  | "lifted"
  | "adult_features_off";

export type AgeEmailLanguage = "en" | "de" | "fr" | "it" | "es" | "nl";

export const AGE_EMAIL_SENDER = "PK Spot <support@pkspot.app>";
export const AGE_EMAIL_REPLY_TO = "support@pkspot.app";
/** One reminder this long before deletion; legal advice was not more. */
export const AGE_DELETION_REMINDER_MS = 7 * 24 * 60 * 60 * 1000;

export interface AgeEmailInput {
  kind: AgeEmailKind;
  /** Verified login email. */
  to: string;
  locale?: string;
  /** Display name, shown so a parent knows which account this is. */
  name?: string;
  deletionDueMs?: number;
  /** Who reported under 13, for `held_platform`. */
  store?: "Apple" | "Google Play";
  timeZone?: string;
}

export interface AgeEmail {
  from: string;
  to: string[];
  reply_to: string;
  subject: string;
  text: string;
}

interface Copy {
  opening(name: string | undefined): string;
  subjects: Record<AgeEmailKind, string>;
  heldDeclared(date: string): string;
  heldPlatform(store: string, date: string): string;
  reminder(date: string): string;
  options(url: string): string;
  parent: string;
  deleted: string;
  lifted: string;
  adultFeaturesOff: string;
  footer: string;
}

const COPY: Record<AgeEmailLanguage, Copy> = {
  en: {
    opening: (name) => name ?
      `This is about the PK Spot account "${name}".` :
      "This is about your PK Spot account.",
    subjects: {
      held_declared: "Your PK Spot account is suspended",
      held_platform: "Your PK Spot account is suspended",
      deletion_reminder: "Your PK Spot account will be deleted in 7 days",
      deleted: "Your PK Spot account was deleted",
      lifted: "Your PK Spot account is active again",
      adult_features_off: "18+ features are off on your PK Spot account",
    },
    heldDeclared: (date) =>
      "The person using it said they are under 13. PK Spot is for people " +
      "aged 13 and over, so the account is suspended and will be deleted " +
      `on ${date}.`,
    heldPlatform: (store, date) =>
      `${store} reports that this account belongs to someone under 13. ` +
      "PK Spot is for people aged 13 and over, so the account is suspended " +
      `and will be deleted on ${date}. If ${store} reports a different age ` +
      "before then, the suspension ends.",
    reminder: (date) =>
      `The account is suspended and will be deleted on ${date}, in 7 days.`,
    options: (url) =>
      `You can download its data or delete it now in the app: ${url}`,
    parent:
      "If you are a parent or guardian, you can contact us at " +
      "support@pkspot.app to see this account's data or have it deleted " +
      "sooner.",
    deleted:
      "The account was deleted today, as announced. This is the last email " +
      "about it.",
    lifted:
      "The suspension has ended and the account will not be deleted. Its " +
      "profile stays private until it is changed in the app.",
    adultFeaturesOff:
      "Public profiles and other 18+ features are now off for this " +
      "account, because they need a checked age where you live. The " +
      "profile is private now; everything else stays as it is. You can see " +
      "the details and your options in the app under Settings.",
    footer:
      "This message is about the account itself, so it is sent even if " +
      "notifications are off.",
  },
  de: {
    opening: (name) => name ?
      `Es geht um das PK Spot-Konto „${name}“.` :
      "Es geht um dein PK Spot-Konto.",
    subjects: {
      held_declared: "Dein PK Spot-Konto ist gesperrt",
      held_platform: "Dein PK Spot-Konto ist gesperrt",
      deletion_reminder: "Dein PK Spot-Konto wird in 7 Tagen gelöscht",
      deleted: "Dein PK Spot-Konto wurde gelöscht",
      lifted: "Dein PK Spot-Konto ist wieder aktiv",
      adult_features_off: "Funktionen ab 18 sind für dein PK Spot-Konto aus",
    },
    heldDeclared: (date) =>
      "Die Person, die es nutzt, hat angegeben, unter 13 zu sein. PK Spot " +
      "ist für Personen ab 13 Jahren, deshalb ist das Konto gesperrt und " +
      `wird am ${date} gelöscht.`,
    heldPlatform: (store, date) =>
      `${store} meldet, dass dieses Konto einer Person unter 13 gehört. ` +
      "PK Spot ist für Personen ab 13 Jahren, deshalb ist das Konto " +
      `gesperrt und wird am ${date} gelöscht. Meldet ${store} vorher ein ` +
      "anderes Alter, endet die Sperre.",
    reminder: (date) =>
      `Das Konto ist gesperrt und wird am ${date} gelöscht, also in 7 Tagen.`,
    options: (url) =>
      "Du kannst seine Daten herunterladen oder es jetzt in der App " +
      `löschen: ${url}`,
    parent:
      "Wenn du ein Elternteil oder eine erziehungsberechtigte Person bist, " +
      "kannst du uns unter support@pkspot.app schreiben, um die Daten " +
      "dieses Kontos einzusehen oder es früher löschen zu lassen.",
    deleted:
      "Das Konto wurde heute wie angekündigt gelöscht. Dies ist die letzte " +
      "E-Mail dazu.",
    lifted:
      "Die Sperre ist aufgehoben, das Konto wird nicht gelöscht. Das Profil " +
      "bleibt privat, bis es in der App geändert wird.",
    adultFeaturesOff:
      "Öffentliche Profile und andere Funktionen ab 18 sind für dieses " +
      "Konto jetzt aus, weil sie dort, wo du lebst, ein geprüftes Alter " +
      "brauchen. Das Profil ist jetzt privat, alles andere bleibt, wie es " +
      "ist. Details und deine Möglichkeiten findest du in der App unter " +
      "Einstellungen.",
    footer:
      "Diese Nachricht betrifft das Konto selbst und wird deshalb auch " +
      "gesendet, wenn Benachrichtigungen aus sind.",
  },
  fr: {
    opening: (name) => name ?
      `Ce message concerne le compte PK Spot « ${name} ».` :
      "Ce message concerne ton compte PK Spot.",
    subjects: {
      held_declared: "Ton compte PK Spot est suspendu",
      held_platform: "Ton compte PK Spot est suspendu",
      deletion_reminder: "Ton compte PK Spot sera supprimé dans 7 jours",
      deleted: "Ton compte PK Spot a été supprimé",
      lifted: "Ton compte PK Spot est de nouveau actif",
      adult_features_off:
        "Les fonctions 18+ sont désactivées sur ton compte PK Spot",
    },
    heldDeclared: (date) =>
      "La personne qui l’utilise a indiqué avoir moins de 13 ans. PK Spot " +
      "est destiné aux personnes de 13 ans et plus : le compte est donc " +
      `suspendu et sera supprimé le ${date}.`,
    heldPlatform: (store, date) =>
      `${store} indique que ce compte appartient à une personne de moins ` +
      "de 13 ans. PK Spot est destiné aux personnes de 13 ans et plus : le " +
      `compte est donc suspendu et sera supprimé le ${date}. Si ${store} ` +
      "indique un autre âge d’ici là, la suspension prend fin.",
    reminder: (date) =>
      `Le compte est suspendu et sera supprimé le ${date}, dans 7 jours.`,
    options: (url) =>
      "Tu peux télécharger ses données ou le supprimer dès maintenant dans " +
      `l’app : ${url}`,
    parent:
      "Si tu es un parent ou un tuteur, tu peux nous écrire à " +
      "support@pkspot.app pour consulter les données de ce compte ou le " +
      "faire supprimer plus tôt.",
    deleted:
      "Le compte a été supprimé aujourd’hui, comme annoncé. C’est le " +
      "dernier e-mail à ce sujet.",
    lifted:
      "La suspension a pris fin et le compte ne sera pas supprimé. Son " +
      "profil reste privé jusqu’à ce qu’il soit modifié dans l’app.",
    adultFeaturesOff:
      "Les profils publics et les autres fonctions réservées aux 18 ans et " +
      "plus sont désormais désactivés pour ce compte, car là où tu vis, ils " +
      "nécessitent un âge vérifié. Le profil est maintenant privé ; tout le " +
      "reste ne change pas. Tu trouveras les détails et tes options dans " +
      "l’app, sous Paramètres.",
    footer:
      "Ce message concerne le compte lui-même : il est donc envoyé même si " +
      "les notifications sont désactivées.",
  },
  it: {
    opening: (name) => name ?
      `Questo messaggio riguarda l’account PK Spot «${name}».` :
      "Questo messaggio riguarda il tuo account PK Spot.",
    subjects: {
      held_declared: "Il tuo account PK Spot è sospeso",
      held_platform: "Il tuo account PK Spot è sospeso",
      deletion_reminder: "Il tuo account PK Spot verrà eliminato tra 7 giorni",
      deleted: "Il tuo account PK Spot è stato eliminato",
      lifted: "Il tuo account PK Spot è di nuovo attivo",
      adult_features_off:
        "Le funzioni 18+ sono disattivate sul tuo account PK Spot",
    },
    heldDeclared: (date) =>
      "La persona che lo usa ha indicato di avere meno di 13 anni. PK Spot " +
      "è per persone dai 13 anni in su, quindi l’account è sospeso e verrà " +
      `eliminato il ${date}.`,
    heldPlatform: (store, date) =>
      `${store} indica che questo account appartiene a una persona sotto i ` +
      "13 anni. PK Spot è per persone dai 13 anni in su, quindi l’account è " +
      `sospeso e verrà eliminato il ${date}. Se ${store} indica un’altra ` +
      "età prima di allora, la sospensione termina.",
    reminder: (date) =>
      `L’account è sospeso e verrà eliminato il ${date}, tra 7 giorni.`,
    options: (url) =>
      `Puoi scaricare i suoi dati o eliminarlo subito nell’app: ${url}`,
    parent:
      "Se sei un genitore o un tutore, puoi scriverci a support@pkspot.app " +
      "per vedere i dati di questo account o farlo eliminare prima.",
    deleted:
      "L’account è stato eliminato oggi, come annunciato. Questa è l’ultima " +
      "email al riguardo.",
    lifted:
      "La sospensione è terminata e l’account non verrà eliminato. Il " +
      "profilo resta privato finché non viene modificato nell’app.",
    adultFeaturesOff:
      "I profili pubblici e le altre funzioni per maggiorenni sono ora " +
      "disattivati per questo account, perché dove vivi richiedono un’età " +
      "verificata. Il profilo ora è privato; tutto il resto resta com’è. " +
      "Trovi i dettagli e le tue opzioni nell’app, in Impostazioni.",
    footer:
      "Questo messaggio riguarda l’account stesso, quindi viene inviato " +
      "anche se le notifiche sono disattivate.",
  },
  es: {
    opening: (name) => name ?
      `Este mensaje trata sobre la cuenta de PK Spot «${name}».` :
      "Este mensaje trata sobre tu cuenta de PK Spot.",
    subjects: {
      held_declared: "Tu cuenta de PK Spot está suspendida",
      held_platform: "Tu cuenta de PK Spot está suspendida",
      deletion_reminder: "Tu cuenta de PK Spot se eliminará en 7 días",
      deleted: "Tu cuenta de PK Spot se ha eliminado",
      lifted: "Tu cuenta de PK Spot vuelve a estar activa",
      adult_features_off:
        "Las funciones para mayores de 18 están desactivadas en tu cuenta " +
        "de PK Spot",
    },
    heldDeclared: (date) =>
      "La persona que la usa indicó que tiene menos de 13 años. PK Spot es " +
      "para personas de 13 años o más, así que la cuenta está suspendida y " +
      `se eliminará el ${date}.`,
    heldPlatform: (store, date) =>
      `${store} indica que esta cuenta pertenece a una persona menor de 13 ` +
      "años. PK Spot es para personas de 13 años o más, así que la cuenta " +
      `está suspendida y se eliminará el ${date}. Si ${store} indica otra ` +
      "edad antes, la suspensión termina.",
    reminder: (date) =>
      `La cuenta está suspendida y se eliminará el ${date}, dentro de 7 días.`,
    options: (url) =>
      `Puedes descargar sus datos o eliminarla ahora en la app: ${url}`,
    parent:
      "Si eres madre, padre o tutor, puedes escribirnos a " +
      "support@pkspot.app para ver los datos de esta cuenta o hacer que se " +
      "elimine antes.",
    deleted:
      "La cuenta se eliminó hoy, como se anunció. Este es el último correo " +
      "sobre ella.",
    lifted:
      "La suspensión ha terminado y la cuenta no se eliminará. El perfil " +
      "sigue siendo privado hasta que se cambie en la app.",
    adultFeaturesOff:
      "Los perfiles públicos y otras funciones para mayores de 18 años " +
      "están desactivados ahora para esta cuenta, porque donde vives " +
      "requieren una edad comprobada. El perfil ahora es privado; todo lo " +
      "demás sigue igual. Puedes ver los detalles y tus opciones en la app, " +
      "en Ajustes.",
    footer:
      "Este mensaje trata sobre la cuenta en sí, por eso se envía aunque " +
      "las notificaciones estén desactivadas.",
  },
  nl: {
    opening: (name) => name ?
      `Dit bericht gaat over het PK Spot-account "${name}".` :
      "Dit bericht gaat over je PK Spot-account.",
    subjects: {
      held_declared: "Je PK Spot-account is geschorst",
      held_platform: "Je PK Spot-account is geschorst",
      deletion_reminder: "Je PK Spot-account wordt over 7 dagen verwijderd",
      deleted: "Je PK Spot-account is verwijderd",
      lifted: "Je PK Spot-account is weer actief",
      adult_features_off: "18+-functies staan uit voor je PK Spot-account",
    },
    heldDeclared: (date) =>
      "De persoon die het gebruikt, heeft aangegeven jonger dan 13 te " +
      "zijn. PK Spot is voor mensen vanaf 13 jaar, daarom is het account " +
      `geschorst en wordt het op ${date} verwijderd.`,
    heldPlatform: (store, date) =>
      `${store} geeft aan dat dit account van iemand onder de 13 is. ` +
      "PK Spot is voor mensen vanaf 13 jaar, daarom is het account " +
      `geschorst en wordt het op ${date} verwijderd. Als ${store} daarvoor ` +
      "een andere leeftijd doorgeeft, eindigt de schorsing.",
    reminder: (date) =>
      `Het account is geschorst en wordt op ${date} verwijderd, over 7 dagen.`,
    options: (url) =>
      "Je kunt de gegevens downloaden of het account nu in de app " +
      `verwijderen: ${url}`,
    parent:
      "Ben je ouder of voogd? Dan kun je ons mailen via support@pkspot.app " +
      "om de gegevens van dit account in te zien of het eerder te laten " +
      "verwijderen.",
    deleted:
      "Het account is vandaag verwijderd, zoals aangekondigd. Dit is de " +
      "laatste e-mail hierover.",
    lifted:
      "De schorsing is opgeheven en het account wordt niet verwijderd. Het " +
      "profiel blijft privé tot het in de app wordt gewijzigd.",
    adultFeaturesOff:
      "Openbare profielen en andere 18+-functies staan nu uit voor dit " +
      "account, omdat ze waar je woont een gecontroleerde leeftijd " +
      "vereisen. Het profiel is nu privé; al het andere blijft zoals het " +
      "is. De details en je opties vind je in de app onder Instellingen.",
    footer:
      "Dit bericht gaat over het account zelf en wordt daarom ook " +
      "verstuurd als meldingen uit staan.",
  },
};

/**
 * The language for an email: the stored app language, else English.
 * @param {string|undefined} locale Stored `ui_locale` or a device locale.
 * @return {AgeEmailLanguage} Supported language.
 */
export function ageEmailLanguage(locale: string | undefined): AgeEmailLanguage {
  const language = (locale ?? "").split(/[-_]/)[0].toLowerCase();
  return language in COPY ? language as AgeEmailLanguage : "en";
}

/**
 * Only a verified login email gets these. An unverified address may be a
 * typo, and the email would tell a stranger about the account.
 * @param {object|undefined} account Auth record fields.
 * @return {string|undefined} Address to use.
 */
export function ageEmailRecipient(
  account: {email?: string; emailVerified?: boolean} | undefined,
): string | undefined {
  const email = account?.email?.trim();
  if (!email || account?.emailVerified !== true) return undefined;
  if (/[\s,;<>]/.test(email) || !/^[^@]+@[^@]+\.[^@]+$/.test(email)) {
    return undefined;
  }
  return email;
}

function formatDate(ms: number, language: AgeEmailLanguage, timeZone?: string): string {
  const options: Intl.DateTimeFormatOptions = {dateStyle: "long"};
  try {
    return new Intl.DateTimeFormat(language, {...options, timeZone: timeZone || "UTC"})
      .format(ms);
  } catch {
    return new Intl.DateTimeFormat(language, {...options, timeZone: "UTC"})
      .format(ms);
  }
}

/** One line, so a display name cannot add lines or look like a header. */
function cleanName(name: string | undefined): string | undefined {
  const value = name?.replace(/[\r\n\t]+/g, " ").trim().slice(0, 80);
  return value || undefined;
}

/**
 * Builds one age email, or null when it cannot be sent correctly (no date
 * for a notice that needs one).
 * @param {AgeEmailInput} input What to send and to whom.
 * @return {AgeEmail|null} Email for the provider.
 */
export function buildAgeAccountEmail(input: AgeEmailInput): AgeEmail | null {
  const language = ageEmailLanguage(input.locale);
  const copy = COPY[language];
  const needsDate = input.kind === "held_declared" ||
    input.kind === "held_platform" || input.kind === "deletion_reminder";
  if (needsDate && input.deletionDueMs === undefined) return null;
  const date = input.deletionDueMs === undefined ?
    "" :
    formatDate(input.deletionDueMs, language, input.timeZone);
  const accountUrl = `https://pkspot.app/${language}/settings/account`;

  const paragraphs = [copy.opening(cleanName(input.name))];
  switch (input.kind) {
  case "held_declared":
    paragraphs.push(copy.heldDeclared(date), copy.options(accountUrl), copy.parent);
    break;
  case "held_platform":
    paragraphs.push(
      copy.heldPlatform(input.store ?? "Apple", date),
      copy.options(accountUrl),
      copy.parent,
    );
    break;
  case "deletion_reminder":
    paragraphs.push(copy.reminder(date), copy.options(accountUrl), copy.parent);
    break;
  case "deleted":
    paragraphs.push(copy.deleted);
    break;
  case "lifted":
    paragraphs.push(copy.lifted);
    break;
  case "adult_features_off":
    paragraphs.push(copy.adultFeaturesOff);
    break;
  }
  paragraphs.push(copy.footer, "PK Spot");
  return {
    from: AGE_EMAIL_SENDER,
    to: [input.to],
    reply_to: AGE_EMAIL_REPLY_TO,
    subject: copy.subjects[input.kind],
    text: paragraphs.join("\n\n"),
  };
}

interface AgeNoticeState {
  deletion_due_raw_ms?: number;
  deletion_reason?: string;
  age_eligibility?: {adult_features?: string};
}

/**
 * Which email a change to `user_age/{uid}` calls for, if any. A deleted
 * document sends nothing here: the deletion email goes out from the job
 * that deletes the account, while the address is still known.
 * @param {object|undefined} before Previous document.
 * @param {object|undefined} after New document.
 * @return {AgeEmailKind|null} Email to send.
 */
export function ageNoticeKind(
  before: AgeNoticeState | undefined,
  after: AgeNoticeState | undefined,
): AgeEmailKind | null {
  if (!after) return null;
  const wasHeld = before?.deletion_due_raw_ms !== undefined;
  const isHeld = after.deletion_due_raw_ms !== undefined;
  if (!wasHeld && isHeld) {
    return after.deletion_reason === "platform_under_13" ?
      "held_platform" :
      "held_declared";
  }
  if (wasHeld && !isHeld) return "lifted";
  if (
    !isHeld &&
    before?.age_eligibility?.adult_features === "allowed" &&
    after.age_eligibility?.adult_features === "suspended"
  ) {
    return "adult_features_off";
  }
  return null;
}
