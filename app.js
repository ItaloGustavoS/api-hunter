const LS_FAV = "api-hunter:favorites";
const LS_ACT = "api-hunter:activated";
const DAY = 86400000;
const CATEGORY_LABEL = { ia: "IA & APIs", nuvem: "Nuvem & Infra", dev: "Dev & Ferramentas", gpu: "GPU & Dados" };
const TABS = [
  { id: "hoje", label: "Hoje", note: "O que entrou na patrulha mais recente." },
  { id: "runs", label: "Runs", note: "Histórico das execuções do Pingu e o que cada uma encontrou." },
  { id: "s", label: "Destaques S", note: "Nota S (85+): melhor valor real após condições e riscos." },
  { id: "expiring", label: "Expirando em breve", note: "Ofertas com data marcada ou janela curta que começa a contar quando você ativa." },
  { id: "permanent", label: "Grátis permanente", note: "Cotas recorrentes ou camadas gratuitas sem prazo fixo publicado." },
  { id: "claimed", label: "Já resgatados", note: "Contas que você já tem no 9router e itens que você marcou como resgatados neste navegador." },
  { id: "collection", label: "Minha coleção", note: "Favoritos guardados neste navegador. Nada é enviado para fora." },
  { id: "archived", label: "Arquivados", note: "Expirados, encerrados ou boatos descartados. Ficam registrados para você não cair de novo." }
];
const ARCHIVE_LABEL = { expirado: "Expirado", encerrado: "Encerrado", descontinuado: "Descontinuado", boato: "Boato descartado" };
const ALERT_LABEL = { card: "Cartão", renewal: "Renovação", identity: "Identidade", region: "Região", newUser: "Usuário novo", data: "Dados" };

const state = { meta: null, items: [], runs: [], profile: { knownAccounts: [] }, tab: "hoje", query: "", category: "all", noCard: false, favorites: new Set(), activated: {}, detailMode: null, detailId: null };
const $ = (sel, root = document) => root.querySelector(sel);

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
    else if (value === true) node.setAttribute(key, "");
    else node.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

function safeParse(raw, fallback) {
  try { return JSON.parse(raw); } catch { return fallback; }
}
function loadFavorites() {
  const raw = safeParse(localStorage.getItem(LS_FAV) || "[]", []);
  return new Set(Array.isArray(raw) ? raw.filter((id) => typeof id === "string") : []);
}
function loadActivated() {
  const raw = safeParse(localStorage.getItem(LS_ACT) || "{}", {});
  const out = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [id, entry] of Object.entries(raw)) {
      if (entry && typeof entry.activatedAt === "string" && !Number.isNaN(Date.parse(entry.activatedAt))) out[id] = { activatedAt: entry.activatedAt };
    }
  }
  return out;
}
function saveFavorites() { try { localStorage.setItem(LS_FAV, JSON.stringify([...state.favorites])); } catch { /* storage cheio ou bloqueado: estado segue em memória */ } }
function saveActivated() { try { localStorage.setItem(LS_ACT, JSON.stringify(state.activated)); } catch { /* idem */ } }

