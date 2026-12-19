import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { supabase } from '@/lib/supabase';
import {
  LOCATION_UPDATE_INTERVAL_MS,
  LOCATION_DISTANCE_THRESHOLD_M,
  LOCATION_NEAR_SPOT_M,
  LOCATION_NEAR_DISTANCE_THRESHOLD_M,
  LOCATION_NEAR_UPDATE_INTERVAL_MS,
  VENUE_PROVIDER,
} from '@/constants';

type ActiveSession = {
  id: string;
  plan_id: string;
  expires_at: string;
  plans: { selected_place_lat: number | null; selected_place_lng: number | null } | null;
};

// 'far' is cheap and coarse; 'near' is precise enough for the server to tell
// when you've arrived (it needs fixes good to 30 m; see auto_arrive.sql).
type WatchMode = 'far' | 'near';

const LOCATION_TASK = 'pullup-location-sharing';
// In the background nothing tells us a share ended (the server ends it on
// arrival), so the task re-reads sessions at most this often.
const SESSIONS_MAX_AGE_MS = 30_000;

function metersBetween(lat1: number, lng1: number, lat2: number, lng2: number) {
  const rad = Math.PI / 180;
  const a =
    Math.sin(((lat2 - lat1) * rad) / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lng2 - lng1) * rad) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(a)));
}

// Module state, shared by the hook and the background task. iOS can relaunch
// the JS context just to deliver a fix, so all of it starts out "unknown".
let cached: { userId: string; sessions: ActiveSession[]; at: number } | null = null;
// The options the native updates are running with; null until we set them.
let currentMode: WatchMode | null = null;
let lastEtaAt = 0;

let requestSync: (() => void) | null = null;

/**
 * Nudge the root watcher to re-read active sessions right away.
 * Call after starting/stopping a share session — realtime doesn't
 * reliably fire for the user's own writes.
 */
export function refreshLocationSharing() {
  requestSync?.();
}

async function activeSessions(userId: string, maxAgeMs = 0): Promise<ActiveSession[]> {
  if (cached && cached.userId === userId && Date.now() - cached.at < maxAgeMs) {
    const now = Date.now();
    return cached.sessions.filter((s) => new Date(s.expires_at).getTime() > now);
  }
  const { data, error } = await supabase
    .from('location_share_sessions')
    .select('id, plan_id, expires_at, plans(selected_place_lat, selected_place_lng)')
    .eq('user_id', userId)
    .eq('status', 'active')
    .gt('expires_at', new Date().toISOString());
  // Offline for a moment (a tunnel, say) is not "sharing ended".
  if (error && cached?.userId === userId) return cached.sessions;
  const sessions = (data ?? []) as unknown as ActiveSession[];
  cached = { userId, sessions, at: Date.now() };
  return sessions;
}

// Tighten up within reach of any spot we're sharing towards, loosen again
// when we leave.
function wantedMode(sessions: ActiveSession[], loc: Location.LocationObject): WatchMode {
  const near = sessions.some((s) => {
    const lat = s.plans?.selected_place_lat;
    const lng = s.plans?.selected_place_lng;
    return lat != null && lng != null
      && metersBetween(loc.coords.latitude, loc.coords.longitude, lat, lng) <= LOCATION_NEAR_SPOT_M;
  });
  return near ? 'near' : 'far';
}

// Starting an already-running task just swaps its options, so this also
// switches between 'far' and 'near'.
async function startUpdates(mode: WatchMode) {
  const near = mode === 'near';
  try {
    await Location.startLocationUpdatesAsync(LOCATION_TASK, {
      accuracy: near ? Location.Accuracy.High : Location.Accuracy.Balanced,
      distanceInterval: near ? LOCATION_NEAR_DISTANCE_THRESHOLD_M : LOCATION_DISTANCE_THRESHOLD_M,
      timeInterval: near ? LOCATION_NEAR_UPDATE_INTERVAL_MS : LOCATION_UPDATE_INTERVAL_MS,
      activityType: Location.ActivityType.OtherNavigation,
      pausesUpdatesAutomatically: false,
      showsBackgroundLocationIndicator: true,
      foregroundService: {
        notificationTitle: 'Sharing your ETA',
        notificationBody: 'Your crew can see how far away you are. Stop anytime in Pull Up.',
      },
    });
    currentMode = mode;
  } catch {
    // Permission was revoked, or Android refused a background start.
  }
}

