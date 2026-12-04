-- K Rendering: free survey booking (live diary), the job pipeline, the customer project page,
-- online quote acceptance and the refer-a-neighbour reward.

-- ---------- settings (one row) ----------
create table if not exists public.kr_settings (
  id int primary key default 1 check (id = 1),
  booking_open boolean not null default true,
  survey_mins int not null default 45 check (survey_mins between 15 and 240),
  slot_step_mins int not null default 30 check (slot_step_mins between 10 and 120),
  buffer_mins int not null default 30 check (buffer_mins between 0 and 180),
  min_notice_hours int not null default 24 check (min_notice_hours between 0 and 336),
  max_days_ahead int not null default 45 check (max_days_ahead between 7 and 365),
  cancel_notice_hours int not null default 12 check (cancel_notice_hours between 0 and 168),
  show_prices boolean not null default true,
  strip_low_pence int not null default 1200 check (strip_low_pence between 0 and 100000),
  strip_high_pence int not null default 2200 check (strip_high_pence between 0 and 100000),
  quote_valid_days int not null default 30 check (quote_valid_days between 7 and 365),
  offer_on boolean not null default true,
  offer_code text not null default 'christmas-2026' check (char_length(offer_code) <= 60),
  offer_title text not null default 'Christmas offer' check (char_length(offer_title) <= 60),
  offer_text text not null default '10% off your rendering project, today''s quoted price held for any date in 2027, and no deposit until January.' check (char_length(offer_text) <= 240),
  offer_percent int not null default 10 check (offer_percent between 0 and 50),
  offer_ends_at timestamptz not null default ('2026-12-31 23:59:59'::timestamp at time zone 'Europe/London'),
  referral_reward text not null default '£50 off your next job, or a £50 voucher' check (char_length(referral_reward) <= 120),
  calendar_key text not null default (replace(gen_random_uuid()::text, '-', '')),
  updated_at timestamptz not null default now()
);
insert into public.kr_settings (id) values (1) on conflict (id) do nothing;

-- ---------- survey hours (several windows per day allowed) ----------
create table if not exists public.kr_availability (
  id uuid primary key default gen_random_uuid(),
  weekday smallint not null check (weekday between 0 and 6), -- 0 = Sunday
  start_time time not null,
  end_time time not null,
  check (end_time > start_time)
);

-- ---------- holidays and blocked time ----------
create table if not exists public.kr_time_off (
  id uuid primary key default gen_random_uuid(),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  note text check (note is null or char_length(note) <= 120),
  check (ends_at > starts_at)
);

-- ---------- the diary: surveys and other site visits ----------
-- Jobs themselves are scheduled by date on the enquiry (start_date / end_date) and shown in the diary.
create table if not exists public.kr_visits (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  client_id uuid not null references public.kr_clients(id) on delete cascade,
  enquiry_id uuid references public.kr_enquiries(id) on delete set null,
  kind text not null default 'survey' check (kind in ('survey', 'visit')),
  title text check (title is null or char_length(title) <= 80),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  blocks_until timestamptz not null,
  status text not null default 'booked' check (status in ('booked', 'done', 'cancelled', 'no_show')),
  source text not null default 'online' check (source in ('online', 'manual')),
  address text check (address is null or char_length(address) <= 200),
  note text check (note is null or char_length(note) <= 600),
  cancelled_at timestamptz,
  is_sample boolean not null default false,
  check (ends_at > starts_at and blocks_until >= ends_at)
);
create index if not exists kr_visits_start_idx on public.kr_visits(starts_at);
create index if not exists kr_visits_client_idx on public.kr_visits(client_id);
do $$ begin
  alter table public.kr_visits add constraint kr_no_double_booking
    exclude using gist (tstzrange(starts_at, blocks_until) with &&) where (status = 'booked');
exception when duplicate_object then null; end $$;

drop trigger if exists kr_visits_touch on public.kr_visits;
create trigger kr_visits_touch before update on public.kr_visits for each row execute function public.kr_touch();
drop trigger if exists kr_settings_touch on public.kr_settings;
create trigger kr_settings_touch before update on public.kr_settings for each row execute function public.kr_touch();