const norm = (value) => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const fmtDate = (value) => {
  if (!value) return "—";
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`) : new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" });
};
const fmtNum = (n) => Number(n).toLocaleString("pt-BR");

function fixedDeadline(item) {
  if (!item.expiresAt) return null;
  const d = /^\d{4}-\d{2}-\d{2}$/.test(item.expiresAt) ? new Date(`${item.expiresAt}T23:59:59`) : new Date(item.expiresAt);
  return Number.isNaN(d.getTime()) ? null : d;
}
function personalDeadline(item) {
  const entry = state.activated[item.id];
  if (item.validityAfterActivationDays == null || !entry) return null;
  return new Date(new Date(entry.activatedAt).getTime() + item.validityAfterActivationDays * DAY);
}
function countdown(target) {
  const diff = target.getTime() - Date.now();
  if (diff <= 0) return { state: "expired", text: "expirado" };
  const hours = diff / 3600000;
  if (hours < 24) return { state: "soon", text: `menos de 1 dia (${Math.max(1, Math.floor(hours))}h)` };
  const days = Math.ceil(hours / 24);
  return { state: days <= 2 ? "soon" : "normal", text: days === 1 ? "1 dia" : `${days} dias` };
}
function deadlineInfo(item) {
  const fixed = fixedDeadline(item);
  if (fixed) {
    const c = countdown(fixed);
    if (c.state === "expired") return { text: `Expirou em ${fmtDate(fixed.toISOString())}`, state: "expired" };
    return { text: `Termina em ${c.text} · ${fmtDate(fixed.toISOString())}`, state: c.state };
  }
  const personal = personalDeadline(item);
  if (personal) {
    const c = countdown(personal);
    if (c.state === "expired") return { text: `Sua janela expirou em ${fmtDate(personal.toISOString())}`, state: "expired" };
    return { text: `Sua janela termina em ${c.text} · ${fmtDate(personal.toISOString())}`, state: c.state };
  }
  if (!item.permanent && item.validityAfterActivationDays != null) {
    return { text: `Janela de ${item.validityAfterActivationDays} dias após ativar`, state: "neutral", title: item.validityNote || "" };
  }
  return null;
}
function isExpiredByClock(item) {
  const fixed = fixedDeadline(item);
  return item.status === "active" && fixed != null && fixed.getTime() < Date.now();
}
function viewStatus(item) {
  return item.status === "archived" || isExpiredByClock(item) ? "archived" : "active";
}
function archivedLabel(item) {
  if (item.archiveType) return ARCHIVE_LABEL[item.archiveType] || item.archiveType;
  return isExpiredByClock(item) ? "Expirado" : "Arquivado";
}
function claimedByAccount(item) {
  return state.profile.knownAccounts.some((acct) => acct.cardBenefitId === item.id);
}
function isClaimed(item) {
  return claimedByAccount(item) || Boolean(state.activated[item.id]);
}

function tabCandidates(tabId) {
  const items = state.items;
  switch (tabId) {
    case "hoje": return items.filter((i) => viewStatus(i) === "active" && i.isNew);
    case "s": return items.filter((i) => viewStatus(i) === "active" && i.grade === "S");
    case "expiring": return items.filter((i) => viewStatus(i) === "active" && (i.expiresAt || i.validityAfterActivationDays != null));
    case "permanent": return items.filter((i) => viewStatus(i) === "active" && i.permanent);
    case "claimed": return items.filter((i) => viewStatus(i) === "active" && isClaimed(i));
    case "collection": return items.filter((i) => state.favorites.has(i.id));
    case "archived": return items.filter((i) => viewStatus(i) === "archived");
    default: return [];
  }
}
function sortItems(list, tabId) {
  return [...list].sort((a, b) => {
    if (tabId === "archived") {
      const statusA = viewStatus(a) === "archived" && !a.archiveType ? 0 : 1;
      const statusB = viewStatus(b) === "archived" && !b.archiveType ? 0 : 1;
      if (statusA !== statusB) return statusA - statusB;
    }
    if (tabId === "collection") {
      const diff = (viewStatus(a) === "active" ? 0 : 1) - (viewStatus(b) === "active" ? 0 : 1);
      if (diff) return diff;
    }
    return (b.score ?? 0) - (a.score ?? 0) || a.name.localeCompare(b.name, "pt-BR");
  });
}
function searchable(item) {
  return norm([item.name, item.provider, item.benefit, item.value, item.discoveredVia, CATEGORY_LABEL[item.category], ...(item.conditions || [])].join(" "));
}
function filteredCandidates(tabId) {
  const applyCard = tabId !== "claimed" && tabId !== "archived";
  const query = norm(state.query.trim());
  return tabCandidates(tabId).filter((item) => {
    if (state.category !== "all" && item.category !== state.category) return false;
    if (applyCard && state.noCard && item.alerts?.card?.level !== "none") return false;
    if (query && !searchable(item).includes(query)) return false;
    return true;
  });
}

function updateStats() {
  const active = state.items.filter((i) => viewStatus(i) === "active");
  const archived = state.items.filter((i) => viewStatus(i) === "archived");
  $("#stat-s").textContent = fmtNum(active.filter((i) => i.grade === "S").length);
  $("#stat-active").textContent = fmtNum(active.length);
  $("#stat-nocard").textContent = fmtNum(active.filter((i) => i.alerts?.card?.level === "none").length);
  $("#stat-archived").textContent = fmtNum(archived.length);
}

function buildTabs() {
  const nav = $("#tabs");
  nav.replaceChildren();
  TABS.forEach((tab) => {
    const btn = el("button", {
      type: "button", role: "tab", class: "tab", id: `tab-${tab.id}`, "aria-controls": "grid", "aria-selected": "false", tabindex: "-1",
      onclick: () => selectTab(tab.id), onkeydown: onTabKeydown
    }, tab.label, el("span", { class: "count", id: `count-${tab.id}` }, "0"));
    nav.append(btn);
  });
}
function onTabKeydown(event) {
  const idx = TABS.findIndex((t) => `tab-${t.id}` === event.currentTarget.id);
  let next = idx;
  if (event.key === "ArrowRight") next = (idx + 1) % TABS.length;
  else if (event.key === "ArrowLeft") next = (idx - 1 + TABS.length) % TABS.length;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = TABS.length - 1;
  else return;
  event.preventDefault();
  selectTab(TABS[next].id, { focus: true });
}
function updateTabs() {
  TABS.forEach((tab) => {
    const btn = document.getElementById(`tab-${tab.id}`);
    if (!btn) return;
    const selected = tab.id === state.tab;
    btn.setAttribute("aria-selected", String(selected));
    btn.tabIndex = selected ? 0 : -1;
    btn.querySelector(".count").textContent = fmtNum(tab.id === "runs" ? state.runs.length : tabCandidates(tab.id).length);
  });
  const current = TABS.find((t) => t.id === state.tab) || TABS[0];
  const note = $("#tab-note");
  note.textContent = current.note;
  note.hidden = !current.note;
  $(".controls").hidden = state.tab === "runs";
  $("#nocard-wrap").hidden = state.tab === "claimed" || state.tab === "archived";
  $("#category").closest(".select-wrap").hidden = state.tab === "claimed";
}
function selectTab(id, { focus = false } = {}) {
  if (!TABS.some((t) => t.id === id)) id = "hoje";
  state.tab = id;
  if (location.hash !== `#${id}`) history.replaceState(null, "", `#${id}`);
  updateTabs();
  renderGrid();
  if (focus) document.getElementById(`tab-${id}`)?.focus();
}

