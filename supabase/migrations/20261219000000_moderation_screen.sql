-- Moderation from the app.
--
-- Acting on a report used to mean running SQL. These three functions let a
-- moderator do it from a screen in the app (app/moderation.tsx). Each one
-- checks that the caller is in public.moderators; the tools they call
-- (mod_remove_content, mod_eject_user, mod_dismiss) stay closed to clients.

-- 1. Is the caller a moderator? The app uses it to show the Moderation row.
create or replace function public.is_moderator()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.moderators m where m.user_id = (select auth.uid()));
$$;

revoke execute on function public.is_moderator() from public, anon;
grant execute on function public.is_moderator() to authenticated;

-- 2. Reports with the names a moderator needs to judge them. Open reports come
--    oldest first (the 24-hour clock); closed ones newest first.
create or replace function public.mod_list_reports(p_status text default 'open')
returns table (
  id               uuid,
  created_at       timestamptz,
  kind             text,
  reason           text,
  content          text,
  status           text,
  resolution       text,
  resolved_at      timestamptz,
  reporter         text,
  reported_user_id uuid,
  reported         text,
  plan_id          uuid,
  plan_title       text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_moderator() then
    raise exception 'Moderators only';
  end if;
  if p_status not in ('open', 'actioned', 'dismissed') then
    raise exception 'Unknown status';
  end if;

  return query
  select r.id, r.created_at, r.kind, r.reason, r.content, r.status, r.resolution, r.resolved_at,
         reporter.display_name, r.reported_user_id, reported.display_name,
         r.plan_id, p.title
  from public.content_reports r
  left join public.users reporter on reporter.id = r.reporter_user_id
  left join public.users reported on reported.id = r.reported_user_id
  left join public.plans p on p.id = r.plan_id
  where r.status = p_status
  order by case when p_status = 'open' then r.created_at end,
           r.created_at desc
  limit 100;
end;
$$;

revoke execute on function public.mod_list_reports(text) from public, anon;
grant execute on function public.mod_list_reports(text) to authenticated;

-- 3. Act on one report: 'remove' its content, 'eject' the person it is about,
--    or 'dismiss' it. Returns what happened, in words the app can show.
create or replace function public.mod_act(p_report_id uuid, p_action text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  if not public.is_moderator() then
    raise exception 'Moderators only';
  end if;

  select * into r from public.content_reports where id = p_report_id;
  if not found then
    raise exception 'No such report';
  end if;
  if r.status <> 'open' then
    raise exception 'This report is already closed';
  end if;

  if p_action = 'remove' then
    return public.mod_remove_content(p_report_id);
  elsif p_action = 'eject' then
    if r.reported_user_id is null then
      raise exception 'This account no longer exists';
    end if;
    -- A moderator can't lock out a moderator (or themselves) with one tap.
    if exists (select 1 from public.moderators m where m.user_id = r.reported_user_id) then
      raise exception 'A moderator can''t be ejected from the app';
    end if;
    return public.mod_eject_user(r.reported_user_id);
  elsif p_action = 'dismiss' then
    return coalesce(public.mod_dismiss(p_report_id), 'Nothing to dismiss');
  end if;
  raise exception 'Unknown action';
end;
$$;

revoke execute on function public.mod_act(uuid, text) from public, anon;
grant execute on function public.mod_act(uuid, text) to authenticated;

-- 4. Tapping a report push opens the moderation screen. (It had no route, so
--    it opened the plan, or nothing for a report about a person.)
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
         '/moderation'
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
