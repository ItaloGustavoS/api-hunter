#!/usr/bin/env node
// Patrulha local do HUNTER: valida o catálogo, arquiva prazos vencidos, registra leads
// descobertos e devolve alertas (S novo, vencimento em ~24h, risco de cobrança).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const SCRIPT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = parseArgs(process.argv.slice(2));
const root = resolve(args.root || SCRIPT_ROOT);
const now = args.now ? new Date(args.now) : new Date();
if (Number.isNaN(now.getTime())) fail("--now inválido");
const DAY = 86_400_000;
const QUIET = args.json === true;

const GRADE_BAND = (score) => (score >= 85 ? "S" : score >= 70 ? "A" : score >= 55 ? "B" : "C");
const LEVELS = {
  card: ["none", "required", "unverified"],
  renewal: ["none", "low", "risk", "warn", "unverified"],
  identity: ["none", "possible", "required", "unverified"],
  region: ["ok", "check", "restricted", "unverified"],
  newUser: ["none", "required"],
  data: ["ok", "warn", "unverified"],
};
const CATEGORIES = ["ia", "nuvem", "dev", "gpu"];

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) { out[key] = next; i++; }
    else out[key] = true;
  }
  return out;
}

function fail(message) {
  console.error(`patrol: ${message}`);
  process.exit(1);
}

function readJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch (err) { fail(`${path}: JSON inválido (${err.message})`); }
}

function isHttpUrl(value) {
  try { const u = new URL(value); return u.protocol === "https:" || u.protocol === "http:"; }
  catch { return false; }
}

function validateCatalog(catalog, profile) {
  const errors = [];
  const meta = catalog?.meta;
  const benefits = catalog?.benefits;
  if (!meta || typeof meta !== "object") errors.push("meta ausente");
  if (!Array.isArray(benefits) || benefits.length === 0) { errors.push("benefits deve ser um array não vazio"); return errors; }
  if (!Array.isArray(profile?.knownAccounts)) errors.push("profile.knownAccounts deve ser um array");
  if (!Array.isArray(profile?.trackedTrials)) errors.push("profile.trackedTrials deve ser um array");

  const ids = new Set();
  for (const [i, b] of benefits.entries()) {
    const at = `benefits[${i}]${b?.id ? ` (${b.id})` : ""}`;
    if (!b || typeof b !== "object") { errors.push(`${at}: item inválido`); continue; }
    for (const field of ["id", "name", "provider", "category", "benefit", "value", "grade", "gradeReason", "status", "officialUrl", "addedAt", "lastCheckedAt"]) {
      if (typeof b[field] !== "string" || !b[field].trim()) errors.push(`${at}: campo ${field} ausente`);
    }
    if (ids.has(b.id)) errors.push(`${at}: id duplicado`);
    ids.add(b.id);
    if (typeof b.score !== "number" || b.score < 0 || b.score > 100) errors.push(`${at}: score inválido`);
    else if (GRADE_BAND(b.score) !== b.grade) errors.push(`${at}: grade ${b.grade} não confere com score ${b.score}`);
    if (!CATEGORIES.includes(b.category)) errors.push(`${at}: categoria inválida`);
    if (!["active", "archived"].includes(b.status)) errors.push(`${at}: status inválido`);
    if (!Array.isArray(b.conditions) || (b.status === "active" && b.conditions.length === 0)) errors.push(`${at}: conditions vazio`);
    if (!isHttpUrl(b.officialUrl)) errors.push(`${at}: officialUrl inválida`);
    if (!Array.isArray(b.evidence) || b.evidence.length === 0) errors.push(`${at}: evidence vazio`);
    for (const [j, ev] of (b.evidence || []).entries()) {
      if (!isHttpUrl(ev?.url)) errors.push(`${at}: evidence[${j}].url inválida`);
      if (!ev?.note) errors.push(`${at}: evidence[${j}].note ausente`);
      if (!ev?.checkedAt) errors.push(`${at}: evidence[${j}].checkedAt ausente`);
    }
    if (!b.alerts || typeof b.alerts !== "object") errors.push(`${at}: alerts ausente`);
    else {
      for (const required of ["card", "renewal", "identity", "region", "newUser"]) {
        if (!b.alerts[required]) errors.push(`${at}: alerts.${required} ausente`);
      }
      for (const [k, entry] of Object.entries(b.alerts)) {
        const allowed = LEVELS[k];
        if (!allowed) { errors.push(`${at}: alerts.${k} desconhecido`); continue; }
        if (!allowed.includes(entry?.level)) errors.push(`${at}: alerts.${k}.level inválido`);
        if (!entry?.text) errors.push(`${at}: alerts.${k}.text ausente`);
      }
    }
    if (b.expiresAt != null && Number.isNaN(new Date(b.expiresAt).getTime())) errors.push(`${at}: expiresAt inválido`);
    if (b.validityAfterActivationDays != null && (!Number.isInteger(b.validityAfterActivationDays) || b.validityAfterActivationDays <= 0)) errors.push(`${at}: validityAfterActivationDays inválido`);
  }

  for (const a of profile?.knownAccounts || []) {
    if (!a?.provider || !a?.type || !a?.status) errors.push("profile.knownAccounts: item sem provider/type/status");
    if (a?.cardBenefitId && !benefits.some((b) => b.id === a.cardBenefitId)) errors.push(`profile.knownAccounts ${a.provider}: cardBenefitId inexistente`);
  }
  const trialIds = new Set();
  for (const [i, t] of (profile?.trackedTrials || []).entries()) {
    const at = `profile.trackedTrials[${i}]`;
    if (!t?.id || !t?.label) errors.push(`${at}: id/label ausente`);
    if (trialIds.has(t?.id)) errors.push(`${at}: id duplicado`);
    trialIds.add(t?.id);
    if (t?.benefitId && !benefits.some((b) => b.id === t.benefitId)) errors.push(`${at}: benefitId inexistente`);
    if (t?.expiresAt && Number.isNaN(new Date(t.expiresAt).getTime())) errors.push(`${at}: expiresAt inválido`);
    if (typeof t?.autoRenews !== "boolean") errors.push(`${at}: autoRenews deve ser booleano`);
  }
  return errors;
}

