/* Customer project page: survey (cancel), quote (accept online), job dates, refer-a-neighbour code. */
(() => {
  const C = window.KR;
  const $ = (s, el = document) => el.querySelector(s);
  const H = { apikey: C.supabaseKey, "Content-Type": "application/json" };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const tz = { timeZone: "Europe/London" };
  const when = (iso) => new Date(iso).toLocaleString("en-GB", { ...tz, weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", hour12: true }).replace(":00", "");
  const day = (ymd) => new Date(ymd + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  const money = (p) => "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 });
  const STAGES = [["new", "Enquiry"], ["survey", "Survey"], ["quoted", "Quote"], ["scheduled", "Booked in"], ["completed", "Finished"]];
  const POS = { new: 0, contacted: 0, survey: 1, quoted: 2, won: 3, scheduled: 3, in_progress: 3, completed: 4 };

  const qs = new URLSearchParams(location.search);
  let token = qs.get("p");
  try {
    if (token) { localStorage.setItem("kr_project", token); history.replaceState(null, "", "/project/"); }
    else token = localStorage.getItem("kr_project");
  } catch {}

  async function rpc(fn, body) {
    const r = await fetch(`${C.supabaseUrl}/rest/v1/rpc/${fn}`, { method: "POST", headers: H, body: JSON.stringify(body) });
    const d = await r.json().catch(() => null);
    if (!r.ok) throw new Error((d && d.message) || `Something went wrong. Call ${C.biz.phone}.`);
    return d;
  }
  const say = (text, bad) => { const m = $("#ppMsg"); m.className = "form-msg" + (bad ? " is-error" : ""); m.textContent = text; };

  function jobCard(j, c) {
    const pos = POS[j.stage] ?? 0;
    const status = {
      new: "We've got your enquiry and will be in touch to arrange a free survey.",
      contacted: "We're arranging your free survey.",
      survey: "Your free survey is booked.",
      quoted: "Your quote is ready.",
      won: "Quote accepted. We'll be in touch to agree start dates.",
      scheduled: "You're booked in.",
      in_progress: "Work is under way.",
      completed: "All done. Thank you for choosing K Rendering.",
    }[j.stage] || "";
    const dates = j.start_date ? `${day(j.start_date)}${j.end_date && j.end_date !== j.start_date ? ` to ${day(j.end_date)}` : ""}` : "";
    return `<article class="job">
      <div class="job-top"><h2>${esc(j.services.join(", ") || "Your project")}</h2><span class="small muted">Ref ${esc(j.ref)}</span></div>
      <ol class="track" aria-label="Progress">${STAGES.map(([, l], i) => `<li class="${i < pos ? "done" : i === pos ? "now" : ""}"${i === pos ? ' aria-current="step"' : ""}><span>${l}</span></li>`).join("")}</ol>
      <p><b>${esc(status)}</b>${j.address ? `<br><span class="muted">${esc(j.address)}</span>` : ""}</p>
      ${j.offer ? `<p class="small">${esc(c.offer_title)} locked in: ${c.offer_percent}% off.</p>` : ""}
      ${j.surveys.map((v) => `<div class="appt"><div><b>Free survey</b><br><span class="muted">${when(v.starts_at)}</span></div>
        ${v.can_cancel ? `<button class="btn btn-sm btn-ghost" type="button" data-cancel="${v.id}">Cancel survey</button>` : `<span class="small muted">Less than ${c.cancel_notice_hours} hours to go: call ${esc(C.biz.phone)} to change it</span>`}</div>`).join("")}
      ${j.quote != null ? `<div class="quote-box"><span class="small muted">Your quote${j.quote_valid_until && j.stage === "quoted" ? `, valid until ${day(j.quote_valid_until)}` : ""}</span>
        <span class="amount">${money(j.quote)}</span>${j.quote_note ? `<p class="note">${esc(j.quote_note)}</p>` : ""}
        ${j.can_accept ? `<div class="hero-actions"><button class="btn" type="button" data-accept="${j.id}">Accept this quote</button><a class="btn btn-ghost" href="tel:${C.biz.phoneIntl}">Ask a question</a></div>` : ""}
        ${j.accepted_at ? `<span class="small muted">Accepted ${new Date(j.accepted_at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}</span>` : ""}</div>` : ""}
      ${dates ? `<div class="appt"><div><b>Job dates</b><br><span class="muted">${dates}</span></div><span class="small muted">Weather permitting. We'll keep you posted.</span></div>` : ""}
    </article>`;
  }

  async function load() {
    if (!token) { $("#ppEmpty").hidden = false; return; }
    let c;
    try { c = await rpc("kr_project", { p_token: token }); } catch { c = null; }
    if (!c) { $("#ppEmpty").hidden = false; try { localStorage.removeItem("kr_project"); } catch {} return; }
    $("#ppFull").hidden = false;
    $("#ppHello").textContent = `Hi ${c.first_name}`;
    $("#ppIntro").textContent = c.jobs.length ? "Here's where your job is up to. This page updates as things move along." : "You're on our list. When you ask for a quote, it'll show up here.";
    const box = $("#ppJobs");
    box.innerHTML = c.jobs.map((j) => jobCard(j, c)).join("") || `<div class="panel"><p class="muted">No jobs yet.</p><a class="btn" href="/#quote">Book a free survey</a></div>`;
    box.querySelectorAll("[data-cancel]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm("Cancel this survey? The time will be freed up for someone else.")) return;
      b.disabled = true;
      try { await rpc("kr_cancel_visit", { p_token: token, p_visit: b.dataset.cancel }); say("Survey cancelled. Book a new time whenever suits."); load(); }
      catch (e) { say(e.message, true); b.disabled = false; }
    }));
    box.querySelectorAll("[data-accept]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm("Accept this quote? We'll be in touch to agree start dates.")) return;
      b.disabled = true;
      try { await rpc("kr_accept_quote", { p_token: token, p_enquiry: b.dataset.accept }); say("Thank you! Quote accepted. We'll be in touch about dates."); load(); }
      catch (e) { say(e.message, true); b.disabled = false; }
    }));

    $("#ppCode").textContent = c.referral_code;
    $("#ppRefText").textContent = `Give your code to friends and neighbours. When they go ahead with a job using it, you get ${c.referral_reward}.`;
    $("#ppRefStats").textContent = c.referrals ? `${c.referrals} ${c.referrals === 1 ? "person has" : "people have"} used your code${c.rewards ? `, ${c.rewards} reward${c.rewards === 1 ? "" : "s"} earned` : ""}.` : "";
    const link = `${location.origin}/?ref=${encodeURIComponent(c.referral_code)}#quote`;
    const text = `I used K Rendering in Northampton. Book a free survey with my code ${c.referral_code}: ${link}`;
    $("#ppShare").onclick = async () => {
      if (navigator.share) { try { await navigator.share({ title: "K Rendering", text }); } catch {} }
      else location.href = `https://wa.me/?text=${encodeURIComponent(text)}`;
    };
    $("#ppMeta").textContent = `Customer since ${new Date(c.member_since + "T12:00:00Z").toLocaleDateString("en-GB", { month: "long", year: "numeric" })}. Keep this page private: it's your personal link.`;
  }
  load();
})();
