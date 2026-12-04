-- K Rendering: automatic messages.
-- Database events queue messages (enquiry received, survey confirmed and reminded, quote sent and chased,
-- quote accepted, job booked and reminded, thank-you with review link, referral reward, aftercare, offer deadline,
-- and alerts to the K Rendering team). The kr-messenger edge function sends them every 5 minutes by email (Resend)
-- or SMS (Twilio). With no provider connected, customer messages wait in the dashboard for one-tap WhatsApp.

alter table public.kr_settings add column if not exists site_url text not null default 'https://krendering.aiengineered.co.uk';
alter table public.kr_settings add column if not exists business_phone text not null default '07984 322555' check (char_length(business_phone) <= 20);
alter table public.kr_settings add column if not exists review_url text;
alter table public.kr_settings add column if not exists alert_email text;
alter table public.kr_settings add column if not exists alert_phone text;
alter table public.kr_settings add column if not exists messaging_on boolean not null default true;
alter table public.kr_settings add column if not exists reminder_hours int not null default 24 check (reminder_hours between 2 and 72);
alter table public.kr_settings add column if not exists chase_1_days int not null default 3 check (chase_1_days between 1 and 30);
alter table public.kr_settings add column if not exists chase_2_days int not null default 10 check (chase_2_days between 2 and 60);
alter table public.kr_settings add column if not exists job_reminder_days int not null default 2 check (job_reminder_days between 1 and 14);
alter table public.kr_settings add column if not exists offer_nudge_days int not null default 3 check (offer_nudge_days between 1 and 14);
alter table public.kr_settings add column if not exists cron_secret text not null default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''));

create table if not exists public.kr_templates (
  kind text primary key,
  label text not null,
  audience text not null default 'client' check (audience in ('client', 'team')),
  marketing boolean not null default false,
  enabled boolean not null default true,
  subject text not null check (char_length(subject) <= 140),
  body text not null check (char_length(body) <= 1500),
  sort int not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists public.kr_messages (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  kind text not null,
  audience text not null default 'client',
  client_id uuid references public.kr_clients(id) on delete cascade,
  enquiry_id uuid references public.kr_enquiries(id) on delete set null,
  visit_id uuid references public.kr_visits(id) on delete set null,
  to_name text,
  to_email text,
  to_phone text,
  subject text not null,
  body text not null,
  send_after timestamptz not null default now(),
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'manual', 'failed', 'skipped', 'cancelled')),
  channel text check (channel is null or channel in ('email', 'sms', 'whatsapp')),
  attempts int not null default 0,
  sent_at timestamptz,
  error text,
  dedupe_key text unique,
  is_sample boolean not null default false
);
create index if not exists kr_messages_due_idx on public.kr_messages(status, send_after);
create index if not exists kr_messages_client_idx on public.kr_messages(client_id, created_at desc);
create index if not exists kr_messages_enquiry_idx on public.kr_messages(enquiry_id);

alter table public.kr_templates enable row level security;
alter table public.kr_messages enable row level security;
revoke all on public.kr_templates, public.kr_messages from anon;
drop policy if exists "team manages templates" on public.kr_templates;
drop policy if exists "team manages messages" on public.kr_messages;
create policy "team manages templates" on public.kr_templates for all to authenticated using (public.kr_is_admin()) with check (public.kr_is_admin());
create policy "team manages messages" on public.kr_messages for all to authenticated using (public.kr_is_admin()) with check (public.kr_is_admin());

-- ---------- helpers ----------
create or replace function public.kr_render(p_text text, p_vars jsonb) returns text
language plpgsql immutable set search_path = public as $$
declare k text; v text; r text := p_text;
begin
  for k, v in select key, value from jsonb_each_text(p_vars) loop
    r := replace(r, '{' || k || '}', coalesce(v, ''));
  end loop;
  return btrim(regexp_replace(r, E'\n{3,}', E'\n\n', 'g'));
end $$;

create or replace function public.kr_money(p int) returns text language sql immutable set search_path = public as $$
  select case when p is null then '' when p % 100 = 0 then '£' || to_char(p / 100, 'FM999,999,990') else '£' || to_char(p / 100.0, 'FM999,999,990.00') end;