function validateRuns(data, catalog) {
  const errors = [];
  const list = data?.runs;
  if (!Array.isArray(list)) return ["runs.json: runs deve ser um array"];
  const ids = new Set((catalog?.benefits || []).map((b) => b.id));
  const seenRuns = new Set();
  for (const [i, r] of list.entries()) {
    const at = `runs[${i}]${r?.runNumber != null ? ` (#${r.runNumber})` : ""}`;
    if (!r || typeof r !== "object") { errors.push(`${at}: item inválido`); continue; }
    if (!Number.isInteger(r.runNumber) || r.runNumber < 1) errors.push(`${at}: runNumber inválido`);
    else if (seenRuns.has(r.runNumber)) errors.push(`${at}: runNumber duplicado`);
    else seenRuns.add(r.runNumber);
    if (r.patrolNumber != null && (!Number.isInteger(r.patrolNumber) || r.patrolNumber < 1)) errors.push(`${at}: patrolNumber inválido`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date || "")) errors.push(`${at}: date inválida`);
    if (typeof r.summary !== "string" || !r.summary.trim()) errors.push(`${at}: summary ausente`);
    if (r.commit != null && !/^[0-9a-f]{7,40}$/.test(r.commit)) errors.push(`${at}: commit inválido`);
    if (typeof r.status !== "string" || !["completed", "failed"].includes(r.status)) errors.push(`${at}: status inválido`);
    if (!Array.isArray(r.found)) errors.push(`${at}: found deve ser um array`);
    for (const [j, f] of (r.found || []).entries()) {
      const fat = `${at}.found[${j}]`;
      if (!f || typeof f !== "object") { errors.push(`${fat}: item inválido`); continue; }
      if (typeof f.name !== "string" || !f.name.trim()) errors.push(`${fat}: name ausente`);
      if (typeof f.provider !== "string" || !f.provider.trim()) errors.push(`${fat}: provider ausente`);
      if (!["S", "A", "B", "C"].includes(f.grade)) errors.push(`${fat}: grade inválido`);
      if (typeof f.score !== "number" || f.score < 0 || f.score > 100) errors.push(`${fat}: score inválido`);
      else if (GRADE_BAND(f.score) !== f.grade) errors.push(`${fat}: grade não confere com score`);
      if (typeof f.benefitId !== "string" || !ids.has(f.benefitId)) errors.push(`${fat}: benefitId inexistente`);
      if (f.officialUrl != null && !isHttpUrl(f.officialUrl)) errors.push(`${fat}: officialUrl inválida`);
    }
    if (!Array.isArray(r.discarded) || r.discarded.some((d) => typeof d !== "string" || !d.trim())) errors.push(`${at}: discarded deve ser lista de textos`);
  }
  return errors;
}

