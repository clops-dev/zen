/**
 * Public pages under /nezcode: installation, documentation, support, privacy and
 * terms, in French and English. They work without JavaScript and without an
 * account. The address, the seller and the version live in ../lib.
 *
 * The privacy page describes what the code really does. Change it with the code.
 */
import { Hono, type Context } from "hono"
import { layoutHtml, escape, LOGO, themeButton } from "../lib/html"
import { langOf, type Lang } from "../lib/mailer"
import { DEFAULT_MODEL, HOME, NAME, PORTAL, SELLER_NAME, SUPPORT_EMAIL } from "../lib/brand"
import { TERMS_VERSION } from "../lib/terms"

export const pages = new Hono()

type Slug = "docs" | "cli" | "extension" | "support" | "privacy" | "terms"
interface Page { title: string; body: string }

const code = (text: string) => `<pre class="code">${escape(text)}</pre>`
const mail = `<a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>`
const link = (slug: Slug, text: string) => `<a href="${PORTAL}/${slug}">${escape(text)}</a>`
const list = (...items: string[]) => `<ul>${items.map((item) => `<li>${item}</li>`).join("")}</ul>`
const steps = (...items: string[]) => `<ol>${items.map((item) => `<li>${item}</li>`).join("")}</ol>`
const table = (head: string[], ...rows: string[][]) =>
  `<div class="scroll"><table><thead><tr>${head.map((cell) => `<th>${cell}</th>`).join("")}</tr></thead><tbody>${rows
    .map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
const draft = (lang: Lang) => `<p class="draft"><strong>${lang === "fr" ? "Projet, à faire relire par un juriste." : "Draft, needs legal review."}</strong> ${
  lang === "fr" ? "Les points marqués [TO CONFIRM] ne sont pas encore décidés." : "Points marked [TO CONFIRM] are not decided yet."}</p>`

const INSTALL = "npm install -g @nezcode/cli"
const EDITOR = "code --install-extension nezcode.nezcode"

const EN: Record<Slug, Page> = {
  docs: {
    title: "Documentation",
    body: `
<p>${NAME} is an AI assistant that reads your project, edits files and runs commands with your permission. It works in your terminal and in VS Code, with the same account and the same credits.</p>
<h2>Start</h2>
${list(`${link("extension", "Install the VS Code extension")}`, `${link("cli", "Install the command line")}`)}
<h2>How it asks before it acts</h2>
<p>${NAME} shows you what it wants to change or run, and waits for your answer. You can allow an action once, allow it always, or refuse it. You can also turn on automatic approval: the assistant then acts without asking, so use it only in a project that you can restore.</p>
<h2>Agents</h2>
${table(["Agent", "What it does"],
  ["Code", "Writes and edits code, runs commands. The default."],
  ["Plan", "Studies the project and writes a plan. Does not edit your code."],
  ["Ask", "Answers questions about the project. Does not edit files."],
  ["Debug", "Looks for the cause of a problem, then fixes it."])}
<h2>Models</h2>
<p>You use one model name, <code>${DEFAULT_MODEL}</code>. The service picks a model for each request. There is nothing to configure.</p>
<h2>Credits</h2>
<p>A new account starts with a free trial. After it, buy a pack from your account. Each answer uses credits, according to the amount of text sent and received. Your balance is in the extension, in <code>nezcode</code> and in <a href="${HOME}">your account</a>.</p>
<h2>Settings and project instructions</h2>
${table(["File", "Purpose"],
  ["<code>~/.config/nezcode/nezcode.json</code>", "Your settings, for every project"],
  ["<code>nezcode.json</code> or <code>.nezcode/nezcode.json</code>", "Settings of one project"],
  ["<code>AGENTS.md</code>", "Instructions the assistant reads in this project: commands, conventions, things to avoid"])}
<h2>Common problems</h2>
${table(["You see", "Do this"],
  ["Your session is no longer valid", "Sign in again: <code>nezcode login</code>, or the Sign in button of the extension"],
  ["Not enough credits", `<a href="${PORTAL}/app/credits">Buy credits</a>, then send your message again`],
  ["Confirm your email address", "Open the link in the email we sent you. Look in the spam folder too"],
  ["The service cannot be reached", "Check your connection. A company network can block the address of the service"])}
