-- Moderation: filter, report, block, and the tools to act on a report.
--
-- What people write in Pull Up (chat messages, plan titles, display names) is
-- shown to other people, so the app has to:
--
--   1. filter objectionable words before they are stored,
--   2. let anyone report a message, a person or a plan,
--   3. let anyone block a person, which also files a report,
--   4. tell a moderator at once, and give them one-line tools to remove the
--      content and eject the person (docs/moderation.md).
--
-- The filter runs in the database, so it also covers web guests and app
-- builds that predate it.

-- ── 1. Filter ────────────────────────────────────────────────────────────────

-- Server-only word list. Lower-case letters only, so a term can go straight
-- into a regular expression. Add or remove rows to tune the filter.
create table public.blocked_terms (
  term text primary key check (term ~ '^[a-z]+$')
);
alter table public.blocked_terms enable row level security;

insert into public.blocked_terms (term) values
  ('fuck'), ('fuk'), ('motherfuck'), ('cunt'), ('bitch'), ('whore'), ('slut'),
  ('cock'), ('dick'), ('pussy'), ('blowjob'), ('handjob'), ('rape'), ('rapist'),
  ('nigger'), ('nigga'), ('faggot'), ('fag'), ('dyke'), ('tranny'), ('retard'),
  ('chink'), ('gook'), ('kike'), ('wetback'), ('coon'), ('paki'),
  ('porn'), ('nude'), ('nudes'), ('kys');

