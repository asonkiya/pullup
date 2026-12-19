import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const EXPO_ACCESS_TOKEN = Deno.env.get('EXPO_ACCESS_TOKEN');

type NotifyEvent =
  | 'member_joined'
  | 'venue_suggested'
  | 'venue_locked'
  | 'voting_reopened'
  | 'plan_activated'
  | 'plan_ended'
  | 'plan_cancelled'
  | 'leaving'
  | 'arrived'
  | 'chat_message'
  | 'crew_reinvite'
  | 'crew_invited'
  | 'venue_tie';

interface NotifyPayload {
  event: NotifyEvent;
  plan_id: string;
  actor_user_id: string;
  // When set, send to exactly these users instead of the plan's members
  // (used to invite people who aren't in the plan yet).
  recipient_user_ids?: string[];
  extra: {
    actor_name: string;
    plan_title: string;
    place_name?: string;
    message_body?: string;
    // crew_reinvite: recipients are the OLD plan's members; tapping routes
    // to /join/{join_token} for the new plan instead of the plan screen.
    join_token?: string;
  };
}

function buildMessage(payload: NotifyPayload): { title: string; body: string } {
  const { event, extra } = payload;
  const { actor_name, plan_title, place_name, message_body } = extra;

  switch (event) {
    case 'member_joined':
      return { title: plan_title, body: `${actor_name} joined` };
    case 'venue_suggested':
      return { title: plan_title, body: `${actor_name} suggested ${place_name ?? 'a spot'}` };
    case 'venue_locked':
      return { title: plan_title, body: `Venue set: ${place_name ?? 'unknown'}` };
    case 'voting_reopened':
      return { title: plan_title, body: `${actor_name} re-opened voting — pick again` };
    case 'plan_activated':
      return { title: plan_title, body: `${plan_title} is happening now!` };
    case 'plan_ended':
      return { title: plan_title, body: `${plan_title} has ended` };
    case 'plan_cancelled':
      return { title: plan_title, body: `${plan_title} was cancelled` };
    case 'leaving':
      return { title: plan_title, body: `${actor_name} is on the way!` };
    case 'arrived':
      return { title: plan_title, body: `${actor_name} arrived!` };
    case 'chat_message':
      return { title: plan_title, body: `${actor_name}: ${(message_body ?? '').slice(0, 100)}` };
    case 'crew_reinvite':
      return { title: plan_title, body: `${actor_name} is planning another one — tap to join` };
    case 'crew_invited':
      return { title: plan_title, body: `${actor_name} invited you — tap to join` };
    case 'venue_tie':
      return { title: plan_title, body: `It's a tie! Two spots are equally loved — you pick the winner` };
    default:
      return { title: plan_title, body: 'New activity' };
  }
}

// The app calls this natively; the guest web page (heypullup.com/join) calls
// it from the browser, so every response carries CORS headers. supabase-js
// also sends apikey and x-client-info.
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS_HEADERS });
  const res = await handle(req);
  for (const [k, v] of Object.entries(CORS_HEADERS)) res.headers.set(k, v);
  return res;
});