<p>Still stuck? ${link("support", "Contact us")}.</p>`,
  },
  cli: {
    title: "Install the command line",
    body: `
<p>You need Windows on an x64 computer and <a href="https://nodejs.org/en/download">Node.js</a>, which includes npm.</p>
<h2>1. Install</h2>${code(INSTALL)}
<h2>2. Sign in</h2><p>Your browser opens and asks you to approve this computer.</p>${code("nezcode login")}
<h2>3. Open your project</h2>${code("cd path/to/your/project\nnezcode")}
<p>Type what you want in plain words, then press Enter.</p>
<h2>Useful commands</h2>
${table(["Command", "What it does"],
  ["<code>nezcode</code>", "Opens the assistant in the current folder"],
  ["<code>nezcode --continue</code>", "Continues the last conversation"],
  ["<code>nezcode run \"explain this project\"</code>", "Answers once and exits, for scripts"],
  ["<code>nezcode session list</code>", "Lists your conversations"],
  ["<code>nezcode upgrade</code>", "Installs the latest version"],
  ["<code>nezcode logout</code>", "Signs this computer out"],
  ["<code>nezcode uninstall</code>", "Removes the program and, if you agree, its files"],
  ["<code>nezcode help</code>", "Shows every command"])}`,
  },
  extension: {
    title: "Install the VS Code extension",
    body: `
<p>You need Windows on an x64 computer and Visual Studio Code. The extension includes everything it needs: do not install the command line for it.</p>
<img class="shot" src="${PORTAL}/brand/screenshot-code.png" width="1805" height="1023" alt="${NAME} in the side bar of VS Code, next to the file it has just corrected">
<h2>1. Install</h2>
<p>In VS Code, open Extensions, search for <strong>${NAME}</strong> and check that the publisher is <code>nezcode</code>. Or run:</p>${code(EDITOR)}
<h2>2. Sign in</h2><p>Open ${NAME} from the bar on the side, select Sign in, then approve this computer in your browser.</p>
<h2>3. Ask</h2><p>Open a folder and describe a change. Review the edits, then keep them or undo them.</p>
<h2>Good to know</h2>
${list("Add a file to your question with <code>@</code>, and use a command with <code>/</code>.",
  "Select code, right-click it and choose Explain Code, Fix Code or Improve Code.",
  "The Agent Manager runs several tasks at the same time, each in its own copy of the project. It needs Git.",
  `${NAME} can be installed next to other assistants. It has its own settings, commands and folders.`)}
<h2>Remove it</h2><p>Uninstall it from Extensions. Your conversations and settings stay on your computer until you delete them.</p>`,
  },
  support: {
    title: "Support",
    body: `
<p>Write to ${mail}, in French, Arabic or English. Never send your password or an API key.</p>
<h2>What helps us answer</h2>
${list("The email address of your account",
  "The version: <code>nezcode --version</code>, or the About page of the extension's settings",
  "The message you see, and what you did just before",
  "The reference of the request, if the message shows one",
  "For a payment: the date, the amount and the reference of your transfer")}
<h2>First, try this</h2>
<p>The ${link("docs", "documentation")} has the most common problems and their solution.</p>
<h2>Security problem</h2><p>Write to the same address with the word “security” in the subject. Do not publish the problem before we have answered.</p>`,
  },
  privacy: {
    title: "Privacy",
    body: `${draft("en")}
<p>${SELLER_NAME} runs ${NAME}. This page says what the program and the service send, to whom, and what is kept. Contact: ${mail}.</p>
<h2>On your computer</h2>
<p>Your conversations, settings and sign-in key are stored in files on your computer. We cannot read them. They stay until you delete them.</p>
<h2>What is sent when you use the assistant</h2>
${table(["Sent", "To", "Why"],
  ["Your messages, and the parts of your project the assistant reads: file contents, folder names, results of commands, instruction files", "Our service, which passes them to an AI model provider", "To produce the answer"],
  ["The words of a web search, when the assistant searches", "Exa (<code>mcp.exa.ai</code>) or Parallel (<code>search.parallel.ai</code>)", "To find pages"],
  ["The address of a page, when the assistant reads one", "The website concerned", "To read the page"],
  ["Requests without any personal content", "<code>models.dev</code>, <code>registry.npmjs.org</code>, <code>github.com</code>", "Model list, updates, search tool"])}
