import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, cpSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "patrol.mjs");

function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), "hunter-patrol-"));
  mkdirSync(join(dir, "data"), { recursive: true });
  cpSync(join(ROOT, "data", "benefits.json"), join(dir, "data", "benefits.json"));
  cpSync(join(ROOT, "data", "profile.json"), join(dir, "data", "profile.json"));
  cpSync(join(ROOT, "data", "runs.json"), join(dir, "data", "runs.json"));
  return dir;
}

function run(dir, args, now) {
  const out = execFileSync(process.execPath, [SCRIPT, "--root", dir, "--json", ...(now ? ["--now", now] : []), ...args], { encoding: "utf8" });
  return JSON.parse(out);
}

function edit(dir, file, mutate) {
  const path = join(dir, "data", file);
  const json = JSON.parse(readFileSync(path, "utf8"));
  mutate(json);
  writeFileSync(path, JSON.stringify(json, null, 2));
}

test("alerta no máximo 5, prioriza cobrança/prazo, não repete e libera o restante depois", () => {
  const dir = makeFixture();
  const now = "2026-12-27T12:00:00.000Z";
  assert.equal(run(dir, ["--seed"], now).seeded, true);

  edit(dir, "profile.json", (p) => {
    p.trackedTrials = [
      { id: "trial-cobranca", label: "Trial que cobra", expiresAt: "2026-12-27T18:00:00.000Z", autoRenews: true, note: "US$ 20" },
      { id: "trial-prazo", label: "Trial que expira", expiresAt: "2026-12-28T06:00:00.000Z", autoRenews: false },
    ];
  });
  edit(dir, "benefits.json", (d) => {
    const base = d.benefits.find((b) => b.id === "aws-free-plan");
    for (let i = 1; i <= 4; i++) {
      d.benefits.push({ ...base, id: `test-s-${i}`, name: `Teste S ${i}`, score: 92, grade: "S", officialUrl: `https://example.com/s${i}`, isNew: true });
    }
  });

  const first = run(dir, [], now);
  assert.equal(first.alerts.length, 5);
  assert.equal(first.alerts[0].kind, "charging");
  assert.equal(first.alerts[1].kind, "expiring");
  assert.deepEqual(first.alerts.slice(2).map((a) => a.key), ["new-s:test-s-1", "new-s:test-s-2", "new-s:test-s-3"]);

  const second = run(dir, [], now);
  assert.equal(second.alerts.length, 1);
  assert.equal(second.alerts[0].key, "new-s:test-s-4");

  const third = run(dir, [], now);
  assert.equal(third.alerts.length, 0);

  edit(dir, "profile.json", (p) => { p.trackedTrials[0].expiresAt = "2026-12-28T05:00:00.000Z"; });
  const fourth = run(dir, [], now);
  assert.equal(fourth.alerts.length, 1);
  assert.equal(fourth.alerts[0].kind, "charging");
});

test("avisa 24h antes, arquiva ao vencer e aceita leads sem duplicar", () => {
  const dir = makeFixture();
  const now = "2026-12-27T12:00:00.000Z";
  edit(dir, "benefits.json", (d) => {
    const item = d.benefits.find((b) => b.id === "aws-free-plan");
    item.expiresAt = "2026-12-28T00:00:00.000Z";
  });
  assert.equal(run(dir, ["--seed"], now).seeded, true);

  const soon = run(dir, [], now);
  assert.equal(soon.alerts.length, 1);
  assert.equal(soon.alerts[0].kind, "expiring");
  assert.match(soon.alerts[0].key, /^exp:aws-free-plan:/);

  const leads = [{ url: "https://example.com/lead", title: "Lead teste", snippet: "grátis", query: "teste" }];
  const b64 = Buffer.from(JSON.stringify(leads), "utf8").toString("base64");
  const later = run(dir, ["--leads-b64", b64], "2026-12-28T01:00:00.000Z");
  assert.equal(later.dataChanged, true);
  assert.deepEqual(later.archived, ["aws-free-plan"]);
  assert.equal(later.leadsAdded, 1);

  const saved = JSON.parse(readFileSync(join(dir, "data", "benefits.json"), "utf8")).benefits.find((b) => b.id === "aws-free-plan");
  assert.equal(saved.status, "archived");
  assert.equal(saved.archiveType, "expirado");

  const again = run(dir, ["--leads-b64", b64], "2026-12-28T01:00:00.000Z");
  assert.equal(again.leadsAdded, 0);
});

test("valida histórico de runs e rejeita run duplicada ou oferta inexistente", () => {
  const dir = makeFixture();
  assert.equal(run(dir, ["--dry-run"], "2026-12-30T15:00:00.000Z").ok, true);

  edit(dir, "runs.json", (r) => { r.runs[0].found[0].benefitId = "nao-existe"; });
  assert.throws(() => run(dir, ["--dry-run"], "2026-12-30T15:00:00.000Z"), /benefitId inexistente/);

  edit(dir, "runs.json", (r) => {
    r.runs[0].found[0].benefitId = "zai-free";
    r.runs[1].runNumber = r.runs[0].runNumber;
  });
  assert.throws(() => run(dir, ["--dry-run"], "2026-12-30T15:00:00.000Z"), /runNumber duplicado/);
});