-- A booked survey moves the job forward; finishing it marks the customer as surveyed.
create or replace function public.kr_on_visit() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'cancelled' and new.cancelled_at is null then new.cancelled_at := now(); end if;
  if new.kind = 'survey' and new.enquiry_id is not null then
    if new.status = 'booked' then
      update public.kr_enquiries set survey_at = new.starts_at,
        stage = case when stage in ('new', 'contacted') then 'survey' else stage end
      where id = new.enquiry_id;
    elsif new.status = 'done' and (tg_op = 'INSERT' or old.status <> 'done') then
      update public.kr_clients set status = 'surveyed' where id = new.client_id and status = 'lead';
      insert into public.kr_events (client_id, enquiry_id, kind, body, is_sample) values (new.client_id, new.enquiry_id, 'survey', 'Survey done', new.is_sample);
    elsif new.status in ('cancelled', 'no_show') and tg_op = 'UPDATE' and old.status = 'booked' then
      update public.kr_enquiries set survey_at = null, stage = case when stage = 'survey' then 'contacted' else stage end
      where id = new.enquiry_id;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists kr_visits_flow on public.kr_visits;
create trigger kr_visits_flow before insert or update on public.kr_visits for each row execute function public.kr_on_visit();

-- The pipeline: dates and totals follow the stage, completed jobs update the customer and pay out referrals.
create or replace function public.kr_on_enquiry() returns trigger language plpgsql security definer set search_path = public as $$
declare s public.kr_settings; v_value int; v_ref uuid;
begin
  select * into s from public.kr_settings where id = 1;
  if tg_op = 'UPDATE' then
    -- quote entered and sent
    if new.stage = 'quoted' and old.stage <> 'quoted' then
      if new.quote_pence is null then raise exception 'Add the quote amount first'; end if;
      new.quote_sent_at := coalesce(new.quote_sent_at, now());
      new.quote_valid_until := coalesce(new.quote_valid_until, ((now() at time zone 'Europe/London')::date + s.quote_valid_days));
      update public.kr_clients set status = 'quoted' where id = new.client_id and status in ('lead', 'surveyed');
    end if;
    if new.stage = 'won' and old.stage <> 'won' then
      new.accepted_at := coalesce(new.accepted_at, now());
    end if;
    -- giving a won job a start date schedules it
    if new.start_date is not null and new.stage in ('won', 'quoted') and (old.start_date is distinct from new.start_date) then
      new.stage := 'scheduled';
      new.accepted_at := coalesce(new.accepted_at, now());
    end if;
    if new.end_date is null and new.start_date is not null then new.end_date := new.start_date; end if;
    if new.stage = 'completed' and old.stage <> 'completed' then
      new.completed_at := coalesce(new.completed_at, now());
      v_value := coalesce(new.job_value_pence, new.quote_pence, 0);
      new.job_value_pence := nullif(v_value, 0);
      update public.kr_clients set
        jobs_done = jobs_done + 1,
        spend_pence = spend_pence + v_value,
        last_job = (now() at time zone 'Europe/London')::date,
        aftercare_due = (now() at time zone 'Europe/London')::date + 365,
        status = case when jobs_done + 1 >= 2 then 'repeat' else 'customer' end
      where id = new.client_id returning referred_by into v_ref;
      insert into public.kr_events (client_id, enquiry_id, kind, body, amount_pence, is_sample)
        values (new.client_id, new.id, 'job', 'Job completed', nullif(v_value, 0), new.is_sample);
      -- first completed job of a referred customer: the referrer earns their reward
      if v_ref is not null and not exists (select 1 from public.kr_enquiries e where e.client_id = new.client_id and e.stage = 'completed' and e.id <> new.id) then
        update public.kr_clients set referral_rewards = referral_rewards + 1 where id = v_ref;
        insert into public.kr_events (client_id, enquiry_id, kind, body)
          select v_ref, new.id, 'referral', 'Referral reward earned: ' || c.full_name || ' went ahead with their job'
          from public.kr_clients c where c.id = new.client_id;
      end if;
    end if;
    if new.stage = 'lost' and old.stage <> 'lost' then
      update public.kr_clients c set status = 'lost' where c.id = new.client_id and c.status in ('lead', 'surveyed', 'quoted')
        and not exists (select 1 from public.kr_enquiries e where e.client_id = c.id and e.id <> new.id and e.stage not in ('lost', 'completed') and e.kind <> 'list');
    end if;
    if new.stage is distinct from old.stage then
      insert into public.kr_events (client_id, enquiry_id, kind, body, by_email, is_sample)
        values (new.client_id, new.id, 'stage', 'Moved to ' || replace(new.stage, '_', ' '), lower(auth.jwt()->>'email'), new.is_sample);
    end if;
  end if;
  return new;
