-- IoTIA: full specification section 7 plus the selected Tunisian plate use case.
-- Initial migration for the verified empty IOTIA project. No DROP or data deletion.
create table public.iot_operators (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.iot_operators enable row level security;
create policy operator_self_read on public.iot_operators for select to authenticated
  using (user_id = (select auth.uid()));

create function public.is_iot_operator() returns boolean
language sql stable security invoker set search_path = public, pg_temp
as $$ select exists (select 1 from public.iot_operators where user_id = (select auth.uid())); $$;
revoke all on function public.is_iot_operator() from public, anon;
grant execute on function public.is_iot_operator() to authenticated, service_role;

create table public.devices (
  id text primary key,
  name text not null,
  location text,
  status text not null default 'offline' check (status in ('online','offline')),
  state text not null default 'unknown' check (state in ('open','closed','unknown','connected','offline')),
  mode text not null default 'simulation' check (mode in ('simulation','inference','replay','worker')),
  last_seen timestamptz
);

create table public.detections (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null,
  object_index integer not null default 0 check (object_index >= 0),
  device_id text not null references public.devices(id),
  label text not null check (length(label) between 1 and 100),
  confidence real not null check (confidence >= 0 and confidence <= 1),
  bbox jsonb check (bbox is null or (jsonb_typeof(bbox) = 'array' and jsonb_array_length(bbox) = 4)),
  image_path text,
  model text,
  plate_key text check (plate_key is null or plate_key ~ '^([0-9]{1,3}:[0-9]{1,4}|SOUS_DOUANE\|[0-9]{2}:[0-9]{2}-[0-9]{5}:76|CUSTOMS_FLEET\|(76-[0-9]{1,8}|[0-9]{1,8})|MINISTERIAL\|[0-9]{1,3}-[0-9]{1,8}|TRIAL\|[0-9]{1,6}:[0-9]{4}|(CMD|CD|MD|PAT|CC|MC)\|[0-9]{1,3}:[0-9]{1,4}|(RS|MILITARY|POLICE|NATIONAL_GUARD|CIVIL_PROTECTION|IT|DN|TRACTOR|AGRICULTURAL_EQUIPMENT|TRAILER|CONSTRUCTION)\|[0-9]{1,8})$'),
  authorized boolean not null default false,
  source text not null default 'inference' check (source in ('inference','replay','simulation')),
  detected_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (event_id, object_index)
);
create index detections_time on public.detections (detected_at desc);
create index detections_received on public.detections (created_at desc);
create index detections_label_time on public.detections (label, detected_at desc);
create index detections_device on public.detections (device_id);
create index detections_plate_time on public.detections (plate_key, detected_at desc);

create table public.commands (
  id uuid primary key default gen_random_uuid(),
  device_id text not null references public.devices(id),
  action text not null check (action in ('OPEN_DOOR','CLOSE_DOOR','RING_ALARM','STOP_ALARM',
    'MOTOR_START','MOTOR_STOP','LED_ON','LED_OFF','OPEN_BARRIER','CLOSE_BARRIER','DENY_ACCESS','ADD_TO_WHITELIST')),
  params jsonb not null default '{}'::jsonb check (jsonb_typeof(params) = 'object'),
  status text not null default 'queued' check (status in ('queued','publishing','sent','executed','failed','expired')),
  issued_by uuid references auth.users(id),
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '90 seconds'),
  published_at timestamptz,
  acked_at timestamptz,
  ack_message text
);
create index commands_queue on public.commands (status, issued_at);
create index commands_device on public.commands (device_id);
create index commands_operator on public.commands (issued_by);

create table public.iot_allowlist (
  id uuid primary key default gen_random_uuid(),
  plate_key text not null unique check (plate_key ~ '^([0-9]{1,3}:[0-9]{1,4}|SOUS_DOUANE\|[0-9]{2}:[0-9]{2}-[0-9]{5}:76|CUSTOMS_FLEET\|(76-[0-9]{1,8}|[0-9]{1,8})|MINISTERIAL\|[0-9]{1,3}-[0-9]{1,8}|TRIAL\|[0-9]{1,6}:[0-9]{4}|(CMD|CD|MD|PAT|CC|MC)\|[0-9]{1,3}:[0-9]{1,4}|(RS|MILITARY|POLICE|NATIONAL_GUARD|CIVIL_PROTECTION|IT|DN|TRACTOR|AGRICULTURAL_EQUIPMENT|TRAILER|CONSTRUCTION)\|[0-9]{1,8})$'),
  label text not null check (length(label) between 1 and 100),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
create index allowlist_operator on public.iot_allowlist (created_by);

create view public.detection_stats with (security_invoker = true) as
  select label, count(*)::bigint as total, max(detected_at) as last_seen
  from public.detections group by label;

alter table public.devices enable row level security;
alter table public.detections enable row level security;
alter table public.commands enable row level security;
alter table public.iot_allowlist enable row level security;
create policy devices_operator_read on public.devices for select to authenticated
  using ((select public.is_iot_operator()));
create policy detections_operator_read on public.detections for select to authenticated
  using ((select public.is_iot_operator()));
create policy commands_operator_read on public.commands for select to authenticated
  using ((select public.is_iot_operator()));
create policy commands_operator_request on public.commands for insert to authenticated
  with check (
    (select public.is_iot_operator()) and issued_by = (select auth.uid())
    and device_id = 'pc-01' and status = 'queued' and published_at is null and acked_at is null
    and ack_message is null
    and issued_at between now() - interval '5 seconds' and now() + interval '5 seconds'
    and expires_at > now() and expires_at <= now() + interval '90 seconds'
  );
create policy allowlist_operator_read on public.iot_allowlist for select to authenticated
  using ((select public.is_iot_operator()));
create policy allowlist_operator_add on public.iot_allowlist for insert to authenticated
  with check ((select public.is_iot_operator()) and created_by = (select auth.uid()));
create policy allowlist_operator_remove on public.iot_allowlist for delete to authenticated
  using ((select public.is_iot_operator()));

-- Explicit table grants and RLS are both required for the Data API.
revoke all on public.devices, public.detections, public.commands, public.iot_allowlist,
  public.iot_operators, public.detection_stats from anon, authenticated;
grant select on public.devices, public.detections, public.commands, public.iot_allowlist,
  public.iot_operators, public.detection_stats to authenticated;
grant insert on public.commands to authenticated;
grant insert, delete on public.iot_allowlist to authenticated;
grant all on public.devices, public.detections, public.commands, public.iot_allowlist,
  public.iot_operators, public.detection_stats to service_role;

-- Images remain private; operators may read/sign URLs, the worker alone uploads.
create policy detection_images_operator_read on storage.objects for select to authenticated
  using (bucket_id = 'detections' and (select public.is_iot_operator()));

-- Seed configuration only, not fictional telemetry or detections.
insert into public.devices (id, name, location, mode) values
  ('pc-01','Entrée principale','PC portable et webcam','simulation'),
  ('worker','Passerelle MQTT','Worker local','worker');

-- Realtime events must still pass each subscriber's RLS policy.
alter publication supabase_realtime add table public.devices, public.detections,
  public.commands, public.iot_allowlist, public.iot_operators;
alter table public.devices replica identity full;
alter table public.commands replica identity full;
alter table public.iot_allowlist replica identity full;