$$;
create or replace function public.kr_nice_time(p timestamptz) returns text language sql immutable set search_path = public as $$
  select replace(lower(to_char(p at time zone 'Europe/London', 'FMHH12:MIam')), ':00', '');
$$;
create or replace function public.kr_nice_date(p timestamptz) returns text language sql immutable set search_path = public as $$
  select to_char(p at time zone 'Europe/London', 'FMDay FMDD FMMonth');
$$;
create or replace function public.kr_nice_day(p date) returns text language sql immutable set search_path = public as $$
  select to_char(p, 'FMDay FMDD FMMonth');
$$;

-- Keep non-urgent messages inside 9am to 8pm UK time.
create or replace function public.kr_daytime(p timestamptz) returns timestamptz language plpgsql immutable set search_path = public as $$
declare l timestamp := p at time zone 'Europe/London';
begin
  if l::time < '09:00' then return (l::date + time '09:00') at time zone 'Europe/London'; end if;
  if l::time >= '20:00' then return (l::date + 1 + time '10:00') at time zone 'Europe/London'; end if;
  return p;
end $$;

-- Queue one message from a template. Returns the message id, or null when skipped.
create or replace function public.kr_enqueue(p_kind text, p_client uuid, p_enquiry uuid default null, p_visit uuid default null,
  p_send_after timestamptz default now(), p_dedupe text default null, p_extra jsonb default '{}'::jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare t public.kr_templates; s public.kr_settings; c public.kr_clients; e public.kr_enquiries; v public.kr_visits;
  v_services text; v_vars jsonb; v_id uuid; v_email text; v_phone text; v_name text;
begin
  select * into s from public.kr_settings where id = 1;
  if not s.messaging_on then return null; end if;
  select * into t from public.kr_templates where kind = p_kind;
  if not found or not t.enabled then return null; end if;
  select * into c from public.kr_clients where id = p_client;
  if p_client is not null and not found then return null; end if;
  if t.marketing and not coalesce(c.marketing_opt_in, false) then return null; end if;
  if p_enquiry is not null then
    select * into e from public.kr_enquiries where id = p_enquiry;
    select string_agg(x.name, ', ' order by x.sort) into v_services from public.kr_services x where x.slug = any(e.services);
  end if;
  if p_visit is not null then select * into v from public.kr_visits where id = p_visit; end if;

  v_vars := jsonb_build_object(
    'first_name', split_part(coalesce(c.full_name, ''), ' ', 1),
    'name', coalesce(c.full_name, ''),
    'phone', coalesce(c.phone, 'not given'),
    'email', coalesce(c.email, 'not given'),
    'ref', coalesce(e.ref, ''),
    'services', lower(coalesce(v_services, 'your project')),
    'Services', coalesce(v_services, 'Your project'),
    'address', coalesce(nullif(v.address, ''), nullif(concat_ws(', ', coalesce(e.address, c.address), coalesce(e.postcode, c.postcode)), ''), 'your property'),
    'survey_date', case when v.id is not null then public.kr_nice_date(v.starts_at) else '' end,
    'survey_time', case when v.id is not null then public.kr_nice_time(v.starts_at) else '' end,
    'survey_mins', s.survey_mins::text,
    'quote', coalesce(public.kr_money(e.quote_pence), ''),
    'quote_valid', case when e.quote_valid_until is not null then public.kr_nice_day(e.quote_valid_until) else '' end,
    'start_date', case when e.start_date is not null then public.kr_nice_day(e.start_date) else '' end,
    'end_part', case when e.end_date is not null and e.end_date > e.start_date then ', finishing around ' || public.kr_nice_day(e.end_date) else '' end,
    'offer_line', case when e.offer is not null then E'\n\nYour ' || s.offer_title || ' is locked in: ' || s.offer_text else '' end,
    'offer_title', s.offer_title,
    'offer_percent', s.offer_percent::text,
    'offer_ends', public.kr_nice_date(s.offer_ends_at),
    'project_link', s.site_url || '/project/?p=' || coalesce(c.project_token, ''),
    'quote_link', s.site_url || '/#quote',
    'admin_link', s.site_url || '/admin/',
    'business_phone', s.business_phone,
    'referral_code', coalesce(c.referral_code, ''),
    'referral_reward', s.referral_reward,
    'review_line', case when coalesce(s.review_url, '') <> '' then E'\n\nHappy with the work? A quick review really helps a small local firm: ' || s.review_url else '' end,
    'optout', 'Don''t want these messages? Reply STOP.'
  ) || coalesce(p_extra, '{}'::jsonb);

  if t.audience = 'team' then
    v_email := nullif(s.alert_email, ''); v_phone := nullif(s.alert_phone, ''); v_name := 'K Rendering';
  else
    v_email := c.email; v_phone := c.phone; v_name := c.full_name;
  end if;
  if v_email is null and v_phone is null then return null; end if;

  insert into public.kr_messages (kind, audience, client_id, enquiry_id, visit_id, to_name, to_email, to_phone, subject, body, send_after, dedupe_key, is_sample)
  values (p_kind, t.audience, p_client, p_enquiry, p_visit, v_name, v_email, v_phone,
          public.kr_render(t.subject, v_vars), public.kr_render(t.body, v_vars),
          greatest(p_send_after, now()), p_dedupe, coalesce(c.is_sample, false))
  on conflict (dedupe_key) do nothing
  returning id into v_id;
  return v_id;
end $$;

-- ---------- survey events ----------
create or replace function public.kr_visit_messages() returns trigger
language plpgsql security definer set search_path = public as $$
declare s public.kr_settings; v_by_client boolean;
begin
  if new.kind <> 'survey' then return null; end if;
  select * into s from public.kr_settings where id = 1;
  v_by_client := coalesce(current_setting('kr.actor', true), '') = 'client';
  if tg_op = 'INSERT' and new.status = 'booked' then
    perform public.kr_enqueue('survey_confirmed', new.client_id, new.enquiry_id, new.id, now(), 'survey-confirm:' || new.id);
    if new.starts_at - make_interval(hours => s.reminder_hours) > now() + interval '1 hour' then
      perform public.kr_enqueue('survey_reminder', new.client_id, new.enquiry_id, new.id, new.starts_at - make_interval(hours => s.reminder_hours),
        'survey-remind:' || new.id || ':' || extract(epoch from new.starts_at)::bigint);
    end if;
    if new.source = 'online' then
      perform public.kr_enqueue('team_new_survey', new.client_id, new.enquiry_id, new.id, now(), 'team-survey:' || new.id);
    end if;
  elsif tg_op = 'UPDATE' then
    if old.status = 'booked' and new.status = 'cancelled' then
      update public.kr_messages set status = 'cancelled' where visit_id = new.id and status = 'queued' and kind = 'survey_reminder';
      perform public.kr_enqueue('survey_cancelled', new.client_id, new.enquiry_id, new.id, now(), 'survey-cancel:' || new.id);
      if v_by_client then perform public.kr_enqueue('team_survey_cancelled', new.client_id, new.enquiry_id, new.id, now(), 'team-survey-cancel:' || new.id); end if;
    elsif new.status = 'booked' and old.status = 'booked' and new.starts_at <> old.starts_at then
      update public.kr_messages set status = 'cancelled' where visit_id = new.id and status = 'queued' and kind = 'survey_reminder';
      perform public.kr_enqueue('survey_moved', new.client_id, new.enquiry_id, new.id, now(), 'survey-moved:' || new.id || ':' || extract(epoch from new.starts_at)::bigint);
      if new.starts_at - make_interval(hours => s.reminder_hours) > now() + interval '1 hour' then
        perform public.kr_enqueue('survey_reminder', new.client_id, new.enquiry_id, new.id, new.starts_at - make_interval(hours => s.reminder_hours),
          'survey-remind:' || new.id || ':' || extract(epoch from new.starts_at)::bigint);
      end if;
    elsif new.status in ('done', 'no_show') and old.status = 'booked' then
      update public.kr_messages set status = 'cancelled' where visit_id = new.id and status = 'queued' and kind = 'survey_reminder';
    end if;
  end if;
  return null;
end $$;
drop trigger if exists kr_visits_messages on public.kr_visits;
create trigger kr_visits_messages after insert or update on public.kr_visits for each row execute function public.kr_visit_messages();

-- ---------- enquiry and pipeline events ----------
create or replace function public.kr_enquiry_messages() returns trigger
language plpgsql security definer set search_path = public as $$
declare s public.kr_settings; v_ref uuid; v_name text; v_when timestamptz;
begin
  select * into s from public.kr_settings where id = 1;
  if tg_op = 'INSERT' then
    if new.kind in ('quote', 'estimate') then
      perform public.kr_enqueue('enquiry_received', new.client_id, new.id, null, now(), 'received:' || new.id);
    elsif new.kind = 'callback' then
      perform public.kr_enqueue('callback_received', new.client_id, new.id, null, now(), 'callback:' || new.id);
    elsif new.kind = 'list' then
      perform public.kr_enqueue('list_welcome', new.client_id, new.id, null, now(), 'list:' || new.client_id);
    end if;
    if new.kind <> 'survey' then
      perform public.kr_enqueue('team_new_enquiry', new.client_id, new.id, null, now(), 'team-enquiry:' || new.id,
        jsonb_build_object(
          'kind_label', case new.kind when 'quote' then 'quote request' when 'estimate' then 'estimate' when 'callback' then 'call-back request' else 'offer list sign-up' end,
          'detail_line', concat_ws(E'\n',
            case when new.property_type is not null then 'Property: ' || new.property_type end,
            case when new.area_m2 is not null then 'About ' || new.area_m2 || ' m2' end,
            case when new.est_low_pence is not null then 'Website estimate: ' || public.kr_money(new.est_low_pence) || ' to ' || public.kr_money(new.est_high_pence) end,
            case when new.postcode is not null then 'Postcode: ' || new.postcode end,
            case when new.message is not null then 'Message: ' || new.message end,
            case when cardinality(new.photos) > 0 then cardinality(new.photos) || ' photo(s) attached' end,
            case when new.offer is not null then s.offer_title || ' claimed' end)));
    end if;
    return null;
  end if;

  -- quote sent: message now, then two follow-ups while it's still open
  if new.quote_sent_at is not null and old.quote_sent_at is null then
    perform public.kr_enqueue('quote_sent', new.client_id, new.id, null, now(), 'quote:' || new.id);
    perform public.kr_enqueue('quote_chase_1', new.client_id, new.id, null, public.kr_daytime(now() + make_interval(days => s.chase_1_days)), 'chase1:' || new.id);
    perform public.kr_enqueue('quote_chase_2', new.client_id, new.id, null, public.kr_daytime(now() + make_interval(days => s.chase_2_days)), 'chase2:' || new.id);
  end if;
  if old.stage = 'quoted' and new.stage <> 'quoted' then
    update public.kr_messages set status = 'cancelled'
      where enquiry_id = new.id and status = 'queued' and kind in ('quote_chase_1', 'quote_chase_2', 'offer_deadline');
  end if;

  if new.stage in ('won', 'scheduled') and old.stage not in ('won', 'scheduled', 'in_progress', 'completed') then
    perform public.kr_enqueue('quote_accepted', new.client_id, new.id, null, now(), 'accepted:' || new.id);
    if new.accepted_online then
      perform public.kr_enqueue('team_quote_accepted', new.client_id, new.id, null, now(), 'team-accepted:' || new.id);
    end if;
  end if;

  -- job dates set or moved
  if new.start_date is not null and new.start_date is distinct from old.start_date and new.stage in ('scheduled', 'won') then
    update public.kr_messages set status = 'cancelled' where enquiry_id = new.id and status = 'queued' and kind = 'job_reminder';
    perform public.kr_enqueue('job_scheduled', new.client_id, new.id, null, now() + interval '1 minute', 'job:' || new.id || ':' || new.start_date);
    v_when := ((new.start_date - s.job_reminder_days) + time '10:00') at time zone 'Europe/London';
    if v_when > now() + interval '1 hour' then
      perform public.kr_enqueue('job_reminder', new.client_id, new.id, null, v_when, 'job-remind:' || new.id || ':' || new.start_date);
    end if;
  end if;

  if new.stage = 'completed' and old.stage <> 'completed' then
    update public.kr_messages set status = 'cancelled' where enquiry_id = new.id and status = 'queued' and kind in ('job_reminder');
    perform public.kr_enqueue('job_complete', new.client_id, new.id, null, public.kr_daytime(now() + interval '3 hours'), 'complete:' || new.id);
    select c.referred_by, c.full_name into v_ref, v_name from public.kr_clients c where c.id = new.client_id;
    if v_ref is not null and (select count(*) from public.kr_enquiries where client_id = new.client_id and stage = 'completed') = 1 then
      perform public.kr_enqueue('referral_reward', v_ref, null, null, public.kr_daytime(now() + interval '10 minutes'), 'referral:' || new.client_id,
        jsonb_build_object('referred_name', split_part(v_name, ' ', 1)));
    end if;
  end if;

  if new.stage in ('lost', 'completed') and old.stage not in ('lost', 'completed') then
    update public.kr_messages set status = 'cancelled' where enquiry_id = new.id and status = 'queued'
      and kind in ('quote_chase_1', 'quote_chase_2', 'offer_deadline', 'job_reminder', 'survey_reminder');
  end if;
  return null;
end $$;
drop trigger if exists kr_enquiries_messages on public.kr_enquiries;
create trigger kr_enquiries_messages after insert or update on public.kr_enquiries for each row execute function public.kr_enquiry_messages();

-- ---------- daily: offer deadline nudges for open quotes, one-year aftercare ----------
create or replace function public.kr_daily_messages() returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.kr_settings; v_today date := (now() at time zone 'Europe/London')::date; r record; n_offer int := 0; n_after int := 0;
begin
  select * into s from public.kr_settings where id = 1;
  if s.offer_on and now() < s.offer_ends_at and now() > s.offer_ends_at - make_interval(days => s.offer_nudge_days) then
    for r in select e.id, e.client_id from public.kr_enquiries e where e.stage = 'quoted' and e.offer = s.offer_code loop
      if public.kr_enqueue('offer_deadline', r.client_id, r.id, null, public.kr_daytime(now()), 'offer:' || r.id || ':' || s.offer_code) is not null then n_offer := n_offer + 1; end if;
    end loop;
  end if;
  for r in select c.id from public.kr_clients c
    where c.aftercare_due between v_today - 3 and v_today and c.status in ('customer', 'repeat')
  loop
    if public.kr_enqueue('aftercare', r.id, null, null, public.kr_daytime(now()), 'aftercare:' || r.id || ':' || to_char(v_today, 'YYYY')) is not null then n_after := n_after + 1; end if;
  end loop;
  return jsonb_build_object('offer_deadline', n_offer, 'aftercare', n_after);
end $$;

-- ---------- sender API for the edge function (secret-protected, or a signed-in team member) ----------
create or replace function public.kr_messenger_claim(p_secret text default null, p_limit int default 40)
returns setof public.kr_messages language plpgsql security definer set search_path = public as $$
begin
  if not (exists (select 1 from public.kr_settings where id = 1 and cron_secret = p_secret) or public.kr_is_admin()) then
    raise exception 'Not allowed';
  end if;
  update public.kr_messages set status = 'queued' where status = 'sending' and send_after < now() - interval '15 minutes';
  return query
    with u as (
      update public.kr_messages m set status = 'sending', attempts = m.attempts + 1
      where m.id in (select x.id from public.kr_messages x where x.status = 'queued' and x.send_after <= now()
                     order by x.send_after limit least(coalesce(p_limit, 40), 100) for update skip locked)
      returning m.*)
    select * from u;
end $$;

create or replace function public.kr_messenger_report(p_secret text, p_results jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare r jsonb; n int := 0;
begin
  if not (exists (select 1 from public.kr_settings where id = 1 and cron_secret = p_secret) or public.kr_is_admin()) then
    raise exception 'Not allowed';
  end if;
  for r in select * from jsonb_array_elements(p_results) loop
    update public.kr_messages set
      status = case when r->>'status' in ('sent', 'manual', 'failed', 'skipped', 'queued') then r->>'status' else 'failed' end,
      channel = case when r->>'channel' in ('email', 'sms', 'whatsapp') then r->>'channel' end,
      sent_at = case when r->>'status' = 'sent' then now() end,
      error = left(r->>'error', 300),
      send_after = case when r->>'status' = 'queued' then now() + interval '10 minutes' else send_after end
    where id = (r->>'id')::uuid and status = 'sending';
    n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function public.kr_enqueue(text, uuid, uuid, uuid, timestamptz, text, jsonb) from public, anon, authenticated;
revoke all on function public.kr_daily_messages() from public, anon, authenticated;
revoke all on function public.kr_visit_messages() from public, anon, authenticated;
revoke all on function public.kr_enquiry_messages() from public, anon, authenticated;
revoke all on function public.kr_messenger_claim(text, int) from public;
revoke all on function public.kr_messenger_report(text, jsonb) from public;
grant execute on function public.kr_messenger_claim(text, int) to anon, authenticated;
grant execute on function public.kr_messenger_report(text, jsonb) to anon, authenticated;

-- ---------- default message templates (editable, and each can be switched off, in the dashboard) ----------
insert into public.kr_templates (kind, label, audience, marketing, enabled, subject, body, sort) values
('enquiry_received', 'Quote request received', 'client', false, true, 'We''ve got your request ({ref})',
 E'Hi {first_name}, thanks for getting in touch with K Rendering about {services}. We''ll call or message you within one working day to arrange your free survey.{offer_line}\n\nTrack your enquiry and quote here: {project_link}\n\nK Rendering, {business_phone}', 10),
('callback_received', 'Call-back request received', 'client', false, true, 'We''ll call you back',
 E'Hi {first_name}, thanks for your message. We''ll give you a call back shortly on {phone}.\n\nK Rendering, {business_phone}', 15),
('survey_confirmed', 'Survey confirmation', 'client', false, true, 'Your free survey: {survey_date} at {survey_time}',
 E'Hi {first_name}, your free survey is booked for {survey_date} at {survey_time} at {address}.\n\nWe''ll measure up, check the walls and talk you through finishes and colours. It takes about {survey_mins} minutes and there''s no obligation.{offer_line}\n\nNeed to change it? {project_link}\n\nK Rendering, {business_phone}', 20),
('survey_reminder', 'Survey reminder (day before)', 'client', false, true, 'See you tomorrow, {first_name}',
 E'Hi {first_name}, a reminder that we''re coming to {address} for your free survey on {survey_date} at {survey_time}.\n\nIf you can, have a think about the colour and finish you like. Need to change it? {project_link}\n\nK Rendering', 30),
('survey_moved', 'Survey moved', 'client', false, true, 'Your survey has moved',
 E'Hi {first_name}, your survey is now on {survey_date} at {survey_time}. If that doesn''t work, just let us know on {business_phone}.\n\n{project_link}', 40),
('survey_cancelled', 'Survey cancelled', 'client', false, true, 'Your survey is cancelled',
 E'Hi {first_name}, your survey on {survey_date} at {survey_time} has been cancelled. Book a new time whenever suits: {quote_link}', 50),
('quote_sent', 'Quote sent', 'client', false, true, 'Your quote from K Rendering: {quote}',
 E'Hi {first_name}, thanks for having us round. Your quote for {services} is {quote}, valid until {quote_valid}.{offer_line}\n\nSee the full quote and accept it online: {project_link}\n\nAny questions, call or WhatsApp {business_phone}.', 60),
('quote_chase_1', 'Quote follow-up (first)', 'client', false, true, 'Any questions about your quote?',
 E'Hi {first_name}, just checking you got your quote for {services} ({quote}). Happy to answer any questions or go through finishes and colours.\n\n{project_link}\n\nK Rendering, {business_phone}', 70),
('quote_chase_2', 'Quote follow-up (second)', 'client', false, true, 'Your quote is valid until {quote_valid}',
 E'Hi {first_name}, a quick note that your quote for {services} is held until {quote_valid}. If you''d like to go ahead, accept it here and we''ll get dates in the diary: {project_link}', 80),
('offer_deadline', 'Offer ending soon (open quotes)', 'client', false, true, '{offer_title} ends {offer_ends}',
 E'Hi {first_name}, the {offer_title} ends on {offer_ends}. Accept your quote before then to lock in {offer_percent}% off and today''s price for work any time in 2027: {project_link}\n\n{optout}', 85),
('quote_accepted', 'Quote accepted', 'client', false, true, 'Thank you, you''re booked in',
 E'Thank you, {first_name}! We''ve got your go-ahead for {services} ({quote}). We''ll be in touch to agree start dates.{offer_line}\n\nYour project page: {project_link}', 90),
('job_scheduled', 'Job dates confirmed', 'client', false, true, 'Your start date: {start_date}',
 E'Hi {first_name}, your {services} is booked to start on {start_date}{end_part}.\n\nRendering depends on the weather, so if rain or frost means we need to move a day, we''ll let you know straight away.\n\nYour project page: {project_link}', 100),
('job_reminder', 'Job starting soon', 'client', false, true, 'We start on {start_date}',
 E'Hi {first_name}, a reminder that we start your {services} on {start_date}. It helps if cars are moved away from the walls and plants, pots and garden furniture are cleared back a metre or so.\n\nAny questions, call {business_phone}.', 110),
('job_complete', 'Job finished: thank you and review', 'client', false, true, 'Thank you from K Rendering',
 E'Thank you for choosing K Rendering, {first_name}. We hope you love the finish.{review_line}\n\nKnow someone thinking about rendering? Give them your code {referral_code}. When they go ahead, you get {referral_reward}.\n\nYour project page: {project_link}', 120),
('referral_reward', 'Referral reward earned', 'client', false, true, 'You''ve earned a referral reward',
 E'Good news, {first_name}: {referred_name} went ahead with their job using your code. Your reward: {referral_reward}. We''ll be in touch to sort it out.\n\nThank you for recommending us.', 130),
('aftercare', 'One year on (aftercare)', 'client', true, true, 'A year on from your render',
 E'Hi {first_name}, it''s been about a year since we finished your job. If you''ve noticed anything that needs a look, or you''re thinking about your garden, fencing or another wall, we''d be glad to help: {quote_link}\n\n{optout}', 140),
('list_welcome', 'Offer list welcome', 'client', true, true, 'You''re on the K Rendering list',
 E'Thanks, {first_name}. You''ll be first to hear about offers and when we have dates free.\n\nYour code for friends and neighbours is {referral_code}: when they go ahead, you get {referral_reward}.\n\n{optout}', 150),
('team_new_enquiry', 'New enquiry alert (to you)', 'team', false, true, 'New {kind_label}: {name}',
 E'{name} sent a {kind_label} for {services}.\nPhone: {phone}\nEmail: {email}\n{detail_line}\n\nDashboard: {admin_link}', 200),
('team_new_survey', 'New survey booked alert (to you)', 'team', false, true, 'Survey booked: {name}, {survey_date} {survey_time}',
 E'{name} booked a survey for {services} on {survey_date} at {survey_time}.\nAddress: {address}\nPhone: {phone}\n\nDashboard: {admin_link}', 210),
('team_quote_accepted', 'Quote accepted online alert (to you)', 'team', false, true, 'Quote accepted: {name}, {quote}',
 E'{name} accepted the quote for {services} ({quote}) online. Get them in the diary.\nPhone: {phone}\n\nDashboard: {admin_link}', 220),
('team_survey_cancelled', 'Survey cancelled alert (to you)', 'team', false, true, 'Survey cancelled: {name}',
 E'{name} cancelled their survey on {survey_date} at {survey_time}. The slot is free again online.', 230)
on conflict (kind) do nothing;

-- ---------- schedules ----------
do $$ begin perform cron.unschedule('kr-messenger'); exception when others then null; end $$;
do $$ begin perform cron.unschedule('kr-daily'); exception when others then null; end $$;
select cron.schedule('kr-messenger', '3-59/5 * * * *', $cron$
  select net.http_post(
    url := 'https://areugkrecpsgygndplfk.supabase.co/functions/v1/kr-messenger',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-kr-secret', (select cron_secret from public.kr_settings where id = 1)),
    body := '{"action":"run"}'::jsonb,
    timeout_milliseconds := 20000)
  where exists (select 1 from public.kr_messages where status = 'queued' and send_after <= now());
$cron$);
select cron.schedule('kr-daily', '7 9 * * *', $cron$ select public.kr_daily_messages(); $cron$);