end $$;
drop trigger if exists kr_enquiries_flow on public.kr_enquiries;
create trigger kr_enquiries_flow before update on public.kr_enquiries for each row execute function public.kr_on_enquiry();

-- ---------- security ----------
alter table public.kr_settings enable row level security;
alter table public.kr_availability enable row level security;
alter table public.kr_time_off enable row level security;
alter table public.kr_visits enable row level security;
revoke all on public.kr_settings, public.kr_availability, public.kr_time_off, public.kr_visits from anon;
drop policy if exists "team manages settings" on public.kr_settings;
drop policy if exists "team manages hours" on public.kr_availability;
drop policy if exists "team manages time off" on public.kr_time_off;
drop policy if exists "team manages visits" on public.kr_visits;
create policy "team manages settings" on public.kr_settings for all to authenticated using (public.kr_is_admin()) with check (public.kr_is_admin());
create policy "team manages hours" on public.kr_availability for all to authenticated using (public.kr_is_admin()) with check (public.kr_is_admin());
create policy "team manages time off" on public.kr_time_off for all to authenticated using (public.kr_is_admin()) with check (public.kr_is_admin());
create policy "team manages visits" on public.kr_visits for all to authenticated using (public.kr_is_admin()) with check (public.kr_is_admin());

-- ---------- public: what the website needs to know ----------
create or replace function public.kr_info() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('open', booking_open, 'survey_mins', survey_mins, 'show_prices', show_prices,
    'strip_low', strip_low_pence, 'strip_high', strip_high_pence, 'cancel_notice_hours', cancel_notice_hours,
    'offer_live', offer_on and now() < offer_ends_at, 'offer_title', offer_title, 'offer_text', offer_text,
    'offer_percent', offer_percent, 'offer_ends_at', offer_ends_at, 'referral_reward', referral_reward)
  from public.kr_settings where id = 1;
$$;

