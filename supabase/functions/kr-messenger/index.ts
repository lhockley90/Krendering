// K Rendering messenger: sends queued messages by email (Resend) or SMS (Twilio).
// Runs every 5 minutes from pg_cron, or on demand from the dashboard ("Send due messages now").
// With no provider connected, customer messages are marked "manual" so they can be sent
// from the dashboard Messages tab with one tap on WhatsApp.
//
// Edge function secrets (Supabase > Edge Functions > Secrets), all optional:
//   KR_RESEND_KEY    Resend API key (re_...)
//   KR_MAIL_FROM     e.g. "K Rendering <quotes@aiengineered.co.uk>" (domain verified in Resend)
//   KR_REPLY_TO      e.g. k.rendering@outlook.com, so replies reach the business
//   KR_TWILIO_SID / KR_TWILIO_TOKEN / KR_TWILIO_FROM ("KRendering" or +44...)
//
// Alerts to the owner (new enquiry, survey booked, quote accepted) also go out as a free push notification
// through ntfy (https://ntfy.sh) to the private topic in Settings, with a one-tap "Call" button. No account needed:
// install the ntfy app and subscribe to the topic shown in the dashboard.

const SB_URL = "https://areugkrecpsgygndplfk.supabase.co";
const SB_KEY = "sb_publishable_FUYkz8NwJzMi-GhKAGAhOw_YgXC3xy2"; // public key: access is decided by the database

const RESEND = Deno.env.get("KR_RESEND_KEY") ?? "";
const MAIL_FROM = Deno.env.get("KR_MAIL_FROM") ?? "K Rendering <quotes@aiengineered.co.uk>";
const REPLY_TO = Deno.env.get("KR_REPLY_TO") ?? "k.rendering@outlook.com";
const TW_SID = Deno.env.get("KR_TWILIO_SID") ?? "";
const TW_TOKEN = Deno.env.get("KR_TWILIO_TOKEN") ?? "";
const TW_FROM = Deno.env.get("KR_TWILIO_FROM") ?? "";
const SMS_READY = !!(TW_SID && TW_TOKEN && TW_FROM);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json" } });

type Msg = {
  id: string; kind: string; audience: string; to_name: string | null; to_email: string | null;
  to_phone: string | null; to_push: string | null; call_phone: string | null;
  subject: string; body: string; attempts: number; is_sample: boolean;
};

async function rpc(fn: string, args: unknown, auth: string | null) {
  const headers: Record<string, string> = { apikey: SB_KEY, "Content-Type": "application/json" };
  if (auth) headers.Authorization = auth; // signed-in team member; otherwise the request runs as a visitor
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, { method: "POST", headers, body: JSON.stringify(args) });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error((data && (data.message || data.error)) || `RPC ${fn} failed (${r.status})`);
  return data;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

function emailHtml(m: Msg) {
  const paras = esc(m.body).split(/\n{2,}/).map((p) =>
    `<p style="margin:0 0 16px;line-height:1.6">${p.replace(/\n/g, "<br>").replace(/(https?:\/\/[^\s<]+)/g,
      '<a href="$1" style="color:#1664d9;font-weight:600;word-break:break-all">$1</a>')}</p>`).join("");
  return `<!doctype html><html><body style="margin:0;background:#eef0ef;font-family:Helvetica,Arial,sans-serif;color:#151a1f">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef0ef;padding:28px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #dde1e3">
<tr><td style="background:#151a1f;padding:18px 26px;font-size:18px;font-weight:800;letter-spacing:.04em;color:#ffffff">K RENDERING <span style="display:inline-block;width:26px;height:4px;background:#2f8cff;border-radius:2px;vertical-align:middle;margin-left:6px"></span></td></tr>
<tr><td style="font-size:16px;padding:26px 26px 6px">${paras}</td></tr>
<tr><td style="font-size:13px;color:#5d6873;padding:14px 26px 22px;border-top:1px solid #e6e9eb">K Rendering Services, Northampton · 07984 322555 · k.rendering@outlook.com</td></tr>
</table></td></tr></table></body></html>`;
}

