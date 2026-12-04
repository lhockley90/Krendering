-- K Rendering CRM: customers, enquiries (one row per job, moving through the pipeline), photos,
-- services and guide rates, activity timeline, click tracking.
-- Lives in the AiEngineered client project (areugkrecpsgygndplfk) next to the hach_*, sirius_* and rubie_* tables.
-- Every table is prefixed kr_ and locked by row level security: website visitors can only
-- submit through kr_capture() / kr_book() / kr_track() and upload photos into the private bucket.

-- ---------- team access ----------
create table if not exists public.kr_admins (
  email text primary key check (email = lower(email) and email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  role text not null default 'owner' check (role in ('owner', 'staff', 'developer')),
  added_at timestamptz not null default now()
);

create or replace function public.kr_is_admin() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select exists (
    select 1 from public.kr_admins a
    join auth.users u on lower(u.email) = a.email
    where u.id = auth.uid() and u.email_confirmed_at is not null
  );
$$;

-- ---------- services and guide rates (editable in the dashboard, shown on the website) ----------
-- unit 'm2' services with rates feed the instant estimate; blank rates mean "priced after a free survey".
create table if not exists public.kr_services (
  slug text primary key check (slug ~ '^[a-z0-9-]{2,40}$'),
  name text not null check (char_length(name) between 2 and 60),
  category text not null check (category in ('render', 'insulation', 'painting', 'repairs', 'outdoor')),
  blurb text check (blurb is null or char_length(blurb) <= 200),
  unit text not null default 'm2' check (unit in ('m2', 'job')),
  rate_low_pence int check (rate_low_pence is null or rate_low_pence between 0 and 5000000),
  rate_high_pence int check (rate_high_pence is null or rate_high_pence between 0 and 5000000),
  estimator boolean not null default false,
  sort int not null default 0,
  active boolean not null default true,
  updated_at timestamptz not null default now(),
  check (rate_high_pence is null or rate_low_pence is null or rate_high_pence >= rate_low_pence)
);

-- ---------- customers ----------
create table if not exists public.kr_clients (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  full_name text not null check (char_length(full_name) between 2 and 80),
  phone text check (phone is null or char_length(phone) between 7 and 20),
  email text check (email is null or (char_length(email) <= 120 and email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  address text check (address is null or char_length(address) <= 160),
  postcode text check (postcode is null or char_length(postcode) <= 10),
  marketing_opt_in boolean not null default false,
  opt_in_at timestamptz,
  source text not null default 'quote' check (source in ('quote', 'survey', 'estimate', 'callback', 'list', 'manual')),
  first_touch text check (first_touch is null or char_length(first_touch) <= 60),
  status text not null default 'lead' check (status in ('lead', 'surveyed', 'quoted', 'customer', 'repeat', 'lost', 'archived')),
  tags text[] not null default '{}',
  notes text check (notes is null or char_length(notes) <= 4000),
  jobs_done int not null default 0 check (jobs_done >= 0),
  spend_pence int not null default 0 check (spend_pence >= 0),
  last_job date,
  aftercare_due date,
  project_token text not null default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  referral_code text,
  referred_by uuid references public.kr_clients(id) on delete set null,
  referral_rewards int not null default 0 check (referral_rewards >= 0),
  rewards_given int not null default 0 check (rewards_given >= 0),
  is_sample boolean not null default false
);
create index if not exists kr_clients_phone_idx on public.kr_clients(phone);
create index if not exists kr_clients_email_idx on public.kr_clients(email);
create unique index if not exists kr_clients_token_idx on public.kr_clients(project_token);
create unique index if not exists kr_clients_referral_idx on public.kr_clients(referral_code);

create or replace function public.kr_client_codes() returns trigger language plpgsql set search_path = public as $$
declare v_base text; v_code text; i int := 0;
begin
  if new.referral_code is null then
    v_base := upper(left(regexp_replace(split_part(btrim(new.full_name), ' ', 1), '[^A-Za-z]', '', 'g'), 8));
    if v_base = '' then v_base := 'KR'; end if;
    loop
      v_code := v_base || '-' || upper(substr(md5(random()::text || clock_timestamp()::text), 1, 4));
      exit when not exists (select 1 from public.kr_clients where referral_code = v_code) or i > 20;
      i := i + 1;
    end loop;
    new.referral_code := v_code;
  end if;
  return new;
end $$;
drop trigger if exists kr_clients_codes on public.kr_clients;
create trigger kr_clients_codes before insert or update of full_name on public.kr_clients
  for each row when (new.referral_code is null) execute function public.kr_client_codes();

-- ---------- enquiries: one row per job, moving through the pipeline ----------
-- kind: how it arrived. stage: where the job is now.
create table if not exists public.kr_enquiries (
  id uuid primary key default gen_random_uuid(),
  ref text not null unique default ('KR-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 5))),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  seen_at timestamptz,
  client_id uuid not null references public.kr_clients(id) on delete cascade,
  kind text not null check (kind in ('quote', 'survey', 'estimate', 'callback', 'list')),
  services text[] not null default '{}',
  property_type text check (property_type is null or property_type in ('terraced', 'semi', 'detached', 'bungalow', 'extension', 'commercial', 'other')),
  elevations text[] not null default '{}',
  surface text check (surface is null or surface in ('brick', 'painted', 'old-render', 'pebbledash', 'block', 'not-sure')),
  area_m2 int check (area_m2 is null or area_m2 between 1 and 5000),
  est_low_pence int check (est_low_pence is null or est_low_pence between 0 and 50000000),
  est_high_pence int check (est_high_pence is null or est_high_pence between 0 and 50000000),
  timeframe text check (timeframe is null or timeframe in ('asap', '1-3-months', '3-6-months', 'planning')),
  message text check (message is null or char_length(message) <= 1200),
  photos text[] not null default '{}',
  address text check (address is null or char_length(address) <= 160),
  postcode text check (postcode is null or char_length(postcode) <= 10),
  offer text check (offer is null or char_length(offer) <= 60),
  stage text not null default 'new' check (stage in ('new', 'contacted', 'survey', 'quoted', 'won', 'scheduled', 'in_progress', 'completed', 'lost')),
  survey_at timestamptz,
  quote_pence int check (quote_pence is null or quote_pence between 0 and 50000000),
  quote_note text check (quote_note is null or char_length(quote_note) <= 1500),
  quote_sent_at timestamptz,
  quote_valid_until date,
  accepted_at timestamptz,
  accepted_online boolean not null default false,
  start_date date,
  end_date date,
  job_value_pence int check (job_value_pence is null or job_value_pence between 0 and 50000000),
  completed_at timestamptz,
  lost_reason text check (lost_reason is null or char_length(lost_reason) <= 200),
  utm_source text check (utm_source is null or char_length(utm_source) <= 60),
  utm_medium text check (utm_medium is null or char_length(utm_medium) <= 60),
  utm_campaign text check (utm_campaign is null or char_length(utm_campaign) <= 80),
  referrer text check (referrer is null or char_length(referrer) <= 200),
  landing_page text check (landing_page is null or char_length(landing_page) <= 200),
  device text check (device is null or device in ('mobile', 'tablet', 'desktop')),
  is_sample boolean not null default false,
  check (end_date is null or start_date is null or end_date >= start_date)
);
create index if not exists kr_enquiries_client_idx on public.kr_enquiries(client_id);
create index if not exists kr_enquiries_created_idx on public.kr_enquiries(created_at desc);
create index if not exists kr_enquiries_stage_idx on public.kr_enquiries(stage);

-- ---------- activity timeline ----------
create table if not exists public.kr_events (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  client_id uuid not null references public.kr_clients(id) on delete cascade,
  enquiry_id uuid references public.kr_enquiries(id) on delete set null,
  kind text not null check (kind in ('note', 'stage', 'whatsapp', 'call', 'email', 'survey', 'job', 'referral')),
  body text check (body is null or char_length(body) <= 2000),
  amount_pence int check (amount_pence is null or amount_pence between 0 and 50000000),
  by_email text,
  is_sample boolean not null default false
);
create index if not exists kr_events_client_idx on public.kr_events(client_id, at desc);

-- ---------- call / WhatsApp / email / Facebook taps (anonymous, for lead-source stats) ----------
create table if not exists public.kr_clicks (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  kind text not null check (kind in ('call', 'whatsapp', 'facebook', 'email', 'estimate')),
  page text check (page is null or char_length(page) <= 120),
  utm_source text check (utm_source is null or char_length(utm_source) <= 60),
  referrer text check (referrer is null or char_length(referrer) <= 200)
);
create index if not exists kr_clicks_at_idx on public.kr_clicks(at desc);

-- ---------- housekeeping ----------
create or replace function public.kr_touch() returns trigger language plpgsql set search_path = public as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists kr_clients_touch on public.kr_clients;
create trigger kr_clients_touch before update on public.kr_clients for each row execute function public.kr_touch();
drop trigger if exists kr_enquiries_touch on public.kr_enquiries;
create trigger kr_enquiries_touch before update on public.kr_enquiries for each row execute function public.kr_touch();
drop trigger if exists kr_services_touch on public.kr_services;
create trigger kr_services_touch before update on public.kr_services for each row execute function public.kr_touch();

-- ---------- row level security ----------
alter table public.kr_admins enable row level security;
alter table public.kr_services enable row level security;
alter table public.kr_clients enable row level security;
alter table public.kr_enquiries enable row level security;
alter table public.kr_events enable row level security;
alter table public.kr_clicks enable row level security;

revoke all on public.kr_admins, public.kr_clients, public.kr_enquiries, public.kr_events, public.kr_clicks from anon;
revoke insert, update, delete on public.kr_services from anon;

drop policy if exists "team reads team" on public.kr_admins;
drop policy if exists "team manages team" on public.kr_admins;
drop policy if exists "public reads live services" on public.kr_services;
drop policy if exists "team manages services" on public.kr_services;
drop policy if exists "team manages clients" on public.kr_clients;
drop policy if exists "team manages enquiries" on public.kr_enquiries;
drop policy if exists "team manages events" on public.kr_events;
drop policy if exists "team reads clicks" on public.kr_clicks;

create policy "team reads team" on public.kr_admins for select to authenticated using (public.kr_is_admin());
create policy "team manages team" on public.kr_admins for all to authenticated using (public.kr_is_admin()) with check (public.kr_is_admin());
create policy "public reads live services" on public.kr_services for select to anon, authenticated using (active or public.kr_is_admin());
create policy "team manages services" on public.kr_services for all to authenticated using (public.kr_is_admin()) with check (public.kr_is_admin());
create policy "team manages clients" on public.kr_clients for all to authenticated using (public.kr_is_admin()) with check (public.kr_is_admin());
create policy "team manages enquiries" on public.kr_enquiries for all to authenticated using (public.kr_is_admin()) with check (public.kr_is_admin());
create policy "team manages events" on public.kr_events for all to authenticated using (public.kr_is_admin()) with check (public.kr_is_admin());
create policy "team reads clicks" on public.kr_clicks for select to authenticated using (public.kr_is_admin());

-- ---------- property photos: private bucket, visitors can upload but never read ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('kr-photos', 'kr-photos', false, 6291456, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create or replace function public.kr_upload_ok() returns boolean
language sql stable security definer set search_path = public, storage as $$
  select (select count(*) from storage.objects where bucket_id = 'kr-photos' and created_at > now() - interval '10 minutes') < 150;
$$;

drop policy if exists "kr visitors upload property photos" on storage.objects;
drop policy if exists "kr team reads photos" on storage.objects;
drop policy if exists "kr team deletes photos" on storage.objects;
create policy "kr visitors upload property photos" on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'kr-photos' and name ~ '^inbox/[0-9a-f-]{36}/[1-6]\.jpg$' and public.kr_upload_ok());
create policy "kr team reads photos" on storage.objects for select to authenticated
  using (bucket_id = 'kr-photos' and public.kr_is_admin());
create policy "kr team deletes photos" on storage.objects for delete to authenticated
  using (bucket_id = 'kr-photos' and public.kr_is_admin());

-- ---------- shared input cleaning ----------
create or replace function public.kr_clean_phone(p text) returns text language plpgsql immutable set search_path = public as $$
declare v text := nullif(regexp_replace(coalesce(p, ''), '[^0-9+]', '', 'g'), '');
begin
  if v like '+44%' then v := '0' || substr(v, 4); end if;
  if v ~ '^44[0-9]{10}$' then v := '0' || substr(v, 3); end if;
  return v;
end $$;

create or replace function public.kr_touch_source(p jsonb) returns text language sql immutable set search_path = public as $$
  select left(coalesce(nullif(p->>'utm_source', ''), case
      when p->>'referrer' ~* 'facebook|fb\.' then 'facebook'
      when p->>'referrer' ~* 'instagram' then 'instagram'
      when p->>'referrer' ~* 'google\.' then 'google'
      when p->>'referrer' ~* 'bing\.|duckduckgo|yahoo' then 'search'
      when p->>'referrer' ~* 'chatgpt|openai|gemini|perplexity|copilot|claude' then 'ai-search'
      when p->>'referrer' ~* 'checkatrade|mybuilder|ratedpeople|trustatrader|bark\.' then 'trade-site'
      when coalesce(p->>'referrer', '') = '' then 'direct'
      else 'other' end), 60);
$$;

-- Shared by kr_capture and kr_book: validate the visitor's details, find or create the customer,
-- and insert the enquiry. Returns the enquiry row.
create or replace function public.kr_intake(p jsonb, p_kind text, p_stage text) returns public.kr_enquiries
language plpgsql security definer set search_path = public as $$
declare
  v_name text := btrim(coalesce(p->>'name', ''));
  v_phone text := public.kr_clean_phone(p->>'phone');
  v_email text := nullif(lower(btrim(coalesce(p->>'email', ''))), '');
  v_opt boolean := coalesce((p->>'opt_in')::boolean, false);
  v_postcode text := nullif(upper(regexp_replace(btrim(coalesce(p->>'postcode', '')), '\s+', ' ', 'g')), '');
  v_address text := left(nullif(btrim(coalesce(p->>'address', '')), ''), 160);
  v_client public.kr_clients; v_services text[] := '{}'; v_elev text[] := '{}'; v_photos text[] := '{}'; v_path text;
  v_referrer uuid; v_offer text; v_row public.kr_enquiries; v_card text := nullif(p->>'card', '');
begin
  -- returning customer on this device (project link saved in the browser)
  if v_card is not null and char_length(v_card) >= 40 then
    select * into v_client from public.kr_clients where project_token = v_card;
  end if;

  if v_client.id is null then
    if char_length(v_name) < 2 or char_length(v_name) > 80 then raise exception 'Add your name (2 to 80 characters)'; end if;
    if v_phone is not null and char_length(v_phone) not between 10 and 14 then raise exception 'Check your phone number'; end if;
    if v_email is not null and (char_length(v_email) > 120 or v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$') then raise exception 'Check your email address'; end if;
    if v_phone is null and v_email is null then raise exception 'Add a phone number or email so we can reply'; end if;
    if p_kind in ('quote', 'survey', 'callback') and v_phone is null then raise exception 'Add a phone number so we can arrange your survey'; end if;
  end if;
  if v_postcode is not null and v_postcode !~ '^[A-Z]{1,2}[0-9][A-Z0-9]? ?[0-9][A-Z]{2}$' then raise exception 'Check your postcode'; end if;
  if p_kind = 'survey' and (v_address is null or v_postcode is null) then raise exception 'Add the address and postcode for the survey'; end if;

  select coalesce(array_agg(s.slug), '{}') into v_services
    from public.kr_services s
    where s.active and s.slug in (select jsonb_array_elements_text(coalesce(p->'services', '[]'::jsonb)));
  if p_kind in ('quote', 'survey', 'estimate') and cardinality(v_services) = 0 then raise exception 'Choose what you need doing'; end if;
  select coalesce(array_agg(x), '{}') into v_elev
    from (select jsonb_array_elements_text(coalesce(p->'elevations', '[]'::jsonb)) x limit 6) e
    where x in ('front', 'back', 'sides', 'extension', 'garden-wall', 'chimney');

  for v_path in select jsonb_array_elements_text(coalesce(p->'photos', '[]'::jsonb)) limit 6 loop
    if v_path !~ '^inbox/[0-9a-f-]{36}/[1-6]\.jpg$' or not exists (select 1 from storage.objects where bucket_id = 'kr-photos' and name = v_path) then
      raise exception 'Photo upload failed. Try again, or send the photos on WhatsApp';
    end if;
    v_photos := v_photos || v_path;
  end loop;

  -- flood protection
  if (select count(*) from public.kr_enquiries where created_at > now() - interval '10 minutes') >= 60 then
    raise exception 'The form is busy right now. Call or WhatsApp us instead';
  end if;

  if v_client.id is null then
    select * into v_client from public.kr_clients
      where (v_phone is not null and phone = v_phone) or (v_email is not null and email = v_email)
      order by created_at limit 1;
  end if;
  if v_client.id is not null and (select count(*) from public.kr_enquiries where client_id = v_client.id and created_at > now() - interval '10 minutes') >= 4 then
    raise exception 'You have already sent a few requests. We will be in touch shortly';
  end if;

  -- Christmas offer (or whatever offer is running): locked in if the enquiry arrives before it ends
  select case when offer_on and now() < offer_ends_at then offer_code end into v_offer from public.kr_settings where id = 1;

  if v_client.id is null then
    if coalesce(p->>'referral', '') <> '' then
      select id into v_referrer from public.kr_clients where referral_code = upper(btrim(p->>'referral'));
    end if;
    insert into public.kr_clients (full_name, phone, email, address, postcode, marketing_opt_in, opt_in_at, source, first_touch, referred_by)
    values (v_name, v_phone, v_email, v_address, v_postcode, v_opt, case when v_opt then now() end, p_kind, public.kr_touch_source(p), v_referrer)
    returning * into v_client;
  else
    update public.kr_clients set
      phone = coalesce(phone, v_phone), email = coalesce(email, v_email),
      address = coalesce(v_address, address), postcode = coalesce(v_postcode, postcode),
      opt_in_at = case when v_opt and not marketing_opt_in then now() else opt_in_at end,
      marketing_opt_in = marketing_opt_in or v_opt,
      status = case when status in ('lost', 'archived') then 'lead' else status end
    where id = v_client.id returning * into v_client;
  end if;

  insert into public.kr_enquiries (
    client_id, kind, services, property_type, elevations, surface, area_m2, est_low_pence, est_high_pence, timeframe,
    message, photos, address, postcode, offer, stage, utm_source, utm_medium, utm_campaign, referrer, landing_page, device)
  values (
    v_client.id, p_kind, v_services,
    case when p->>'property_type' in ('terraced', 'semi', 'detached', 'bungalow', 'extension', 'commercial', 'other') then p->>'property_type' end,
    v_elev,
    case when p->>'surface' in ('brick', 'painted', 'old-render', 'pebbledash', 'block', 'not-sure') then p->>'surface' end,
    case when (p->>'area_m2') ~ '^[0-9]{1,4}$' and (p->>'area_m2')::int between 1 and 5000 then (p->>'area_m2')::int end,
    case when (p->>'est_low') ~ '^[0-9]{1,8}$' then (p->>'est_low')::int end,
    case when (p->>'est_high') ~ '^[0-9]{1,8}$' then (p->>'est_high')::int end,
    case when p->>'timeframe' in ('asap', '1-3-months', '3-6-months', 'planning') then p->>'timeframe' end,
    left(nullif(btrim(coalesce(p->>'message', '')), ''), 1200),
    v_photos, coalesce(v_address, v_client.address), coalesce(v_postcode, v_client.postcode),
    case when p_kind = 'list' then null else v_offer end,
    p_stage,
    left(nullif(p->>'utm_source', ''), 60), left(nullif(p->>'utm_medium', ''), 60), left(nullif(p->>'utm_campaign', ''), 80),
    left(nullif(p->>'referrer', ''), 200), left(nullif(p->>'landing', ''), 200),
    case when p->>'device' in ('mobile', 'tablet', 'desktop') then p->>'device' end)
  returning * into v_row;
  return v_row;
end $$;