function archiveExpired(benefits) {
  const changed = [];
  for (const b of benefits) {
    if (b.status !== "active" || !b.expiresAt) continue;
    const raw = String(b.expiresAt);
    const deadline = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T23:59:59Z` : raw);
    if (deadline.getTime() <= now.getTime()) {
      b.status = "archived";
      b.archiveType = "expirado";
      b.archivedAt = now.toISOString().slice(0, 10);
      b.archiveReason = `Prazo encerrado em ${raw.slice(0, 10)} (arquivado automaticamente pela patrulha).`;
      b.isNew = false;
      changed.push(b.id);
    }
  }
  return changed;
}

function collectAlerts(benefits, profile, state) {
  const pending = [];
  const dueLimit = now.getTime() + DAY;
  const recentFloor = now.getTime() - DAY;
  const seenKey = (key) => Boolean(state.sent?.[key]);

  for (const t of profile.trackedTrials || []) {
    if (!t.expiresAt) continue;
    const due = new Date(t.expiresAt).getTime();
    if (due > dueLimit || due < recentFloor) continue;
    const when = new Date(due).toISOString().slice(0, 16).replace("T", " ") + " UTC";
    if (t.autoRenews) {
      const key = `charging:${t.id}:${t.expiresAt}`;
      if (seenKey(key)) continue;
      pending.push({ key, kind: "charging", priority: 0, due, text: `💳 Risco de cobrança/renovação automática em até 24h: ${t.label} — ${when}${t.note ? ` (${t.note})` : ""}. Cancele antes se não quiser renovar.` });
    } else {
      const key = `trial-exp:${t.id}:${t.expiresAt}`;
      if (seenKey(key)) continue;
      pending.push({ key, kind: "expiring", priority: 1, due, text: `⏳ Vence em até 24h: ${t.label} — ${when}${t.note ? ` (${t.note})` : ""}.` });
    }
  }

  for (const b of benefits) {
    if (b.status !== "active" || !b.expiresAt) continue;
    const raw = String(b.expiresAt);
    const due = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T23:59:59Z` : raw).getTime();
    if (due > dueLimit || due < recentFloor) continue;
    const key = `exp:${b.id}:${raw}`;
    if (seenKey(key)) continue;
    pending.push({ key, kind: "expiring", priority: 1, due, text: `⏳ Vence em até 24h: ${b.name} (${b.grade}) — prazo ${raw.slice(0, 10)}. ${b.benefit}` });
  }

  for (const b of benefits) {
    if (b.status !== "active" || b.grade !== "S" || state.seenS.includes(b.id)) continue;
    const key = `new-s:${b.id}`;
    if (seenKey(key)) continue;
    pending.push({ key, kind: "new-s", priority: 2, due: now.getTime(), benefitId: b.id, text: `🆕 Nível S encontrado: ${b.name} (${b.score}/100) — ${b.benefit} Fonte oficial: ${b.officialUrl}` });
  }

  pending.sort((a, b) => a.priority - b.priority || a.due - b.due);
  return pending;
}

function saveLeads(leadsInput, catalog, existing) {
  const leads = Array.isArray(existing.leads) ? existing.leads : [];
  const seenUrls = new Set(leads.map((l) => l.url));
  const officialUrls = new Set(catalog.benefits.map((b) => b.officialUrl));
  let added = 0;
  for (const lead of Array.isArray(leadsInput) ? leadsInput : []) {
    if (!lead || !isHttpUrl(lead.url) || !lead.title) continue;
    if (seenUrls.has(lead.url) || officialUrls.has(lead.url)) continue;
    seenUrls.add(lead.url);
    leads.unshift({
      url: lead.url,
      title: String(lead.title).slice(0, 240),
      snippet: String(lead.snippet || "").slice(0, 400),
      publishedAt: lead.publishedAt || null,
      query: lead.query || null,
      firstSeen: now.toISOString(),
      status: "novo",
    });
    added++;
  }
  return { added, data: { updatedAt: now.toISOString(), leads: leads.slice(0, 400) } };
}