<p>Do not give the assistant secrets. It can read a file that contains some, if you allow it.</p>
<p>AI model providers that receive the requests: [TO CONFIRM: names, countries, and whether they keep the requests or use them for training].</p>
<p>The programs have no analytics and no advertising. MCP servers and plugins that you add yourself receive what you let them receive.</p>
<h2>What our service keeps</h2>
${table(["Data", "Kept"],
  ["Text of your messages and answers", "Not stored in our database. It passes through memory to produce the answer."],
  ["Each request: date, IP address, model, number of tokens, cost, result, and a one-way fingerprint of the text", "With your account. No automatic deletion yet [TO CONFIRM: period]"],
  ["Account: email, language, version of the terms you accepted, and your password as a one-way hash. With Google: your Google identifier and the address of your picture", "Until the account is deleted"],
  ["Purchases: amount, date, reference of the payment", "[TO CONFIRM: period required by accounting law]"],
  ["Devices and sessions: key as a one-way hash, name, last use", "With your account. A browser session ends after 30 days"],
  ["Protection of the free trial: one-way fingerprints of the IP address, the browser and the device", "No automatic deletion yet [TO CONFIRM: 90 days planned]. A fingerprint of the address stays after deletion, so that the trial is given once"],
  ["Security log: account actions such as a sign-in or a new key, with the date, the email and the IP address", "No automatic deletion yet [TO CONFIRM: period]. It stays after the account is deleted"],
  ["Technical logs: date, IP address, address of the page, account identifier, result, error, without the text of your messages", "[TO CONFIRM: period of the host]"],
  ["Backups", "14 days on the server [TO CONFIRM: other copies]"])}
<h2>Other companies involved</h2>
${list("Hosting of the service and the database: [TO CONFIRM]",
  "Resend, to send our emails: your address and the text of the email",
  "Google, only if you sign in with Google. Our website also loads its font from Google, which receives your IP address",
  "Have I Been Pwned, to refuse leaked passwords: it receives the first 5 characters of a fingerprint, never your password",
  "Cloudflare Turnstile, if the protection against robots is on: [TO CONFIRM]")}
<h2>Your rights</h2>
<p>You can ask for a copy of your data, its correction or its deletion at ${mail}. Write from the address of your account. We delete accounts by hand: your account, keys and usage are then removed, except what the law makes us keep and the fingerprints described above. Time to answer: [TO CONFIRM]. Applicable law and authority: [TO CONFIRM: Tunisian law on personal data, INPDP].</p>
<h2>Cookies</h2><p>One cookie keeps you signed in. Short ones protect the sign-in forms. No advertising or tracking cookie.</p>`,
  },
  terms: {
    title: "Terms of service",
    body: `${draft("en")}
<p>Version ${TERMS_VERSION}. These terms are between you and ${SELLER_NAME}, who sells ${NAME}. Contact: ${mail}.</p>
<h2>The service</h2>
<p>${NAME} is an AI assistant for software development: programs that you install, and an online service that answers them. The service uses models of other companies and can change model without notice.</p>
<h2>Your account</h2>
${list("You need a valid email address. One person, one free trial.",
  "Keep your password and your keys private. You are responsible for what is done with them. Revoke a key you have lost from your account.",
  "Minimum age: [TO CONFIRM].")}
<h2>Credits and payment</h2>
${list("Use consumes credits, at the prices in force when the request is made. The packs and their prices are shown before you buy.",
  "A purchase is confirmed by hand, once your payment is received. You get an email either way. Usual time: [TO CONFIRM].",
  "Credits are for this service only. They are not money and cannot be transferred.",
  "Expiry of credits: none in the program today [TO CONFIRM]. Refunds and right of withdrawal: [TO CONFIRM].",
  "Taxes and invoices: [TO CONFIRM].")}
