-- A web guest who installs the app keeps their plans.
--
-- A guest joins on heypullup.com as an anonymous user that lives only in
-- their browser. When they later get the app and make an account, that is a
-- second, unrelated user: without this they'd appear in the plan twice and
-- lose their votes.
--
-- The guest page's "Open in Pull Up" link now carries a one-time code
-- (pullup://join/<token>?claim=<code>). The app hands the code to
-- claim_guest(), which moves everything the guest did to the signed-in
-- account and deletes the guest.

create table public.guest_claims (
  code          text primary key,
  guest_user_id uuid not null unique references public.users(id) on delete cascade,
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null default now() + interval '30 days'
);

-- Server-only: reached through the two functions below.
alter table public.guest_claims enable row level security;

-- Called by the guest page. Returns the guest's code, making or renewing it.
create or replace function public.create_guest_claim()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me   uuid := (select auth.uid());
  v_code text;
begin
  if v_me is null
     or not exists (select 1 from auth.users a where a.id = v_me and a.is_anonymous) then
    raise exception 'Only web guests have a claim code';
  end if;

  insert into public.guest_claims (code, guest_user_id)
  values (replace(gen_random_uuid()::text, '-', ''), v_me)
  on conflict (guest_user_id) do update set expires_at = now() + interval '30 days'
  returning code into v_code;
  return v_code;
end;
$$;

revoke execute on function public.create_guest_claim() from public, anon;
grant execute on function public.create_guest_claim() to authenticated;

-- Called by the app. Moves the guest's plans, votes and messages to the
-- signed-in account. Returns how many plans came across; 0 for a code that is
-- unknown, expired or already used, so a stale link still just opens the plan.
create or replace function public.claim_guest(p_code text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me    uuid := (select auth.uid());
  v_guest uuid;
  v_name  text;
  v_plans integer;
begin
  if v_me is null
     or exists (select 1 from auth.users a where a.id = v_me and a.is_anonymous) then
    raise exception 'Sign in with an account first';
  end if;

  select c.guest_user_id into v_guest
  from public.guest_claims c
  join auth.users a on a.id = c.guest_user_id and a.is_anonymous
  where c.code = p_code and c.expires_at > now() and c.guest_user_id <> v_me
  for update of c;
  if not found then
    return 0;
  end if;

  -- Plans: take the guest's seat unless this account already has one.
  update public.plan_members g
  set user_id = v_me
  where g.user_id = v_guest
    and not exists (select 1 from public.plan_members m where m.plan_id = g.plan_id and m.user_id = v_me);
  get diagnostics v_plans = row_count;

  -- Votes: same rule, per spot.
  update public.venue_swipes g
  set user_id = v_me
  where g.user_id = v_guest
    and not exists (
      select 1 from public.venue_swipes m
      where m.plan_id = g.plan_id and m.venue_candidate_id = g.venue_candidate_id and m.user_id = v_me
    );

  update public.plan_messages set user_id = v_me where user_id = v_guest;
  update public.plan_invites set inviter_user_id = v_me where inviter_user_id = v_guest;
  update public.venue_candidates set suggested_by_user_id = v_me where suggested_by_user_id = v_guest;
  update public.venue_selection_events set selected_by_user_id = v_me where selected_by_user_id = v_guest;
  update public.analytics_events set user_id = v_me where user_id = v_guest;
  update public.content_reports set reporter_user_id = v_me where reporter_user_id = v_guest;
  update public.content_reports set reported_user_id = v_me where reported_user_id = v_guest;

  -- A new account is named after its email until the person changes it; the
  -- name they chose as a guest is better.
  select g.display_name into v_name from public.users g where g.id = v_guest;
  update public.users u
  set display_name = v_name
  where u.id = v_me
    and v_name is not null
    and u.display_name = split_part(coalesce(u.email, ''), '@', 1);

  -- Whatever is left (duplicate seats and votes, the claim itself) goes with
  -- the guest.
  delete from auth.users where id = v_guest;
  return v_plans;
end;
$$;

revoke execute on function public.claim_guest(text) from public, anon;
grant execute on function public.claim_guest(text) to authenticated;
