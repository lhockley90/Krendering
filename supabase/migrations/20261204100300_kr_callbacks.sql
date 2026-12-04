-- K Rendering: every booking and enquiry becomes a call-back task for the owner.
-- The customer never has to chase: they get an automatic confirmation, and the owner gets an instant
-- alert (push notification to their phone through ntfy, free; plus email/text once a provider is connected)
-- with a one-tap "Call" button. The dashboard keeps a "Call back" list until each one is ticked off.

alter table public.kr_enquiries add column if not exists called_at timestamptz;

alter table public.kr_settings add column if not exists alert_push_topic text
  default ('kr-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 24))
  check (alert_push_topic is null or alert_push_topic ~ '^[A-Za-z0-9_-]{8,64}$');
update public.kr_settings set
  alert_push_topic = coalesce(alert_push_topic, 'kr-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 24)),
  alert_email = coalesce(alert_email, 'k.rendering@outlook.com'),
  alert_phone = coalesce(alert_phone, '07984322555')
where id = 1;

alter table public.kr_messages add column if not exists to_push text;
alter table public.kr_messages add column if not exists call_phone text;
alter table public.kr_messages drop constraint if exists kr_messages_channel_check;
alter table public.kr_messages add constraint kr_messages_channel_check check (channel is null or channel in ('email', 'sms', 'whatsapp', 'push'));

-- Ticking off a call-back moves a brand new enquiry to "contacted" and logs the call.
create or replace function public.kr_on_called() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.called_at is not null and old.called_at is null then
    if new.stage = 'new' then new.stage := 'contacted'; end if;
    insert into public.kr_events (client_id, enquiry_id, kind, body, by_email, is_sample)
      values (new.client_id, new.id, 'call', 'Called the customer back', lower(auth.jwt()->>'email'), new.is_sample);
  end if;
  return new;
end $$;
drop trigger if exists kr_enquiries_called on public.kr_enquiries;
create trigger kr_enquiries_called before update of called_at on public.kr_enquiries for each row execute function public.kr_on_called();
revoke all on function public.kr_on_called() from public, anon, authenticated;

-- Team messages now go to the owner's phone as a push notification too, with the customer's number for one-tap calling.
create or replace function public.kr_enqueue(p_kind text, p_client uuid, p_enquiry uuid default null, p_visit uuid default null,
  p_send_after timestamptz default now(), p_dedupe text default null, p_extra jsonb default '{}'::jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare t public.kr_templates; s public.kr_settings; c public.kr_clients; e public.kr_enquiries; v public.kr_visits;
  v_services text; v_vars jsonb; v_id uuid; v_email text; v_phone text; v_name text; v_push text;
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
    v_email := nullif(s.alert_email, ''); v_phone := nullif(s.alert_phone, ''); v_name := 'K Rendering'; v_push := nullif(s.alert_push_topic, '');
  else
    v_email := c.email; v_phone := c.phone; v_name := c.full_name;
  end if;
  if v_email is null and v_phone is null and v_push is null then return null; end if;

  insert into public.kr_messages (kind, audience, client_id, enquiry_id, visit_id, to_name, to_email, to_phone, to_push, call_phone, subject, body, send_after, dedupe_key, is_sample)
  values (p_kind, t.audience, p_client, p_enquiry, p_visit, v_name, v_email, v_phone, v_push,
          case when t.audience = 'team' then c.phone end,
          public.kr_render(t.subject, v_vars), public.kr_render(t.body, v_vars),
          greatest(p_send_after, now()), p_dedupe, coalesce(c.is_sample, false))
  on conflict (dedupe_key) do nothing
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.kr_enqueue(text, uuid, uuid, uuid, timestamptz, text, jsonb) from public, anon, authenticated;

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
      channel = case when r->>'channel' in ('email', 'sms', 'whatsapp', 'push') then r->>'channel' end,
      sent_at = case when r->>'status' = 'sent' then now() end,
      error = left(r->>'error', 300),
      send_after = case when r->>'status' = 'queued' then now() + interval '10 minutes' else send_after end
    where id = (r->>'id')::uuid and status = 'sending';
    n := n + 1;
  end loop;
  return n;
end $$;

-- Wording: the customer is told we'll ring them; the owner's alert is a call-back task.
update public.kr_templates set body = E'Hi {first_name}, thanks for getting in touch with K Rendering about {services}. We''ll give you a call shortly to arrange your free survey, so there''s nothing else you need to do.{offer_line}\n\nTrack your enquiry and quote here: {project_link}\n\nK Rendering'
  where kind = 'enquiry_received';
update public.kr_templates set body = E'Hi {first_name}, thanks for your request. We''ll call you back shortly on {phone}.\n\nK Rendering'
  where kind = 'callback_received';
update public.kr_templates set body = E'Hi {first_name}, your free survey is booked for {survey_date} at {survey_time} at {address}.\n\nWe''ll give you a quick call beforehand to confirm, then we''ll measure up, check the walls and talk you through finishes and colours. It takes about {survey_mins} minutes and there''s no obligation.{offer_line}\n\nNeed to change it? {project_link}\n\nK Rendering'
  where kind = 'survey_confirmed';
update public.kr_templates set label = 'Call back: new enquiry (to you)', subject = 'Call back: {name}, {kind_label}',
  body = E'New {kind_label} from {name} for {services}.\nCall them back on {phone}.\n{detail_line}\n\nDashboard: {admin_link}'
  where kind = 'team_new_enquiry';
update public.kr_templates set label = 'Call back: survey booked (to you)', subject = 'Survey booked: call {name} to confirm',
  body = E'{name} booked a free survey for {services} on {survey_date} at {survey_time}.\nAddress: {address}\nCall them to confirm on {phone}.\n\nDashboard: {admin_link}'
  where kind = 'team_new_survey';
update public.kr_templates set label = 'Quote accepted online (to you)', subject = 'Quote accepted: call {name}, {quote}',
  body = E'{name} accepted the quote for {services} ({quote}) online.\nCall them on {phone} to agree start dates.\n\nDashboard: {admin_link}'
  where kind = 'team_quote_accepted';
update public.kr_templates set label = 'Survey cancelled (to you)', subject = 'Survey cancelled: {name}',
  body = E'{name} cancelled their survey on {survey_date} at {survey_time}. The slot is free again online.\nCall them on {phone} to rebook.'
  where kind = 'team_survey_cancelled';

-- The Christmas offer is for rendering work: only tag enquiries that include rendering, insulation or render repairs.
create or replace function public.kr_offer_scope() returns trigger language plpgsql set search_path = public as $$
begin
  if new.offer is not null and not exists (
    select 1 from public.kr_services s where s.slug = any(new.services) and s.category in ('render', 'insulation', 'repairs')) then
    new.offer := null;
  end if;
  return new;
end $$;
drop trigger if exists kr_enquiries_offer on public.kr_enquiries;
create trigger kr_enquiries_offer before insert on public.kr_enquiries for each row execute function public.kr_offer_scope();
revoke all on function public.kr_offer_scope() from public, anon, authenticated;