<h2>Your content</h2>
<p>Your code and your messages stay yours. You allow us to process them, and to pass them to the companies listed on the ${link("privacy", "privacy page")}, to produce the answers. Do not send content that you are not allowed to share.</p>
<h2>Check the answers</h2>
<p>AI makes mistakes. An answer or a change can be wrong, incomplete or unsafe. You decide what the assistant may do on your computer. Review its work, and keep a copy of your project.</p>
<h2>Not allowed</h2>
${list("Breaking the law, or harming other people or systems", "Going around the limits, the credits or the free trial", "Reselling access to the service without our written agreement", "Overloading or attacking the service")}
<h2>Suspension and end</h2>
<p>We can limit or suspend an account in case of abuse. You can stop at any time and ask for the deletion of your account. What happens to remaining credits: [TO CONFIRM].</p>
<h2>Availability and liability</h2><p>We do our best to keep the service working, without a guarantee that it is always available. Limits of liability: [TO CONFIRM].</p>
<h2>Open-source software</h2>
<p>${NAME} is based on the open-source projects Kilo Code and OpenCode, under the MIT licence. It is not affiliated with them. The licences come with the programs, in the file <code>THIRD_PARTY_NOTICES.txt</code>.</p>
<h2>Changes, law and disputes</h2><p>We ask you to accept a new version that changes your rights or duties. Applicable law and court: [TO CONFIRM].</p>`,
  },
}

const FR: Record<Slug, Page> = {
  docs: {
    title: "Documentation",
    body: `
<p>${NAME} est un assistant IA qui lit votre projet, modifie des fichiers et lance des commandes avec votre accord. Il fonctionne dans votre terminal et dans VS Code, avec le même compte et les mêmes crédits.</p>
<h2>Commencer</h2>
${list(`${link("extension", "Installer l'extension VS Code")}`, `${link("cli", "Installer la ligne de commande")}`)}
<h2>Il demande avant d'agir</h2>
<p>${NAME} montre ce qu'il veut modifier ou lancer et attend votre réponse. Vous pouvez autoriser une fois, autoriser toujours ou refuser. Vous pouvez aussi activer l'approbation automatique : l'assistant agit alors sans demander. Réservez-la à un projet que vous pouvez restaurer.</p>
<h2>Agents</h2>
${table(["Agent", "Rôle"],
  ["Code", "Écrit et modifie du code, lance des commandes. Agent par défaut."],
  ["Plan", "Étudie le projet et rédige un plan. Ne modifie pas votre code."],
  ["Ask", "Répond aux questions sur le projet. Ne modifie aucun fichier."],
  ["Debug", "Cherche la cause d'un problème, puis le corrige."])}
<h2>Modèles</h2>
<p>Vous utilisez un seul nom de modèle, <code>${DEFAULT_MODEL}</code>. Le service choisit un modèle pour chaque demande. Il n'y a rien à configurer.</p>
<h2>Crédits</h2>
<p>Un nouveau compte commence par un essai gratuit. Ensuite, achetez un pack depuis votre compte. Chaque réponse consomme des crédits, selon la quantité de texte envoyée et reçue. Votre solde est visible dans l'extension, dans <code>nezcode</code> et dans <a href="${HOME}">votre compte</a>.</p>
<h2>Réglages et consignes du projet</h2>
${table(["Fichier", "Usage"],
  ["<code>~/.config/nezcode/nezcode.json</code>", "Vos réglages, pour tous les projets"],
  ["<code>nezcode.json</code> ou <code>.nezcode/nezcode.json</code>", "Les réglages d'un projet"],
  ["<code>AGENTS.md</code>", "Les consignes que l'assistant lit dans ce projet : commandes, conventions, choses à éviter"])}
<h2>Problèmes courants</h2>
${table(["Vous voyez", "Que faire"],
  ["Votre session n'est plus valide", "Reconnectez-vous : <code>nezcode login</code>, ou le bouton de connexion de l'extension"],
  ["Crédits insuffisants", `<a href="${PORTAL}/app/credits">Achetez des crédits</a>, puis renvoyez votre message`],
  ["Confirmez votre adresse email", "Ouvrez le lien reçu par email. Regardez aussi dans les indésirables"],
  ["Le service est injoignable", "Vérifiez votre connexion. Un réseau d'entreprise peut bloquer l'adresse du service"])}
<p>Toujours bloqué ? ${link("support", "Contactez-nous")}.</p>`,
  },
  cli: {
    title: "Installer la ligne de commande",
    body: `