async function handle(req: Request): Promise<Response> {

  // Authenticate caller
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return new Response('Unauthorized', { status: 401 });

  const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user }, error: authError } = await userClient.auth.getUser();
  if (authError || !user) return new Response('Unauthorized', { status: 401 });

  let payload: NotifyPayload;
  try {
    payload = await req.json();
  } catch {
    return new Response('Bad request', { status: 400 });
  }

  const { event, plan_id, actor_user_id } = payload;
  if (!event || !plan_id || !actor_user_id) {
    return new Response('Missing required fields', { status: 400 });
  }
  if (actor_user_id !== user.id) return new Response('Forbidden', { status: 403 });

  const adminClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  const { data: membership } = await adminClient
    .from('plan_members')
    .select('id')
    .eq('plan_id', plan_id)
    .eq('user_id', user.id)
    .maybeSingle();
  if (!membership) return new Response('Forbidden', { status: 403 });

  let recipients: Array<{ user_id: string; role: string; users: { push_token: string | null } | null }>;

  if (payload.recipient_user_ids?.length) {
    // Explicit recipients (people not yet in the plan). Only allow people the
    // caller has shared a plan with, so this can't push arbitrary users.
    const { data: myPlans } = await adminClient
      .from('plan_members')
      .select('plan_id')
      .eq('user_id', user.id);
    const { data: crewRows } = await adminClient
      .from('plan_members')
      .select('user_id')
      .in('plan_id', (myPlans ?? []).map((r) => r.plan_id))
      .in('user_id', payload.recipient_user_ids);
    const allowedIds = [...new Set((crewRows ?? []).map((r) => r.user_id))];
    const { data: users, error: usersError } = await adminClient
      .from('users')
      .select('id, push_token')
      .in('id', allowedIds);
    if (usersError || !users) {
      return new Response(JSON.stringify({ sent: 0, error: 'Failed to fetch recipients' }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }
    recipients = users
      .filter((u) => u.id !== actor_user_id && u.push_token)
      .map((u) => ({ user_id: u.id, role: 'member', users: { push_token: u.push_token } }));
  } else {
    // Fetch plan members with their push tokens
    const { data: members, error: membersError } = await adminClient
      .from('plan_members')
      .select('user_id, role, users(push_token)')
      .eq('plan_id', plan_id);

    if (membersError || !members) {
      return new Response(JSON.stringify({ sent: 0, error: 'Failed to fetch members' }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    recipients = (members as unknown as typeof recipients).filter(
      (m) => m.user_id !== actor_user_id && m.users?.push_token
    );

    // Host-only events
    if (event === 'member_joined' || event === 'venue_tie') {
      recipients = recipients.filter((m) => m.role === 'host');
    }
  }

  // Nobody gets a push about someone they've blocked.
  const { data: blocks } = await adminClient
    .from('user_blocks')
    .select('blocker_user_id')
    .eq('blocked_user_id', actor_user_id);
  if (blocks?.length) {
    const blockers = new Set(blocks.map((r) => r.blocker_user_id));
    recipients = recipients.filter((m) => !blockers.has(m.user_id));
  }

  if (recipients.length === 0) {
    return new Response(JSON.stringify({ sent: 0 }), {
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // The text comes from the caller, so run it through the same word filter as
  // stored content (clean_text, see the moderation migration).
  const clean = async (text?: string) => {
    if (!text) return text;
    const { data } = await adminClient.rpc('clean_text', { p_text: text });
    return typeof data === 'string' ? data : text;
  };
  const [actorName, planTitle, messageBody] = await Promise.all([
    clean(payload.extra?.actor_name),
    clean(payload.extra?.plan_title),
    clean(payload.extra?.message_body),
  ]);
  payload.extra = { ...payload.extra, actor_name: actorName!, plan_title: planTitle!, message_body: messageBody };

  const { title, body } = buildMessage(payload);

  // Build Expo push messages
  const messages = recipients.map((m) => {
    const userRecord = (m as Record<string, unknown>).users as { push_token: string | null };
    return {
      to: userRecord.push_token!,
      title,
      body,
      sound: 'default' as const,
      data: {
        plan_id,
        event,
        ...(payload.extra?.join_token ? { join_token: payload.extra.join_token } : {}),
        // Where a tap should land when it isn't the plan screen.
        ...(event === 'chat_message' ? { route: `/plan/${plan_id}/chat` } : {}),
        ...(event === 'venue_tie' ? { route: `/plan/${plan_id}/faceoff` } : {}),
      },
    };
  });

  // Send via Expo Push API (batch)
  let tickets: Array<{ status: string; id?: string; message?: string; details?: { error?: string } }> = [];
  try {
    const pushRes = await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // With Expo "Enhanced push security" on, only callers holding this
        // token can push to our users' devices.
        ...(EXPO_ACCESS_TOKEN ? { Authorization: `Bearer ${EXPO_ACCESS_TOKEN}` } : {}),
      },
      body: JSON.stringify(messages),
    });
    if (!pushRes.ok) {
      const errText = await pushRes.text();
      console.error('Expo Push API HTTP error:', pushRes.status, errText);
    } else {
      const json = await pushRes.json();
      tickets = json.data ?? [];
    }
  } catch (err) {
    console.error('Failed to call Expo Push API:', err);
  }

  // Clear push tokens for devices that are no longer registered
  const staleTokens: string[] = [];
  tickets.forEach((t, i) => {
    if (t.status === 'error' && t.details?.error === 'DeviceNotRegistered') {
      staleTokens.push(messages[i].to);
    }
  });
  if (staleTokens.length > 0) {
    console.warn(`Clearing ${staleTokens.length} stale push token(s)`);
    await adminClient.from('users').update({ push_token: null }).in('push_token', staleTokens);
  }

  const okCount = tickets.filter((t) => t.status === 'ok').length;
  console.log(`notify event=${event} sent=${messages.length} ok=${okCount} errors=${messages.length - okCount}`);

  return new Response(JSON.stringify({ sent: messages.length, ok: okCount, errors: messages.length - okCount }), {
    headers: { 'Content-Type': 'application/json' },
  });
}