function chipText(key, alert) {
  const level = alert?.level;
  if (key === "card") return { none: "Sem cartão", required: "Exige cartão", unverified: "Cartão não confirmado" }[level];
  if (key === "renewal") return { none: "Sem renovação", risk: "Pode cobrar", low: "Cobrança baixa", unverified: "Renovação não verificada", warn: "Renovação: atenção" }[level];
  if (key === "identity") return { possible: "Verificação possível", required: "Verificação obrigatória", unverified: "Identidade não verificada" }[level];
  if (key === "region") return { check: "Região não confirmada", restricted: "Região restrita", unverified: "Região não verificada" }[level];
  if (key === "newUser") return level === "required" ? "Só conta nova" : null;
  if (key === "data") return level === "warn" ? "Dados: atenção" : null;
  return null;
}
function cardChips(item) {
  const a = item.alerts || {};
  const out = [];
  for (const key of ["card", "renewal", "identity", "region", "newUser", "data"]) {
    const alert = a[key];
    if (!alert) continue;
    if (key === "identity" && alert.level === "none") continue;
    if (key === "region" && !["check", "restricted", "unverified"].includes(alert.level)) continue;
    const text = chipText(key, alert);
    if (text) out.push({ text, level: alert.level, title: alert.text || text });
  }
  return out.slice(0, 4);
}

function gradeBadge(grade) {
  return el("span", { class: `grade-badge grade-${grade}`, "aria-label": `Nota ${grade}` }, grade);
}
function buildAccountsPanel() {
  const accounts = state.profile.knownAccounts || [];
  const panel = el("aside", { class: "accounts-panel", "aria-label": "Contas conectadas no 9router" });
  panel.append(
    el("h2", {}, "Suas contas já conectadas"),
    el("p", {}, "Contas encontradas nas conexões configuradas no seu 9router. Nenhuma chave, cookie ou segredo aparece aqui — e o site não acessa o 9router.")
  );
  const ul = el("ul", { class: "accounts-list" });
  accounts.forEach((acct) => {
    const inactive = /inativ/i.test(acct.status || "");
    ul.append(el("li", {},
      el("strong", {}, acct.provider),
      el("span", { class: "acct-meta" }, [acct.type, acct.note].filter(Boolean).join(" · ")),
      el("span", { class: "acct-status", dataset: { inactive: String(inactive) } }, acct.status || "Configurada")
    ));
  });
  panel.append(ul);
  return panel;
}