<p>Il faut Windows sur un ordinateur x64 et <a href="https://nodejs.org/fr/download">Node.js</a>, qui contient npm.</p>
<h2>1. Installer</h2>${code(INSTALL)}
<h2>2. Se connecter</h2><p>Votre navigateur s'ouvre et vous demande d'autoriser cet ordinateur.</p>${code("nezcode login")}
<h2>3. Ouvrir votre projet</h2>${code("cd chemin/vers/votre/projet\nnezcode")}
<p>Écrivez ce que vous voulez avec vos mots, puis appuyez sur Entrée.</p>
<h2>Commandes utiles</h2>
${table(["Commande", "Rôle"],
  ["<code>nezcode</code>", "Ouvre l'assistant dans le dossier courant"],
  ["<code>nezcode --continue</code>", "Reprend la dernière conversation"],
  ["<code>nezcode run \"explique ce projet\"</code>", "Répond une fois et se termine, pour les scripts"],
  ["<code>nezcode session list</code>", "Liste vos conversations"],
  ["<code>nezcode upgrade</code>", "Installe la dernière version"],
  ["<code>nezcode logout</code>", "Déconnecte cet ordinateur"],
  ["<code>nezcode uninstall</code>", "Supprime le programme et, si vous l'acceptez, ses fichiers"],
  ["<code>nezcode help</code>", "Affiche toutes les commandes"])}`,
  },
  extension: {
    title: "Installer l'extension VS Code",
    body: `
<p>Il faut Windows sur un ordinateur x64 et Visual Studio Code. L'extension contient tout ce dont elle a besoin : n'installez pas la ligne de commande pour elle.</p>
<img class="shot" src="${PORTAL}/brand/screenshot-code.png" width="1805" height="1023" alt="${NAME} dans la barre latérale de VS Code, à côté du fichier qu'il vient de corriger">
<h2>1. Installer</h2>
<p>Dans VS Code, ouvrez Extensions, cherchez <strong>${NAME}</strong> et vérifiez que l'éditeur est <code>nezcode</code>. Ou lancez :</p>${code(EDITOR)}
<h2>2. Se connecter</h2><p>Ouvrez ${NAME} depuis la barre latérale, choisissez Se connecter, puis autorisez cet ordinateur dans votre navigateur.</p>
<h2>3. Demander</h2><p>Ouvrez un dossier et décrivez une modification. Relisez les changements, puis gardez-les ou annulez-les.</p>
<h2>Bon à savoir</h2>
${list("Ajoutez un fichier à votre question avec <code>@</code>, et une commande avec <code>/</code>.",
  "Sélectionnez du code, faites un clic droit et choisissez Explain Code, Fix Code ou Improve Code.",
  "L'Agent Manager mène plusieurs tâches en même temps, chacune dans sa propre copie du projet. Il a besoin de Git.",
  `${NAME} peut être installé à côté d'autres assistants. Il a ses propres réglages, commandes et dossiers.`)}
<h2>La supprimer</h2><p>Désinstallez-la depuis Extensions. Vos conversations et vos réglages restent sur votre ordinateur tant que vous ne les supprimez pas.</p>`,
  },
  support: {
    title: "Assistance",
    body: `
<p>Écrivez à ${mail}, en français, en arabe ou en anglais. N'envoyez jamais votre mot de passe ni une clé API.</p>
<h2>Ce qui nous aide à répondre</h2>
${list("L'adresse email de votre compte",
  "La version : <code>nezcode --version</code>, ou la page « À propos » des réglages de l'extension",
  "Le message affiché, et ce que vous faisiez juste avant",
  "La référence de la demande, si le message en donne une",
  "Pour un paiement : la date, le montant et la référence de votre virement")}