function publish(message) {
  const opts = { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } };
  try {
    execFileSync("git", ["add", "data/benefits.json"], opts);
    execFileSync("git", ["commit", "-m", message], opts);
    execFileSync("git", ["push"], opts);
    return null;
  } catch (err) {
    return String(err.stderr || err.message || err).trim().slice(0, 500);
  }
}

// ---------- execução ----------
const catalog = readJson(join(root, "data", "benefits.json"));
const profile = readJson(join(root, "data", "profile.json"));
const statePath = join(root, ".patrol-state.json");
const leadsPath = join(root, ".patrol-leads.json");
const state = readJson(statePath, { seenS: [], sent: {} });
if (!Array.isArray(state.seenS)) state.seenS = [];
if (!state.sent || typeof state.sent !== "object") state.sent = {};

const errors = validateCatalog(catalog, profile);
const runsPath = join(root, "data", "runs.json");
if (existsSync(runsPath)) errors.push(...validateRuns(readJson(runsPath, null), catalog));
if (errors.length) {
  if (QUIET) console.log(JSON.stringify({ ok: false, errors }));
  for (const e of errors) console.error(`patrol: ${e}`);
  process.exit(1);
}

let leadsAdded = 0;
if (typeof args["leads-b64"] === "string" || typeof args["leads-file"] === "string") {
  let decoded;
  try {
    const raw = typeof args["leads-file"] === "string"
      ? readFileSync(args["leads-file"], "utf8")
      : Buffer.from(args["leads-b64"], "base64").toString("utf8");
    decoded = JSON.parse(raw);
  } catch { fail("leads inválidos (use --leads-b64 ou --leads-file com JSON em array)"); }
  if (!Array.isArray(decoded)) fail("leads deve ser um array JSON");
  if (!args["dry-run"]) {
    const existingLeads = readJson(leadsPath, { leads: [] });
    const saved = saveLeads(decoded, catalog, existingLeads);
    leadsAdded = saved.added;
    if (leadsAdded > 0) writeFileSync(leadsPath, JSON.stringify(saved.data, null, 2) + "\n");
  }
}

const seed = args.seed === true;
let seeded = false;
let alerts = [];
let changedIds = [];
let alertsSentNow = [];
if (seed) {
  for (const b of catalog.benefits) {
    if (b.status === "active" && b.grade === "S" && !state.seenS.includes(b.id)) state.seenS.push(b.id);
  }
  state.seededAt = now.toISOString();
  seeded = true;
  if (!args["dry-run"]) {
    mkdirSync(root, { recursive: true });
    writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n");
  }
} else {
  const pending = collectAlerts(catalog.benefits, profile, state);
  alerts = pending.slice(0, 5).map(({ key, kind, text }) => ({ key, kind, text }));
  changedIds = archiveExpired(catalog.benefits);
  if (!args["dry-run"]) {
    let stateChanged = false;
    for (const p of pending.slice(0, 5)) {
      state.sent[p.key] = now.toISOString();
      if (p.benefitId && !state.seenS.includes(p.benefitId)) state.seenS.push(p.benefitId);
      stateChanged = true;
    }
    if (stateChanged) writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n");
    if (changedIds.length) writeFileSync(join(root, "data", "benefits.json"), JSON.stringify(catalog, null, 2) + "\n");
  }
  // Avisos que ficaram para a próxima rodada por causa do limite de 5 não são marcados como enviados.
}

const dataChanged = changedIds.length > 0;
let published = false;
let publishError = null;
if (dataChanged && !args["dry-run"] && args.publish === true) {
  publishError = publish(`chore(patrol): arquivar ${changedIds.length} oferta(s) expirada(s)`);
  published = publishError === null;
}

const result = {
  ok: true,
  now: now.toISOString(),
  seeded,
  alerts,
  alertsSent: alerts.length,
  archived: changedIds,
  leadsAdded,
  dataChanged,
  published,
  publishError,
};

if (QUIET) console.log(JSON.stringify(result));
else if (alerts.length) {
  console.log(`HUNTER — patrulha ${now.toISOString()}`);
  for (const a of alerts) console.log(`- ${a.text}`);
  if (changedIds.length) console.log(`Arquivados por prazo: ${changedIds.join(", ")}`);
} else {
  console.log(`HUNTER — patrulha ${now.toISOString()}: tudo conferido, nenhum alerta.`);
  if (changedIds.length) console.log(`Arquivados por prazo: ${changedIds.join(", ")}`);
}