function buildCard(item) {
  const archived = viewStatus(item) === "archived";
  const fav = state.favorites.has(item.id);
  const card = el("article", { class: `card${archived ? " is-archived" : ""}`, dataset: { grade: item.grade, id: item.id } });

  const top = el("div", { class: "card-top" });
  const topLeft = el("div", { class: "card-top-left" },
    gradeBadge(item.grade),
    el("span", { class: "badge" }, CATEGORY_LABEL[item.category] || item.category)
  );
  const favBtn = el("button", {
    type: "button", class: "fav-btn", "aria-pressed": String(fav), "aria-label": fav ? `Remover ${item.name} da coleção` : `Guardar ${item.name} na coleção`, title: "Minha coleção",
    dataset: { action: "fav", id: item.id }
  }, fav ? "★" : "☆");
  top.append(topLeft, favBtn);

  const provider = el("p", { class: "card-provider" }, item.provider);
  if (!archived && item.isNew) provider.append(el("span", { class: "badge badge-new" }, "novo"));
  if (claimedByAccount(item)) provider.append(el("span", { class: "badge badge-claimed" }, "no 9router"));
  else if (state.activated[item.id] && !archived) provider.append(el("span", { class: "badge badge-claimed" }, "resgatado"));

  card.append(top, provider, el("h3", {}, item.name), el("p", { class: "card-benefit" }, item.benefit));

  const valueLabel = item.value === "Não verificado" ? "Valor" : "Valor verificado";
  card.append(el("p", { class: "card-value" }, el("span", {}, valueLabel), el("strong", {}, item.value || "Não verificado")));

  if (!archived) {
    const chips = el("ul", { class: "chips", "aria-label": "Sinais de risco" });
    cardChips(item).forEach((c) => chips.append(el("li", { class: "chip", dataset: { level: c.level }, title: c.title }, c.text)));
    if (chips.childElementCount) card.append(chips);

    const deadline = deadlineInfo(item);
    if (deadline) {
      card.append(el("p", { class: `card-deadline${deadline.state === "soon" || deadline.state === "expired" ? " soon" : ""}`, title: deadline.title || deadline.text }, `◷ ${deadline.text}`));
    }
  } else {
    const reason = item.archiveReason || `Prazo vencido em ${fmtDate((fixedDeadline(item) || new Date()).toISOString())}. Será arquivado na próxima patrulha.`;
    card.append(el("p", { class: "card-archive-note" }, el("strong", {}, archivedLabel(item)), reason));
  }

  const foot = el("div", { class: "card-foot" },
    el("span", { class: "card-checked" }, `Conferido em ${fmtDate(item.lastCheckedAt)}`),
    el("button", { type: "button", class: "card-open", dataset: { action: "open", id: item.id }, "aria-label": `Ver detalhes de ${item.name}` }, "Ver detalhes")
  );
  card.append(foot);
  return card;
}

function buildRunCard(run) {
  const ok = run.status === "completed";
  const kicker = [
    `Run #${run.runNumber}`,
    run.patrolNumber ? `Patrulha #${run.patrolNumber}` : null,
    run.trigger === "scheduled" ? "agendada" : "manual",
    run.commit ? `commit ${run.commit}` : null
  ].filter(Boolean).join(" · ");
  const card = el("article", { class: `card run-card${ok ? "" : " is-failed"}`, dataset: { run: String(run.runNumber) } },
    el("div", { class: "run-head" },
      el("div", {},
        el("p", { class: "run-kicker" }, kicker),
        el("h3", {}, fmtDate(run.date))
      ),
      el("span", { class: "run-status", dataset: { status: run.status } }, ok ? "concluída" : "falhou")
    ),
    el("p", { class: "run-summary" }, run.summary)
  );
  if (run.error) card.append(el("p", { class: "run-error" }, run.error));

  const found = Array.isArray(run.found) ? run.found : [];
  if (found.length) {
    const ul = el("ul", { class: "run-found", "aria-label": "Ofertas encontradas nesta run" });
    found.forEach((f) => {
      const li = el("li", {},
        gradeBadge(f.grade),
        el("div", { class: "run-found-body" },
          el("strong", {}, f.name),
          el("span", {}, `${f.provider} · ${f.score}/100`)
        )
      );
      if (state.items.some((i) => i.id === f.benefitId)) {
        li.append(el("button", { type: "button", class: "card-open", dataset: { action: "open", id: f.benefitId }, "aria-label": `Ver detalhes de ${f.name}` }, "Detalhes"));
      } else if (f.officialUrl) {
        li.append(el("a", { class: "run-source", href: f.officialUrl, target: "_blank", rel: "noopener noreferrer" }, "Fonte ↗"));
      }
      ul.append(li);
    });
    card.append(el("p", { class: "run-label" }, `${found.length} oferta${found.length === 1 ? "" : "s"} encontrada${found.length === 1 ? "" : "s"}`), ul);
  }

  const discarded = Array.isArray(run.discarded) ? run.discarded : [];
  if (discarded.length) {
    card.append(el("details", { class: "run-discarded" },
      el("summary", {}, `Descartados ou não confirmados (${discarded.length})`),
      el("ul", {}, discarded.map((d) => el("li", {}, d)))
    ));
  }
  return card;
}