<h2>Essayez d'abord</h2>
<p>La ${link("docs", "documentation")} contient les problèmes les plus courants et leur solution.</p>
<h2>Problème de sécurité</h2><p>Écrivez à la même adresse avec le mot « sécurité » dans l'objet. Ne publiez pas le problème avant notre réponse.</p>`,
  },
  privacy: {
    title: "Confidentialité",
    body: `${draft("fr")}
<p>${SELLER_NAME} exploite ${NAME}. Cette page dit ce que le programme et le service envoient, à qui, et ce qui est conservé. Contact : ${mail}.</p>
<h2>Sur votre ordinateur</h2>
<p>Vos conversations, vos réglages et votre clé de connexion sont enregistrés dans des fichiers sur votre ordinateur. Nous ne pouvons pas les lire. Ils restent tant que vous ne les supprimez pas.</p>
<h2>Ce qui est envoyé quand vous utilisez l'assistant</h2>
${table(["Envoyé", "À", "Pourquoi"],
  ["Vos messages, et les parties du projet que l'assistant lit : contenu de fichiers, noms de dossiers, résultats de commandes, fichiers de consignes", "Notre service, qui les transmet à un fournisseur de modèles d'IA", "Produire la réponse"],
  ["Les mots d'une recherche web, quand l'assistant en fait une", "Exa (<code>mcp.exa.ai</code>) ou Parallel (<code>search.parallel.ai</code>)", "Trouver des pages"],
  ["L'adresse d'une page, quand l'assistant en lit une", "Le site concerné", "Lire la page"],
  ["Des demandes sans contenu personnel", "<code>models.dev</code>, <code>registry.npmjs.org</code>, <code>github.com</code>", "Liste des modèles, mises à jour, outil de recherche"])}
<p>Ne donnez pas de secrets à l'assistant. Il peut lire un fichier qui en contient, si vous l'autorisez.</p>
<p>Fournisseurs de modèles d'IA qui reçoivent les demandes : [TO CONFIRM : noms, pays, conservation des demandes et usage pour l'entraînement].</p>
<p>Les programmes ne contiennent ni mesure d'audience ni publicité. Les serveurs MCP et les plugins que vous ajoutez vous-même reçoivent ce que vous leur laissez recevoir.</p>
<h2>Ce que notre service conserve</h2>
${table(["Données", "Durée"],
  ["Texte de vos messages et des réponses", "Non enregistré dans notre base de données. Il passe en mémoire le temps de produire la réponse."],
  ["Chaque demande : date, adresse IP, modèle, nombre de tokens, coût, résultat, et une empreinte du texte qui ne permet pas de le retrouver", "Avec votre compte. Pas encore de suppression automatique [TO CONFIRM : durée]"],
  ["Compte : email, langue, version des conditions acceptées, et mot de passe sous forme d'empreinte. Avec Google : votre identifiant Google et l'adresse de votre photo", "Jusqu'à la suppression du compte"],
  ["Achats : montant, date, référence du paiement", "[TO CONFIRM : durée exigée par le droit comptable]"],
  ["Appareils et sessions : empreinte de la clé, nom, dernière utilisation", "Avec votre compte. Une session du navigateur se termine après 30 jours"],
  ["Protection de l'essai gratuit : empreintes de l'adresse IP, du navigateur et de l'appareil", "Pas encore de suppression automatique [TO CONFIRM : 90 jours prévus]. Une empreinte de l'adresse reste après la suppression, pour que l'essai ne soit donné qu'une fois"],
  ["Journal de sécurité : actions du compte comme une connexion ou une nouvelle clé, avec la date, l'email et l'adresse IP", "Pas encore de suppression automatique [TO CONFIRM : durée]. Il reste après la suppression du compte"],
  ["Journaux techniques : date, adresse IP, adresse de la page, identifiant du compte, résultat, erreur, sans le texte de vos messages", "[TO CONFIRM : durée chez l'hébergeur]"],
  ["Sauvegardes", "14 jours sur le serveur [TO CONFIRM : autres copies]"])}
<h2>Autres entreprises concernées</h2>
${list("Hébergement du service et de la base de données : [TO CONFIRM]",
  "Resend, pour envoyer nos emails : votre adresse et le texte de l'email",
  "Google, seulement si vous vous connectez avec Google. Notre site charge aussi sa police chez Google, qui reçoit votre adresse IP",
  "Have I Been Pwned, pour refuser les mots de passe divulgués : il reçoit les 5 premiers caractères d'une empreinte, jamais votre mot de passe",
  "Cloudflare Turnstile, si la protection contre les robots est activée : [TO CONFIRM]")}
<h2>Vos droits</h2>
<p>Vous pouvez demander une copie de vos données, leur correction ou leur suppression à ${mail}. Écrivez depuis l'adresse de votre compte. Nous supprimons les comptes à la main : votre compte, vos clés et votre usage sont alors effacés, sauf ce que la loi nous oblige à garder et les empreintes décrites plus haut. Délai de réponse : [TO CONFIRM]. Loi et autorité compétentes : [TO CONFIRM : loi tunisienne sur les données personnelles, INPDP].</p>
<h2>Cookies</h2><p>Un cookie garde votre connexion. D'autres, de courte durée, protègent les formulaires de connexion. Aucun cookie publicitaire ou de suivi.</p>`,
  },
  terms: {
    title: "Conditions d'utilisation",
    body: `${draft("fr")}
<p>Version ${TERMS_VERSION}. Ces conditions lient vous et ${SELLER_NAME}, qui vend ${NAME}. Contact : ${mail}.</p>
<h2>Le service</h2>
<p>${NAME} est un assistant IA pour le développement de logiciels : des programmes que vous installez, et un service en ligne qui leur répond. Le service utilise des modèles d'autres entreprises et peut en changer sans prévenir.</p>
<h2>Votre compte</h2>
${list("Il faut une adresse email valide. Une personne, un essai gratuit.",
  "Gardez votre mot de passe et vos clés pour vous. Vous êtes responsable de ce qui est fait avec. Révoquez depuis votre compte une clé perdue.",
  "Âge minimum : [TO CONFIRM].")}
<h2>Crédits et paiement</h2>
${list("L'usage consomme des crédits, aux prix en vigueur au moment de la demande. Les packs et leurs prix sont affichés avant l'achat.",
  "Un achat est confirmé à la main, une fois votre paiement reçu. Vous recevez un email dans tous les cas. Délai habituel : [TO CONFIRM].",
  "Les crédits servent uniquement à ce service. Ce n'est pas de l'argent et ils ne se transfèrent pas.",
  "Expiration des crédits : aucune dans le programme aujourd'hui [TO CONFIRM]. Remboursement et droit de rétractation : [TO CONFIRM].",
  "Taxes et factures : [TO CONFIRM].")}
<h2>Votre contenu</h2>
<p>Votre code et vos messages restent à vous. Vous nous autorisez à les traiter, et à les transmettre aux entreprises citées dans la page ${link("privacy", "Confidentialité")}, pour produire les réponses. N'envoyez pas de contenu que vous n'avez pas le droit de partager.</p>
<h2>Vérifiez les réponses</h2>
<p>L'IA se trompe. Une réponse ou une modification peut être fausse, incomplète ou dangereuse. Vous décidez de ce que l'assistant peut faire sur votre ordinateur. Relisez son travail et gardez une copie de votre projet.</p>
<h2>Interdit</h2>
${list("Enfreindre la loi, ou nuire à d'autres personnes ou systèmes", "Contourner les limites, les crédits ou l'essai gratuit", "Revendre l'accès au service sans notre accord écrit", "Surcharger ou attaquer le service")}
<h2>Suspension et fin</h2>
<p>Nous pouvons limiter ou suspendre un compte en cas d'abus. Vous pouvez arrêter à tout moment et demander la suppression de votre compte. Sort des crédits restants : [TO CONFIRM].</p>
<h2>Disponibilité et responsabilité</h2><p>Nous faisons de notre mieux pour que le service fonctionne, sans garantir qu'il soit toujours disponible. Limites de responsabilité : [TO CONFIRM].</p>
<h2>Logiciels libres</h2>
<p>${NAME} est basé sur les projets libres Kilo Code et OpenCode, sous licence MIT. Il ne leur est pas affilié. Les licences sont fournies avec les programmes, dans le fichier <code>THIRD_PARTY_NOTICES.txt</code>.</p>
<h2>Modifications, loi et litiges</h2><p>Nous vous demandons d'accepter une nouvelle version qui change vos droits ou vos devoirs. Loi applicable et tribunal compétent : [TO CONFIRM].</p>`,
  },
}