async function sendEmail(m: Msg) {
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: MAIL_FROM, to: [m.to_email], subject: m.subject, text: m.body, html: emailHtml(m),
      ...(REPLY_TO ? { reply_to: REPLY_TO } : {}),
    }),
  });
  if (!r.ok) throw new Error(`Email: ${r.status} ${(await r.text()).slice(0, 160)}`);
}

function e164(phone: string) {
  const d = phone.replace(/[^\d+]/g, "");
  if (d.startsWith("+")) return d;
  if (d.startsWith("0")) return "+44" + d.slice(1);
  if (d.startsWith("44")) return "+" + d;
  return d;
}

async function sendSms(m: Msg) {
  const form = new URLSearchParams({ To: e164(m.to_phone!), From: TW_FROM, Body: m.body });
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${TW_SID}/Messages.json`, {
    method: "POST",
    headers: { Authorization: "Basic " + btoa(`${TW_SID}:${TW_TOKEN}`), "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
  });
  if (!r.ok) throw new Error(`SMS: ${r.status} ${(await r.text()).slice(0, 160)}`);
}

async function sendPush(m: Msg) {
  const tel = m.call_phone ? `tel:${e164(m.call_phone)}` : null;
  const r = await fetch("https://ntfy.sh", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      topic: m.to_push, title: m.subject, message: m.body.replace(/\n*Dashboard: \S+\s*$/, ""), priority: 4, tags: ["telephone_receiver"],
      ...(tel ? { click: tel } : {}),
      actions: [
        ...(tel ? [{ action: "view", label: "Call now", url: tel }] : []),
        { action: "view", label: "Open HQ", url: "https://krendering.aiengineered.co.uk/admin/" },
      ],
    }),
  });
  if (!r.ok) throw new Error(`Push: ${r.status} ${(await r.text()).slice(0, 160)}`);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const body = await req.json().catch(() => ({}));
  if (body?.action === "status") return json({ email: !!RESEND, sms: SMS_READY, from: RESEND ? MAIL_FROM : null });

  const secret = req.headers.get("x-kr-secret") ?? "";
  const userAuth = req.headers.get("authorization") ?? "";
  const auth = /^Bearer ey/.test(userAuth) ? userAuth : null;

  let batch: Msg[];
  try {
    batch = await rpc("kr_messenger_claim", { p_secret: secret || null, p_limit: 40 }, auth);
  } catch (e) {
    return json({ error: String((e as Error).message) }, 401);
  }

  const results: Record<string, unknown>[] = [];
  let sent = 0, manual = 0, failed = 0;
  for (const m of batch) {
    try {
      if (m.is_sample) {
        results.push({ id: m.id, status: "manual", error: "Demo message: never sent automatically" }); manual++;
      } else if (m.audience === "team" && (m.to_push || (m.to_email && RESEND))) {
        // owner alert: free push to their phone, plus email when connected
        let channel = "";
        if (m.to_push) { await sendPush(m); channel = "push"; }
        if (m.to_email && RESEND) { await sendEmail(m); channel ||= "email"; }
        results.push({ id: m.id, status: "sent", channel }); sent++;
      } else if (m.to_email && RESEND) {
        await sendEmail(m); results.push({ id: m.id, status: "sent", channel: "email" }); sent++;
      } else if (m.to_phone && SMS_READY) {
        await sendSms(m); results.push({ id: m.id, status: "sent", channel: "sms" }); sent++;
      } else if (m.audience === "team") {
        results.push({ id: m.id, status: "skipped", error: "No email or SMS provider connected" });
      } else {
        results.push({ id: m.id, status: "manual", error: "Ready to send by WhatsApp from the dashboard" }); manual++;
      }
    } catch (e) {
      const retry = (m.attempts ?? 1) < 3;
      results.push({ id: m.id, status: retry ? "queued" : "failed", error: String((e as Error).message) });
      failed++;
    }
  }
  if (results.length) await rpc("kr_messenger_report", { p_secret: secret || null, p_results: results }, auth);
  return json({ processed: batch.length, sent, manual, failed, email: !!RESEND, sms: SMS_READY });
});