function renderGrid() {
  updateStats();
  updateTabs();
  const grid = $("#grid");
  const empty = $("#empty");
  const list = sortItems(filteredCandidates(state.tab), state.tab);
  grid.replaceChildren();
  empty.hidden = true;

  if (state.tab === "runs") {
    grid.classList.remove("has-panel");
    if (!state.runs.length) {
      empty.replaceChildren(el("strong", {}, "Nenhuma run registrada ainda"), el("p", {}, "O histórico aparece aqui depois da primeira execução do Pingu."));
      empty.hidden = false;
      return;
    }
    const frag = document.createDocumentFragment();
    state.runs.forEach((run) => frag.append(buildRunCard(run)));
    grid.append(frag);
    return;
  }

  if (state.tab === "claimed") grid.append(buildAccountsPanel());

  if (!list.length) {
    grid.classList.toggle("has-panel", state.tab === "claimed");
    const filtered = state.query.trim() || state.category !== "all" || (state.noCard && state.tab !== "claimed" && state.tab !== "archived");
    const messages = {
      collection: ["Sua coleção está vazia", "Toque na estrela de qualquer card para guardá-lo aqui. Os favoritos ficam só neste navegador."],
      claimed: ["Nada marcado por aqui ainda", "Marque um benefício como resgatado nos detalhes ou conecte uma conta no 9router para vê-la aqui."],
      archived: ["Nada arquivado", "Quando uma oferta expirar ou for desmentida, ela é registrada aqui com o motivo."]
    };
    const [title, text] = filtered
      ? ["Nada bate com esse filtro", "Tente outro termo, categoria ou desmarque o filtro \"Sem cartão\"."]
      : (messages[state.tab] || ["Nada por aqui ainda", "Esta seção será preenchida nas próximas patrulhas."]);
    empty.replaceChildren(el("strong", {}, title), el("p", {}, text));
    empty.hidden = false;
    return;
  }
  const frag = document.createDocumentFragment();
  list.forEach((item) => frag.append(buildCard(item)));
  grid.append(frag);
}

function alertRow(key, alert) {
  return el("li", { dataset: { level: alert.level || "unverified" } },
    el("span", { class: "alert-key" }, ALERT_LABEL[key] || key),
    el("span", {}, alert.text || "Não verificado")
  );
}

function detailSection(title, ...children) {
  return el("section", { class: "detail-section" }, el("h3", {}, title), ...children);
}