async function stopUpdates() {
  currentMode = null;
  if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false)) {
    await Location.stopLocationUpdatesAsync(LOCATION_TASK).catch(() => {});
  }
}

async function uploadPoint(userId: string, sessions: ActiveSession[], loc: Location.LocationObject) {
  const capturedAt = new Date(loc.timestamp).toISOString();
  const { error } = await supabase.from('location_points').insert(
    sessions.map((s) => ({
      session_id: s.id,
      user_id: userId,
      lat: loc.coords.latitude,
      lng: loc.coords.longitude,
      accuracy_m: loc.coords.accuracy,
      captured_at: capturedAt,
    }))
  );
  if (error) return;

  // Close to the spot, fixes come every few metres; the ETA barely moves.
  if (currentMode === 'near' && Date.now() - lastEtaAt < LOCATION_UPDATE_INTERVAL_MS) return;
  lastEtaAt = Date.now();

  const { data: { session: auth } } = await supabase.auth.getSession();
  if (!auth) return;
  const planIds = [...new Set(sessions.map((s) => s.plan_id))];
  // Awaited: in the background iOS may suspend us as soon as the task returns.
  await Promise.all(
    planIds.map((planId) =>
      supabase.functions
        .invoke('compute-eta', {
          body: { plan_id: planId, provider: VENUE_PROVIDER },
          headers: { Authorization: `Bearer ${auth.access_token}` },
        })
        .catch(() => {})
    )
  );
}

// Runs for every batch of fixes, including while the app is backgrounded (the
// user switched to Maps or locked the phone). Must be defined at module scope
// so it is registered before iOS delivers a fix to a relaunched JS context.
TaskManager.defineTask<{ locations: Location.LocationObject[] }>(LOCATION_TASK, async ({ data, error }) => {
  if (error || !data?.locations?.length) return;
  const { data: { session: auth } } = await supabase.auth.getSession();
  if (!auth) {
    await stopUpdates();
    return;
  }
  const sessions = await activeSessions(auth.user.id, SESSIONS_MAX_AGE_MS);
  if (sessions.length === 0) {
    // Every share ended or expired while we were in the background.
    await stopUpdates();
    return;
  }
  const latest = data.locations[data.locations.length - 1];
  const mode = wantedMode(sessions, latest);
  if (mode !== currentMode) await startUpdates(mode);
  await uploadPoint(auth.user.id, sessions, latest);
});

/**
 * App-wide location sharing. Mounted once in the root layout.
 *
 * While the user has ≥1 active, unexpired location_share_session, runs a
 * location task that keeps uploading after the app is backgrounded (iOS shows
 * the blue location pill). Sharing is always started by the user from the ETA
 * screen, so "While Using" permission is enough. Never prompts for
 * permission — screens do that; if permission is missing nothing starts.
 */
export function useLocationSharing(userId: string | null) {
  const expiryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!userId) {
      cached = null;
      stopUpdates();
      return;
    }
    const uid = userId;
    let alive = true;

    async function sync() {
      const sessions = await activeSessions(uid);
      if (!alive) return;
      // Re-sync the moment the soonest session expires, so updates stop on
      // time even if no realtime/app-state event arrives.
      if (expiryTimerRef.current) clearTimeout(expiryTimerRef.current);
      expiryTimerRef.current = null;
      if (sessions.length > 0) {
        const soonest = Math.min(...sessions.map((x) => new Date(x.expires_at).getTime()));
        expiryTimerRef.current = setTimeout(sync, Math.max(soonest - Date.now(), 0) + 1000);
        const { status } = await Location.getForegroundPermissionsAsync();
        if (status !== 'granted' || !alive) return;
        // Already running: the task picks the mode from each fix.
        if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false)) return;
        startUpdates('far');
      } else {
        stopUpdates();
      }
    }

    sync();
    requestSync = sync;

    const channel = supabase
      .channel(`loc-sharing-${userId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'location_share_sessions',
          filter: `user_id=eq.${userId}`,
        },
        () => sync()
      )
      .subscribe();

    const appSub = AppState.addEventListener('change', (next) => {
      if (next === 'active') sync();
    });

    return () => {
      alive = false;
      if (expiryTimerRef.current) clearTimeout(expiryTimerRef.current);
      if (requestSync === sync) requestSync = null;
      supabase.removeChannel(channel);
      appSub.remove();
    };
  }, [userId]);
}
