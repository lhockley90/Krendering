/* K Rendering HQ: the CRM. Today, job pipeline, diary, enquiries, customers, automatic messages, insights, settings.
   Talks straight to Supabase over REST. Every request is checked by row level security, so only
   people on the K Rendering team list can read or change anything. */
(() => {
  const C = window.KR, API = C.supabaseUrl, KEY = C.supabaseKey;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (p) => p == null ? "" : "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 });
  const kmoney = (p) => !p ? "£0" : p >= 100000000 ? "£" + (p / 100000000).toFixed(1) + "m" : p >= 1000000 ? "£" + (p / 100000).toFixed(p >= 10000000 ? 0 : 1) + "k" : money(p);
  const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const TZ = { timeZone: "Europe/London" };
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
  const SITE = location.origin;
  const BIZ = C.biz;

  /* ---------------- time helpers (always UK time) ---------------- */
  const londonDate = (d = new Date()) => new Date(d).toLocaleDateString("en-CA", TZ);
  const londonTime = (iso) => new Date(iso).toLocaleTimeString("en-GB", { ...TZ, hour: "2-digit", minute: "2-digit", hour12: false });
  const niceTime = (iso) => new Date(iso).toLocaleTimeString("en-GB", { ...TZ, hour: "numeric", minute: "2-digit", hour12: true }).replace(":00", "").replace(" ", "").toLowerCase();
  const niceDay = (iso) => new Date(iso).toLocaleDateString("en-GB", { ...TZ, weekday: "short", day: "numeric", month: "short" });
  const ymdDay = (ymd) => niceDay(ymd + "T12:00:00Z");
  const longDay = (ymd) => new Date(ymd + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  const addDays = (ymd, n) => new Date(new Date(ymd + "T12:00:00Z").getTime() + n * 864e5).toISOString().slice(0, 10);
  function londonISO(ymd, hm) {
    const [y, m, d] = ymd.split("-").map(Number), [hh, mm] = hm.split(":").map(Number);
    const utc = Date.UTC(y, m - 1, d, hh, mm);
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { ...TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(utc)).map((x) => [x.type, x.value]));
    const asLondon = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute);
    return new Date(utc - (asLondon - utc)).toISOString();
  }
  function ago(ts) {
    const m = Math.round((Date.now() - new Date(ts)) / 60000);
    if (m < 1) return "just now"; if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60); if (h < 24) return `${h}h ago`;
    const d = Math.round(h / 24); if (d === 1) return "yesterday"; if (d < 7) return `${d} days ago`;
    return niceDay(ts);
  }
  const daysSince = (ts) => Math.floor((Date.now() - new Date(ts)) / 864e5);
  const first = (n) => String(n || "").trim().split(/\s+/)[0] || "there";
  const intl = (p) => { const d = String(p || "").replace(/\D/g, ""); return d.startsWith("0") ? "44" + d.slice(1) : d; };
  const wa = (p, t) => `https://wa.me/${intl(p)}?text=${encodeURIComponent(t)}`;
  const sms = (p, t) => `sms:${String(p || "").replace(/\s/g, "")}${isIOS ? "&" : "?"}body=${encodeURIComponent(t)}`;
  const maps = (q) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
  const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const pence = (v) => (v === "" || v == null ? null : Math.round(+v * 100));
  const pounds = (p) => (p == null ? "" : p / 100);

  function toast(msg) {
    const t = $("#toast"); t.textContent = msg; t.classList.add("show");
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 3000);
  }

  /* ---------------- auth (Supabase Auth over REST) ---------------- */
  let session = null;
  try { session = JSON.parse(localStorage.getItem("kr_admin") || "null"); } catch {}
  const saveSession = (s) => { session = s; try { s ? localStorage.setItem("kr_admin", JSON.stringify(s)) : localStorage.removeItem("kr_admin"); } catch {} };
  async function authCall(path, body) {
    const r = await fetch(`${API}/auth/v1/${path}`, { method: "POST", headers: { apikey: KEY, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error_description || d.msg || d.message || "Sign in failed");
    return d;
  }
  async function refresh() {
    if (!session?.refresh_token) throw new Error("signed out");
    const d = await authCall("token?grant_type=refresh_token", { refresh_token: session.refresh_token });
    saveSession({ access_token: d.access_token, refresh_token: d.refresh_token, expires_at: d.expires_at || Math.floor(Date.now() / 1000) + d.expires_in, email: d.user?.email || session.email });
  }
  const friendly = (m) => /kr_no_double_booking|exclusion/i.test(m) ? "That overlaps another survey. Pick a different time." : /violates check constraint/i.test(m) ? "One of those values is out of range." : m;
  async function req(path, { method = "GET", body, prefer } = {}, retry = true) {
    if (!session) throw new Error("signed out");
    if (session.expires_at * 1000 - Date.now() < 90000) await refresh().catch(() => { saveSession(null); showLogin(); throw new Error("signed out"); });
    const headers = { apikey: KEY, Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" };
    if (prefer) headers.Prefer = prefer;
    const r = await fetch(`${API}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status === 401 && retry) { await refresh().catch(() => {}); return req(path, { method, body, prefer }, false); }
    const text = await r.text();
    const data = text ? JSON.parse(text) : null;
    if (!r.ok) throw new Error(friendly(data?.message || `Request failed (${r.status})`));
    return data;
  }
  const db = {
    get: (q) => req(`/rest/v1/${q}`),
    insert: (t, body) => req(`/rest/v1/${t}`, { method: "POST", body, prefer: "return=representation" }),
    update: (t, match, body) => req(`/rest/v1/${t}?${match}`, { method: "PATCH", body, prefer: "return=representation" }),
    remove: (t, match) => req(`/rest/v1/${t}?${match}`, { method: "DELETE" }),
    rpc: (fn, args = {}) => req(`/rest/v1/rpc/${fn}`, { method: "POST", body: args }),
  };

  function showLogin(message) {
    $("#loginView").hidden = false; $("#appView").hidden = true; $("#tabs").hidden = true;
    $("#signOutBtn").hidden = true; $("#refreshBtn").hidden = true;
    if (message) { $("#lMsg").className = "form-msg is-error"; $("#lMsg").textContent = message; }
    setTimeout(() => $("#lEmail").focus(), 50);
  }
  async function enter() {
    let ok = false;
    try { ok = await db.rpc("kr_is_admin"); } catch {}
    if (!ok) { saveSession(null); return showLogin("This login isn't on the K Rendering team list."); }
    $("#loginView").hidden = true; $("#appView").hidden = false; $("#tabs").hidden = false;
    $("#signOutBtn").hidden = false; $("#refreshBtn").hidden = false;
    await load();
    go(location.hash.slice(1) || "today");
  }
  $("#loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("#lBtn"); btn.disabled = true; $("#lMsg").textContent = "";
    try {
      const d = await authCall("token?grant_type=password", { email: $("#lEmail").value.trim(), password: $("#lPass").value });
      saveSession({ access_token: d.access_token, refresh_token: d.refresh_token, expires_at: d.expires_at || Math.floor(Date.now() / 1000) + d.expires_in, email: d.user?.email });
      $("#lPass").value = "";
      await enter();
    } catch { showLogin("Email or password not recognised."); }
    finally { btn.disabled = false; }
  });
  $("#signOutBtn").addEventListener("click", async () => {
    try { await fetch(`${API}/auth/v1/logout`, { method: "POST", headers: { apikey: KEY, Authorization: `Bearer ${session.access_token}` } }); } catch {}
    saveSession(null); showLogin();
  });
  $("#refreshBtn").addEventListener("click", () => load().then(() => toast("Up to date")));

  /* ---------------- data ---------------- */
  const S = {
    clients: [], enquiries: [], visits: [], services: [], settings: {}, hours: [], timeoff: [], templates: [], messages: [], clicks: [], admins: [],
    tab: "today", day: londonDate(), inboxFilter: "new", cliFilter: "all", msgFilter: "manual", search: "", period: 90, provider: null, showLost: false,
  };
  const client = (id) => S.clients.find((c) => c.id === id);
  const service = (slug) => S.services.find((s) => s.slug === slug);
  const svcNames = (slugs) => (slugs || []).map((s) => service(s)?.name || s).join(", ") || "Job";
  const enquiry = (id) => S.enquiries.find((e) => e.id === id);

  async function load() {
    const since = new Date(Date.now() - 400 * 864e5).toISOString();
    const [clients, enquiries, visits, services, settings, hours, timeoff, templates, messages, clicks, admins] = await Promise.all([
      db.get("kr_clients?select=*&order=created_at.desc&limit=5000"),
      db.get("kr_enquiries?select=*&order=created_at.desc&limit=3000"),
      db.get(`kr_visits?select=*&starts_at=gte.${since}&order=starts_at&limit=5000`),
      db.get("kr_services?select=*&order=sort"),
      db.get("kr_settings?select=*&id=eq.1"),
      db.get("kr_availability?select=*&order=weekday,start_time"),
      db.get(`kr_time_off?select=*&ends_at=gte.${new Date(Date.now() - 30 * 864e5).toISOString()}&order=starts_at`),
      db.get("kr_templates?select=*&order=sort"),
      db.get("kr_messages?select=*&order=created_at.desc&limit=500"),
      db.get(`kr_clicks?select=kind,at,utm_source,referrer&at=gte.${since}&limit=20000`),
      db.get("kr_admins?select=*&order=added_at"),
    ]).catch((e) => { toast("Couldn't load: " + e.message); throw e; });
    Object.assign(S, { clients, enquiries, visits, services, settings: settings[0] || {}, hours, timeoff, templates, messages, clicks, admins });
    $("#syncTime").textContent = "Updated " + new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    badges();
    render();
  }
  setInterval(() => { if (document.visibilityState === "visible" && session && !$("#appView").hidden && !$("#sheet").open && !document.activeElement?.matches("input, textarea, select")) load().catch(() => {}); }, 60000);

  function badges() {
    const n = S.enquiries.filter((r) => !r.seen_at).length;
    $("#badgeInbox").hidden = !n; $("#badgeInbox").textContent = n;
    const m = S.messages.filter((x) => x.status === "manual").length;
    $("#badgeMsgs").hidden = !m; $("#badgeMsgs").textContent = m;
    document.title = (n ? `(${n}) ` : "") + "K Rendering HQ";
  }

  /* ---------------- navigation ---------------- */
  const VIEWS = { today: renderToday, pipeline: renderPipeline, diary: renderDiary, inbox: renderInbox, customers: renderCustomers, messages: renderMessages, insights: renderInsights, settings: renderSettings };
  function go(tab) {
    if (!VIEWS[tab]) tab = "today";
    S.tab = tab;
    $$("#tabs button").forEach((b) => { if (b.dataset.tab === tab) { b.setAttribute("aria-current", "page"); b.scrollIntoView({ inline: "center", block: "nearest" }); } else b.removeAttribute("aria-current"); });
    $$(".view").forEach((v) => (v.hidden = v.id !== "v-" + tab));
    history.replaceState(null, "", "#" + tab);
    render();
    scrollTo({ top: 0 });
  }
  $$("#tabs button").forEach((b) => b.addEventListener("click", () => go(b.dataset.tab)));
  const render = () => VIEWS[S.tab]?.();

  /* ---------------- shared bits ---------------- */
  const STAGES = [["new", "New"], ["contacted", "Contacted"], ["survey", "Survey booked"], ["quoted", "Quoted"], ["won", "Won"], ["scheduled", "Scheduled"], ["in_progress", "On site"], ["completed", "Completed"], ["lost", "Lost"]];
  const stageLabel = Object.fromEntries(STAGES);
  const stageTag = { new: "blue", contacted: "", survey: "blue", quoted: "amber", won: "green", scheduled: "green", in_progress: "dark", completed: "green", lost: "red" };
  const kindLabel = { quote: "Quote request", survey: "Survey booked online", estimate: "Estimate", callback: "Call-back", list: "Offer list" };
  const propLabel = { terraced: "Terraced", semi: "Semi", detached: "Detached", bungalow: "Bungalow", extension: "Extension", commercial: "Commercial", other: "Other" };
  const surfLabel = { brick: "Brick or block", painted: "Painted or sound render", "old-render": "Failing render", pebbledash: "Pebbledash", block: "Block", "not-sure": "Walls: not sure" };
  const timeLabel = { asap: "ASAP", "1-3-months": "1 to 3 months", "3-6-months": "3 to 6 months", planning: "Just planning" };
  const OPEN = ["new", "contacted", "survey", "quoted", "won", "scheduled", "in_progress"];
  const jobs = () => S.enquiries.filter((e) => e.kind !== "list");
  const value = (e) => e.job_value_pence ?? e.quote_pence ?? e.est_high_pence ?? null;
  const sourceOf = (r) => {
    if (r.utm_source) return r.utm_source;
    const ref = r.referrer || "";
    if (/facebook|fb\./i.test(ref)) return "facebook"; if (/instagram/i.test(ref)) return "instagram";
    if (/google\./i.test(ref)) return "google"; if (/bing\.|duckduckgo|yahoo/i.test(ref)) return "search";
    if (/chatgpt|openai|gemini|perplexity|copilot|claude/i.test(ref)) return "ai-search";
    return ref ? "other website" : "direct";
  };
  const toCall = () => S.enquiries.filter((e) => !e.called_at && e.kind !== "list" && !["lost", "completed"].includes(e.stage) && daysSince(e.created_at) <= 30);
  async function markCalled(id) { await db.update("kr_enquiries", `id=eq.${id}`, { called_at: new Date().toISOString(), seen_at: new Date().toISOString() }); await load(); if ($("#sheet").open) openJob(id); toast("Ticked off. Logged on the job."); }
  const jobOnDay = (e, d) => e.start_date && e.start_date <= d && (e.end_date || e.start_date) >= d && ["scheduled", "in_progress", "completed"].includes(e.stage);

  function openSheet(title, html, onMount) {
    $("#sheetTitle").textContent = title;
    $("#sheetBody").innerHTML = html;
    const d = $("#sheet");
    if (!d.open) d.showModal();
    $("#sheetBody").scrollTop = 0;
    onMount && onMount($("#sheetBody"));
  }
  $("#sheetClose").addEventListener("click", () => $("#sheet").close());
  $("#sheet").addEventListener("click", (e) => { if (e.target.id === "sheet") $("#sheet").close(); });

  async function signedUrls(paths) {
    if (!paths.length) return {};
    try {
      const rows = await req(`/storage/v1/object/sign/kr-photos`, { method: "POST", body: { expiresIn: 3600, paths } });
      return Object.fromEntries((rows || []).filter((r) => r.signedURL).map((r) => [r.path, `${API}/storage/v1${r.signedURL}`]));
    } catch { return {}; }
  }
  function wire(root) {
    $$("[data-go]", root).forEach((b) => b.addEventListener("click", () => { if (b.dataset.filter) S.cliFilter = b.dataset.filter; if (b.dataset.inbox) S.inboxFilter = b.dataset.inbox; go(b.dataset.go); }));
    $$("[data-job]", root).forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); openJob(b.dataset.job); }));
    $$("[data-visit]", root).forEach((b) => b.addEventListener("click", () => openVisit(b.dataset.visit)));
    $$("[data-client]", root).forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); openClient(b.dataset.client); }));
    $$("[data-called]", root).forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); markCalled(b.dataset.called).catch((x) => toast(x.message)); }));
  }
  const visitRow = (v) => {
    const c = client(v.client_id), e = enquiry(v.enquiry_id);
    return `<div class="slot-row"><time>${niceTime(v.starts_at)}<small>${niceTime(v.ends_at)}</small></time>
      <button class="row-card survey ${v.status}" type="button" data-visit="${v.id}"><span class="item-top"><b>${esc(c?.full_name || "Customer")}</b><span class="tag ${v.status === "booked" ? "blue" : v.status === "done" ? "green" : ""}">${v.kind === "survey" ? "Survey" : esc(v.title || "Visit")}${v.status !== "booked" ? `: ${v.status.replace("_", "-")}` : ""}</span></span>
      <span class="small muted">${esc(e ? svcNames(e.services) : "")}${v.address ? ` · ${esc(v.address)}` : ""}</span></button></div>`;
  };
  const jobRow = (e) => {
    const c = client(e.client_id);
    return `<div class="slot-row"><time>All day<small>${e.start_date === e.end_date || !e.end_date ? "" : `to ${ymdDay(e.end_date)}`}</small></time>
      <button class="row-card job ${e.stage}" type="button" data-job="${e.id}"><span class="item-top"><b>${esc(c?.full_name || "Customer")}</b><span class="tag ${stageTag[e.stage]}">${stageLabel[e.stage]}</span></span>
      <span class="small muted">${esc(svcNames(e.services))}${e.postcode ? ` · ${esc(e.postcode)}` : ""}${value(e) ? ` · ${money(value(e))}` : ""}</span></button></div>`;
  };
  const dealCard = (e) => {
    const c = client(e.client_id) || {};
    const stale = e.stage === "quoted" && e.quote_sent_at && daysSince(e.quote_sent_at) >= 7;
    const v = value(e);
    const when = e.stage === "survey" && e.survey_at ? `Survey ${niceDay(e.survey_at)} ${niceTime(e.survey_at)}` : e.stage === "quoted" && e.quote_sent_at ? `Quoted ${ago(e.quote_sent_at)}` : ["scheduled", "in_progress"].includes(e.stage) && e.start_date ? `Starts ${ymdDay(e.start_date)}` : ago(e.created_at);
    return `<button class="deal ${e.seen_at ? "" : "unseen"} ${stale ? "stale" : ""}" type="button" data-job="${e.id}">
      <span class="item-top"><b>${esc(c.full_name || "Unknown")}</b>${v ? `<span class="val">${e.quote_pence || e.job_value_pence ? "" : "~"}${kmoney(v)}</span>` : ""}</span>
      <span class="sub">${esc(svcNames(e.services))}</span>
      <span class="sub">${esc(e.postcode || "")}${e.postcode ? " · " : ""}${esc(when)}${e.offer ? " · offer" : ""}</span>${!e.called_at && !["lost", "completed"].includes(e.stage) ? `<span class="tag blue" style="justify-self:start">Call back</span>` : ""}</button>`;
  };

  const callRow = (e) => {
    const c = client(e.client_id) || {};
    const v = S.visits.find((x) => x.enquiry_id === e.id && x.status === "booked");
    const why = v ? `Booked a survey for ${niceDay(v.starts_at)} at ${niceTime(v.starts_at)}: call to confirm` : e.stage === "won" ? "Accepted the quote: call to agree dates" : `${kindLabel[e.kind]}: call to arrange a survey`;
    return `<article class="item new"><div class="item-top"><b>${esc(c.full_name || "Unknown")}</b><span class="small muted">${ago(e.created_at)}</span></div>
      <p>${esc(why)}. ${esc(svcNames(e.services))}${e.postcode ? `, ${esc(e.postcode)}` : ""}</p>
      <div class="actions">${c.phone ? `<a class="btn btn-sm" href="tel:${esc(c.phone)}">Call ${esc(c.phone)}</a>` : ""}<button class="btn btn-sm btn-ghost" type="button" data-called="${e.id}">Called</button><button class="btn btn-sm btn-ghost" type="button" data-job="${e.id}">Open job</button></div></article>`;
  };

  /* ================= TODAY ================= */
  function renderToday() {
    const today = londonDate();
    const visits = S.visits.filter((v) => londonDate(v.starts_at) === today && v.status !== "cancelled");
    const onSite = jobs().filter((e) => jobOnDay(e, today));
    const fresh = S.enquiries.filter((r) => !r.seen_at);
    const calls = toCall();
    const manual = S.messages.filter((m) => m.status === "manual");
    const quoted = jobs().filter((e) => e.stage === "quoted");
    const chase = quoted.filter((e) => e.quote_sent_at && daysSince(e.quote_sent_at) >= 7);
    const owed = S.clients.filter((c) => c.referral_rewards > c.rewards_given);
    const thisWeek = jobs().filter((e) => e.start_date && e.start_date >= today && e.start_date <= addDays(today, 7) && e.stage === "scheduled");
    const hour = +new Date().toLocaleString("en-GB", { ...TZ, hour: "2-digit", hour12: false });
    $("#v-today").innerHTML = `
      <div class="view-head"><h1>${hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"}</h1><span class="muted">${longDay(today)}</span></div>
      <div class="kpis">
        <button class="kpi ${calls.length ? "alert" : ""}" data-go="today"><b>${calls.length}</b><span>to call back</span></button>
        <button class="kpi" data-go="diary"><b>${visits.length}</b><span>surveys today</span></button>
        <button class="kpi" data-go="diary"><b>${onSite.length}</b><span>jobs on site today</span></button>
        <button class="kpi" data-go="pipeline"><b>${kmoney(quoted.reduce((s, e) => s + (e.quote_pence || 0), 0))}</b><span>out on quote (${quoted.length})</span></button>
        <button class="kpi ${manual.length ? "alert" : ""}" data-go="messages"><b>${manual.length}</b><span>messages to send</span></button>
        <button class="kpi" data-go="customers" data-filter="rewards"><b>${owed.length}</b><span>referral rewards owed</span></button>
      </div>
      <div class="card callbacks"><h2>Call back${calls.length ? ` (${calls.length})` : ""}</h2>
        ${calls.length ? `<div class="list">${calls.map(callRow).join("")}</div>` : `<p class="muted">Everyone's been called back. New bookings and enquiries land here with a push alert to your phone.</p>`}</div>
      <div class="cols">
        <div class="card"><h2>Today</h2>
          ${visits.length || onSite.length ? `<div class="agenda">${onSite.map(jobRow).join("")}${visits.map(visitRow).join("")}</div>` : `<p class="muted">Nothing in the diary today.</p>`}
          <div class="actions"><button class="btn btn-sm btn-ghost" type="button" id="tSurvey">Book a survey</button><button class="btn btn-sm btn-ghost" type="button" id="tJob">Add a job</button></div></div>
        <div class="card"><h2>New enquiries</h2>${fresh.length ? `<div class="list">${fresh.slice(0, 5).map(dealCard).join("")}</div>` : `<p class="muted">All caught up.</p>`}
          <button class="btn btn-sm btn-ghost" type="button" data-go="inbox">Open enquiries</button></div>
        <div class="card"><h2>Quotes to chase</h2>${chase.length ? `<div class="list">${chase.slice(0, 6).map(dealCard).join("")}</div>` : `<p class="muted">No quotes older than a week without a reply. Follow-ups go out automatically at ${S.settings.chase_1_days || 3} and ${S.settings.chase_2_days || 10} days.</p>`}</div>
        <div class="card"><h2>Starting in the next 7 days</h2>${thisWeek.length ? `<div class="agenda">${thisWeek.map(jobRow).join("")}</div>` : `<p class="muted">No jobs starting this week.</p>`}</div>
      </div>
      ${S.clients.some((c) => c.is_sample) ? `<p class="small muted">Demo data is loaded. Remove it in Settings before going live.</p>` : ""}`;
    wire($("#v-today"));
    $("#tSurvey").addEventListener("click", () => visitForm({ date: today }));
    $("#tJob").addEventListener("click", () => newJobForm());
  }

  /* ================= PIPELINE ================= */
  function renderPipeline() {
    const lanes = STAGES.filter(([k]) => k !== "lost" || S.showLost);
    const recent = (e) => e.stage !== "completed" || daysSince(e.completed_at || e.updated_at) <= 45;
    const all = jobs().filter(recent);
    const openVal = all.filter((e) => OPEN.includes(e.stage)).reduce((s, e) => s + (value(e) || 0), 0);
    const wonVal = all.filter((e) => ["won", "scheduled", "in_progress"].includes(e.stage)).reduce((s, e) => s + (value(e) || 0), 0);
    $("#v-pipeline").innerHTML = `
      <div class="view-head"><h1>Pipeline</h1><div class="actions">
        <span class="tag">Open ${kmoney(openVal)}</span><span class="tag green">Won, not finished ${kmoney(wonVal)}</span>
        <label class="switch small"><input type="checkbox" id="pLost" ${S.showLost ? "checked" : ""}>Show lost</label>
        <button class="btn btn-sm" type="button" id="pNew">Add a job</button></div></div>
      <p class="small muted">Tap a job to book the survey, send the quote, set dates or finish it. Messages to the customer go out automatically at each step. Completed jobs show for 45 days.</p>
      <div class="board">${lanes.map(([k, l]) => {
        const rows = all.filter((e) => e.stage === k);
        return `<section class="lane" aria-label="${l}"><div class="lane-head"><b>${l}</b><span>${rows.length}${rows.some(value) ? ` · ${kmoney(rows.reduce((s, e) => s + (value(e) || 0), 0))}` : ""}</span></div>${rows.map(dealCard).join("")}</section>`;
      }).join("")}</div>`;
    const root = $("#v-pipeline"); wire(root);
    $("#pLost").addEventListener("change", (e) => { S.showLost = e.target.checked; renderPipeline(); });
    $("#pNew").addEventListener("click", () => newJobForm());
  }

  /* ================= JOB SHEET ================= */
  async function openJob(id) {
    const e = enquiry(id); if (!e) return;
    const c = client(e.client_id) || {};
    if (!e.seen_at) { db.update("kr_enquiries", `id=eq.${id}`, { seen_at: new Date().toISOString() }).then(() => { e.seen_at = new Date().toISOString(); badges(); }).catch(() => {}); }
    const visits = S.visits.filter((v) => v.enquiry_id === id).sort((a, b) => b.starts_at.localeCompare(a.starts_at));
    const addr = [e.address, e.postcode].filter(Boolean).join(", ");
    const project = `${SITE}/project/?p=${c.project_token}`;
    const hi = `Hi ${first(c.full_name)}, it's K Rendering.`;
    const reply = {
      new: `${hi} Thanks for your enquiry about ${svcNames(e.services).toLowerCase()}. When would suit for a free survey? We can come and measure up and talk through finishes.`,
      contacted: `${hi} Just following up about your free survey. When suits you?`,
      survey: `${hi} Just confirming your survey${e.survey_at ? ` on ${niceDay(e.survey_at)} at ${niceTime(e.survey_at)}` : ""}. See you then!`,
      quoted: `${hi} Just checking you got your quote${e.quote_pence ? ` (${money(e.quote_pence)})` : ""}. Any questions, give me a shout. You can accept it here: ${project}`,
      won: `${hi} Thanks for going ahead! When would suit for us to start?`,
      scheduled: `${hi} Just confirming we start on ${e.start_date ? longDay(e.start_date) : "the date we agreed"}.`,
      in_progress: `${hi} Quick update on your job:`,
      completed: `${hi} Thanks again for choosing us.${S.settings.review_url ? ` If you're happy with the work, a quick review would really help: ${S.settings.review_url}` : ""}`,
      lost: `${hi}`,
    }[e.stage];
    openSheet(`${c.full_name || "Job"} · ${e.ref}`, `
      <div class="meta-row"><span class="tag ${stageTag[e.stage]}">${stageLabel[e.stage]}</span><span class="tag">${kindLabel[e.kind]}</span>${e.offer ? `<span class="tag blue">${esc(S.settings.offer_title || "Offer")} claimed</span>` : ""}<span class="tag">from ${esc(sourceOf(e))}</span>${c.referred_by ? `<span class="tag green">referred by ${esc(client(c.referred_by)?.full_name || "a customer")}</span>` : ""}<span class="tag">${ago(e.created_at)}</span></div>
      <div class="card">
        <h2>${esc(svcNames(e.services))}</h2>
        <div class="meta-row">${e.property_type ? `<span class="tag">${propLabel[e.property_type]}</span>` : ""}${e.surface ? `<span class="tag amber">${surfLabel[e.surface]}</span>` : ""}${(e.elevations || []).length ? `<span class="tag">${esc(e.elevations.join(", "))}</span>` : ""}${e.area_m2 ? `<span class="tag">~${e.area_m2} m²</span>` : ""}${e.timeframe ? `<span class="tag">${timeLabel[e.timeframe]}</span>` : ""}${e.est_low_pence ? `<span class="tag blue">Website estimate ${money(e.est_low_pence)} to ${money(e.est_high_pence)}</span>` : ""}</div>
        ${e.message ? `<p><b>Message:</b> ${esc(e.message)}</p>` : ""}
        ${addr ? `<p><a class="link" href="${maps(addr)}" target="_blank" rel="noopener">${esc(addr)}</a></p>` : ""}
        ${(e.photos || []).length ? `<div class="thumbs" id="jPhotos"><span class="small muted">Loading photos…</span></div>` : ""}
        <p class="small muted">${esc(c.phone || "")}${c.phone && c.email ? " · " : ""}${esc(c.email || "")}</p>
        <div class="actions">
          ${c.phone ? `<a class="btn btn-sm" href="${wa(c.phone, reply)}" target="_blank" rel="noopener">WhatsApp</a><a class="btn btn-sm btn-ghost" href="tel:${esc(c.phone)}">Call</a><a class="btn btn-sm btn-ghost" href="${sms(c.phone, reply)}">Text</a>` : ""}
          ${c.email ? `<a class="btn btn-sm btn-ghost" href="mailto:${esc(c.email)}?subject=${encodeURIComponent(`K Rendering: ${svcNames(e.services)}`)}&body=${encodeURIComponent(reply)}">Email</a>` : ""}
          <button class="btn btn-sm btn-ghost" type="button" data-client="${e.client_id}">Customer</button>
          ${e.called_at ? `<span class="small muted">Called back ${ago(e.called_at)}</span>` : `<button class="btn btn-sm btn-bright" type="button" data-called="${e.id}">Called back</button>`}
        </div>
      </div>

      <div class="card"><h2>Stage</h2>
        <div class="stage-pick">${STAGES.map(([k, l]) => `<button type="button" data-stage="${k}" aria-pressed="${k === e.stage}">${l}</button>`).join("")}</div>
        <p class="small muted">Moving to Quoted sends the quote, Won thanks them, setting a start date books the job in, and Completed sends the thank-you with your review link.</p></div>

      <div class="card"><h2>Survey</h2>
        ${visits.length ? `<div class="agenda">${visits.map(visitRow).join("")}</div>` : `<p class="muted small">No survey booked.</p>`}
        <button class="btn btn-sm btn-ghost" type="button" id="jSurvey">Book a survey</button></div>

      <form class="card" id="jQuote" novalidate><h2>Quote</h2>
        <div class="grid-2">
          <div class="field"><label class="label" for="qAmt">Quote total (£)</label><input id="qAmt" type="number" min="0" step="1" value="${pounds(e.quote_pence)}" placeholder="e.g. 6400"></div>
          <div class="field"><label class="label" for="qValid">Valid until</label><input id="qValid" type="date" value="${e.quote_valid_until || ""}"></div>
        </div>
        <div class="field"><label class="label" for="qNote">What's included (the customer sees this)</label><textarea id="qNote" maxlength="1500" placeholder="e.g. Scaffold to all elevations. Remove failing pebbledash, mesh and base coat, white silicone render. Clean up and waste removal.">${esc(e.quote_note || "")}</textarea></div>
        ${e.offer && S.settings.offer_percent ? `<p class="small muted">${esc(S.settings.offer_title || "Offer")} claimed: remember the ${S.settings.offer_percent}% off in the total.</p>` : ""}
        <p class="form-msg is-error" id="qMsg"></p>
        <div class="actions">${e.stage === "quoted" ? `<button class="btn btn-sm" type="submit">Update quote</button>` : ["new", "contacted", "survey"].includes(e.stage) ? `<button class="btn btn-sm" type="submit" data-send>Send quote to customer</button><button class="btn btn-sm btn-ghost" type="submit">Save without sending</button>` : `<button class="btn btn-sm btn-ghost" type="submit">Save</button>`}</div>
        ${e.quote_sent_at ? `<p class="small muted">Sent ${ago(e.quote_sent_at)}${e.accepted_at ? `, accepted ${ago(e.accepted_at)}${e.accepted_online ? " online" : ""}` : ""}.</p>` : ""}
      </form>

      <form class="card" id="jDates" novalidate><h2>Job dates</h2>
        <div class="grid-2">
          <div class="field"><label class="label" for="jStart">Start date</label><input id="jStart" type="date" value="${e.start_date || ""}"></div>
          <div class="field"><label class="label" for="jEnd">Expected finish</label><input id="jEnd" type="date" value="${e.end_date || ""}"></div>
          <div class="field"><label class="label" for="jVal">Final job value (£)</label><input id="jVal" type="number" min="0" step="1" value="${pounds(e.job_value_pence)}" placeholder="${e.quote_pence ? pounds(e.quote_pence) : ""}"></div>
        </div>
        <p class="small muted">Saving a start date books the job in and sends the customer their dates, then a reminder ${S.settings.job_reminder_days || 2} days before.</p>
        <p class="form-msg is-error" id="dMsg"></p>
        <div class="actions"><button class="btn btn-sm" type="submit">Save dates</button>
          ${["scheduled", "won"].includes(e.stage) ? `<button class="btn btn-sm btn-ghost" type="button" id="jStartNow">Start job (on site)</button>` : ""}
          ${["scheduled", "in_progress", "won"].includes(e.stage) ? `<button class="btn btn-sm btn-bright" type="button" id="jDone">Job finished</button>` : ""}</div>
      </form>

      ${e.stage !== "lost" && e.stage !== "completed" ? `<form class="card" id="jLost" novalidate><h2>Didn't go ahead?</h2>
        <div class="field"><label class="label" for="lReason">Reason (only you see this)</label><input id="lReason" maxlength="200" placeholder="Price, went elsewhere, postponed..."></div>
        <div class="actions"><button class="btn btn-sm btn-ghost" type="submit">Mark as lost</button></div></form>` : e.lost_reason ? `<p class="small muted">Lost: ${esc(e.lost_reason)}</p>` : ""}

      <div class="card"><h2>History</h2>
        <form id="jNote" style="display:flex;gap:8px"><input class="mini" id="jNoteText" placeholder="Add a note" maxlength="500"><button class="btn btn-sm" type="submit">Add</button></form>
        <div class="timeline" id="jTimeline"><div>Loading…</div></div></div>
      <div class="actions"><button class="btn btn-sm btn-ghost" type="button" id="jCopy">Copy customer's project link</button><button class="link small" type="button" id="jDelete">Delete this job</button></div>`,
    async (root) => {
      wire(root);
      if ((e.photos || []).length) {
        const urls = await signedUrls(e.photos);
        $("#jPhotos", root).innerHTML = e.photos.map((p) => urls[p] ? `<a href="${urls[p]}" target="_blank" rel="noopener"><img src="${urls[p]}" alt="Customer photo"></a>` : "").join("") || `<span class="small muted">Photos couldn't load.</span>`;
      }
      const save = async (body, msg) => { await db.update("kr_enquiries", `id=eq.${id}`, body); await load(); openJob(id); if (msg) toast(msg); };
      $$("[data-stage]", root).forEach((b) => b.addEventListener("click", async () => {
        const k = b.dataset.stage; if (k === e.stage) return;
        if (k === "quoted" && e.quote_pence == null) { toast("Add the quote amount below first"); $("#qAmt", root).focus(); return; }
        if (k === "completed" && !confirm("Mark this job as finished? The customer gets a thank-you message with your review link.")) return;
        try { await save({ stage: k }, `Moved to ${stageLabel[k]}`); } catch (x) { toast(x.message); }
      }));
      $("#jSurvey", root).addEventListener("click", () => visitForm({ client_id: e.client_id, enquiry_id: id, address: addr }));
      $("#jQuote", root).addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const send = ev.submitter?.hasAttribute("data-send");
        const amt = pence($("#qAmt", root).value);
        if (send && amt == null) { $("#qMsg", root).textContent = "Add the quote total."; return; }
        try {
          await save({ quote_pence: amt, quote_note: $("#qNote", root).value.trim() || null, quote_valid_until: $("#qValid", root).value || null, ...(send ? { stage: "quoted" } : {}) },
            send ? "Quote sent. Follow-ups are scheduled." : "Quote saved");
        } catch (x) { $("#qMsg", root).textContent = x.message; }
      });
      $("#jDates", root).addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const s = $("#jStart", root).value, en = $("#jEnd", root).value;
        if (en && s && en < s) { $("#dMsg", root).textContent = "The finish date needs to be after the start."; return; }
        try { await save({ start_date: s || null, end_date: en || s || null, job_value_pence: pence($("#jVal", root).value) }, s && s !== e.start_date ? "Job booked in. The customer has their dates." : "Saved"); }
        catch (x) { $("#dMsg", root).textContent = x.message; }
      });
      $("#jStartNow", root)?.addEventListener("click", async () => { try { await save({ stage: "in_progress", start_date: e.start_date || londonDate() }, "Job is on site"); } catch (x) { toast(x.message); } });
      $("#jDone", root)?.addEventListener("click", async () => {
        if (!confirm("Mark this job as finished? The customer gets a thank-you message with your review link.")) return;
        try { await save({ stage: "completed", job_value_pence: pence($("#jVal", root).value) ?? e.job_value_pence }, "Job finished. Thank-you message queued."); } catch (x) { toast(x.message); }
      });
      $("#jLost", root)?.addEventListener("submit", async (ev) => { ev.preventDefault(); try { await save({ stage: "lost", lost_reason: $("#lReason", root).value.trim() || null }, "Marked as lost. Follow-ups cancelled."); } catch (x) { toast(x.message); } });
      $("#jCopy", root).addEventListener("click", () => navigator.clipboard.writeText(project).then(() => toast("Project link copied")));
      $("#jDelete", root).addEventListener("click", async () => { if (!confirm("Delete this job and its history? The customer record stays.")) return; await db.remove("kr_enquiries", `id=eq.${id}`); $("#sheet").close(); await load(); toast("Job deleted"); });
      $("#jNote", root).addEventListener("submit", async (ev) => { ev.preventDefault(); const t = $("#jNoteText", root).value.trim(); if (!t) return; await db.insert("kr_events", { client_id: e.client_id, enquiry_id: id, kind: "note", body: t, by_email: session.email }); $("#jNoteText", root).value = ""; timeline(); });
      async function timeline() {
        const ev = await db.get(`kr_events?select=*&enquiry_id=eq.${id}&order=at.desc&limit=100`).catch(() => []);
        const items = [
          ...ev.map((x) => ({ at: x.at, cls: x.kind === "job" ? "job" : "", text: esc(x.body || x.kind) + (x.amount_pence ? `, ${money(x.amount_pence)}` : "") + (x.by_email ? ` <span class="muted">(${esc(x.by_email)})</span>` : "") })),
          { at: e.created_at, cls: "", text: `${kindLabel[e.kind]} from the ${e.kind === "survey" || e.kind === "quote" || e.kind === "estimate" ? "website" : "website"}` },
          ...S.messages.filter((m) => m.enquiry_id === id && m.audience === "client" && ["sent", "manual", "queued"].includes(m.status)).map((m) => ({ at: m.sent_at || m.send_after || m.created_at, cls: "", text: `Message ${m.status === "sent" ? `sent by ${m.channel}` : m.status === "queued" ? "scheduled" : "ready to send"}: ${esc(m.subject)}` })),
        ].sort((a, b) => String(b.at).localeCompare(String(a.at)));
        $("#jTimeline", root).innerHTML = items.map((i) => `<div class="${i.cls}"><time>${niceDay(i.at)} ${niceTime(i.at)}</time>${i.text}</div>`).join("");
      }
      timeline();
    });
  }

  function newJobForm(pre = {}) {
    const c = pre.client_id ? client(pre.client_id) : null;
    openSheet("Add a job", `
      <form id="njForm" class="fieldset" novalidate>
        <div class="field"><label class="label" for="njName">Customer</label>
          <input id="njName" list="njClients" placeholder="Start typing a name, or a new customer's name" value="${esc(c?.full_name || "")}" autocomplete="off">
          <datalist id="njClients">${S.clients.slice(0, 2000).map((x) => `<option value="${esc(x.full_name)}">${esc(x.phone || x.email || "")}</option>`).join("")}</datalist></div>
        <div class="grid-2" id="njNew"><div class="field"><label class="label" for="njPhone">Mobile (new customer)</label><input id="njPhone" type="tel"></div><div class="field"><label class="label" for="njEmail">Email (new customer)</label><input id="njEmail" type="email"></div></div>
        <fieldset class="fieldset"><legend>Services</legend><div class="seg">${S.services.filter((s) => s.active).map((s) => `<label class="opt"><input type="checkbox" name="nj_svc" value="${s.slug}"><span>${esc(s.name)}</span></label>`).join("")}</div></fieldset>
        <div class="grid-2"><div class="field"><label class="label" for="njAddr">Address</label><input id="njAddr" maxlength="160" value="${esc(c?.address || "")}"></div><div class="field"><label class="label" for="njPost">Postcode</label><input id="njPost" maxlength="9" value="${esc(c?.postcode || "")}"></div></div>
        <div class="field"><label class="label" for="njMsg">Notes</label><textarea id="njMsg" maxlength="1200"></textarea></div>
        <p class="small muted">Jobs you add here don't send the customer an automatic "request received" message.</p>
        <p class="form-msg is-error" id="njErr"></p>
        <button class="btn" type="submit">Add to pipeline</button>
      </form>`, (root) => {
      const nm = $("#njName", root);
      const sync = () => ($("#njNew", root).hidden = !!S.clients.find((x) => x.full_name === nm.value.trim()));
      nm.addEventListener("input", sync); sync();
      $("#njForm", root).addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const err = $("#njErr", root);
        try {
          const name = nm.value.trim(); if (name.length < 2) { err.textContent = "Add the customer's name."; return; }
          const svcs = $$("input[name=nj_svc]:checked", root).map((i) => i.value);
          let cl = S.clients.find((x) => x.full_name === name);
          if (!cl) [cl] = await db.insert("kr_clients", { full_name: name, phone: $("#njPhone", root).value.replace(/[^\d+]/g, "").replace(/^\+44/, "0") || null, email: $("#njEmail", root).value.trim().toLowerCase() || null, address: $("#njAddr", root).value.trim() || null, postcode: $("#njPost", root).value.trim().toUpperCase() || null, source: "manual" });
          const [e] = await db.insert("kr_enquiries", { client_id: cl.id, kind: "callback", services: svcs, address: $("#njAddr", root).value.trim() || cl.address, postcode: $("#njPost", root).value.trim().toUpperCase() || cl.postcode, message: $("#njMsg", root).value.trim() || null, stage: "contacted", seen_at: new Date().toISOString() });
          // callback kind would normally send a "we'll call you back" message: cancel it, this was added by hand
          await db.update("kr_messages", `enquiry_id=eq.${e.id}&status=eq.queued`, { status: "cancelled" }).catch(() => {});
          await load(); openJob(e.id); toast("Job added");
        } catch (x) { err.textContent = x.message; }
      });
    });
  }

  /* ================= DIARY ================= */
  function renderDiary() {
    const day = S.day, start = addDays(day, -((new Date(day + "T12:00:00Z").getUTCDay() + 6) % 7));
    const week = Array.from({ length: 7 }, (_, i) => addDays(start, i));
    const visitsOn = (d) => S.visits.filter((v) => londonDate(v.starts_at) === d && v.status !== "cancelled");
    const jobsOn = (d) => jobs().filter((e) => jobOnDay(e, d));
    const offOn = (d) => S.timeoff.filter((t) => londonDate(t.starts_at) <= d && londonDate(t.ends_at) >= d);
    const items = [...jobsOn(day).map(jobRow),
      ...[...visitsOn(day).map((v) => ({ at: v.starts_at, html: visitRow(v) })), ...offOn(day).map((t) => ({ at: t.starts_at, html: `<div class="slot-row"><time>${niceTime(t.starts_at)}<small>${niceTime(t.ends_at)}</small></time><button class="row-card off" type="button" data-off="${t.id}"><b>${esc(t.note || "Time off")}</b><span class="small muted">Blocked for online surveys. Tap to remove.</span></button></div>` }))]
        .sort((a, b) => a.at.localeCompare(b.at)).map((i) => i.html)];
    const feed = `${SITE}/api/calendar/?key=${S.settings.calendar_key}`;
    $("#v-diary").innerHTML = `
      <div class="view-head"><h1>Diary</h1><div class="actions"><button class="btn btn-sm" type="button" id="dAdd">Book a survey</button><button class="btn btn-sm btn-ghost" type="button" id="dOff">Block time off</button></div></div>
      <div class="cols">
        <div class="card">
          <div class="daybar"><h2>${longDay(day)}</h2>
            <button class="icon-btn" type="button" id="dPrev" aria-label="Previous week">‹</button>
            <button class="btn btn-sm btn-ghost" type="button" id="dToday">Today</button>
            <button class="icon-btn" type="button" id="dNext" aria-label="Next week">›</button></div>
          <div class="weekstrip">${week.map((d) => { const n = visitsOn(d).length + jobsOn(d).length; return `<button type="button" data-day="${d}" aria-pressed="${d === day}"><small>${new Date(d + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short" })}</small><b>${+d.slice(8)}</b><i>${n || ""}</i></button>`; }).join("")}</div>
          <div class="agenda">${items.length ? items.join("") : `<p class="muted">Nothing in the diary. ${hoursFor(day)}</p>`}</div>
        </div>
        <div class="card">
          <h2>Surveys and jobs on your phone</h2>
          <p class="small muted">Subscribe once and every survey and job appears in your phone's calendar automatically (Apple updates every 15 minutes or so; Google can take a few hours).</p>
          <a class="btn btn-sm" href="${feed.replace(/^https?:/, "webcal:")}">Add to iPhone calendar</a>
          <button class="btn btn-sm btn-ghost" type="button" id="dCopy">Copy link for Google Calendar</button>
          <p class="small muted">Google Calendar on a computer: Other calendars, +, From URL, paste the link.</p>
          <details><summary class="small link">Show link</summary><p class="feed-url">${esc(feed)}</p>
            <button class="btn btn-sm btn-ghost" type="button" id="dReset">Make a new private link</button></details>
        </div>
      </div>`;
    const root = $("#v-diary"); wire(root);
    $$("[data-day]", root).forEach((b) => b.addEventListener("click", () => { S.day = b.dataset.day; renderDiary(); }));
    $("#dPrev").addEventListener("click", () => { S.day = addDays(S.day, -7); renderDiary(); });
    $("#dNext").addEventListener("click", () => { S.day = addDays(S.day, 7); renderDiary(); });
    $("#dToday").addEventListener("click", () => { S.day = londonDate(); renderDiary(); });
    $("#dAdd").addEventListener("click", () => visitForm({ date: S.day }));
    $("#dOff").addEventListener("click", timeOffForm);
    $("#dCopy").addEventListener("click", () => navigator.clipboard.writeText(feed).then(() => toast("Link copied")));
    $("#dReset").addEventListener("click", async () => { if (!confirm("Make a new link? Calendars using the old link will stop updating.")) return; await db.update("kr_settings", "id=eq.1", { calendar_key: hex(16) }); await load(); toast("New link made. Subscribe again with it."); });
    $$("[data-off]", root).forEach((b) => b.addEventListener("click", async () => { if (!confirm("Remove this blocked time?")) return; await db.remove("kr_time_off", `id=eq.${b.dataset.off}`); await load(); toast("Time off removed"); }));
  }
  function hoursFor(ymd) {
    const w = new Date(ymd + "T12:00:00Z").getUTCDay();
    const h = S.hours.filter((x) => x.weekday === w);
    return h.length ? `Online surveys ${h.map((x) => `${x.start_time.slice(0, 5)} to ${x.end_time.slice(0, 5)}`).join(" and ")}.` : "No online surveys this day.";
  }

  function visitForm(pre = {}) {
    const c = pre.client_id ? client(pre.client_id) : null;
    openSheet(pre.id ? "Move survey" : "Book a survey", `
      <form id="vForm" class="fieldset" novalidate>
        ${pre.id ? "" : `<div class="field"><label class="label" for="vClient">Customer</label>
          <input id="vClient" list="vClients" placeholder="Start typing a name, or a new customer's name" value="${esc(c?.full_name || "")}" autocomplete="off" ${pre.enquiry_id ? "readonly" : ""}>
          <datalist id="vClients">${S.clients.slice(0, 2000).map((x) => `<option value="${esc(x.full_name)}">${esc(x.phone || x.email || "")}</option>`).join("")}</datalist></div>
          <div class="field" id="vNewWrap" hidden><label class="label" for="vPhone">New customer's mobile</label><input id="vPhone" type="tel"></div>`}
        <div class="grid-2">
          <div class="field"><label class="label" for="vDate">Date</label><input id="vDate" type="date" value="${pre.date || londonDate()}"></div>
          <div class="field"><label class="label" for="vTime">Start time</label><input id="vTime" type="time" step="300" value="${pre.time || "10:00"}"></div>
          <div class="field"><label class="label" for="vDur">Length (minutes)</label><input id="vDur" type="number" min="10" step="5" value="${pre.dur || S.settings.survey_mins || 45}"></div>
          <div class="field"><label class="label" for="vKind">Type</label><select id="vKind"><option value="survey">Survey</option><option value="visit" ${pre.kind === "visit" ? "selected" : ""}>Other site visit</option></select></div>
        </div>
        <div class="field"><label class="label" for="vAddr">Address</label><input id="vAddr" maxlength="200" value="${esc(pre.address || (c ? [c.address, c.postcode].filter(Boolean).join(", ") : ""))}"></div>
        <div class="field"><label class="label" for="vNote">Note</label><input id="vNote" maxlength="600" value="${esc(pre.note || "")}"></div>
        <p class="small muted">The customer gets a confirmation and a reminder the day before automatically.</p>
        <p class="form-msg is-error" id="vMsg"></p>
        <button class="btn" type="submit">${pre.id ? "Save new time" : "Add to diary"}</button>
      </form>`, (root) => {
      const nameIn = $("#vClient", root);
      if (nameIn) nameIn.addEventListener("input", () => { $("#vNewWrap", root).hidden = !nameIn.value.trim() || S.clients.some((x) => x.full_name === nameIn.value.trim()); const cl = S.clients.find((x) => x.full_name === nameIn.value.trim()); if (cl && !$("#vAddr", root).value) $("#vAddr", root).value = [cl.address, cl.postcode].filter(Boolean).join(", "); });
      $("#vForm", root).addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const out = $("#vMsg", root); out.textContent = "";
        try {
          const st = londonISO($("#vDate", root).value, $("#vTime", root).value);
          const mins = Math.max(10, +$("#vDur", root).value || 45);
          const en = new Date(new Date(st).getTime() + mins * 60000).toISOString();
          const blocks = new Date(new Date(en).getTime() + (S.settings.buffer_mins || 0) * 60000).toISOString();
          const body = { starts_at: st, ends_at: en, blocks_until: blocks, kind: $("#vKind", root).value, address: $("#vAddr", root).value.trim() || null, note: $("#vNote", root).value.trim() || null };
          if (pre.id) await db.update("kr_visits", `id=eq.${pre.id}`, body);
          else {
            const nm = (nameIn?.value || "").trim();
            let cl = pre.client_id ? client(pre.client_id) : S.clients.find((x) => x.full_name === nm);
            if (!cl) {
              if (nm.length < 2) { out.textContent = "Add the customer's name."; return; }
              [cl] = await db.insert("kr_clients", { full_name: nm, phone: $("#vPhone", root).value.replace(/[^\d+]/g, "").replace(/^\+44/, "0") || null, source: "manual" });
            }
            let enq = pre.enquiry_id;
            if (!enq && body.kind === "survey") {
              const open = S.enquiries.find((e) => e.client_id === cl.id && ["new", "contacted", "survey"].includes(e.stage));
              if (open) enq = open.id;
              else { const [e] = await db.insert("kr_enquiries", { client_id: cl.id, kind: "callback", stage: "contacted", seen_at: new Date().toISOString(), address: body.address }); enq = e.id; await db.update("kr_messages", `enquiry_id=eq.${e.id}&status=eq.queued`, { status: "cancelled" }).catch(() => {}); }
            }
            await db.insert("kr_visits", { ...body, client_id: cl.id, enquiry_id: enq || null, source: "manual" });
          }
          $("#sheet").close(); await load(); toast(pre.id ? "Survey moved. The customer has been told." : "Survey booked. Confirmation sent.");
        } catch (x) { out.textContent = x.message; }
      });
    });
  }

  function openVisit(id) {
    const v = S.visits.find((x) => x.id === id); if (!v) return;
    const c = client(v.client_id), e = enquiry(v.enquiry_id);
    const when = `${niceDay(v.starts_at)} at ${niceTime(v.starts_at)}`;
    const text = `Hi ${first(c?.full_name)}, it's K Rendering. Just confirming your survey on ${when}. See you then!`;
    openSheet(v.kind === "survey" ? "Survey" : v.title || "Site visit", `
      <div class="item-top"><b>${esc(c?.full_name || "")}</b><span class="tag ${v.status === "booked" ? "blue" : v.status === "done" ? "green" : ""}">${v.status.replace("_", "-")}</span></div>
      <p>${when} to ${niceTime(v.ends_at)}</p>
      ${v.address ? `<p><a class="link" href="${maps(v.address)}" target="_blank" rel="noopener">${esc(v.address)}</a></p>` : ""}
      ${e ? `<p><b>Job:</b> ${esc(svcNames(e.services))}${e.message ? `<br><span class="muted">${esc(e.message)}</span>` : ""}</p>` : ""}
      ${v.note ? `<p class="muted">${esc(v.note)}</p>` : ""}
      ${v.status === "booked" ? `<div class="actions"><button class="btn" type="button" id="vDone">Survey done</button><button class="btn btn-ghost" type="button" id="vMove">Move</button><button class="btn btn-ghost" type="button" id="vNo">No-show</button><button class="btn btn-ghost" type="button" id="vCancel">Cancel</button></div>` : ""}
      <div class="actions">
        ${c?.phone ? `<a class="btn btn-ghost" href="${wa(c.phone, text)}" target="_blank" rel="noopener">WhatsApp</a><a class="btn btn-ghost" href="tel:${esc(c.phone)}">Call</a>` : ""}
        ${e ? `<button class="btn btn-ghost" type="button" data-job="${e.id}">Open job</button>` : ""}
        <button class="btn btn-ghost" type="button" data-client="${v.client_id}">Customer</button>
      </div>`, (root) => {
      wire(root);
      const set = async (status, msg) => { await db.update("kr_visits", `id=eq.${v.id}`, { status }); $("#sheet").close(); await load(); toast(msg); };
      $("#vDone", root)?.addEventListener("click", async () => { await set("done", "Survey done. Add the quote on the job."); if (e) openJob(e.id); });
      $("#vNo", root)?.addEventListener("click", () => confirm("Mark as a no-show?") && set("no_show", "Marked as no-show"));
      $("#vCancel", root)?.addEventListener("click", () => confirm("Cancel this survey? The customer is told automatically and the time opens up again.") && set("cancelled", "Survey cancelled"));
      $("#vMove", root)?.addEventListener("click", () => visitForm({ id: v.id, kind: v.kind, date: londonDate(v.starts_at), time: londonTime(v.starts_at), dur: Math.round((new Date(v.ends_at) - new Date(v.starts_at)) / 60000), address: v.address, note: v.note }));
    });
  }

  function timeOffForm() {
    openSheet("Block time off", `
      <form id="toForm" class="fieldset" novalidate>
        <div class="grid-2"><div class="field"><label class="label" for="toD1">From</label><input id="toD1" type="date" value="${S.day}"></div><div class="field"><label class="label" for="toT1">Time</label><input id="toT1" type="time" value="08:00"></div></div>
        <div class="grid-2"><div class="field"><label class="label" for="toD2">Until</label><input id="toD2" type="date" value="${S.day}"></div><div class="field"><label class="label" for="toT2">Time</label><input id="toT2" type="time" value="18:00"></div></div>
        <div class="field"><label class="label" for="toNote">Reason (only you see this)</label><input id="toNote" maxlength="120" placeholder="Holiday, big job, supplier day"></div>
        <p class="form-msg is-error" id="toMsg"></p>
        <button class="btn" type="submit">Block this time</button>
      </form>`, (root) => $("#toForm", root).addEventListener("submit", async (ev) => {
      ev.preventDefault();
      try {
        const a = londonISO($("#toD1", root).value, $("#toT1", root).value), b = londonISO($("#toD2", root).value, $("#toT2", root).value);
        if (b <= a) { $("#toMsg", root).textContent = "The end needs to be after the start."; return; }
        await db.insert("kr_time_off", { starts_at: a, ends_at: b, note: $("#toNote", root).value || null });
        $("#sheet").close(); await load(); toast("Time blocked. Online booking won't offer it.");
      } catch (x) { $("#toMsg", root).textContent = x.message; }
    }));
  }

  /* ================= ENQUIRIES ================= */
  function renderInbox() {
    const f = S.inboxFilter;
    let rows = S.enquiries;
    if (f === "new") rows = rows.filter((r) => !r.seen_at);
    else if (f !== "all") rows = rows.filter((r) => r.kind === f);
    const n = S.enquiries.filter((r) => !r.seen_at).length;
    $("#v-inbox").innerHTML = `
      <div class="view-head"><h1>Enquiries</h1>${n ? `<button class="btn btn-sm btn-ghost" type="button" id="iAll">Mark all as seen</button>` : ""}</div>
      <div class="filters-row">${[["new", `New (${n})`], ["quote", "Quote requests"], ["survey", "Surveys booked online"], ["estimate", "Estimates"], ["callback", "Call-backs"], ["list", "Offer list"], ["all", "Everything"]].map(([k, l]) => `<button class="chip-btn" type="button" data-f="${k}" aria-pressed="${k === f}">${l}</button>`).join("")}</div>
      <div class="list">${rows.length ? rows.slice(0, 150).map(reqCard).join("") : `<div class="empty">${f === "new" ? "All caught up. New quote requests and survey bookings from the website land here." : "Nothing here yet."}</div>`}</div>`;
    const root = $("#v-inbox"); wire(root);
    $$("[data-f]", root).forEach((b) => b.addEventListener("click", () => { S.inboxFilter = b.dataset.f; renderInbox(); }));
    $("#iAll", root)?.addEventListener("click", async () => { await db.update("kr_enquiries", "seen_at=is.null", { seen_at: new Date().toISOString() }); await load(); toast("All marked as seen"); });
    $$("[data-seen]", root).forEach((b) => b.addEventListener("click", async () => { await db.update("kr_enquiries", `id=eq.${b.dataset.seen}`, { seen_at: new Date().toISOString() }); await load(); }));
    const photoRows = rows.slice(0, 150).filter((r) => r.photos?.length);
    signedUrls(photoRows.flatMap((r) => r.photos)).then((urls) => photoRows.forEach((r) => {
      const box = $(`[data-photos="${r.id}"]`, root);
      if (box) box.innerHTML = r.photos.map((p) => urls[p] ? `<a href="${urls[p]}" target="_blank" rel="noopener"><img src="${urls[p]}" alt="Photo from ${esc(client(r.client_id)?.full_name || "customer")}"></a>` : "").join("");
    }));
  }
  function reqCard(r) {
    const c = client(r.client_id) || {};
    const visit = S.visits.find((v) => v.enquiry_id === r.id && v.status === "booked");
    const reply = r.kind === "list" ? `Hi ${first(c.full_name)}, it's K Rendering. Thanks for joining our list! Your code for friends and neighbours is ${c.referral_code}.`
      : visit ? `Hi ${first(c.full_name)}, it's K Rendering. Thanks for booking your survey on ${niceDay(visit.starts_at)} at ${niceTime(visit.starts_at)}. See you then!`
      : `Hi ${first(c.full_name)}, it's K Rendering. Thanks for your enquiry about ${svcNames(r.services).toLowerCase()}. When would suit for a free survey?`;
    return `<article class="item ${r.seen_at ? "" : "new"}">
      <div class="item-top"><b>${esc(c.full_name || "Unknown")}</b><span class="small muted">${ago(r.created_at)}</span></div>
      <div class="meta-row"><span class="tag ${r.kind === "survey" ? "blue" : r.kind === "list" ? "" : "dark"}">${kindLabel[r.kind]}</span>${r.kind !== "list" ? `<span class="tag ${stageTag[r.stage]}">${stageLabel[r.stage]}</span>` : ""}${r.services?.length ? `<span class="tag">${esc(svcNames(r.services))}</span>` : ""}${visit ? `<span class="tag blue">${esc(niceDay(visit.starts_at))} ${niceTime(visit.starts_at)}</span>` : ""}${r.property_type ? `<span class="tag">${propLabel[r.property_type]}</span>` : ""}${r.surface ? `<span class="tag amber">${surfLabel[r.surface]}</span>` : ""}${r.est_low_pence ? `<span class="tag blue">est. ${money(r.est_low_pence)} to ${money(r.est_high_pence)}</span>` : ""}${r.postcode ? `<span class="tag">${esc(r.postcode)}</span>` : ""}${r.offer ? `<span class="tag green">offer claimed</span>` : ""}<span class="tag">from ${esc(sourceOf(r))}</span>${c.referred_by ? `<span class="tag green">referred</span>` : ""}</div>
      ${r.message ? `<p><b>Message:</b> ${esc(r.message)}</p>` : ""}
      ${r.photos?.length ? `<div class="thumbs" data-photos="${r.id}"></div>` : ""}
      <p class="small muted">${esc(c.phone || "")}${c.phone && c.email ? " · " : ""}${esc(c.email || "")}</p>
      <div class="actions">
        ${c.phone ? `<a class="btn btn-sm" href="${wa(c.phone, reply)}" target="_blank" rel="noopener">WhatsApp</a><a class="btn btn-sm btn-ghost" href="tel:${esc(c.phone)}">Call</a>` : ""}
        ${c.email ? `<a class="btn btn-sm btn-ghost" href="mailto:${esc(c.email)}?subject=${encodeURIComponent("K Rendering")}&body=${encodeURIComponent(reply)}">Email</a>` : ""}
        ${r.kind !== "list" ? `<button class="btn btn-sm btn-ghost" type="button" data-job="${r.id}">Open job</button>` : ""}
        <button class="btn btn-sm btn-ghost" type="button" data-client="${r.client_id}">Customer</button>
        ${r.kind !== "list" && !r.called_at ? `<button class="btn btn-sm btn-ghost" type="button" data-called="${r.id}">Called</button>` : ""}
        ${r.seen_at ? "" : `<button class="btn btn-sm btn-ghost" type="button" data-seen="${r.id}">Mark seen</button>`}
      </div></article>`;
  }

  /* ================= CUSTOMERS ================= */
  function filteredClients() {
    const f = S.cliFilter, q = S.search.toLowerCase().trim(), today = londonDate();
    let rows = S.clients;
    if (f === "leads") rows = rows.filter((c) => ["lead", "surveyed", "quoted"].includes(c.status));
    if (f === "customers") rows = rows.filter((c) => c.jobs_done > 0);
    if (f === "rewards") rows = rows.filter((c) => c.referral_rewards > c.rewards_given);
    if (f === "list") rows = rows.filter((c) => c.marketing_opt_in);
    if (f === "aftercare") rows = rows.filter((c) => c.aftercare_due && c.aftercare_due <= addDays(today, 30));
    if (f === "lost") rows = rows.filter((c) => c.status === "lost");
    if (q) rows = rows.filter((c) => `${c.full_name} ${c.phone || ""} ${c.email || ""} ${c.postcode || ""} ${c.address || ""} ${c.referral_code || ""} ${(c.tags || []).join(" ")}`.toLowerCase().includes(q));
    return rows;
  }
  function renderCustomers() {
    const rows = filteredClients();
    $("#v-customers").innerHTML = `
      <div class="view-head"><h1>Customers <span class="muted" style="font-size:1rem">${S.clients.length}</span></h1>
        <div class="actions"><button class="btn btn-sm" type="button" id="cNew">Add customer</button><button class="btn btn-sm btn-ghost" type="button" id="cCsv">Export CSV</button></div></div>
      <div class="filters-row"><input class="search" id="cSearch" type="search" placeholder="Search name, phone, postcode or code" value="${esc(S.search)}">
        ${[["all", "All"], ["leads", "Leads"], ["customers", "Customers"], ["rewards", "Referral rewards owed"], ["list", "Offer list"], ["aftercare", "Aftercare due"], ["lost", "Lost"]].map(([k, l]) => `<button class="chip-btn" type="button" data-f="${k}" aria-pressed="${k === S.cliFilter}">${l}</button>`).join("")}</div>
      <div class="list">${rows.length ? rows.slice(0, 300).map((c) => `
        <button class="client-row" type="button" data-client="${c.id}">
          <span><b>${esc(c.full_name)}</b>${c.is_sample ? ` <span class="tag">demo</span>` : ""}<br><span class="sub">${esc(c.phone || c.email || "")}${c.postcode ? ` · ${esc(c.postcode)}` : ""} · ${esc(c.status)}${c.referral_rewards > c.rewards_given ? " · reward owed" : ""}</span></span>
          <span class="val">${c.spend_pence ? money(c.spend_pence) : ""}</span>
        </button>`).join("") : `<div class="empty">No customers match.</div>`}</div>`;
    const root = $("#v-customers"); wire(root);
    $$("[data-f]", root).forEach((b) => b.addEventListener("click", () => { S.cliFilter = b.dataset.f; renderCustomers(); }));
    const s = $("#cSearch", root);
    s.addEventListener("input", () => { S.search = s.value; const pos = s.selectionStart; renderCustomers(); const n = $("#cSearch"); n.focus(); n.setSelectionRange(pos, pos); });
    $("#cNew", root).addEventListener("click", customerForm);
    $("#cCsv", root).addEventListener("click", exportCsv);
  }
  function exportCsv() {
    const cols = ["full_name", "phone", "email", "address", "postcode", "status", "jobs_done", "spend_pence", "last_job", "marketing_opt_in", "first_touch", "referral_code", "referral_rewards", "rewards_given", "created_at"];
    const rows = filteredClients().filter((c) => !c.is_sample);
    const csv = [cols.join(","), ...rows.map((c) => cols.map((k) => `"${String(c[k] ?? "").replace(/"/g, '""')}"`).join(","))].join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = `k-rendering-customers-${londonDate()}.csv`; a.click();
  }
  function customerForm() {
    openSheet("Add customer", `<form id="ncForm" class="fieldset" novalidate>
      <div class="field"><label class="label" for="ncName">Full name</label><input id="ncName" maxlength="80"></div>
      <div class="grid-2"><div class="field"><label class="label" for="ncPhone">Mobile</label><input id="ncPhone" type="tel"></div><div class="field"><label class="label" for="ncEmail">Email</label><input id="ncEmail" type="email"></div></div>
      <div class="grid-2"><div class="field"><label class="label" for="ncAddr">Address</label><input id="ncAddr" maxlength="160"></div><div class="field"><label class="label" for="ncPost">Postcode</label><input id="ncPost" maxlength="9"></div></div>
      <label class="check"><input type="checkbox" id="ncOpt"><span>They've agreed to receive offers</span></label>
      <p class="form-msg is-error" id="ncMsg"></p><button class="btn" type="submit">Add customer</button></form>`, (root) => $("#ncForm", root).addEventListener("submit", async (ev) => {
      ev.preventDefault();
      try {
        const name = $("#ncName", root).value.trim(); if (name.length < 2) { $("#ncMsg", root).textContent = "Add a name."; return; }
        const opt = $("#ncOpt", root).checked;
        const [c] = await db.insert("kr_clients", { full_name: name, phone: $("#ncPhone", root).value.replace(/[^\d+]/g, "").replace(/^\+44/, "0") || null, email: $("#ncEmail", root).value.trim().toLowerCase() || null, address: $("#ncAddr", root).value.trim() || null, postcode: $("#ncPost", root).value.trim().toUpperCase() || null, source: "manual", marketing_opt_in: opt, opt_in_at: opt ? new Date().toISOString() : null });
        await load(); openClient(c.id); toast("Customer added");
      } catch (x) { $("#ncMsg", root).textContent = x.message; }
    }));
  }

  async function openClient(id) {
    const c = client(id); if (!c) return;
    const project = `${SITE}/project/?p=${c.project_token}`;
    const theirJobs = S.enquiries.filter((e) => e.client_id === id && e.kind !== "list");
    const owed = c.referral_rewards - c.rewards_given;
    const referred = S.clients.filter((x) => x.referred_by === id);
    const linkMsg = `Hi ${first(c.full_name)}, it's K Rendering. Here's your project page with your survey, quote and job dates, plus your code ${c.referral_code} for friends and neighbours: ${project}`;
    openSheet(c.full_name, `
      <div class="stat-grid"><div><b>${c.jobs_done}</b><span>jobs done</span></div><div><b>${money(c.spend_pence) || "£0"}</b><span>spent</span></div><div><b>${referred.length}</b><span>referred</span></div><div><b>${owed > 0 ? owed : 0}</b><span>rewards owed</span></div></div>
      <div class="meta-row"><span class="tag">${esc(c.status)}</span><span class="tag">code ${esc(c.referral_code || "")}</span>${c.marketing_opt_in ? `<span class="tag blue">offer list</span>` : ""}${c.first_touch ? `<span class="tag">found you via ${esc(c.first_touch)}</span>` : ""}${c.referred_by ? `<span class="tag green">referred by ${esc(client(c.referred_by)?.full_name || "a customer")}</span>` : ""}${c.aftercare_due ? `<span class="tag">aftercare ${ymdDay(c.aftercare_due)}</span>` : ""}</div>
      <div class="actions">
        ${c.phone ? `<a class="btn btn-sm" href="${wa(c.phone, linkMsg)}" target="_blank" rel="noopener">Send project link</a><a class="btn btn-sm btn-ghost" href="tel:${esc(c.phone)}">Call</a>` : ""}
        ${c.email ? `<a class="btn btn-sm btn-ghost" href="mailto:${esc(c.email)}">Email</a>` : ""}
        <button class="btn btn-sm btn-ghost" type="button" id="clJob">New job</button>
        <button class="btn btn-sm btn-ghost" type="button" id="clSurvey">Book survey</button>
        ${owed > 0 ? `<button class="btn btn-sm btn-bright" type="button" id="clReward">Mark reward given</button>` : ""}
      </div>
      ${theirJobs.length ? `<div class="card"><h2>Jobs</h2><div class="list">${theirJobs.map(dealCard).join("")}</div></div>` : ""}
      <form class="card" id="clForm"><h2>Details</h2>
        <div class="grid-2">
          <div class="field"><label class="label" for="clName">Name</label><input id="clName" value="${esc(c.full_name)}" maxlength="80"></div>
          <div class="field"><label class="label" for="clStatus">Status</label><select id="clStatus">${["lead", "surveyed", "quoted", "customer", "repeat", "lost", "archived"].map((s) => `<option ${s === c.status ? "selected" : ""}>${s}</option>`).join("")}</select></div>
          <div class="field"><label class="label" for="clPhone">Mobile</label><input id="clPhone" type="tel" value="${esc(c.phone || "")}"></div>
          <div class="field"><label class="label" for="clEmail">Email</label><input id="clEmail" type="email" value="${esc(c.email || "")}"></div>
          <div class="field"><label class="label" for="clAddr">Address</label><input id="clAddr" maxlength="160" value="${esc(c.address || "")}"></div>
          <div class="field"><label class="label" for="clPost">Postcode</label><input id="clPost" maxlength="9" value="${esc(c.postcode || "")}"></div>
          <div class="field"><label class="label" for="clTags">Tags</label><input id="clTags" value="${esc((c.tags || []).join(", "))}" placeholder="landlord, repeat, needs scaffold permit"></div>
          <div class="field"><label class="label" for="clAfter">Aftercare check-in</label><input id="clAfter" type="date" value="${c.aftercare_due || ""}"></div>
        </div>
        <div class="field"><label class="label" for="clNotes">Notes</label><textarea id="clNotes" maxlength="4000" placeholder="Colour chosen, render system used, access notes">${esc(c.notes || "")}</textarea></div>
        <label class="check"><input type="checkbox" id="clOpt" ${c.marketing_opt_in ? "checked" : ""}><span>On the offer list (agreed to offers and aftercare messages)</span></label>
        <div class="actions"><button class="btn btn-sm" type="submit">Save</button><button class="btn btn-sm btn-ghost" type="button" id="clCopy">Copy project link</button></div>
      </form>
      <div class="card"><h2>Timeline</h2>
        <form id="noteForm" style="display:flex;gap:8px"><input class="mini" id="noteText" placeholder="Add a note" maxlength="500"><button class="btn btn-sm" type="submit">Add</button></form>
        <div class="timeline" id="clTimeline"><div>Loading…</div></div></div>
      <button class="link small" type="button" id="clDelete">Delete this customer and their history</button>`, async (root) => {
      wire(root);
      $("#clJob", root).addEventListener("click", () => newJobForm({ client_id: id }));
      $("#clSurvey", root).addEventListener("click", () => visitForm({ client_id: id }));
      $("#clCopy", root).addEventListener("click", () => navigator.clipboard.writeText(project).then(() => toast("Project link copied")));
      $("#clReward", root)?.addEventListener("click", async () => { if (!confirm(`Mark "${S.settings.referral_reward}" as given to ${first(c.full_name)}?`)) return; try { await db.rpc("kr_reward_given", { p_client: id }); await load(); openClient(id); toast("Reward recorded"); } catch (x) { toast(x.message); } });
      $("#clDelete", root).addEventListener("click", async () => { if (!confirm(`Delete ${c.full_name} and everything about them? This can't be undone.`)) return; await db.remove("kr_clients", `id=eq.${id}`); $("#sheet").close(); await load(); toast("Customer deleted"); });
      $("#clForm", root).addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const opt = $("#clOpt", root).checked;
        try {
          await db.update("kr_clients", `id=eq.${id}`, {
            full_name: $("#clName", root).value.trim(), status: $("#clStatus", root).value,
            phone: $("#clPhone", root).value.replace(/[^\d+]/g, "").replace(/^\+44/, "0") || null, email: $("#clEmail", root).value.trim().toLowerCase() || null,
            address: $("#clAddr", root).value.trim() || null, postcode: $("#clPost", root).value.trim().toUpperCase() || null,
            tags: $("#clTags", root).value.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 12), aftercare_due: $("#clAfter", root).value || null,
            notes: $("#clNotes", root).value || null, marketing_opt_in: opt, opt_in_at: opt && !c.marketing_opt_in ? new Date().toISOString() : c.opt_in_at,
          });
          await load(); toast("Saved");
        } catch (x) { toast(x.message); }
      });
      $("#noteForm", root).addEventListener("submit", async (ev) => { ev.preventDefault(); const t = $("#noteText", root).value.trim(); if (!t) return; await db.insert("kr_events", { client_id: id, kind: "note", body: t, by_email: session.email }); $("#noteText", root).value = ""; timeline(); });
      async function timeline() {
        const ev = await db.get(`kr_events?select=*&client_id=eq.${id}&order=at.desc&limit=150`).catch(() => []);
        const items = [
          ...ev.map((x) => ({ at: x.at, cls: x.kind === "job" ? "job" : "", text: esc(x.body || x.kind) + (x.amount_pence ? `, ${money(x.amount_pence)}` : "") })),
          ...S.enquiries.filter((r) => r.client_id === id).map((r) => ({ at: r.created_at, cls: "", text: `${kindLabel[r.kind]}${r.services?.length ? `: ${esc(svcNames(r.services))}` : ""} (${r.ref})` })),
          ...S.messages.filter((m) => m.client_id === id && m.audience === "client" && ["sent", "manual"].includes(m.status)).map((m) => ({ at: m.sent_at || m.created_at, cls: "", text: `Message ${m.status === "sent" ? `sent by ${m.channel}` : "ready to send"}: ${esc(m.subject)}` })),
        ].sort((a, b) => String(b.at).localeCompare(String(a.at)));
        $("#clTimeline", root).innerHTML = items.length ? items.map((i) => `<div class="${i.cls}"><time>${niceDay(i.at)}</time>${i.text}</div>`).join("") : `<div>No history yet.</div>`;
      }
      timeline();
    });
  }

  /* ================= MESSAGES ================= */
  async function providerStatus() {
    if (S.provider) return S.provider;
    try { const r = await fetch(`${API}/functions/v1/kr-messenger`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "status" }) }); S.provider = await r.json(); }
    catch { S.provider = { email: false, sms: false }; }
    return S.provider;
  }
  function renderMessages() {
    const f = S.msgFilter;
    const groups = { manual: (m) => m.status === "manual", queued: (m) => m.status === "queued" || m.status === "sending", sent: (m) => m.status === "sent", problems: (m) => m.status === "failed" };
    const rows = S.messages.filter(groups[f] || (() => true));
    const count = (k) => S.messages.filter(groups[k]).length;
    $("#v-messages").innerHTML = `
      <div class="view-head"><h1>Messages</h1><div class="actions"><button class="btn btn-sm btn-ghost" type="button" id="mRun">Send due messages now</button><button class="btn btn-sm btn-ghost" type="button" id="mTpl">Edit message templates</button></div></div>
      <div class="card"><div class="provider" id="mProv"><span class="tag">Checking email and SMS…</span></div>
        <p class="small muted">Request received, survey confirmed and reminded, quote sent and followed up, quote accepted, start dates and reminders, thank-you with your review link, referral rewards and one-year aftercare are all written automatically. With email or SMS connected they send themselves. Anything that can't be sent automatically waits here: tap WhatsApp to send it from your phone.</p></div>
      <div class="filters-row">${[["manual", `To send (${count("manual")})`], ["queued", `Scheduled (${count("queued")})`], ["sent", "Sent"], ["problems", `Problems (${count("problems")})`]].map(([k, l]) => `<button class="chip-btn" type="button" data-f="${k}" aria-pressed="${k === f}">${l}</button>`).join("")}</div>
      <div class="list">${rows.length ? rows.slice(0, 150).map((m) => `
        <article class="item">
          <div class="item-top"><b>${esc(S.templates.find((t) => t.kind === m.kind)?.label || m.kind)}</b><span class="small muted">${m.status === "queued" ? `sends ${niceDay(m.send_after)} ${niceTime(m.send_after)}` : ago(m.sent_at || m.created_at)}</span></div>
          <div class="meta-row"><span class="tag">${esc(m.to_name || "")}</span>${m.to_phone ? `<span class="tag">${esc(m.to_phone)}</span>` : ""}${m.to_email ? `<span class="tag">${esc(m.to_email)}</span>` : ""}${m.channel ? `<span class="tag green">${m.channel}</span>` : ""}${m.is_sample ? `<span class="tag">demo</span>` : ""}</div>
          <div class="msg-body">${esc(m.body)}</div>
          ${m.error && m.status !== "manual" ? `<p class="small" style="color:var(--err)">${esc(m.error)}</p>` : ""}
          <div class="actions">
            ${m.status === "manual" || m.status === "failed" ? `${m.to_phone ? `<a class="btn btn-sm" href="${wa(m.to_phone, m.body)}" target="_blank" rel="noopener" data-sent="${m.id}" data-ch="whatsapp">WhatsApp</a><a class="btn btn-sm btn-ghost" href="${sms(m.to_phone, m.body)}" data-sent="${m.id}" data-ch="sms">Text</a>` : ""}${m.to_email ? `<a class="btn btn-sm btn-ghost" href="mailto:${esc(m.to_email)}?subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.body)}" data-sent="${m.id}" data-ch="email">Email</a>` : ""}<button class="btn btn-sm btn-ghost" type="button" data-skip="${m.id}">Don't send</button>` : ""}
            ${m.status === "queued" ? `<button class="btn btn-sm btn-ghost" type="button" data-skip="${m.id}">Cancel</button>` : ""}
          </div></article>`).join("") : `<div class="empty">${f === "manual" ? "Nothing waiting. You're all caught up." : "Nothing here."}</div>`}</div>`;
    const root = $("#v-messages");
    $$("[data-f]", root).forEach((b) => b.addEventListener("click", () => { S.msgFilter = b.dataset.f; renderMessages(); }));
    $$("[data-sent]", root).forEach((a) => a.addEventListener("click", () => setTimeout(async () => {
      await db.update("kr_messages", `id=eq.${a.dataset.sent}`, { status: "sent", channel: a.dataset.ch || "sms", sent_at: new Date().toISOString(), error: null });
      await load(); toast("Marked as sent");
    }, 400)));
    $$("[data-skip]", root).forEach((b) => b.addEventListener("click", async () => { await db.update("kr_messages", `id=eq.${b.dataset.skip}`, { status: "skipped" }); await load(); toast("Won't be sent"); }));
    $("#mTpl", root).addEventListener("click", templatesSheet);
    $("#mRun", root).addEventListener("click", async () => {
      try {
        const r = await fetch(`${API}/functions/v1/kr-messenger`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` }, body: JSON.stringify({ action: "run" }) });
        const d = await r.json(); await load();
        toast(d.error ? d.error : `${d.processed} checked: ${d.sent} sent, ${d.manual} ready for WhatsApp`);
      } catch { toast("Couldn't reach the sender. Try again shortly."); }
    });
    providerStatus().then((p) => { const el = $("#mProv"); if (el) el.innerHTML = `<span class="tag ${p.email ? "green" : "amber"}">Email ${p.email ? "connected" : "not connected"}</span><span class="tag ${p.sms ? "green" : "amber"}">SMS ${p.sms ? "connected" : "not connected"}</span><span class="tag green">WhatsApp one-tap ready</span>`; });
  }
  function templatesSheet() {
    openSheet("Automatic messages", `
      <p class="small muted">Words in {curly brackets} are filled in for each customer: {first_name}, {services}, {address}, {survey_date}, {survey_time}, {quote}, {quote_valid}, {start_date}, {end_part}, {project_link}, {quote_link}, {business_phone}, {referral_code}, {referral_reward}, {review_line}, {offer_line}, {offer_title}, {offer_ends}. Aftercare and offer list messages only go to people who opted in.</p>
      ${S.templates.map((t) => `<div class="tpl" data-kind="${t.kind}">
        <div class="item-top"><b>${esc(t.label)}</b><label class="switch"><input type="checkbox" ${t.enabled ? "checked" : ""} data-on>On</label></div>
        <div class="field"><label class="label">Subject (emails)</label><input class="mini" data-subject value="${esc(t.subject)}" maxlength="140"></div>
        <div class="field"><label class="label">Message</label><textarea class="mini" data-body maxlength="1500">${esc(t.body)}</textarea></div>
        <button class="btn btn-sm btn-ghost" type="button" data-save>Save</button></div>`).join("")}`, (root) => {
      $$(".tpl", root).forEach((el) => $("[data-save]", el).addEventListener("click", async () => {
        try { await db.update("kr_templates", `kind=eq.${el.dataset.kind}`, { enabled: $("[data-on]", el).checked, subject: $("[data-subject]", el).value, body: $("[data-body]", el).value }); S.templates = await db.get("kr_templates?select=*&order=sort"); toast("Template saved"); }
        catch (x) { toast(x.message); }
      }));
    });
  }

  /* ================= INSIGHTS ================= */
  function renderInsights() {
    const since = Date.now() - S.period * 864e5;
    const inP = (ts) => ts && new Date(ts).getTime() >= since;
    const enq = jobs().filter((r) => inP(r.created_at) && !r.is_sample);
    const surveys = S.visits.filter((v) => v.kind === "survey" && inP(v.starts_at) && v.status !== "cancelled" && !v.is_sample);
    const quoted = jobs().filter((e) => inP(e.quote_sent_at) && !e.is_sample);
    const won = quoted.filter((e) => ["won", "scheduled", "in_progress", "completed"].includes(e.stage));
    const done = jobs().filter((e) => inP(e.completed_at) && !e.is_sample);
    const revenue = done.reduce((s, e) => s + (e.job_value_pence || e.quote_pence || 0), 0);
    const clicks = S.clicks.filter((c) => inP(c.at));
    const tally = (arr, key) => Object.entries(arr.reduce((m, x) => { [].concat(key(x)).forEach((k) => { m[k] = (m[k] || 0) + 1; }); return m; }, {})).sort((a, b) => b[1] - a[1]);
    const bars = (pairs) => { const max = Math.max(1, ...pairs.map((p) => p[1])); return pairs.length ? `<div class="bars">${pairs.slice(0, 8).map(([k, v]) => `<div class="bar"><span>${esc(k)}</span><i style="width:${(v / max) * 100}%"></i><span>${v}</span></div>`).join("")}</div>` : `<p class="muted small">No data yet.</p>`; };
    $("#v-insights").innerHTML = `
      <div class="view-head"><h1>Insights</h1><div class="filters-row">${[[30, "30 days"], [90, "90 days"], [365, "12 months"]].map(([k, l]) => `<button class="chip-btn" type="button" data-p="${k}" aria-pressed="${k === S.period}">${l}</button>`).join("")}</div></div>
      <div class="kpis">
        <div class="kpi"><b>${enq.length}</b><span>enquiries</span></div>
        <div class="kpi"><b>${surveys.length}</b><span>surveys</span></div>
        <div class="kpi"><b>${quoted.length}</b><span>quotes sent (${kmoney(quoted.reduce((s, e) => s + (e.quote_pence || 0), 0))})</span></div>
        <div class="kpi"><b>${quoted.length ? Math.round((won.length / quoted.length) * 100) : 0}%</b><span>of quotes won</span></div>
        <div class="kpi"><b>${kmoney(won.reduce((s, e) => s + (e.quote_pence || 0), 0))}</b><span>won from those quotes</span></div>
        <div class="kpi"><b>${kmoney(revenue)}</b><span>from ${done.length} finished jobs</span></div>
      </div>
      <div class="cols">
        <div class="card"><h2>Where enquiries came from</h2>${bars(tally(enq, sourceOf))}</div>
        <div class="card"><h2>What people asked for</h2>${bars(tally(enq, (r) => (r.services || []).map((s) => service(s)?.name || s)))}</div>
        <div class="card"><h2>Taps on the website</h2>${bars(tally(clicks, (c) => ({ call: "Call", whatsapp: "WhatsApp", facebook: "Facebook", email: "Email", estimate: "Used the estimate" })[c.kind] || c.kind))}</div>
        <div class="card"><h2>Pipeline now</h2>${bars(STAGES.filter(([k]) => k !== "lost").map(([k, l]) => [l, jobs().filter((e) => e.stage === k && !e.is_sample).length]).filter(([, v]) => v))}</div>
        <div class="card"><h2>Why jobs were lost</h2>${bars(tally(jobs().filter((e) => e.stage === "lost" && inP(e.updated_at)), (e) => e.lost_reason || "No reason given"))}</div>
        <div class="card"><h2>Referrals and offers</h2>${bars([["Customers referred", S.clients.filter((c) => c.referred_by && inP(c.created_at)).length], ["Rewards earned", S.clients.reduce((s, c) => s + c.referral_rewards, 0)], ["Offer claimed", enq.filter((e) => e.offer).length], ["On the offer list", S.clients.filter((c) => c.marketing_opt_in).length]])}</div>
      </div>`;
    $$("[data-p]", $("#v-insights")).forEach((b) => b.addEventListener("click", () => { S.period = +b.dataset.p; renderInsights(); }));
  }

  /* ================= SETTINGS ================= */
  function renderSettings() {
    const st = S.settings;
    const byDay = (w) => S.hours.filter((h) => h.weekday === w);
    const dtLocal = (iso) => iso ? new Date(iso).toLocaleString("sv-SE", TZ).slice(0, 16).replace(" ", "T") : "";
    $("#v-settings").innerHTML = `
      <div class="view-head"><h1>Settings</h1></div>
      <div class="set-grid">
        <div class="card"><h2>Online survey hours</h2>
          <p class="small muted">Customers can only book surveys inside these hours. Block holidays and busy days in the diary.</p>
          <div id="hoursEdit">${[1, 2, 3, 4, 5, 6, 0].map((w) => `<div class="hours-row" data-w="${w}"><b>${DAYS[w].slice(0, 3)}</b><div class="wins">${byDay(w).map((h) => winRow(h.start_time, h.end_time)).join("")}<button class="link small" type="button" data-addwin>${byDay(w).length ? "Add another window" : "Closed. Add hours"}</button></div></div>`).join("")}</div>
          <button class="btn btn-sm" type="button" id="hSave">Save hours</button></div>

        <div class="card"><h2>Survey booking rules</h2>
          <label class="switch"><input type="checkbox" id="sOpen" ${st.booking_open ? "checked" : ""}>Online survey booking is open</label>
          <div class="grid-2">
            ${numField("sMins", "Survey length (mins)", st.survey_mins)}${numField("sStep", "Start times every (mins)", st.slot_step_mins)}
            ${numField("sBuffer", "Travel gap after each survey (mins)", st.buffer_mins)}${numField("sNotice", "Minimum notice (hours)", st.min_notice_hours)}
            ${numField("sAhead", "Book up to (days ahead)", st.max_days_ahead)}${numField("sCancel", "Customers can cancel up to (hours before)", st.cancel_notice_hours)}
          </div>
          <button class="btn btn-sm" type="button" id="rSave">Save rules</button></div>

        <div class="card"><h2>Instant estimate</h2>
          <label class="switch"><input type="checkbox" id="eShow" ${st.show_prices ? "checked" : ""}>Show guide prices on the website</label>
          <p class="small muted">The estimate uses the rates per m² below. Removing failing render or pebbledash adds this per m²:</p>
          <div class="grid-2">${numField("eStripLo", "Strip old render: from (£/m²)", pounds(st.strip_low_pence))}${numField("eStripHi", "Strip old render: up to (£/m²)", pounds(st.strip_high_pence))}</div>
          ${numField("eValid", "Quotes are valid for (days)", st.quote_valid_days)}
          <button class="btn btn-sm" type="button" id="eSave">Save</button></div>

        <div class="card"><h2>Offer</h2>
          <label class="switch"><input type="checkbox" id="oOn" ${st.offer_on ? "checked" : ""}>Offer is running</label>
          <div class="field"><label class="label" for="oTitle">Name</label><input class="mini" id="oTitle" maxlength="60" value="${esc(st.offer_title || "")}"></div>
          <div class="field"><label class="label" for="oText">What they get (goes in messages)</label><textarea class="mini" id="oText" maxlength="240">${esc(st.offer_text || "")}</textarea></div>
          <div class="grid-2">${numField("oPct", "Discount (%)", st.offer_percent)}<div class="field"><label class="label" for="oEnds">Ends</label><input class="mini" id="oEnds" type="datetime-local" value="${dtLocal(st.offer_ends_at)}"></div></div>
          <div class="field"><label class="label" for="oCode">Offer code (new code for each new offer)</label><input class="mini" id="oCode" maxlength="60" value="${esc(st.offer_code || "")}"></div>
          <p class="small muted">Enquiries before the end date are tagged as claimed. Open quotes get an automatic reminder ${st.offer_nudge_days || 3} days before it ends. The banner on the website follows the same switch and date.</p>
          <button class="btn btn-sm" type="button" id="oSave">Save offer</button></div>

        <div class="card"><h2>Refer a neighbour</h2>
          <div class="field"><label class="label" for="refReward">Reward for the person who referred</label><input class="mini" id="refReward" maxlength="120" value="${esc(st.referral_reward || "")}"></div>
          <p class="small muted">Earned automatically when the referred customer's first job is marked as finished. You'll see "rewards owed" on Today and in Customers.</p>
          <button class="btn btn-sm" type="button" id="refSave">Save</button></div>

        <div class="card"><h2>Messages</h2>
          <label class="switch"><input type="checkbox" id="mOn" ${st.messaging_on ? "checked" : ""}>Automatic messages are on</label>
          <div class="grid-2">
            <div class="field"><label class="label" for="mAlertEmail">Send new enquiry alerts to (email)</label><input class="mini" id="mAlertEmail" type="email" value="${esc(st.alert_email || "")}"></div>
            <div class="field"><label class="label" for="mAlertPhone">or by text to</label><input class="mini" id="mAlertPhone" type="tel" value="${esc(st.alert_phone || "")}"></div>
            <div class="field"><label class="label" for="mPhone">Business phone in messages</label><input class="mini" id="mPhone" maxlength="20" value="${esc(st.business_phone || "")}"></div>
            ${numField("mRem", "Survey reminder (hours before)", st.reminder_hours)}
            ${numField("mC1", "First quote follow-up (days)", st.chase_1_days)}${numField("mC2", "Second quote follow-up (days)", st.chase_2_days)}
            ${numField("mJob", "Job reminder (days before start)", st.job_reminder_days)}${numField("mNudge", "Offer reminder (days before it ends)", st.offer_nudge_days)}
          </div>
          <div class="field"><span class="label">Instant alerts on your phone (free)</span>
            <p class="small muted">Every booking, enquiry and accepted quote pings your phone with a "Call now" button. Install the free <b>ntfy</b> app (<a class="link" href="https://apps.apple.com/app/ntfy/id1625396347" target="_blank" rel="noopener">iPhone</a>, <a class="link" href="https://play.google.com/store/apps/details?id=io.heckel.ntfy" target="_blank" rel="noopener">Android</a>), tap +, and subscribe to this private topic:</p>
            <p class="feed-url" id="pushTopic">${esc(st.alert_push_topic || "")}</p>
            <div class="actions"><button class="btn btn-sm btn-ghost" type="button" id="pushCopy">Copy topic</button><button class="btn btn-sm btn-ghost" type="button" id="pushTest">Send a test alert</button><button class="btn btn-sm btn-ghost" type="button" id="pushNew">Make a new topic</button></div></div>
          <div class="field"><label class="label" for="mReview">Google review link (added to the thank-you)</label><input class="mini" id="mReview" value="${esc(st.review_url || "")}" placeholder="https://g.page/r/..."></div>
          <div class="field"><label class="label" for="mSite">Website address used in messages</label><input class="mini" id="mSite" value="${esc(st.site_url || "")}"></div>
          <button class="btn btn-sm" type="button" id="mSave">Save</button></div>

        <div class="card" style="grid-column:1/-1"><h2>Services and guide prices</h2>
          <p class="small muted">Changes show on the website straight away. Rates are per m² for labour and materials. Tick "In estimate" to offer a finish in the instant estimate. Leave the rates blank for anything priced only after a survey.</p>
          <div id="svcEdit">${S.services.map(svcRow).join("")}</div>
          <button class="btn btn-sm btn-ghost" type="button" id="svcAdd">Add a service</button></div>

        <div class="card"><h2>Team access</h2>
          <p class="small muted">People who can open this dashboard. They also need a login created in Supabase (Authentication, Add user).</p>
          ${S.admins.map((a) => `<div class="item-top"><span>${esc(a.email)} <span class="tag">${a.role}</span></span>${a.email === session.email ? `<span class="small muted">you</span>` : `<button class="link small" type="button" data-rmadmin="${esc(a.email)}">Remove</button>`}</div>`).join("")}
          <form id="adForm" style="display:flex;gap:8px"><input class="mini" id="adEmail" type="email" placeholder="email@example.com"><button class="btn btn-sm" type="submit">Add</button></form></div>

        <div class="card"><h2>Your login</h2>
          <p class="small muted">Signed in as ${esc(session.email || "")}. Set a new password here, for example after you've been given a temporary one.</p>
          <form id="pwForm" class="fieldset" novalidate>
            <div class="grid-2"><div class="field"><label class="label" for="pw1">New password</label><input class="mini" id="pw1" type="password" autocomplete="new-password" minlength="10"></div>
            <div class="field"><label class="label" for="pw2">Type it again</label><input class="mini" id="pw2" type="password" autocomplete="new-password"></div></div>
            <div class="actions"><button class="btn btn-sm" type="submit">Change password</button></div></form></div>

        <div class="card"><h2>Demo data</h2>
          <p class="small muted">Load pretend customers, surveys, quotes and jobs to show how everything works. They're marked "demo", never messaged, and removed in one tap.</p>
          <div class="actions"><button class="btn btn-sm btn-ghost" type="button" id="demoAdd">Load demo data</button><button class="btn btn-sm btn-ghost" type="button" id="demoDel">Remove demo data</button></div></div>
      </div>`;
    const root = $("#v-settings");
    const wireWins = () => $$("[data-rmwin]", root).forEach((b) => (b.onclick = () => b.closest(".win").remove()));
    $$("[data-addwin]", root).forEach((b) => b.addEventListener("click", () => { b.insertAdjacentHTML("beforebegin", winRow("08:30", "17:00")); b.textContent = "Add another window"; wireWins(); }));
    wireWins();
    $("#hSave", root).addEventListener("click", async () => {
      const rows = $$(".hours-row", root).flatMap((r) => $$(".win", r).map((w) => ({ weekday: +r.dataset.w, start_time: $("[data-s]", w).value, end_time: $("[data-e]", w).value }))).filter((x) => x.start_time && x.end_time);
      if (rows.some((x) => x.end_time <= x.start_time)) return toast("Each closing time needs to be after the opening time");
      try { await db.remove("kr_availability", "id=not.is.null"); if (rows.length) await db.insert("kr_availability", rows); await load(); toast("Hours saved"); } catch (x) { toast(x.message); }
    });
    const num = (id) => +$("#" + id, root).value;
    const saveSettings = async (body, msg) => { try { await db.update("kr_settings", "id=eq.1", body); await load(); toast(msg); } catch (x) { toast(x.message); } };
    $("#rSave", root).addEventListener("click", () => saveSettings({ booking_open: $("#sOpen", root).checked, survey_mins: num("sMins"), slot_step_mins: num("sStep"), buffer_mins: num("sBuffer"), min_notice_hours: num("sNotice"), max_days_ahead: num("sAhead"), cancel_notice_hours: num("sCancel") }, "Booking rules saved"));
    $("#eSave", root).addEventListener("click", () => saveSettings({ show_prices: $("#eShow", root).checked, strip_low_pence: pence($("#eStripLo", root).value) ?? 0, strip_high_pence: pence($("#eStripHi", root).value) ?? 0, quote_valid_days: num("eValid") }, "Estimate settings saved"));
    $("#oSave", root).addEventListener("click", () => {
      const ends = $("#oEnds", root).value;
      saveSettings({ offer_on: $("#oOn", root).checked, offer_title: $("#oTitle", root).value.trim() || "Offer", offer_text: $("#oText", root).value.trim(), offer_percent: num("oPct"), offer_code: $("#oCode", root).value.trim() || "offer", ...(ends ? { offer_ends_at: londonISO(ends.slice(0, 10), ends.slice(11, 16)) } : {}) }, "Offer saved");
    });
    $("#refSave", root).addEventListener("click", () => saveSettings({ referral_reward: $("#refReward", root).value.trim() }, "Reward saved"));
    $("#mSave", root).addEventListener("click", () => saveSettings({ messaging_on: $("#mOn", root).checked, alert_email: $("#mAlertEmail", root).value.trim() || null, alert_phone: $("#mAlertPhone", root).value.trim() || null, business_phone: $("#mPhone", root).value.trim() || BIZ.phone, reminder_hours: num("mRem"), chase_1_days: num("mC1"), chase_2_days: num("mC2"), job_reminder_days: num("mJob"), offer_nudge_days: num("mNudge"), review_url: $("#mReview", root).value.trim() || null, site_url: $("#mSite", root).value.trim().replace(/\/$/, "") }, "Message settings saved"));
    $("#pushCopy", root).addEventListener("click", () => navigator.clipboard.writeText(st.alert_push_topic || "").then(() => toast("Topic copied")));
    $("#pushNew", root).addEventListener("click", async () => { if (!confirm("Make a new private topic? Phones on the old topic will stop getting alerts until they subscribe to the new one.")) return; await saveSettings({ alert_push_topic: "kr-" + hex(12) }, "New topic made. Subscribe to it in ntfy."); });
    $("#pushTest", root).addEventListener("click", async () => {
      try {
        await db.insert("kr_messages", { kind: "team_test", audience: "team", to_name: "K Rendering", to_push: st.alert_push_topic, call_phone: st.business_phone, subject: "Test alert from K Rendering HQ", body: "If you can see this, call-back alerts will reach your phone. Tap Call now to test the button.", status: "queued" });
        const r = await fetch(`${API}/functions/v1/kr-messenger`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` }, body: JSON.stringify({ action: "run" }) });
        const d = await r.json(); toast(d.error ? d.error : "Test alert sent. Check your phone.");
      } catch (x) { toast(x.message); }
    });
    $$(".svc-edit", root).forEach(wireSvc);
    $("#svcAdd", root).addEventListener("click", () => { $("#svcEdit", root).insertAdjacentHTML("beforeend", svcRow({ slug: "", name: "", category: "render", unit: "m2", rate_low_pence: null, rate_high_pence: null, estimator: false, active: true, sort: (S.services.at(-1)?.sort || 0) + 10 })); wireSvc($(".svc-edit:last-child", root)); });
    $("#adForm", root).addEventListener("submit", async (ev) => { ev.preventDefault(); const em = $("#adEmail", root).value.trim().toLowerCase(); if (!em) return; try { await db.insert("kr_admins", { email: em, role: "owner" }); await load(); toast("Added. Create their login in Supabase if they don't have one."); } catch (x) { toast(x.message); } });
    $$("[data-rmadmin]", root).forEach((b) => b.addEventListener("click", async () => { if (!confirm(`Remove ${b.dataset.rmadmin}?`)) return; await db.remove("kr_admins", `email=eq.${encodeURIComponent(b.dataset.rmadmin)}`); await load(); toast("Removed"); }));
    $("#pwForm", root).addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const p1 = $("#pw1", root).value, p2 = $("#pw2", root).value;
      if (p1.length < 10) return toast("Use at least 10 characters");
      if (p1 !== p2) return toast("The two passwords don't match");
      try {
        const r = await fetch(`${API}/auth/v1/user`, { method: "PUT", headers: { apikey: KEY, Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" }, body: JSON.stringify({ password: p1 }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.msg || d.message || d.error_description || "Couldn't change the password");
        $("#pw1", root).value = ""; $("#pw2", root).value = ""; toast("Password changed");
      } catch (x) { toast(x.message); }
    });
    $("#demoAdd", root).addEventListener("click", loadDemo);
    $("#demoDel", root).addEventListener("click", async () => { if (!confirm("Remove all demo customers, jobs and messages?")) return; await db.remove("kr_clients", "is_sample=eq.true"); await load(); toast("Demo data removed"); });
  }
  const numField = (id, label, v) => `<div class="field"><label class="label" for="${id}">${label}</label><input class="mini" id="${id}" type="number" value="${v ?? ""}"></div>`;
  const winRow = (s, e) => `<div class="win"><input type="time" data-s value="${String(s).slice(0, 5)}" aria-label="Opens"><span>to</span><input type="time" data-e value="${String(e).slice(0, 5)}" aria-label="Closes"><button class="icon-btn" type="button" data-rmwin aria-label="Remove">×</button></div>`;
  const CAT_LABEL = { render: "Rendering", insulation: "Insulation", painting: "Painting", repairs: "Repairs", outdoor: "Gardens and carpentry" };
  const svcRow = (s) => `<div class="svc-edit" data-slug="${esc(s.slug)}" data-sort="${s.sort}">
    <div class="row"><input data-k="name" value="${esc(s.name)}" placeholder="Service name" aria-label="Service name">
      <select data-k="category" aria-label="Category">${Object.entries(CAT_LABEL).map(([k, l]) => `<option value="${k}" ${k === s.category ? "selected" : ""}>${l}</option>`).join("")}</select>
      <input data-k="lo" type="number" step="1" min="0" value="${pounds(s.rate_low_pence)}" placeholder="From £" aria-label="Rate from, pounds">
      <input data-k="hi" type="number" step="1" min="0" value="${pounds(s.rate_high_pence)}" placeholder="To £" aria-label="Rate to, pounds">
      <select data-k="unit" aria-label="Priced per"><option value="m2" ${s.unit === "m2" ? "selected" : ""}>per m²</option><option value="job" ${s.unit === "job" ? "selected" : ""}>per job</option></select></div>
    <input data-k="blurb" value="${esc(s.blurb || "")}" placeholder="One line for the website" maxlength="200" aria-label="Description">
    <div class="checks"><label><input type="checkbox" data-k="estimator" ${s.estimator ? "checked" : ""}>In estimate</label><label><input type="checkbox" data-k="active" ${s.active ? "checked" : ""}>Show on website</label>
      <button class="btn btn-sm btn-ghost" type="button" data-savesvc>Save</button></div></div>`;
  function wireSvc(el) {
    $("[data-savesvc]", el).addEventListener("click", async () => {
      const v = (k) => $(`[data-k="${k}"]`, el);
      const name = v("name").value.trim(); if (name.length < 2) return toast("Add a service name");
      const lo = pence(v("lo").value), hi = pence(v("hi").value);
      if (lo != null && hi != null && hi < lo) return toast("The 'to' price needs to be at least the 'from' price");
      const body = { name, category: v("category").value, unit: v("unit").value, rate_low_pence: lo, rate_high_pence: hi ?? lo, blurb: v("blurb").value.trim() || null, estimator: v("estimator").checked && v("unit").value === "m2" && lo != null, active: v("active").checked };
      try {
        if (el.dataset.slug) await db.update("kr_services", `slug=eq.${el.dataset.slug}`, body);
        else { const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40); await db.insert("kr_services", { ...body, slug, sort: +el.dataset.sort }); el.dataset.slug = slug; }
        S.services = await db.get("kr_services?select=*&order=sort"); toast("Saved. The website is updated.");
      } catch (x) { toast(x.message); }
    });
  }

  /* ---------------- demo data ---------------- */
  async function loadDemo() {
    if (S.clients.some((c) => c.is_sample)) return toast("Demo data is already loaded");
    const today = londonDate();
    const people = [
      ["Sarah Mitchell", "07700 900201", "sarah@example.com", "14 Harlestone Road", "NN5 7AB", "facebook"],
      ["Gary Thompson", "07700 900202", null, "3 Kingsthorpe Grove", "NN2 6NS", "google"],
      ["Priya Shah", "07700 900203", "priya@example.com", "27 Wootton Hope Drive", "NN4 6TA", "ai-search"],
      ["Mark Ellis", "07700 900204", "mark@example.com", "9 Moulton Way", "NN3 7RZ", "direct"],
      ["Linda Hart", "07700 900205", null, "41 Billing Brook Road", "NN3 8NT", "facebook"],
      ["Tom Barker", "07700 900206", "tom@example.com", "6 Duston Wildes", "NN5 6ND", "google"],
    ];
    try {
      const made = await db.insert("kr_clients", people.map(([n, p, e, a, pc, src]) => ({ full_name: n, phone: p.replace(/\s/g, ""), email: e, address: a, postcode: pc, source: "quote", first_touch: src, status: "lead", is_sample: true })));
      const id = (i) => made[i].id;
      // Linda was referred by Sarah
      await db.update("kr_clients", `id=eq.${id(4)}`, { referred_by: id(0) });
      const E = (i, x) => ({ client_id: id(i), address: people[i][3], postcode: people[i][4], is_sample: true, device: "mobile", ...x });
      const rows = await db.insert("kr_enquiries", [
        E(2, { kind: "quote", services: ["silicone-render"], property_type: "semi", surface: "pebbledash", area_m2: 84, est_low_pence: 462000, est_high_pence: 899000, timeframe: "1-3-months", message: "Pebbledash is coming away at the back. Would love a smooth white finish.", offer: "christmas-2026", referrer: "https://chatgpt.com/" }),
        E(3, { kind: "survey", services: ["ewi"], property_type: "detached", surface: "brick", timeframe: "3-6-months", stage: "survey", offer: "christmas-2026" }),
        E(1, { kind: "quote", services: ["monocouche-render"], property_type: "bungalow", surface: "brick", stage: "quoted", quote_pence: 545000, quote_note: "Scaffold, beads and mesh, monocouche in light grey to all elevations. Waste removed.", quote_sent_at: new Date(Date.now() - 9 * 864e5).toISOString(), quote_valid_until: addDays(today, 21), seen_at: new Date().toISOString() }),
        E(5, { kind: "estimate", services: ["sand-cement-render", "exterior-painting"], property_type: "terraced", surface: "painted", area_m2: 46, est_low_pence: 161000, est_high_pence: 253000, stage: "won", quote_pence: 238000, quote_sent_at: new Date(Date.now() - 12 * 864e5).toISOString(), accepted_at: new Date(Date.now() - 2 * 864e5).toISOString(), accepted_online: true, seen_at: new Date().toISOString() }),
        E(0, { kind: "quote", services: ["silicone-render"], property_type: "semi", surface: "brick", stage: "scheduled", quote_pence: 690000, quote_sent_at: new Date(Date.now() - 20 * 864e5).toISOString(), accepted_at: new Date(Date.now() - 15 * 864e5).toISOString(), start_date: addDays(today, 1), end_date: addDays(today, 8), seen_at: new Date().toISOString() }),
        E(4, { kind: "quote", services: ["decking", "fencing"], property_type: "semi", stage: "completed", quote_pence: 420000, job_value_pence: 420000, quote_sent_at: new Date(Date.now() - 40 * 864e5).toISOString(), accepted_at: new Date(Date.now() - 35 * 864e5).toISOString(), start_date: addDays(today, -10), end_date: addDays(today, -7), completed_at: new Date(Date.now() - 7 * 864e5).toISOString(), seen_at: new Date().toISOString() }),
      ]);
      await db.update("kr_clients", `id=eq.${id(4)}`, { status: "customer", jobs_done: 1, spend_pence: 420000, last_job: addDays(today, -7), aftercare_due: addDays(today, 358) });
      await db.update("kr_clients", `id=eq.${id(0)}`, { referral_rewards: 1 });
      let day = addDays(today, 2); if (new Date(day + "T12:00:00Z").getUTCDay() === 0) day = addDays(day, 1);
      const st = londonISO(day, "10:00"), en = new Date(new Date(st).getTime() + (S.settings.survey_mins || 45) * 60000).toISOString();
      await db.insert("kr_visits", { client_id: id(3), enquiry_id: rows[1].id, kind: "survey", starts_at: st, ends_at: en, blocks_until: new Date(new Date(en).getTime() + (S.settings.buffer_mins || 0) * 60000).toISOString(), status: "booked", source: "online", address: `${people[3][3]}, ${people[3][4]}`, is_sample: true }).catch(() => {});
      await load(); toast("Demo data loaded"); go("pipeline");
    } catch (x) { toast("Demo data: " + x.message); }
  }

  /* ---------------- start ---------------- */
  if (session) enter().catch(() => showLogin()); else showLogin();
})();