-- ---------- public: free survey start times ----------
create or replace function public.kr_slots(p_from date default null, p_days int default 14)
returns table(day date, starts_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
declare s public.kr_settings; v_from date; v_to date; v_earliest timestamptz;
  v_today date := (now() at time zone 'Europe/London')::date;
begin
  select * into s from public.kr_settings where id = 1;
  if not s.booking_open then return; end if;
  v_earliest := now() + make_interval(hours => s.min_notice_hours);
  v_from := greatest(coalesce(p_from, v_today), v_today);
  v_to := least(v_from + greatest(least(coalesce(p_days, 14), 42), 1) - 1, v_today + s.max_days_ahead);
  if v_to < v_from then return; end if;
  return query
    with days as (select g::date as d from generate_series(v_from::timestamp, v_to::timestamp, interval '1 day') g),
    windows as (
      select dd.d, ((dd.d + a.start_time) at time zone 'Europe/London') as w_start,
             ((dd.d + a.end_time) at time zone 'Europe/London') as w_end
      from days dd join public.kr_availability a on a.weekday = extract(dow from dd.d)::int
    ),
    cand as (
      select w.d, g as st from windows w,
      lateral generate_series(w.w_start, w.w_end - make_interval(mins => s.survey_mins), make_interval(mins => s.slot_step_mins)) g
    )
    select c.d, c.st from cand c
    where c.st >= v_earliest
      and not exists (select 1 from public.kr_visits v where v.status = 'booked'
          and tstzrange(v.starts_at, v.blocks_until) && tstzrange(c.st, c.st + make_interval(mins => s.survey_mins + s.buffer_mins)))
      and not exists (select 1 from public.kr_time_off t where tstzrange(t.starts_at, t.ends_at) && tstzrange(c.st, c.st + make_interval(mins => s.survey_mins)))
    order by c.st;
end $$;

-- ---------- public: quote request, estimate, call-back or offer list (no diary slot) ----------
create or replace function public.kr_capture(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_kind text := p->>'kind'; e public.kr_enquiries; c public.kr_clients;
begin
  if coalesce(p->>'company', '') <> '' or coalesce((p->>'elapsed_ms')::int, 99999) < 2500 then
    return jsonb_build_object('ok', true, 'ref', 'KR-00000');
  end if;
  if v_kind not in ('quote', 'estimate', 'callback', 'list') then raise exception 'Unknown form type'; end if;
  e := public.kr_intake(p, v_kind, 'new');
  select * into c from public.kr_clients where id = e.client_id;
  return jsonb_build_object('ok', true, 'ref', e.ref, 'first_name', split_part(c.full_name, ' ', 1),
    'project', c.project_token, 'offer', e.offer is not null);
end $$;

-- ---------- public: book a free survey into the diary ----------
create or replace function public.kr_book(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.kr_settings; v_start timestamptz; v_end timestamptz; e public.kr_enquiries; c public.kr_clients; v_visit uuid;
begin
  if coalesce(p->>'company', '') <> '' or coalesce((p->>'elapsed_ms')::int, 99999) < 3000 then
    raise exception 'Something went wrong. Refresh the page and try again';
  end if;
  select * into s from public.kr_settings where id = 1;
  if not s.booking_open then raise exception 'Online survey booking is paused. Send a quote request and we will call you'; end if;
  v_start := (p->>'starts_at')::timestamptz;
  if v_start is null then raise exception 'Pick a time for your survey'; end if;
  if not exists (select 1 from public.kr_slots((v_start at time zone 'Europe/London')::date, 1) x where x.starts_at = v_start) then
    raise exception 'That time is no longer free. Pick another time';
  end if;
  if (select count(*) from public.kr_visits where created_at > now() - interval '10 minutes' and source = 'online') >= 30 then
    raise exception 'Booking is busy right now. Try again in a few minutes';
  end if;

  e := public.kr_intake(p, 'survey', 'survey');
  select * into c from public.kr_clients where id = e.client_id;
  if (select count(*) from public.kr_visits where client_id = c.id and status = 'booked' and starts_at > now()) >= 2 then
    raise exception 'You already have surveys booked. Call or WhatsApp us to add another';
  end if;

  v_end := v_start + make_interval(mins => s.survey_mins);
  begin
    insert into public.kr_visits (client_id, enquiry_id, kind, starts_at, ends_at, blocks_until, source, address)
    values (c.id, e.id, 'survey', v_start, v_end, v_end + make_interval(mins => s.buffer_mins), 'online',
            concat_ws(', ', e.address, e.postcode))
    returning id into v_visit;
  exception when exclusion_violation then
    raise exception 'Someone just booked that time. Pick another time';
  end;

  return jsonb_build_object('ok', true, 'ref', e.ref, 'visit_id', v_visit, 'starts_at', v_start, 'ends_at', v_end,
    'first_name', split_part(c.full_name, ' ', 1), 'project', c.project_token, 'offer', e.offer is not null,
    'address', concat_ws(', ', e.address, e.postcode));
end $$;

-- ---------- public: the customer's project page (by secret link) ----------
create or replace function public.kr_project(p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when c.id is null then null else jsonb_build_object(
    'first_name', split_part(c.full_name, ' ', 1),
    'referral_code', c.referral_code, 'referral_reward', s.referral_reward,
    'referrals', (select count(*) from public.kr_clients r where r.referred_by = c.id),
    'rewards', c.referral_rewards, 'cancel_notice_hours', s.cancel_notice_hours,
    'member_since', (c.created_at at time zone 'Europe/London')::date,
    'offer_title', s.offer_title, 'offer_percent', s.offer_percent,
    'jobs', coalesce((select jsonb_agg(jsonb_build_object(
        'id', e.id, 'ref', e.ref, 'stage', e.stage, 'created', e.created_at,
        'services', (select coalesce(jsonb_agg(v.name order by v.sort), '[]'::jsonb) from public.kr_services v where v.slug = any(e.services)),
        'address', concat_ws(', ', e.address, e.postcode), 'offer', e.offer is not null,
        'quote', case when e.stage in ('quoted', 'won', 'scheduled', 'in_progress', 'completed') then e.quote_pence end,
        'quote_note', case when e.stage in ('quoted', 'won', 'scheduled', 'in_progress', 'completed') then e.quote_note end,
        'quote_valid_until', e.quote_valid_until, 'accepted_at', e.accepted_at,
        'can_accept', e.stage = 'quoted' and e.quote_pence is not null and (e.quote_valid_until is null or e.quote_valid_until >= (now() at time zone 'Europe/London')::date),
        'start_date', e.start_date, 'end_date', e.end_date,
        'surveys', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'starts_at', v.starts_at, 'ends_at', v.ends_at,
            'can_cancel', v.starts_at > now() + make_interval(hours => s.cancel_notice_hours)) order by v.starts_at)
          from public.kr_visits v where v.enquiry_id = e.id and v.status = 'booked' and v.starts_at > now()), '[]'::jsonb)
      ) order by e.created_at desc)
      from public.kr_enquiries e where e.client_id = c.id and e.kind <> 'list' and e.stage <> 'lost'), '[]'::jsonb)
  ) end
  from public.kr_settings s
  left join public.kr_clients c on c.project_token = p_token and char_length(p_token) >= 40
  where s.id = 1;