function buildBenefitDetail(item) {
  const body = $("#detail-body");
  body.replaceChildren();
  const archived = viewStatus(item) === "archived";
  const head = el("div", { class: "detail-head" },
    el("div", {},
      el("p", { class: "detail-kicker" }, `${item.provider} · ${CATEGORY_LABEL[item.category] || item.category}`),
      el("h2", { class: "detail-title", id: "detail-title" }, item.name),
      el("p", { class: "detail-score" }, `Nota ${item.grade} · ${item.score ?? "—"}/100 · conferido em ${fmtDate(item.lastCheckedAt)}`)
    )
  );
  body.append(head);

  body.append(detailSection("Benefício", el("p", {}, item.benefit)));

  body.append(detailSection("Valor verificado",
    el("p", { class: "detail-value" }, item.value || "Não verificado"),
    item.valueNote ? el("p", { class: "detail-note" }, item.valueNote) : null
  ));

  const gradeWrap = el("div", { class: "grade-line" }, el("span", {}, `Nota ${item.grade}`), el("strong", {}, `${item.score ?? "—"}/100`));
  body.append(detailSection("Por que essa nota", gradeWrap, el("p", {}, item.gradeReason || "—"), el("p", { class: "detail-note" }, state.meta?.rubric || "")));

  const deadline = deadlineInfo(item);
  const timing = [];
  if (item.expiresAt) timing.push(el("p", {}, `Data marcada: ${fmtDate(item.expiresAt)}`));
  if (item.validityAfterActivationDays != null) timing.push(el("p", {}, item.validityNote || `Janela de ${item.validityAfterActivationDays} dias após ativação.`));
  if (deadline) timing.push(el("p", { class: "detail-value", style: undefined }, deadline.text));
  timing.push(el("p", {}, `Renovação: ${item.alerts?.renewal?.text || "Não verificada."}`));
  if (state.activated[item.id]) timing.push(el("p", { class: "detail-note" }, `Você marcou como resgatado em ${fmtDate(state.activated[item.id].activatedAt)} (controle local).`));
  if (!timing.length) timing.push(el("p", {}, "Sem prazo fixo publicado."));
  body.append(detailSection("Prazo e renovação", ...timing));

  if (item.conditions?.length) {
    body.append(detailSection("Condições de resgate", el("ol", { class: "cond-list" }, item.conditions.map((c) => el("li", {}, c)))));
  }

  const alerts = item.alerts || {};
  const alertRows = Object.entries(alerts).filter(([, a]) => a).map(([key, a]) => alertRow(key, a));
  if (alertRows.length) body.append(detailSection("Sinais de risco e região", el("ul", { class: "alert-list" }, alertRows)));

  if (archived) {
    const reason = item.archiveReason || `Prazo vencido em ${fmtDate((fixedDeadline(item) || new Date()).toISOString())}. Será arquivado na próxima patrulha.`;
    body.append(el("div", { class: "archive-box" }, el("strong", {}, archivedLabel(item)), reason));
  }

  const evidence = el("ul", { class: "evidence-list" });
  (item.evidence || []).forEach((ev) => {
    const li = el("li", {});
    li.append(el("a", { href: ev.url, target: "_blank", rel: "noopener noreferrer" }, ev.url));
    li.append(el("p", {}, ev.note));
    li.append(el("span", { class: "checked" }, `Conferido em ${fmtDate(ev.checkedAt)}`));
    evidence.append(li);
  });
  body.append(detailSection("Evidências na fonte oficial", evidence));

  const meta = el("p", { class: "detail-note" },
    `Descoberto via ${item.discoveredVia || "patrulha"}. Adicionado em ${fmtDate(item.addedAt)}.`,
    item.newUserOnly ? " Restrito a contas novas." : ""
  );

  const actions = el("div", { class: "detail-actions" });
  actions.append(el("a", { class: "btn btn-primary", href: item.officialUrl, target: "_blank", rel: "noopener noreferrer" }, "Abrir fonte oficial ↗"));
  const claimed = isClaimed(item) && viewStatus(item) === "active";
  const actEntry = state.activated[item.id];
  const claimLabel = archived ? "Oferta arquivada" : actEntry ? "Desmarcar resgate local" : (item.validityAfterActivationDays != null && !item.permanent ? `Iniciar contagem de ${item.validityAfterActivationDays} dias` : "Marcar como resgatado");
  actions.append(el("button", {
    type: "button", class: `btn btn-lime btn-claim${archived ? " " : ""}`, disabled: archived,
    dataset: { action: "claim", id: item.id }
  }, claimLabel));
  actions.append(el("button", {
    type: "button", class: "btn btn-light", dataset: { action: "fav", id: item.id }, "aria-pressed": String(state.favorites.has(item.id))
  }, state.favorites.has(item.id) ? "★ Na coleção" : "☆ Guardar na coleção"));

  body.append(meta, actions,
    el("p", { class: "detail-fine" }, "O botão de resgate é só um controle local deste navegador: ele não faz login, cadastro, pagamento nem resgate em nenhum serviço. Nenhum dado seu é enviado.")
  );
  if (claimed && !archived) body.append(el("p", { class: "detail-fine" }, claimedByAccount(item) ? "Este benefício corresponde a uma conta que você já tem configurada no 9router." : "Você marcou este benefício como resgatado localmente."));
}