const STYLE = `<style>
.doc header{border-bottom:1px solid var(--line)}
.doc header>div{max-width:1120px;margin:0 auto;padding:14px 20px;display:flex;flex-wrap:wrap;gap:6px 22px;align-items:center;font-size:15px}
.doc header a{color:var(--muted)}.doc header a:hover,.doc header a[aria-current]{color:var(--text)}
.doc header a[aria-current]{font-weight:600}.doc header a[aria-label]{margin-right:10px}.doc .spacer{flex:1}
.doc main{max-width:780px;padding:44px 20px 80px;line-height:1.65}
.doc h1{font-size:clamp(32px,5vw,44px);margin:0 0 22px}.doc h2{font-size:22px;margin:40px 0 10px}
.doc main a{color:var(--accent-text);text-decoration:underline;text-underline-offset:3px}.doc li{margin:6px 0}.doc code{overflow-wrap:anywhere}
.doc .code{background:#141417;color:#f5f5f6;border-radius:10px;padding:14px 16px;overflow-x:auto;font:15px/1.6 ui-monospace,"Cascadia Code",Consolas,monospace}
.doc .scroll{overflow-x:auto}.doc td{vertical-align:top}
.doc .shot{display:block;width:100%;height:auto;border-radius:10px;border:1px solid var(--line-strong);margin:0 0 28px}
.doc .draft{background:var(--panel-2);border-radius:10px;padding:14px 16px}
</style>`