-- Replaces each listed word (and its common endings) with ***. Whole words
-- only, so "Scunthorpe" and "cocktail" pass. Keep words whose endings collide
-- with ordinary ones ("spic" + "es") off the list.
create or replace function public.clean_text(p_text text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_terms text;
begin
  if p_text is null or p_text = '' then
    return p_text;
  end if;
  select string_agg(term, '|') into v_terms from public.blocked_terms;
  if v_terms is null then
    return p_text;
  end if;
  return regexp_replace(
    p_text,
    '\m(' || v_terms || ')(s|es|ed|er|ers|ing|in)?\M',
    '***',
    'gi'
  );
end;
$$;

revoke execute on function public.clean_text(text) from public, anon, authenticated;

create or replace function public.clean_message_body()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.body := public.clean_text(new.body);
  return new;
end;
$$;

create or replace function public.clean_plan_title()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.title := public.clean_text(new.title);
  return new;
end;
$$;

create or replace function public.clean_display_name()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.display_name := public.clean_text(new.display_name);
  return new;
end;
$$;

revoke execute on function public.clean_message_body() from public, anon, authenticated;
revoke execute on function public.clean_plan_title() from public, anon, authenticated;
revoke execute on function public.clean_display_name() from public, anon, authenticated;

create trigger plan_messages_clean
  before insert or update of body on public.plan_messages
  for each row execute function public.clean_message_body();

create trigger plans_clean_title
  before insert or update of title on public.plans
  for each row execute function public.clean_plan_title();

create trigger users_clean_display_name
  before insert or update of display_name on public.users
  for each row execute function public.clean_display_name();

-- ── 2. Reports ───────────────────────────────────────────────────────────────

create table public.content_reports (
  id               uuid primary key default gen_random_uuid(),
  kind             text not null check (kind in ('message', 'user', 'plan', 'block')),
  reporter_user_id uuid references public.users(id) on delete set null,
  reported_user_id uuid references public.users(id) on delete set null,
  plan_id          uuid references public.plans(id) on delete set null,
  -- No foreign key: the report outlives the message it is about.
  message_id       uuid,
  reason           text,
  -- What was reported, copied at the time, so it can be judged after edits
  -- or deletion.
  content          text,
  status           text not null default 'open' check (status in ('open', 'actioned', 'dismissed')),
  resolution       text,
  created_at       timestamptz not null default now(),
  resolved_at      timestamptz
);

create index content_reports_open_idx on public.content_reports (created_at) where status = 'open';
create index content_reports_reporter_idx on public.content_reports (reporter_user_id);
create index content_reports_reported_idx on public.content_reports (reported_user_id);
create index content_reports_plan_idx on public.content_reports (plan_id);

-- Written only through report_content() and the block trigger. People can see
-- the reports they filed.
alter table public.content_reports enable row level security;
create policy "content_reports_select_own" on public.content_reports for select to authenticated
  using ((select auth.uid()) = reporter_user_id);

-- Moderators get a push for every report. Server-only.
create table public.moderators (
  user_id uuid primary key references public.users(id) on delete cascade
);
alter table public.moderators enable row level security;

insert into public.moderators (user_id)
select u.id from public.users u where u.email = 'kamehamehaa0@gmail.com'
on conflict do nothing;

-- The push queue is keyed by plan; a report about a person has none.
alter table public.plan_pushes alter column plan_id drop not null;

create or replace function public.notify_moderators_of_report()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_who text;
begin
  select u.display_name into v_who from public.users u where u.id = new.reported_user_id;

  insert into public.plan_pushes (plan_id, user_id, kind, plan_time, title, body, route)
  select new.plan_id, m.user_id, 'report:' || new.id, new.created_at,
         'Report: ' || new.kind || coalesce(' · ' || v_who, ''),
         left(coalesce(new.reason || ': ', '') || coalesce(new.content, '(no content)'), 170),
         null
  from public.moderators m
  on conflict do nothing;

  perform net.http_post(
    url := 'https://ciucouvnqetkjvniofba.supabase.co/functions/v1/send-plan-pushes',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{}'::jsonb
  );
  return new;
end;
$$;

revoke execute on function public.notify_moderators_of_report() from public, anon, authenticated;

create trigger content_reports_notify
  after insert on public.content_reports
  for each row execute function public.notify_moderators_of_report();

-- Report a message, a person or a plan. The reporter must share the plan (or,
-- for a person, any plan) with what they report; the content is copied here,
-- not taken from the client.
create or replace function public.report_content(
  p_kind text,
  p_reported_user_id uuid default null,
  p_plan_id uuid default null,
  p_message_id uuid default null,
  p_reason text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me      uuid := (select auth.uid());
  v_user    uuid := p_reported_user_id;
  v_plan    uuid := p_plan_id;
  v_content text;
  v_id      uuid;
begin
  if v_me is null then
    raise exception 'Not signed in';
  end if;
  if p_kind not in ('message', 'user', 'plan') then
    raise exception 'Unknown report kind';
  end if;
  if (select count(*) from public.content_reports r
      where r.reporter_user_id = v_me and r.created_at > now() - interval '1 day') >= 30 then
    raise exception 'Too many reports today';
  end if;

  if p_kind = 'message' then
    select m.user_id, m.plan_id, m.body into v_user, v_plan, v_content
    from public.plan_messages m where m.id = p_message_id;
    if not found then
      raise exception 'Message not found';
    end if;
  elsif p_kind = 'plan' then
    select p.creator_user_id, p.title into v_user, v_content
    from public.plans p where p.id = v_plan;
    if not found then
      raise exception 'Plan not found';
    end if;
  else
    select u.display_name into v_content from public.users u where u.id = v_user;
    if not found then
      raise exception 'Person not found';
    end if;
  end if;

  if v_plan is not null then
    if not exists (select 1 from public.plan_members pm where pm.plan_id = v_plan and pm.user_id = v_me) then
      raise exception 'Not a member of this plan';
    end if;
  elsif not exists (
    select 1 from public.plan_members mine
    join public.plan_members theirs on theirs.plan_id = mine.plan_id
    where mine.user_id = v_me and theirs.user_id = v_user
  ) then
    raise exception 'You do not share a plan with this person';
  end if;

  insert into public.content_reports (kind, reporter_user_id, reported_user_id, plan_id, message_id, reason, content)
  values (p_kind, v_me, v_user, v_plan, case when p_kind = 'message' then p_message_id end,
          left(p_reason, 200), left(v_content, 1000))
  returning id into v_id;
  return v_id;
end;
$$;

revoke execute on function public.report_content(text, uuid, uuid, uuid, text) from public, anon;
grant execute on function public.report_content(text, uuid, uuid, uuid, text) to authenticated;

-- ── 3. Blocks ────────────────────────────────────────────────────────────────

create table public.user_blocks (
  blocker_user_id uuid not null references public.users(id) on delete cascade,
  blocked_user_id uuid not null references public.users(id) on delete cascade,
  created_at      timestamptz not null default now(),
  primary key (blocker_user_id, blocked_user_id),
  check (blocker_user_id <> blocked_user_id)
);
create index user_blocks_blocked_idx on public.user_blocks (blocked_user_id);

alter table public.user_blocks enable row level security;
create policy "user_blocks_select_own" on public.user_blocks for select to authenticated
  using ((select auth.uid()) = blocker_user_id);
create policy "user_blocks_insert_own" on public.user_blocks for insert to authenticated
  with check ((select auth.uid()) = blocker_user_id);
create policy "user_blocks_delete_own" on public.user_blocks for delete to authenticated
  using ((select auth.uid()) = blocker_user_id);

-- The app hides a blocked person's messages as soon as the row lands.
alter publication supabase_realtime add table public.user_blocks;

-- A block is also a report: the moderator sees who was blocked and what they
-- last said in the plans the two share.
create or replace function public.report_on_block()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_recent text;
begin
  select string_agg(x.body, ' | ') into v_recent
  from (
    select m.body
    from public.plan_messages m
    where m.user_id = new.blocked_user_id
      and m.plan_id in (select pm.plan_id from public.plan_members pm where pm.user_id = new.blocker_user_id)
    order by m.created_at desc
    limit 5
  ) x;

  insert into public.content_reports (kind, reporter_user_id, reported_user_id, reason, content)
  values ('block', new.blocker_user_id, new.blocked_user_id, 'Blocked', left(v_recent, 1000));
  return new;
end;
$$;

revoke execute on function public.report_on_block() from public, anon, authenticated;

create trigger user_blocks_report
  after insert on public.user_blocks
  for each row execute function public.report_on_block();

-- ── 4. Moderator tools (SQL editor or service role only) ─────────────────────

-- Open reports, oldest first.
create view public.moderation_queue with (security_invoker = true) as
select r.id, r.created_at, r.kind, r.reason, r.content,
       reporter.display_name as reporter, r.reported_user_id,
       reported.display_name as reported, r.plan_id, r.message_id
from public.content_reports r
left join public.users reporter on reporter.id = r.reporter_user_id
left join public.users reported on reported.id = r.reported_user_id
where r.status = 'open'
order by r.created_at;

revoke all on public.moderation_queue from anon, authenticated;

-- Remove the reported content and close the report.
create or replace function public.mod_remove_content(p_report_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  select * into r from public.content_reports where id = p_report_id;
  if not found then
    return 'No such report';
  end if;

  if r.kind = 'message' then
    delete from public.plan_messages where id = r.message_id;
  elsif r.kind = 'plan' then
    update public.plans set title = 'Plan' where id = r.plan_id;
  elsif r.kind = 'user' then
    update public.users set display_name = 'Someone' where id = r.reported_user_id;
  else
    return 'A block has no single item to remove; use mod_eject_user or mod_dismiss';
  end if;

  update public.content_reports
  set status = 'actioned', resolution = 'content removed', resolved_at = now()
  where id = p_report_id;
  return 'Removed';
end;
$$;

-- Eject a person: they are signed out and can't sign back in, their messages
-- are deleted, they leave every plan, and their open reports are closed.
create or replace function public.mod_eject_user(p_user_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  update auth.users set banned_until = 'infinity' where id = p_user_id;
  if not found then
    return 'No such user';
  end if;
  delete from auth.sessions where user_id = p_user_id;

  delete from public.plan_messages where user_id = p_user_id;
  update public.location_share_sessions set status = 'stopped', stopped_at = now()
  where user_id = p_user_id and status = 'active';
  delete from public.plan_members where user_id = p_user_id;
  update public.plans set state = 'cancelled'
  where creator_user_id = p_user_id and state in ('open', 'venue_locked', 'active');
  update public.users set display_name = 'Removed user', push_token = null where id = p_user_id;

  update public.content_reports
  set status = 'actioned', resolution = 'user ejected', resolved_at = now()
  where reported_user_id = p_user_id and status = 'open';
  return 'Ejected';
end;
$$;

create or replace function public.mod_dismiss(p_report_id uuid)
returns text
language sql
security definer
set search_path = ''
as $$
  update public.content_reports
  set status = 'dismissed', resolution = 'no action needed', resolved_at = now()
  where id = p_report_id and status = 'open'
  returning 'Dismissed';
$$;

revoke execute on function public.mod_remove_content(uuid) from public, anon, authenticated;
revoke execute on function public.mod_eject_user(uuid) from public, anon, authenticated;
revoke execute on function public.mod_dismiss(uuid) from public, anon, authenticated;
