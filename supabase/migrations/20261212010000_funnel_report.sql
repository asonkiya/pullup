-- The numbers that decide whether Pull Up is working.
--
--   select * from funnel_report();      -- last 30 days
--   select * from funnel_report(90);
--
-- It reads the real tables (plans, members, arrivals), not just logged
-- events, so it is right even for app builds that log little. Demo, dev and
-- test accounts are left out.
--
-- The one that matters is "crews that planned again": a plan with 2+ people,
-- followed within 14 days by another plan sharing at least 2 of them.

-- 1. Count invite link opens. The guest page calls this once per load from
--    the browser, so chat-app link previews (which don't run scripts) aren't
--    counted. One row per link per day keeps the table small.
create table public.invite_view_counts (
  token text not null,
  day   date not null default current_date,
  views integer not null default 1,
  primary key (token, day)
);
alter table public.invite_view_counts enable row level security;

create or replace function public.log_invite_view(p_token text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.invite_view_counts (token)
  select i.token from public.plan_invites i where i.token = p_token
  on conflict (token, day) do update set views = public.invite_view_counts.views + 1;
$$;

revoke execute on function public.log_invite_view(text) from public;
grant execute on function public.log_invite_view(text) to anon, authenticated;

-- 2. The report. SQL editor or service role only.
create or replace function public.funnel_report(p_days integer default 30)
returns table (step text, value numeric, note text)
language sql
stable
security definer
set search_path = ''
as $$
  with
  since as (select now() - make_interval(days => p_days) as t),
  -- Real people: not the demo world, dev logins or end-to-end test accounts.
  people as (
    select u.id, a.is_anonymous
    from public.users u
    join auth.users a on a.id = u.id
    where coalesce(u.email, '') not ilike '%@pullup.app'
      and coalesce(u.email, '') not ilike 'dev@%'
      and coalesce(u.email, '') not ilike 'e2e-%'
  ),
  real_plans as (
    select p.* from public.plans p join people h on h.id = p.creator_user_id
  ),
  window_plans as (
    select p.* from real_plans p, since where p.created_at >= since.t
  ),
  joins as (
    select pm.plan_id, pm.user_id, pm.joined_at, pe.is_anonymous
    from public.plan_members pm
    join people pe on pe.id = pm.user_id
    join real_plans p on p.id = pm.plan_id
    cross join since
    where pm.role = 'member' and pm.joined_at >= since.t
  ),
  -- Plans old enough to have had 14 days for a follow-up.
  crews as (
    select p.id, p.created_at
    from window_plans p
    where p.created_at <= now() - interval '14 days'
      and (select count(*) from public.plan_members pm where pm.plan_id = p.id) >= 2
  ),
  repeat_crews as (
    select c.id
    from crews c
    where exists (
      select 1
      from real_plans q
      where q.id <> c.id
        and q.created_at > c.created_at
        and q.created_at <= c.created_at + interval '14 days'
        and (
          select count(*)
          from public.plan_members a
          join public.plan_members b on b.user_id = a.user_id
          where a.plan_id = c.id and b.plan_id = q.id
        ) >= 2
    )
  ),
  guest_hosts as (
    select distinct p.creator_user_id
    from window_plans p
    where exists (
      select 1 from public.plan_members pm
      where pm.user_id = p.creator_user_id and pm.role = 'member' and pm.joined_at < p.created_at
    )
  )
  select * from (values
    ('1 invite links opened',
      (select coalesce(sum(v.views), 0) from public.invite_view_counts v, since where v.day >= since.t::date)::numeric,
      'page loads of heypullup.com/join/...'),
    ('2 joined on the web',
      (select count(*) from joins where is_anonymous)::numeric,
      'guests who joined with just a name'),
    ('3 joined in the app',
      (select count(*) from joins where not is_anonymous)::numeric,
      'joins by people with an account'),
    ('4 plans created',
      (select count(*) from window_plans)::numeric, null),
    ('5 people who hosted',
      (select count(distinct creator_user_id) from window_plans)::numeric, null),
    ('6 guests who became hosts',
      (select count(*) from guest_hosts)::numeric,
      'joined someone else''s plan, then made their own'),
    ('7 plans with a locked spot',
      (select count(*) from window_plans where selected_place_name is not null)::numeric, null),
    ('8 plans where someone arrived',
      (select count(*) from window_plans p where exists (
         select 1 from public.plan_members pm where pm.plan_id = p.id and pm.departure_status = 'arrived'))::numeric,
      null),
    ('9 crews (plans with 2+ people, 14+ days old)',
      (select count(*) from crews)::numeric, null),
    ('10 crews that planned again within 14 days',
      (select count(*) from repeat_crews)::numeric, null),
    ('11 repeat rate %',
      (select case when (select count(*) from crews) = 0 then null
              else round(100.0 * (select count(*) from repeat_crews) / (select count(*) from crews), 0) end),
      'the number to watch: target 40')
  ) as t(step, value, note);
$$;

revoke execute on function public.funnel_report(integer) from public, anon, authenticated;