$$;

-- ---------- public: customer cancels a survey from their project page ----------
create or replace function public.kr_cancel_visit(p_token text, p_visit uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v public.kr_visits; s public.kr_settings;
begin
  select * into s from public.kr_settings where id = 1;
  select x.* into v from public.kr_visits x join public.kr_clients c on c.id = x.client_id
    where x.id = p_visit and c.project_token = p_token and char_length(p_token) >= 40;
  if not found or v.status <> 'booked' then raise exception 'Survey not found'; end if;
  if v.starts_at <= now() + make_interval(hours => s.cancel_notice_hours) then
    raise exception 'It''s less than % hours to go, so call or WhatsApp us to change this one', s.cancel_notice_hours;
  end if;
  perform set_config('kr.actor', 'client', true);
  update public.kr_visits set status = 'cancelled' where id = v.id;
  insert into public.kr_events (client_id, enquiry_id, kind, body) values (v.client_id, v.enquiry_id, 'survey', 'Customer cancelled the survey online');
  return jsonb_build_object('ok', true);
end $$;

-- ---------- public: customer accepts their quote online ----------
create or replace function public.kr_accept_quote(p_token text, p_enquiry uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare e public.kr_enquiries;
begin
  select x.* into e from public.kr_enquiries x join public.kr_clients c on c.id = x.client_id
    where x.id = p_enquiry and c.project_token = p_token and char_length(p_token) >= 40;
  if not found then raise exception 'Quote not found'; end if;
  if e.stage <> 'quoted' or e.quote_pence is null then raise exception 'This quote can''t be accepted online. Call or WhatsApp us'; end if;
  if e.quote_valid_until is not null and e.quote_valid_until < (now() at time zone 'Europe/London')::date then
    raise exception 'This quote has expired. Call or WhatsApp us for an updated price';
  end if;
  perform set_config('kr.actor', 'client', true);
  update public.kr_enquiries set stage = 'won', accepted_at = now(), accepted_online = true where id = e.id;
  insert into public.kr_events (client_id, enquiry_id, kind, body, amount_pence) values (e.client_id, e.id, 'stage', 'Customer accepted the quote online', e.quote_pence);
  return jsonb_build_object('ok', true);
end $$;

-- ---------- private calendar feed for the owner's phone (key-protected) ----------
create or replace function public.kr_calendar(p_key text)
returns table(id uuid, kind text, all_day boolean, starts_at timestamptz, ends_at timestamptz, start_date date, end_date date,
  status text, title text, client text, phone text, address text, note text, updated_at timestamptz)
language sql stable security definer set search_path = public as $$
  select v.id, v.kind, false, v.starts_at, v.ends_at, null::date, null::date, v.status,
         case when v.kind = 'survey' then 'Survey' else coalesce(v.title, 'Site visit') end,
         c.full_name, c.phone, coalesce(v.address, concat_ws(', ', c.address, c.postcode)),
         concat_ws(E'\n', nullif(v.note, ''),
           case when e.id is not null then 'Job: ' || coalesce((select string_agg(x.name, ', ' order by x.sort) from public.kr_services x where x.slug = any(e.services)), 'not given') end,
           case when e.property_type is not null then 'Property: ' || e.property_type end,
           case when e.message is not null then 'Notes: ' || e.message end,
           case when e.offer is not null then 'Christmas offer claimed' end),
         v.updated_at
  from public.kr_visits v
  join public.kr_clients c on c.id = v.client_id
  left join public.kr_enquiries e on e.id = v.enquiry_id
  join public.kr_settings s on s.id = 1
  where s.calendar_key = p_key and char_length(p_key) >= 32 and v.status in ('booked', 'done') and v.starts_at > now() - interval '60 days'
  union all
  select e.id, 'job', true, null, null, e.start_date, coalesce(e.end_date, e.start_date), e.stage,
         'Job: ' || coalesce((select string_agg(x.name, ', ' order by x.sort) from public.kr_services x where x.slug = any(e.services)), 'Job'),
         c.full_name, c.phone, concat_ws(', ', coalesce(e.address, c.address), coalesce(e.postcode, c.postcode)),
         concat_ws(E'\n', case when e.quote_pence is not null then 'Quote: £' || to_char(e.quote_pence / 100.0, 'FM999,999,990.00') end, 'Ref ' || e.ref),
         e.updated_at
  from public.kr_enquiries e
  join public.kr_clients c on c.id = e.client_id
  join public.kr_settings s on s.id = 1
  where s.calendar_key = p_key and char_length(p_key) >= 32 and e.start_date is not null
    and e.stage in ('scheduled', 'in_progress', 'completed') and coalesce(e.end_date, e.start_date) > current_date - 60
  union all
  select t.id, 'time_off', false, t.starts_at, t.ends_at, null, null, 'time_off', coalesce(t.note, 'Time off'), null, null, null, null, now()
  from public.kr_time_off t join public.kr_settings s on s.id = 1
  where s.calendar_key = p_key and char_length(p_key) >= 32 and t.ends_at > now() - interval '60 days';
$$;

-- ---------- public: call / WhatsApp / email taps ----------
create or replace function public.kr_track(p_kind text, p_page text default null, p_source text default null, p_referrer text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_kind not in ('call', 'whatsapp', 'facebook', 'email', 'estimate') then return; end if;
  if (select count(*) from public.kr_clicks where at > now() - interval '10 minutes') >= 300 then return; end if;
  insert into public.kr_clicks (kind, page, utm_source, referrer) values (p_kind, left(p_page, 120), left(p_source, 60), left(p_referrer, 200));
end $$;

-- ---------- team: mark a referral reward as given ----------
create or replace function public.kr_reward_given(p_client uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.kr_settings;
begin
  if not public.kr_is_admin() then raise exception 'Not allowed'; end if;
  select * into s from public.kr_settings where id = 1;
  update public.kr_clients set rewards_given = rewards_given + 1 where id = p_client and referral_rewards > rewards_given;
  if not found then raise exception 'No reward owed'; end if;
  insert into public.kr_events (client_id, kind, body, by_email) values (p_client, 'referral', 'Referral reward given: ' || s.referral_reward, lower(auth.jwt()->>'email'));
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.kr_intake(jsonb, text, text) from public, anon, authenticated;
revoke all on function public.kr_on_visit() from public, anon, authenticated;
revoke all on function public.kr_on_enquiry() from public, anon, authenticated;
revoke all on function public.kr_info() from public;
revoke all on function public.kr_slots(date, int) from public;
revoke all on function public.kr_capture(jsonb) from public;
revoke all on function public.kr_book(jsonb) from public;
revoke all on function public.kr_project(text) from public;
revoke all on function public.kr_cancel_visit(text, uuid) from public;
revoke all on function public.kr_accept_quote(text, uuid) from public;
revoke all on function public.kr_calendar(text) from public;
revoke all on function public.kr_track(text, text, text, text) from public;
revoke all on function public.kr_reward_given(uuid) from public, anon;
revoke all on function public.kr_is_admin() from public;
revoke all on function public.kr_upload_ok() from public;
grant execute on function public.kr_info() to anon, authenticated;
grant execute on function public.kr_slots(date, int) to anon, authenticated;
grant execute on function public.kr_capture(jsonb) to anon, authenticated;
grant execute on function public.kr_book(jsonb) to anon, authenticated;
grant execute on function public.kr_project(text) to anon, authenticated;
grant execute on function public.kr_cancel_visit(text, uuid) to anon, authenticated;
grant execute on function public.kr_accept_quote(text, uuid) to anon, authenticated;
grant execute on function public.kr_calendar(text) to anon, authenticated;
grant execute on function public.kr_track(text, text, text, text) to anon, authenticated;
grant execute on function public.kr_reward_given(uuid) to authenticated;
grant execute on function public.kr_is_admin() to anon, authenticated;
grant execute on function public.kr_upload_ok() to anon, authenticated;

-- ---------- starting services and guide rates (PLACEHOLDERS: K Rendering edits these in the dashboard) ----------
-- Rates are per m2 for labour and materials, in line with typical 2026 UK guides. Blank = priced after the survey.
insert into public.kr_services (slug, name, category, blurb, unit, rate_low_pence, rate_high_pence, estimator, sort) values
  ('silicone-render', 'Silicone render', 'render', 'Through-coloured, water-repellent and self-cleaning. The low-maintenance finish most people choose.', 'm2', 5500, 8500, true, 10),
  ('monocouche-render', 'Monocouche render', 'render', 'One-coat, through-coloured render with a scraped finish. Never needs painting.', 'm2', 4500, 7000, true, 20),
  ('sand-cement-render', 'Sand and cement render', 'render', 'Traditional two-coat render, finished with masonry paint in any colour.', 'm2', 3500, 5500, true, 30),
  ('ewi', 'External wall insulation', 'insulation', 'Insulation boards fixed to the outside walls, then meshed and rendered. Warmer rooms, lower bills.', 'm2', 9500, 15000, true, 40),
  ('loft-insulation', 'Loft insulation', 'insulation', 'Topping up or replacing loft insulation to current depth.', 'job', null, null, false, 50),
  ('exterior-painting', 'Exterior painting', 'painting', 'Masonry paint on render, pebbledash or brick, with repairs and prep first.', 'm2', 1200, 2000, true, 60),
  ('render-repairs', 'Render repairs and patching', 'repairs', 'Cracks, blown render, new doorways and extensions blended into the existing finish.', 'job', null, null, false, 70),
  ('decking', 'Decking', 'outdoor', 'Timber and composite decks on a level, treated frame.', 'job', null, null, false, 80),
  ('fencing', 'Fencing', 'outdoor', 'Panel and featheredge fencing, posts and gravel boards.', 'job', null, null, false, 90),
  ('patios', 'Slabbing and patios', 'outdoor', 'Patios and paths laid on a proper sub-base, pointed and finished.', 'job', null, null, false, 100),
  ('carpentry', 'Carpentry', 'outdoor', 'Fascias, garden structures, gates and general carpentry.', 'job', null, null, false, 110)
on conflict (slug) do nothing;

-- ---------- starting survey hours (PLACEHOLDER: set the real hours in the dashboard) ----------
insert into public.kr_availability (weekday, start_time, end_time)
select * from (values (1, '08:30'::time, '17:30'::time), (2, '08:30', '17:30'), (3, '08:30', '17:30'), (4, '08:30', '17:30'), (5, '08:30', '17:00'), (6, '09:00', '13:00')) v(w, s, e)
where not exists (select 1 from public.kr_availability);

-- ---------- team ----------
insert into public.kr_admins (email, role) values ('hello@aiengineered.co.uk', 'developer') on conflict (email) do nothing;
-- To give K Rendering access: create their user in Supabase Auth (Authentication > Users > Add user,
-- tick auto-confirm), then add their email in the dashboard (Settings > Team access).