function buildMethodDetail() {
  const body = $("#detail-body");
  body.replaceChildren();
  body.append(el("div", { class: "detail-head" }, el("div", {},
    el("p", { class: "detail-kicker" }, "Método HUNTER"),
    el("h2", { class: "detail-title", id: "detail-title" }, "Como a gente classifica")
  )));
  body.append(detailSection("A regra", 
    el("p", {}, state.meta?.rubric || ""),
    el("p", {}, "Só entra no catálogo o que foi conferido em fonte oficial (página do provedor, documentação ou anúncio oficial). Achados em X, Reddit, GitHub, LINUX DO e V2EX servem como pista, nunca como prova.")
  ));
  const ul = el("ul", { class: "cond-list" });
  [
    ["S (85–100)", "valor alto, recorrente ou difícil de superar, sem cartão ou com risco muito baixo."],
    ["A (70–84)", "muito bom, mas com alguma condição relevante: região não confirmada, conta antiga exigida, cota menor ou dependência de provedor pequeno."],
    ["B (55–69)", "útil, porém com cartão obrigatório, prazo curto ou risco de cobrança que exige atenção."],
    ["C (abaixo de 55)", "vale só como teste pontual: crédito baixo, expira rápido ou exige meio de pagamento."]
  ].forEach(([k, v]) => ul.append(el("li", {}, el("strong", {}, `${k} — `), v)));
  body.append(detailSection("Faixas de nota", ul));
  body.append(detailSection("Sinais que sempre aparecem no card",
    el("ul", { class: "cond-list" },
      el("li", {}, "Cartão: sem cartão, exige cartão ou não confirmado."),
      el("li", {}, "Renovação: sem renovação, risco baixo, pode cobrar ou não verificado."),
      el("li", {}, "Identidade, região, restrição a conta nova e uso de dados no tier gratuito."),
      el("li", {}, "Valor só aparece quando é verificável; caso contrário, escrevemos \"Não verificado\".")
    )
  ));
  body.append(detailSection("O que o HUNTER nunca faz",
    el("p", {}, "Sem autorização explícita, não faz login, cadastro, pagamento, assinatura, resgate nem envia dados seus para ninguém. A patrulha só lê fontes públicas e atualiza o catálogo local.")
  ));
  body.append(detailSection("Patrulha",
    el("p", {}, `${state.meta?.nextPatrol || "3x ao dia"}. Alertas só quando surge um S novo, algo importante vence em ~24h ou há risco de cobrança — no máximo 5 por rodada. Sem novidade que preste, fica em silêncio.`)
  ));
  const actions = el("div", { class: "detail-actions" });
  actions.append(el("button", { type: "button", class: "btn btn-dark", dataset: { action: "close-detail" } }, "Entendi"));
  body.append(actions);
}

function refreshDialog() {
  const dialog = $("#detail");
  if (!dialog.open) return;
  if (state.detailMode === "method") { buildMethodDetail(); return; }
  const item = state.items.find((i) => i.id === state.detailId);
  if (!item) { dialog.close(); return; }
  buildBenefitDetail(item);
}
function openDialog(mode, id = null) {
  state.detailMode = mode;
  state.detailId = id;
  const dialog = $("#detail");
  if (!dialog.open) {
    document.body.classList.add("modal-open");
    dialog.showModal();
  }
  refreshDialog();
  $("#detail-close")?.focus();
}

function toggleFavorite(id) {
  if (state.favorites.has(id)) { state.favorites.delete(id); toast("Removido da coleção"); }
  else { state.favorites.add(id); toast("Guardado na sua coleção"); }
  saveFavorites();
  renderGrid();
  refreshDialog();
}
function toggleClaim(id) {
  const item = state.items.find((i) => i.id === id);
  if (!item || viewStatus(item) === "archived") return;
  if (state.activated[id]) {
    delete state.activated[id];
    toast("Resgate local desmarcado");
  } else {
    state.activated[id] = { activatedAt: new Date().toISOString() };
    const days = item.validityAfterActivationDays;
    toast(days != null ? `Contagem de ${days} dias iniciada neste navegador` : "Marcado como resgatado neste navegador");
  }
  saveActivated();
  renderGrid();
  refreshDialog();
}

