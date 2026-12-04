# K Rendering: website, survey booking, CRM, call-backs and automatic messages

Website and customer system for **K Rendering Services**, Northampton (rendering, external wall insulation,
exterior painting, decking, fencing, patios). Facebook: https://www.facebook.com/share/1GqzYmRhPX/ . Built by AiEngineered.

Plain HTML, CSS and JavaScript with no build step on the server. Hosted on Vercel. Data in Supabase (project
`areugkrecpsgygndplfk`, London region; every table is prefixed `kr_` and locked with row level security).

## What's in it

| Path | What it is |
| --- | --- |
| `/` | Home: before and after hero, Christmas offer with countdown, live guide prices, projects stage by stage, instant estimate, quote and survey booking, refer a neighbour, offer list, about, FAQ |
| `/rendering-northampton/` and 6 more | Keyword pages for Google, Gemini and ChatGPT: house rendering, silicone render, render over pebbledash, external wall insulation, extension rendering and repairs, exterior painting, decking/fencing/patios |
| `/project/` | Each customer's private project page: progress tracker, survey (cancel), quote (accept online), job dates, their refer-a-neighbour code |
| `/admin/` | **K Rendering HQ**, the dashboard (add it to the phone home screen) |
| `/api/calendar` | Private calendar feed so surveys and job days appear in the owner's phone calendar |
| `/privacy/` | Privacy notice |
| `site.config.json` | Business details, website address, offer, preview switch |
| `tools/` | `build.mjs` builds every page; `content.mjs` holds the page copy, project photos and FAQs |
| `supabase/` | Database migrations and the `kr-messenger` edge function (not deployed to Vercel) |

## The system

**Client capture.** Visitors get an instant estimate (property type, size, walls, current surface, finish), then
book a free survey straight into the live diary, or ask for a call back. They can add up to six photos. The database
works out free survey slots from the survey hours, existing surveys, a travel gap and blocked time off, and refuses
double bookings outright. Every enquiry records where the visitor came from (Facebook, Google, ChatGPT and so on).

**Call-backs.** The customer never has to chase. Every booking and enquiry sends them an automatic confirmation, and
puts a "Call back" task at the top of the dashboard with a one-tap Call button. The owner also gets an instant push
alert on their phone (free, through the ntfy app) with a "Call now" button. Ticking "Called" logs it on the job.

**CRM and pipeline.** New, contacted, survey booked, quoted, won, scheduled, on site, completed, lost. Each job holds
the services, property details, photos, website estimate, quote (amount, what's included, valid until), job dates,
final value and a full history. Customers hold contact details, address, notes, tags, jobs and spend. CSV export.

**Automatic messages.** Request received, survey confirmed, survey reminder the day before, moved, cancelled, quote
sent (with an "Accept online" link), two quote follow-ups (3 and 10 days), offer-ending reminder for open quotes,
quote accepted, job dates confirmed, reminder before the start date, thank-you with review link and referral code,
referral reward earned, one-year aftercare, offer list welcome, and call-back alerts to the owner. Follow-ups stop
automatically when a quote is accepted or lost. Templates are editable in the dashboard. A sender runs every 5 minutes.

**Refer a neighbour.** Every customer gets a code. When a referred customer's first job is finished, the referrer
earns the reward (default £50 off or a £50 voucher) and gets a message; the dashboard shows rewards owed.

**Christmas offer.** 10% off, today's price held for 2027, no deposit until January, book before 31 December.
Enquiries for rendering, insulation or render repairs made before the deadline are tagged "offer claimed". The banner,
countdown and messages switch off by themselves after the end date. Change or restart it in Settings > Offer.

## Going live checklist

1. **K Rendering confirms the details**: guide prices per m² (Dashboard > Settings > Services and guide prices),
   survey hours, the referral reward, the areas covered (in `site.config.json`) and the copy in `tools/content.mjs`.
   Prices, hours and areas are placeholders.
2. **Their login**: Supabase > Authentication > Users > Add user (tick auto-confirm), then add their email in
   Dashboard > Settings > Team access. `hello@aiengineered.co.uk` already has access.
3. **Call-back alerts on their phone (free)**: install the ntfy app, tap +, subscribe to the topic shown in
   Dashboard > Settings > Messages, then press "Send a test alert". The topic is private: don't share it.
4. **Customer messages by email/SMS** (without them, customer messages wait in the dashboard for one-tap WhatsApp):
   - Email (free up to 3,000 a month): Resend account, verify the sending domain (aiengineered.co.uk in Cloudflare),
     then add edge function secrets `KR_RESEND_KEY`, `KR_MAIL_FROM` (e.g. `K Rendering <quotes@aiengineered.co.uk>`)
     and `KR_REPLY_TO` (`k.rendering@outlook.com`). Owner alerts then also arrive by email.
   - SMS (pay per text): Twilio account, then `KR_TWILIO_SID`, `KR_TWILIO_TOKEN`, `KR_TWILIO_FROM` (`KRendering` or a +44 number).
5. **Calendar**: Dashboard > Diary > "Add to iPhone calendar" on the owner's phone.
6. **Remove demo data** if you loaded it (Settings > Demo data).
7. **Domain**: `krendering.aiengineered.co.uk` (Cloudflare CNAME `krendering` to the Vercel target, DNS only, grey cloud).
   For their own domain later: add it to the Vercel project, set `siteUrl` in `site.config.json`, run
   `node tools/build.mjs`, and update "Website address used in messages" in Dashboard > Settings.
8. **Switch on Google**: set `"preview": false` in `site.config.json`, run `node tools/build.mjs`, commit. This removes
   the noindex tags and preview bar, opens robots.txt (including AI crawlers) and publishes the sitemap.
9. Submit the sitemap in Google Search Console and Bing Webmaster Tools, set up a Google Business Profile
   (choose the closest category, for example Plasterer, with a Northampton service area) linking to the site, link the site from
   Facebook, and paste the Google review link into Dashboard > Settings > Messages.

## Editing

Change `site.config.json` or `tools/content.mjs`, then run `node tools/build.mjs` (Node 18+, no installs) and commit.
CSS and JS are in `assets/`. The dashboard (`admin/`) and project page script are not generated.

## Photos

Project photos are crops of K Rendering's Facebook posts (`assets/img/work/`). Swap in the original photos when they
send them for sharper images, keeping the same file names.