const NAV: Slug[] = ["docs", "extension", "cli", "support", "privacy", "terms"]
const LABELS: Record<Lang, Record<Slug, string>> = {
  en: { docs: "Docs", extension: "VS Code", cli: "Command line", support: "Support", privacy: "Privacy", terms: "Terms" },
  fr: { docs: "Documentation", extension: "VS Code", cli: "Ligne de commande", support: "Assistance", privacy: "Confidentialité", terms: "Conditions" },
}

function show(c: Context, slug: Slug) {
  const lang = langOf(c.req.header("accept-language"), c.req.query("lang"))
  const other = lang === "fr" ? "en" : "fr"
  const page = (lang === "fr" ? FR : EN)[slug]
  // A language chosen by hand stays chosen from one page to the next.
  const kept = c.req.query("lang") === lang ? `?lang=${lang}` : ""
  const body = kept ? page.body.replaceAll(new RegExp(`href="(${PORTAL}/(?:${NAV.join("|")}))"`, "g"), `href="$1${kept}"`) : page.body
  c.header("Vary", "Accept-Language")
  c.header("Content-Language", lang)
  return c.html(layoutHtml(page.title, "", `${STYLE}<div class="doc">
<header><div><a href="${PORTAL}" aria-label="${NAME}">${LOGO}</a>
${NAV.map((item) => `<a href="${PORTAL}/${item}${kept}"${item === slug ? ' aria-current="page"' : ""}>${escape(LABELS[lang][item])}</a>`).join("\n")}
<span class="spacer"></span><a href="?lang=${other}" hreflang="${other}" lang="${other}">${other === "fr" ? "Français" : "English"}</a>${themeButton(lang === "fr" ? "Clair ou sombre" : "Light or dark")}</div></header>
<main><h1>${escape(page.title)}</h1>${body}</main></div>`, { lang }))
}

NAV.forEach((slug) => pages.get(`${PORTAL}/${slug}`, (c) => show(c, slug)))

const TYPES: Record<string, string> = { svg: "image/svg+xml", png: "image/png", js: "text/javascript; charset=utf-8", woff2: "font/woff2" }
const FILES = ["nezcode-icon.svg", "nezcode-wordmark-for-dark.svg", "nezcode-wordmark-for-light.svg", "screenshot-code.png", "screenshot-diff.png", "theme.js", "instrument-sans.woff2"]
const image = (name: string) =>
  new Response(Bun.file(new URL(`../assets/${name}`, import.meta.url)), { headers: { "content-type": TYPES[name.split(".").pop()!]!, "cache-control": "public, max-age=86400" } })
FILES.forEach((name) => pages.get(`${PORTAL}/brand/${name}`, () => image(name)))
pages.get("/favicon.ico", () => image("nezcode-icon.svg"))

// Addresses of the beta. They stay in old emails, bookmarks and programs.
const moved = (c: Context) => {
  const url = new URL(c.req.url)
  return c.redirect(PORTAL + url.pathname.slice("/zencode".length) + url.search, 302)
}
pages.get("/zencode", moved)
pages.get("/zencode/*", moved)
pages.get("/terms", (c) => c.redirect(`${PORTAL}/terms${new URL(c.req.url).search}`, 302))
pages.get("/privacy", (c) => c.redirect(`${PORTAL}/privacy${new URL(c.req.url).search}`, 302))
