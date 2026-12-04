/* K Rendering website: navigation, live prices and offer, project stages, instant estimate,
   quote and survey booking, offer list. No dependencies. */
(() => {
  const C = window.KR;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const API = C.supabaseUrl;
  const H = { apikey: C.supabaseKey, "Content-Type": "application/json" };
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const store = {
    get: (k, s = localStorage) => { try { return s.getItem(k); } catch { return null; } },
    set: (k, v, s = localStorage) => { try { v == null ? s.removeItem(k) : s.setItem(k, v); } catch {} },
  };
  const loadedAt = performance.now();
  const phone = C.biz.phone;

  async function rpc(fn, body) {
    const res = await fetch(`${API}/rest/v1/rpc/${fn}`, { method: "POST", headers: H, body: JSON.stringify(body || {}) });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error((data && (data.message || data.hint)) || `That didn't go through. Try again, or call ${phone}.`);
    return data;
  }

  /* ---------- where visitors come from ---------- */
  const qs = new URLSearchParams(location.search);
  if (!store.get("kr_attr", sessionStorage)) {
    store.set("kr_attr", JSON.stringify({
      utm_source: qs.get("utm_source") || "", utm_medium: qs.get("utm_medium") || "", utm_campaign: qs.get("utm_campaign") || "",
      referrer: document.referrer && !document.referrer.startsWith(location.origin) ? document.referrer.slice(0, 200) : "",
      landing: location.pathname.slice(0, 200),
    }), sessionStorage);
  }
  const attr = () => { try { return JSON.parse(store.get("kr_attr", sessionStorage)) || {}; } catch { return {}; } };
  if (qs.get("ref")) store.set("kr_ref", qs.get("ref").toUpperCase().slice(0, 20));
  const device = () => (matchMedia("(max-width: 760px)").matches ? "mobile" : matchMedia("(max-width: 1100px)").matches ? "tablet" : "desktop");
  const track = (kind) => fetch(`${API}/rest/v1/rpc/kr_track`, { method: "POST", headers: H, keepalive: true,
    body: JSON.stringify({ p_kind: kind, p_page: location.pathname, p_source: attr().utm_source || null, p_referrer: attr().referrer || null }) }).catch(() => {});
  document.addEventListener("click", (e) => { const a = e.target.closest("[data-track]"); if (a) track(a.dataset.track); });

  /* ---------- header ---------- */
  const header = $(".site-header");
  const onScroll = () => header && header.classList.toggle("scrolled", scrollY > 8);
  addEventListener("scroll", onScroll, { passive: true }); onScroll();
  const toggle = $(".menu-toggle"), links = $("#navLinks");
  if (toggle) {
    toggle.addEventListener("click", () => {
      const open = links.classList.toggle("open");
      toggle.setAttribute("aria-expanded", open);
      toggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    });
    $$("a", links).forEach((a) => a.addEventListener("click", () => { links.classList.remove("open"); toggle.setAttribute("aria-expanded", "false"); }));
  }

  /* ---------- hero: the finish sweeps across once the photos are in ---------- */
  const tf = $("#transform");
  if (tf) {
    const imgs = $$("img", tf);
    let done = false;
    const go = () => { if (!done) { done = true; requestAnimationFrame(() => tf.classList.add("ready")); } };
    Promise.all(imgs.map((i) => (i.complete ? Promise.resolve() : new Promise((r) => { i.onload = r; i.onerror = r; })))).then(go);
    setTimeout(go, 2500);
  }

  /* ---------- mobile action bar ---------- */
  const bar = $("#actionBar"), quote = $("#quote"), hero = $(".hero, .page-hero");
  if (bar && "IntersectionObserver" in window) {
    let pastHero = false, inQuote = false;
    const sync = () => bar.classList.toggle("show", pastHero && !inQuote);
    if (hero) new IntersectionObserver(([e]) => { pastHero = !e.isIntersecting; sync(); }).observe(hero);
    else { pastHero = true; sync(); }
    if (quote) new IntersectionObserver(([e]) => { inQuote = e.isIntersecting; sync(); }).observe(quote);
  }

  /* ---------- money ---------- */
  const money = (p) => "£" + Math.round(p / 100).toLocaleString("en-GB");
  const tz = { timeZone: "Europe/London" };
  const fmtTime = (iso) => new Date(iso).toLocaleTimeString("en-GB", { ...tz, hour: "numeric", minute: "2-digit", hour12: true }).replace(":00", "").replace(" ", "").toLowerCase();
  const fmtDay = (iso) => new Date(iso).toLocaleDateString("en-GB", { ...tz, weekday: "long", day: "numeric", month: "long" });
  const londonHour = (iso) => +new Date(iso).toLocaleString("en-GB", { ...tz, hour: "2-digit", hour12: false });

  /* ---------- live settings: offer, reward, whether to show prices ---------- */
  let info = { show_prices: true, strip_low: 1200, strip_high: 2200, offer_live: Date.now() < new Date(C.offer.endsAt).getTime(), offer_percent: 10, offer_ends_at: C.offer.endsAt };
  const infoReady = rpc("kr_info").then((i) => { if (i) info = i; }).catch(() => {});
  infoReady.then(() => {
    $$("[data-offer]").forEach((el) => (el.hidden = !info.offer_live));
    if (info.referral_reward) $$("[data-reward]").forEach((el) => (el.textContent = info.referral_reward));
    startClock();
    renderPrices();
    estimate();
  });
  function startClock() {
    const clock = $("#offerClock");
    if (!clock || !info.offer_live) return;
    const end = new Date(info.offer_ends_at).getTime();
    const tick = () => {
      const left = Math.max(0, end - Date.now());
      if (!left) { $$("[data-offer]").forEach((el) => (el.hidden = true)); return; }
      const d = Math.floor(left / 864e5), h = Math.floor((left % 864e5) / 36e5), m = Math.floor((left % 36e5) / 6e4);
      $("[data-u=d]", clock).textContent = d; $("[data-u=h]", clock).textContent = String(h).padStart(2, "0"); $("[data-u=m]", clock).textContent = String(m).padStart(2, "0");
      setTimeout(tick, 30000);
    };
    tick();
  }

  /* ---------- services and guide prices ---------- */
  let services = [];
  const servicesReady = fetch(`${API}/rest/v1/kr_services?select=slug,name,category,blurb,unit,rate_low_pence,rate_high_pence,estimator&active=eq.true&order=sort`, { headers: H })
    .then((r) => (r.ok ? r.json() : Promise.reject())).then((rows) => (services = rows)).catch(() => (services = []));
  const svc = (slug) => services.find((s) => s.slug === slug);
  const rateText = (s, short) => {
    if (!s || !info.show_prices || s.rate_low_pence == null) return null;
    const lo = money(s.rate_low_pence), hi = s.rate_high_pence && s.rate_high_pence !== s.rate_low_pence ? money(s.rate_high_pence) : null;
    return s.unit === "m2" ? `${lo}${hi ? `–${hi}` : ""}${short ? "" : " "}<small>per m²</small>` : `from ${lo}`;
  };
  function renderPrices() {
    servicesReady.then(() => $$("[data-rate]").forEach((el) => {
      const t = rateText(svc(el.dataset.rate));
      el.innerHTML = t || (el.classList.contains("from") ? "Priced at survey" : "At survey");
    }));
  }

  /* ---------- project stages ---------- */
  $$(".project").forEach((p) => {
    const imgs = $$(".pj-media img", p);
    $$(".stages button", p).forEach((b, i) => b.addEventListener("click", () => {
      $$(".stages button", p).forEach((x) => x.setAttribute("aria-pressed", x === b));
      imgs.forEach((im, j) => im.classList.toggle("on", j === i));
    }));
  });

  /* ================= instant estimate ================= */
  // Typical net wall areas in m2 (windows and doors taken off) for a typical-size home.
  const AREA = {
    terraced: { front: 22, back: 24, sides: 0 },
    semi: { front: 24, back: 24, sides: 36 },
    detached: { front: 34, back: 34, sides: 60 },
    bungalow: { front: 20, back: 20, sides: 30 },
    extension: { total: 25 },
  };
  const est = $("#estimator");
  let lastEstimate = null;
  function estimate() {
    if (!est) return;
    const f = new FormData(est);
    const type = f.get("e_type") || "semi", size = +(f.get("e_size") || 1), surface = f.get("e_surface") || "brick";
    $("#eWallSet").hidden = type === "extension";
    const sides = $('input[name=e_walls][value=sides]', est).closest(".opt");
    sides.hidden = type === "terraced";
    const walls = f.getAll("e_walls").filter((w) => !(w === "sides" && type === "terraced"));
    const a = AREA[type];
    const area = Math.round((type === "extension" ? a.total : walls.reduce((s, w) => s + (a[w] || 0), 0)) * size);
    const finish = svc(f.get("e_finish"));
    $("#estArea").textContent = area ? `about ${area} m²` : "pick some walls";
    $("#estFinish").textContent = finish ? finish.name : "–";
    const painting = finish && finish.slug === "exterior-painting";
    let addLo = 0, addHi = 0;
    if (!painting && surface === "old-render") { addLo = info.strip_low; addHi = info.strip_high; }
    if (!painting && surface === "pebbledash") { addLo = 0; addHi = info.strip_high; }
    const offerEl = $("#estOffer");
    if (!finish || !area || finish.rate_low_pence == null) {
      $("#estRange").textContent = area ? "Priced at survey" : "£–"; offerEl.hidden = true; lastEstimate = finish && area ? { area, finish: finish.slug, type, surface, walls } : null; return;
    }
    const lo = Math.floor((area * (finish.rate_low_pence + addLo)) / 5000) * 5000;
    const hi = Math.ceil((area * ((finish.rate_high_pence || finish.rate_low_pence) + addHi)) / 5000) * 5000;
    lastEstimate = { area, finish: finish.slug, type, surface, walls, lo, hi };
    if (!info.show_prices) {
      $("#estRange").textContent = "Priced at survey";
      $("#estNote").textContent = "We'll measure up and give you a fixed written price at a free survey.";
      offerEl.hidden = true; return;
    }
    $("#estRange").textContent = `${money(lo)} to ${money(hi)}`;
    const pct = info.offer_live ? info.offer_percent : 0;
    if (pct && !painting) {
      offerEl.hidden = false;
      offerEl.textContent = `With the ${info.offer_title || "Christmas offer"}: ${money(Math.round(lo * (1 - pct / 100) / 5000) * 5000)} to ${money(Math.round(hi * (1 - pct / 100) / 5000) * 5000)}`;
    } else offerEl.hidden = true;
  }
  if (est) {
    servicesReady.then(() => {
      const fins = services.filter((s) => s.estimator);
      $("#eFinish").innerHTML = fins.length ? fins.map((s, i) => `<label class="opt"><input type="radio" name="e_finish" value="${s.slug}"${i === 0 ? " checked" : ""}><span>${esc(s.name)}</span></label>`).join("")
        : `<span class="muted small">Finishes couldn't load. Call ${esc(phone)} for a price.</span>`;
      estimate();
    });
    est.addEventListener("change", estimate);
    let tracked = false;
    est.addEventListener("change", () => { if (!tracked) { tracked = true; track("estimate"); } }, { once: false });
    $("#estUse").addEventListener("click", (e) => { e.preventDefault(); if (useEstimate) useEstimate(lastEstimate); });
  }

  /* ================= quote and survey booking ================= */
  const form = $("#bookForm");
  let useEstimate = null;
  if (form) {
    const st = { step: 1, mode: "book", slots: [], day: null, slot: null, from: null, photos: [], estimate: null, card: store.get("kr_project"), cardName: null };
    const steps = $$(".step", form);
    const progress = $$("#progress li");
    const msg = (n, text) => { const m = $(".form-msg", steps[n - 1]); m.className = "form-msg" + (text ? " is-error" : ""); m.textContent = text || ""; };

    function go(n) {
      st.step = n;
      steps.forEach((s, i) => (s.hidden = i !== n - 1));
      progress.forEach((li, i) => { li.className = i < n - 1 ? "done" : i === n - 1 ? "current" : ""; });
      const top = $("#booker").getBoundingClientRect().top;
      if (top < 0 || top > innerHeight * 0.6) $("#booker").scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
      const first = $("input:not([type=hidden]), textarea, button.day:not(:disabled), button.slot", steps[n - 1]);
      if (first && n > 1) first.focus({ preventScroll: true });
    }

    /* step 1: services from the database */
    const CATS = [["render", "Rendering"], ["insulation", "Insulation"], ["painting", "Painting"], ["repairs", "Repairs"], ["outdoor", "Gardens and carpentry"]];
    function renderServices() {
      const box = $("#svcGroups");
      if (!services.length) { box.innerHTML = `<p class="form-msg is-error">Services couldn't load. Call <a class="link" href="tel:${C.biz.phoneIntl}">${esc(phone)}</a> or WhatsApp us.</p>`; return; }
      box.innerHTML = CATS.filter(([k]) => services.some((s) => s.category === k)).map(([k, l]) => `
        <div class="svc-group"><p>${l}</p><div class="seg">
          ${services.filter((s) => s.category === k).map((s) => `<label class="opt"><input type="checkbox" name="services" value="${s.slug}"><span>${esc(s.name)}</span></label>`).join("")}
        </div></div>`).join("");
    }
    const pick = (slugs) => slugs.forEach((s) => { const i = $(`input[name=services][value="${s}"]`, form); if (i) i.checked = true; });
    servicesReady.then(() => {
      renderServices();
      const want = (qs.get("service") || "").split(",").filter(Boolean);
      if (want.length) pick(want.slice(0, 1));
    });

    /* returning customer on this device */
    if (st.card) rpc("kr_project", { p_token: st.card }).then((c) => { if (!c) { store.set("kr_project", null); st.card = null; } else st.cardName = c.first_name; }).catch(() => {});
    const savedRef = store.get("kr_ref");
    if (savedRef) { $("#bRef").value = savedRef; $("#refBox").open = true; }

    /* estimate handed over from the calculator */
    const chip = $("#estChip");
    useEstimate = (e) => {
      $("#quote").scrollIntoView({ behavior: reduce ? "auto" : "smooth" });
      if (!e) return;
      st.estimate = e;
      servicesReady.then(() => {
        $$("input[name=services]", form).forEach((i) => (i.checked = i.value === e.finish));
        const pt = $(`input[name=property_type][value="${e.type}"]`, form); if (pt) pt.checked = true;
        const sf = $(`input[name=surface][value="${e.surface}"]`, form); if (sf) sf.checked = true;
        const name = svc(e.finish)?.name || "Render";
        chip.hidden = false;
        chip.innerHTML = `<span>Estimate attached: ${esc(name)}, about ${e.area} m²${e.lo != null && info.show_prices ? `, ${money(e.lo)} to ${money(e.hi)}` : ""}</span><button class="link" type="button" id="estDrop">Remove</button>`;
        $("#estDrop").onclick = () => { st.estimate = null; chip.hidden = true; };
        go(1);
      });
    };

    /* step 2: photos, resized on the phone with location data stripped */
    const photoBox = $("#photos"), photoInput = $("#photoInput");
    function renderPhotos() {
      $$(".thumb", photoBox).forEach((t) => t.remove());
      st.photos.forEach((p, i) => {
        const d = document.createElement("div"); d.className = "thumb";
        d.innerHTML = `<img src="${p.url}" alt="Photo ${i + 1}"><button type="button" aria-label="Remove photo ${i + 1}">×</button>`;
        $("button", d).addEventListener("click", () => { URL.revokeObjectURL(p.url); st.photos.splice(i, 1); renderPhotos(); });
        photoBox.insertBefore(d, $("#photoAdd"));
      });
      $("#photoAdd").hidden = st.photos.length >= 6;
    }
    async function shrink(file) {
      const bmp = await createImageBitmap(file).catch(async () => { const im = new Image(); im.src = URL.createObjectURL(file); await im.decode(); return im; });
      const max = 1800, r = Math.min(1, max / Math.max(bmp.width, bmp.height));
      const cv = document.createElement("canvas"); cv.width = Math.round(bmp.width * r); cv.height = Math.round(bmp.height * r);
      cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
      return new Promise((res) => cv.toBlob(res, "image/jpeg", 0.85));
    }
    photoInput.addEventListener("change", async () => {
      for (const f of [...photoInput.files].slice(0, 6 - st.photos.length)) {
        try { const blob = await shrink(f); if (blob) st.photos.push({ blob, url: URL.createObjectURL(blob) }); }
        catch { msg(2, "One photo couldn't be read. Try a JPG or PNG."); }
      }
      photoInput.value = ""; renderPhotos();
    });

    /* step 3: live survey diary */
    const dayKey = (iso) => new Date(iso).toLocaleDateString("en-CA", tz);
    async function loadSlots(from) {
      $("#slotGroups").innerHTML = `<p class="muted">Checking the diary…</p>`;
      try { st.slots = (await rpc("kr_slots", { p_from: from || null, p_days: 21 })) || []; } catch { st.slots = []; }
      renderDays(from);
    }
    function renderDays(from) {
      const start = from ? new Date(from + "T12:00:00Z") : new Date();
      const days = Array.from({ length: 21 }, (_, i) => new Date(start.getTime() + i * 864e5).toLocaleDateString("en-CA", tz));
      const byDay = {}; st.slots.forEach((s) => (byDay[dayKey(s.starts_at)] ||= []).push(s.starts_at));
      const box = $("#days");
      box.innerHTML = days.map((k) => {
        const d = new Date(k + "T12:00:00Z"), n = (byDay[k] || []).length;
        return `<button class="day" type="button" data-day="${k}" aria-pressed="false" ${n ? "" : "disabled"} aria-label="${d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}${n ? `, ${n} times free` : ", fully booked or closed"}"><small>${d.toLocaleDateString("en-GB", { weekday: "short" })}</small><b>${d.getUTCDate()}</b><small>${d.toLocaleDateString("en-GB", { month: "short" })}</small></button>`;
      }).join("") + `<button class="day" type="button" id="laterDays" aria-label="Show later dates"><small>Later</small><b>›</b><small>dates</small></button>`;
      $$(".day[data-day]", box).forEach((b) => b.addEventListener("click", () => pickDay(b.dataset.day, byDay)));
      $("#laterDays").addEventListener("click", () => { const next = new Date(new Date(days[20] + "T12:00:00Z").getTime() + 864e5).toLocaleDateString("en-CA", tz); st.from = next; loadSlots(next); });
      const firstDay = days.find((k) => byDay[k]);
      if (firstDay) pickDay(st.day && byDay[st.day] ? st.day : firstDay, byDay);
      else { $("#slotGroups").innerHTML = `<p class="muted">No survey times free online in these three weeks.</p>`; $("#slotHint").textContent = "Try later dates, or choose \"Request a call back\"."; }
    }
    function pickDay(k, byDay) {
      st.day = k;
      $$(".day[data-day]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.day === k));
      const times = byDay[k] || [];
      $("#slotGroups").innerHTML = [["Morning", (h) => h < 12], ["Afternoon", (h) => h >= 12 && h < 17], ["Evening", (h) => h >= 17]].map(([label, test]) => {
        const t = times.filter((iso) => test(londonHour(iso)));
        return t.length ? `<div><p>${label}</p><div class="slots">${t.map((iso) => `<button class="slot" type="button" data-slot="${iso}" aria-pressed="${iso === st.slot}">${fmtTime(iso)}</button>`).join("")}</div></div>` : "";
      }).join("");
      $$(".slot").forEach((b) => b.addEventListener("click", () => { st.slot = b.dataset.slot; $$(".slot").forEach((x) => x.setAttribute("aria-pressed", x === b)); msg(3); }));
      $("#slotHint").textContent = `Surveys take about ${info.survey_mins || 45} minutes. Times are UK time.`;
    }
    function setMode(mode) {
      st.mode = mode;
      $("#slotPicker").hidden = mode !== "book";
      $("#requestNote").hidden = mode !== "request";
      $("#bSubmit").textContent = mode === "book" ? "Book my survey" : "Send my request";
      if (mode === "book" && !st.slots.length) loadSlots(st.from);
    }
    $$("input[name=mode]", form).forEach((r) => r.addEventListener("change", () => setMode(r.value)));

    /* step 4: summary and returning customer */
    function renderSummary() {
      const names = $$("input[name=services]:checked", form).map((i) => svc(i.value)?.name).filter(Boolean);
      $("#pickedSummary").innerHTML = `<span class="muted small">${st.mode === "book" ? "Your free survey" : "Your request"}</span><b>${esc(names.join(", "))}</b><span>${st.mode === "book" ? `${fmtDay(st.slot)} at ${fmtTime(st.slot)}` : "We'll call you to arrange the survey"}${$("#bPost").value ? `, ${esc($("#bPost").value.toUpperCase())}` : ""}</span>`;
      const known = !!(st.card && st.cardName);
      $("#asClient").hidden = !known; $("#contactFields").hidden = known;
      if (known) $("#asClientText").innerHTML = `Booking as <b>${esc(st.cardName)}</b>. Your details are already saved.`;
    }
    $("#notMe").addEventListener("click", () => { store.set("kr_project", null); st.card = null; st.cardName = null; renderSummary(); $("#bName").focus(); });

    const postcodeOk = (v) => /^[A-Z]{1,2}[0-9][A-Z0-9]? ?[0-9][A-Z]{2}$/i.test(v.trim());
    form.addEventListener("click", async (e) => {
      if (e.target.closest("[data-back]")) { go(Math.max(1, st.step - 1)); return; }
      if (!e.target.closest("[data-next]")) return;
      if (st.step === 1) {
        if (!$$("input[name=services]:checked", form).length) return msg(1, "Choose what you need doing.");
        msg(1); go(2);
      } else if (st.step === 2) {
        const pc = $("#bPost").value;
        if (pc && !postcodeOk(pc)) { msg(2, "Check the postcode."); return $("#bPost").focus(); }
        msg(2); go(3); setMode(st.mode);
      } else if (st.step === 3) {
        if (st.mode === "book") {
          if (!st.slot) return msg(3, "Pick a time, or choose \"Request a call back\".");
          if (!$("#bAddr").value.trim() || !postcodeOk($("#bPost").value)) { msg(3, "Add the address and postcode so we know where to come."); go(2); $("#bAddr").focus(); return; }
        }
        msg(3); renderSummary(); go(4);
      }
    });

    async function uploadPhotos() {
      if (!st.photos.length) return [];
      const id = crypto.randomUUID ? crypto.randomUUID() : ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16));
      const paths = [];
      for (let i = 0; i < st.photos.length; i++) {
        const path = `inbox/${id}/${i + 1}.jpg`;
        const r = await fetch(`${API}/storage/v1/object/kr-photos/${path}`, { method: "POST", headers: { apikey: C.supabaseKey, "Content-Type": "image/jpeg", "x-upsert": "false" }, body: st.photos[i].blob });
        if (!r.ok) throw new Error("Your photos didn't upload. Remove them and try again, or send them on WhatsApp.");
        paths.push(path);
      }
      return paths;
    }

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      const known = $("#contactFields").hidden;
      if (!known) {
        if (String(f.get("name")).trim().length < 2) { msg(4, "Add your full name."); return $("#bName").focus(); }
        if (String(f.get("phone")).replace(/\D/g, "").length < 10) { msg(4, "Add a mobile number so we can confirm your survey."); return $("#bPhone").focus(); }
        const em = String(f.get("email") || "").trim();
        if (em && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) { msg(4, "Check your email address."); return $("#bEmail").focus(); }
      }
      const btn = $("#bSubmit"), label = btn.textContent;
      btn.disabled = true; btn.textContent = st.photos.length ? "Uploading photos…" : "Sending…"; msg(4);
      try {
        const photos = await uploadPhotos();
        btn.textContent = st.mode === "book" ? "Booking…" : "Sending…";
        const a = attr(), E = st.estimate;
        const body = {
          services: f.getAll("services"), property_type: f.get("property_type") || null, timeframe: f.get("timeframe") || null,
          surface: f.get("surface") || null, address: f.get("address") || null, postcode: f.get("postcode") || null,
          message: f.get("message") || null, photos,
          name: f.get("name"), phone: f.get("phone"), email: f.get("email") || null, referral: (f.get("referral") || "").trim() || null,
          card: known ? st.card : null, opt_in: !!f.get("opt_in"), company: f.get("company") || null,
          elevations: E ? (E.type === "extension" ? ["extension"] : E.walls) : [],
          area_m2: E ? String(E.area) : null, est_low: E && E.lo != null ? String(E.lo) : null, est_high: E && E.hi != null ? String(E.hi) : null,
          elapsed_ms: Math.round(performance.now() - loadedAt),
          utm_source: a.utm_source || null, utm_medium: a.utm_medium || null, utm_campaign: a.utm_campaign || null,
          referrer: a.referrer || null, landing: a.landing || null, device: device(),
        };
        const res = st.mode === "book"
          ? await rpc("kr_book", { p: { ...body, starts_at: st.slot } })
          : await rpc("kr_capture", { p: { ...body, kind: E ? "estimate" : "quote" } });
        if (res.project) { store.set("kr_project", res.project); st.card = res.project; st.cardName = res.first_name; }
        store.set("kr_ref", null);
        showResult(res);
      } catch (ex) {
        msg(4, ex.message);
        if (/no longer free|just booked/i.test(ex.message)) { st.slot = null; setTimeout(async () => { go(3); await loadSlots(st.from); msg(3, ex.message); }, 900); }
        if (/address|postcode/i.test(ex.message)) setTimeout(() => go(2), 900);
      } finally { btn.disabled = false; btn.textContent = label; }
    });

    function ics(res) {
      const z = (iso) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
      const body = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//K Rendering//Survey//EN", "BEGIN:VEVENT",
        `UID:${res.visit_id}@krendering`, `DTSTAMP:${z(new Date().toISOString())}`, `DTSTART:${z(res.starts_at)}`, `DTEND:${z(res.ends_at)}`,
        "SUMMARY:Free rendering survey (K Rendering)", `LOCATION:${String(res.address || "").replace(/,/g, "\\,")}`,
        `DESCRIPTION:Your project page: ${location.origin}/project/?p=${res.project}`, "BEGIN:VALARM", "TRIGGER:-PT2H", "ACTION:DISPLAY", "DESCRIPTION:K Rendering survey", "END:VALARM", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
      return URL.createObjectURL(new Blob([body], { type: "text/calendar" }));
    }

    function showResult(res) {
      form.hidden = true; $("#progress").hidden = true; chip.hidden = true;
      const out = $("#bookResult"); out.hidden = false;
      const offer = res.offer ? `<span class="small">${esc(info.offer_title || "Christmas offer")} locked in.</span>` : "";
      if (st.mode === "book") {
        $("#rTitle").textContent = `Your survey is booked, ${res.first_name || "thanks"}`;
        $("#rTicket").innerHTML = `<b>${fmtDay(res.starts_at)} at ${fmtTime(res.starts_at)}</b><span>${esc(res.address)}</span>${offer}<span class="small muted">Reference <span class="ref">${esc(res.ref)}</span>. Your confirmation is on its way, and we'll give you a quick call to confirm. Nothing else to do.</span>`;
        const z = (iso) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
        const g = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent("Free rendering survey (K Rendering)")}&dates=${z(res.starts_at)}/${z(res.ends_at)}&location=${encodeURIComponent(res.address || "")}`;
        $("#rActions").innerHTML = `<a class="btn" href="${ics(res)}" download="k-rendering-survey.ics">Add to calendar</a><a class="btn btn-ghost" href="${g}" target="_blank" rel="noopener">Google Calendar</a><a class="btn btn-ghost" href="/project/?p=${res.project}">Your project page</a>`;
      } else {
        $("#rTitle").textContent = `Thanks, ${res.first_name || "we've got it"}`;
        $("#rTicket").innerHTML = `<b>Request sent</b><span>We'll call you, usually within one working day, to arrange your free survey. No need to ring us.</span>${offer}<span class="small muted">Reference <span class="ref">${esc(res.ref)}</span></span>`;
        $("#rActions").innerHTML = res.project ? `<a class="btn" href="/project/?p=${res.project}">Your project page</a><a class="btn btn-ghost" href="https://wa.me/${C.biz.whatsapp}?text=${encodeURIComponent(`Hi K Rendering, my reference is ${res.ref}. Here are some photos:`)}" target="_blank" rel="noopener" data-track="whatsapp">Send photos on WhatsApp</a>` : "";
      }
      out.focus({ preventScroll: true });
      out.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    }
    $("#rAgain").addEventListener("click", () => {
      form.reset(); st.slot = null; st.photos = []; st.estimate = null; renderPhotos(); setMode("book");
      $("#bookResult").hidden = true; $("#progress").hidden = false; form.hidden = false; go(1);
    });
  }

  /* ================= offer list ================= */
  const list = $("#listForm");
  if (list) list.addEventListener("submit", async (e) => {
    e.preventDefault();
    const out = $("#lMsg"), f = new FormData(list), contact = String(f.get("contact") || "").trim();
    const err = (m, el) => { out.className = "form-msg is-error"; out.textContent = m; el?.focus(); };
    if (String(f.get("name")).trim().length < 2) return err("Add your name.", $("#lName"));
    if (!contact) return err("Add your mobile number or email.", $("#lContact"));
    if (!f.get("consent")) return err("Tick the box so we're allowed to send you offers.", $("#lConsent"));
    const isEmail = contact.includes("@");
    const btn = $("#lSubmit"); btn.disabled = true; out.className = "form-msg"; out.textContent = "Joining…";
    try {
      const a = attr();
      const res = await rpc("kr_capture", { p: { kind: "list", name: f.get("name"), phone: isEmail ? null : contact, email: isEmail ? contact : null, opt_in: true,
        company: f.get("company") || null, elapsed_ms: Math.round(performance.now() - loadedAt), utm_source: a.utm_source || null, referrer: a.referrer || null, landing: a.landing || null, device: device() } });
      if (res.project) store.set("kr_project", res.project);
      list.reset(); out.textContent = "You're on the list. Look out for a welcome message.";
    } catch (ex) { err(ex.message); } finally { btn.disabled = false; }
  });
})();
