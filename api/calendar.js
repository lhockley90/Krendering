// Private calendar feed for the K Rendering diary: /api/calendar/?key=<calendar key from the dashboard>.
// Subscribe once in Apple Calendar or Google Calendar: surveys, job days and blocked time appear automatically.
const SB_URL = "https://areugkrecpsgygndplfk.supabase.co";
const SB_KEY = "sb_publishable_FUYkz8NwJzMi-GhKAGAhOw_YgXC3xy2";

const icsEscape = (s) => String(s || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const stamp = (iso) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const dateOnly = (ymd) => String(ymd).replace(/-/g, "");
const nextDay = (ymd) => new Date(new Date(ymd + "T12:00:00Z").getTime() + 864e5).toISOString().slice(0, 10);
// RFC 5545: fold lines longer than 75 octets
const fold = (line) => {
  const out = []; let cur = "";
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > 74) { out.push(cur); cur = " " + ch; } else cur += ch;
  }
  out.push(cur);
  return out.join("\r\n");
};

module.exports = async (req, res) => {
  const key = String((req.query && req.query.key) || "");
  if (!/^[a-f0-9]{32,64}$/.test(key)) { res.status(404).send("Not found"); return; }
  let rows;
  try {
    const r = await fetch(`${SB_URL}/rest/v1/rpc/kr_calendar`, {
      method: "POST",
      headers: { apikey: SB_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ p_key: key }),
    });
    if (!r.ok) throw new Error(String(r.status));
    rows = await r.json();
  } catch {
    res.status(502).send("Calendar unavailable, try again shortly");
    return;
  }
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//AiEngineered//K Rendering diary//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "X-WR-CALNAME:K Rendering", "X-WR-TIMEZONE:Europe/London", "REFRESH-INTERVAL;VALUE=DURATION:PT15M", "X-PUBLISHED-TTL:PT15M",
  ];
  const now = stamp(new Date().toISOString());
  for (const a of rows || []) {
    const off = a.kind === "time_off";
    const title = off ? a.title : `${a.title}: ${a.client}${a.status === "done" || a.status === "completed" ? " ✓" : ""}`;
    const desc = off ? "Blocked in the K Rendering diary" : [`Phone: ${a.phone || "not given"}`, a.note].filter(Boolean).join("\n");
    const when = a.all_day
      ? [`DTSTART;VALUE=DATE:${dateOnly(a.start_date)}`, `DTEND;VALUE=DATE:${dateOnly(nextDay(a.end_date || a.start_date))}`]
      : [`DTSTART:${stamp(a.starts_at)}`, `DTEND:${stamp(a.ends_at)}`];
    lines.push("BEGIN:VEVENT", `UID:${a.id}-${a.kind}@k-rendering`, `DTSTAMP:${now}`, `LAST-MODIFIED:${stamp(a.updated_at)}`, ...when,
      fold(`SUMMARY:${icsEscape(title)}`), fold(`DESCRIPTION:${icsEscape(desc)}`),
      ...(a.address ? [fold(`LOCATION:${icsEscape(a.address)}`)] : []),
      a.all_day ? "TRANSP:TRANSPARENT" : "TRANSP:OPAQUE",
      ...(a.kind === "survey" ? ["BEGIN:VALARM", "TRIGGER:-PT1H", "ACTION:DISPLAY", "DESCRIPTION:Survey in 1 hour", "END:VALARM"] : []),
      "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  res.setHeader("Content-Type", "text/calendar; charset=utf-8");
  res.setHeader("Content-Disposition", 'inline; filename="k-rendering.ics"');
  res.setHeader("Cache-Control", "private, max-age=300");
  res.setHeader("X-Robots-Tag", "noindex");
  res.status(200).send(lines.join("\r\n") + "\r\n");
};