let toastTimer = null;
function toast(message) {
  const node = $("#toast");
  node.textContent = message;
  node.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove("show"), 2600);
}

function wireEvents() {
  $("#grid").addEventListener("click", (event) => {
    const btn = event.target.closest("[data-action]");
    if (!btn) return;
    const { action, id } = btn.dataset;
    if (action === "fav") toggleFavorite(id);
    else if (action === "open") openDialog("benefit", id);
  });
  $("#detail-body").addEventListener("click", (event) => {
    const btn = event.target.closest("[data-action]");
    if (!btn) return;
    if (btn.dataset.action === "fav") toggleFavorite(btn.dataset.id);
    else if (btn.dataset.action === "claim") toggleClaim(btn.dataset.id);
    else if (btn.dataset.action === "close-detail") $("#detail").close();
  });
  $("#detail-close").addEventListener("click", () => $("#detail").close());
  const dialog = $("#detail");
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener("close", () => { document.body.classList.remove("modal-open"); state.detailMode = null; state.detailId = null; });
  $("#open-method").addEventListener("click", () => openDialog("method"));
  $("#search").addEventListener("input", (event) => { state.query = event.target.value; renderGrid(); });
  $("#category").addEventListener("change", (event) => { state.category = event.target.value; renderGrid(); });
  $("#nocard").addEventListener("change", (event) => { state.noCard = event.target.checked; renderGrid(); });
  window.addEventListener("hashchange", () => {
    const id = location.hash.slice(1);
    if (TABS.some((t) => t.id === id) && id !== state.tab) selectTab(id);
  });
}

function fillStaticMeta() {
  const meta = state.meta || {};
  document.title = `${meta.brand || "HUNTER"} — ${meta.title || "Central de Benefícios Gratuitos"}`;
  $("#patrol-number").textContent = meta.patrolNumber ?? "1";
  $("#patrol-date").textContent = fmtDate(meta.patrolAt);
  $("#rubric-line").textContent = meta.rubric || $("#rubric-line").textContent;
  $("#footer-disclaimer").textContent = meta.disclaimer || "";
  $("#footer-schedule").textContent = `${meta.nextPatrol || "3x ao dia"} · próxima patrulha automática`;
}

function showLoadError(message) {
  const empty = $("#empty");
  empty.replaceChildren(el("strong", {}, "Não foi possível carregar o catálogo"), el("p", {}, message));
  empty.hidden = false;
  $("#grid").replaceChildren();
}

async function init() {
  state.favorites = loadFavorites();
  state.activated = loadActivated();
  wireEvents();
  try {
    const [benefitsRes, profileRes, runsRes] = await Promise.all([
      fetch("data/benefits.json", { cache: "no-cache" }),
      fetch("data/profile.json", { cache: "no-cache" }),
      fetch("data/runs.json", { cache: "no-cache" }).catch(() => null)
    ]);
    if (!benefitsRes.ok) throw new Error(`benefits.json: HTTP ${benefitsRes.status}`);
    const data = await benefitsRes.json();
    if (!Array.isArray(data?.benefits)) throw new Error("benefits.json sem a lista 'benefits'.");
    state.meta = data.meta || {};
    state.items = data.benefits;
    if (profileRes.ok) {
      const profile = await profileRes.json();
      if (profile && typeof profile === "object") state.profile = { ...state.profile, ...profile };
    }
    if (runsRes?.ok) {
      const runs = await runsRes.json();
      if (Array.isArray(runs?.runs)) state.runs = runs.runs;
    }
    const fromHash = location.hash.slice(1);
    state.tab = TABS.some((t) => t.id === fromHash) ? fromHash : "hoje";
    if (!TABS.some((t) => t.id === fromHash)) history.replaceState(null, "", `#${state.tab}`);
    fillStaticMeta();
    buildTabs();
    renderGrid();
  } catch (error) {
    console.error(error);
    showLoadError("Verifique se você abriu o site por um servidor HTTP (ex.: GitHub Pages ou `python -m http.server`), e não direto pelo arquivo. Os dados ficam em data/benefits.json.");
  }
}

init();
