import { betterAuth } from "better-auth";
import { emailOTP } from "better-auth/plugins";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { LibsqlDialect } from "@libsql/kysely-libsql";

const BASE_URL = process.env.BASE_URL || "http://localhost:8787";
const hasGoogle = !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

// ---------- Mails (service Brevo) ----------
// Sans clé BREVO_API_KEY : en local le code s'affiche dans la console ; en ligne, « mot de passe oublié » répond qu'il est indisponible.
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(BASE_URL);
const MAIL_FROM = process.env.MAIL_FROM || "bonjour@chasse-aux-mots.fr";
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
async function envoieCode(email, code, nom) {
  if (!process.env.BREVO_API_KEY) return console.log(LOCAL ? `✉ Code pour ${email} : ${code}` : "⚠ BREVO_API_KEY manque dans .env : mail non envoyé");
  const p = (t, plus = "") => `<p style="margin:0 0 18px;${plus}">${t}</p>`;
  const htmlContent = `<html lang="fr"><body style="margin:0;padding:20px;background:#e9e6e0"><div style="max-width:440px;margin:0 auto;padding:26px 22px;border-radius:12px;background:#f3efe6;color:#26221e;font:17px/1.45 'Space Grotesk',Helvetica,Arial,sans-serif">
<div style="display:inline-block;margin-bottom:22px;padding:4px 12px;background:#e6175d;color:#ffffff;font:22px/1.3 Anton,Impact,'Arial Narrow',sans-serif;text-transform:uppercase">Chasse aux mots</div>
${p(`Bonjour ${esc(nom)},`)}${p("Voici le code pour choisir un nouveau mot de passe :", "margin-bottom:6px")}
<div style="margin:0 0 18px;font:bold 44px/1.2 Helvetica,Arial,sans-serif;letter-spacing:6px">${code}</div>
${p("Il est valable 10 minutes.")}${p("Tu n'as rien demandé ? Ignore ce mail, ton mot de passe ne change pas.", "margin:0;font-size:15px")}</div></body></html>`;
  try {
    const r = await fetch(process.env.BREVO_URL || "https://api.brevo.com/v3/smtp/email", {
      method: "POST", signal: AbortSignal.timeout(10_000),
      headers: { "api-key": process.env.BREVO_API_KEY, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ sender: { name: "Chasse aux mots", email: MAIL_FROM }, to: [{ email }], subject: `${code}, ton code Chasse aux mots`, htmlContent }),
    });
    if (!r.ok) console.error("⚠ Mail refusé par Brevo :", r.status, (await r.text()).slice(0, 300));
  } catch (e) { console.error("⚠ Mail non envoyé :", e.message); }
}
// Au plus un code par minute et cinq par heure pour une même adresse : personne ne peut inonder la boîte d'un joueur
const demandes = new Map();   // email -> dates des demandes
function tropDeDemandes(email) {
  const now = Date.now();
  for (const [k, L] of demandes) if (now - L[L.length - 1] > 3_600_000) demandes.delete(k);
  const L = (demandes.get(email) || []).filter((t) => now - t < 3_600_000);
  if (L.length >= 5 || (L.length && now - L[L.length - 1] < 55_000)) return true;
  demandes.set(email, [...L, now]);
  return false;
}

export const auth = betterAuth({
  appName: "Chasse au mot",
  baseURL: BASE_URL,
  // Mets une vraie valeur en prod : openssl rand -base64 32
  secret: process.env.AUTH_SECRET || "dev-secret-please-change-me-32chars+xx",
  database: {
    dialect: new LibsqlDialect({ url: process.env.AUTH_DB || "file:./auth.db" }),
    type: "sqlite",
  },
  trustedOrigins: [BASE_URL],
  emailAndPassword: { enabled: true, autoSignIn: true, minPasswordLength: 8, revokeSessionsOnPasswordReset: true },
  // Mot de passe oublié : un code à 6 chiffres par mail, valable 10 minutes, 3 essais
  plugins: [emailOTP({
    otpLength: 6, expiresIn: 600, allowedAttempts: 3, storeOTP: "hashed", disableSignUp: true,
    async sendVerificationOTP({ email, otp, type }, ctx) {
      if (type !== "forget-password") return;
      const u = await ctx.context.internalAdapter.findUserByEmail(email).catch(() => null);
      envoieCode(email, otp, (u && u.user.name) || "");      // sans attendre : la réponse ne dit pas si l'adresse a un compte
    },
  })],
  // Le module sait aussi connecter ou changer d'adresse avec un code : on n'en veut pas
  disabledPaths: ["/sign-in/email-otp", "/email-otp/send-verification-otp", "/email-otp/check-verification-otp", "/email-otp/verify-email",
    "/email-otp/request-email-change", "/email-otp/change-email", "/forget-password/email-otp"],
  hooks: { before: createAuthMiddleware(async (ctx) => {
    if (ctx.path !== "/email-otp/request-password-reset") return;
    if (!process.env.BREVO_API_KEY && !LOCAL) throw new APIError("SERVICE_UNAVAILABLE", { code: "MAIL_INDISPONIBLE", message: "mail indisponible" });
    if (tropDeDemandes(String((ctx.body && ctx.body.email) || "").trim().toLowerCase())) throw new APIError("TOO_MANY_REQUESTS", { code: "ATTENDS", message: "trop de demandes" });
  }) },
  socialProviders: hasGoogle ? {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    },
  } : {},
  // "Rester connecté" : session de 30 jours, prolongée à chaque jour d'activité
  session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
});
