import { useEffect, useState, useCallback } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Share,
  SafeAreaView,
  Alert,
  Image,
  Linking,
  Platform,
} from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import { Feather } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter, useFocusEffect } from 'expo-router';
import { supabase } from '@/lib/supabase';
import { logEvent } from '@/lib/analytics';
import { openModerationMenu, refreshBlockedIds } from '@/lib/moderation';
import { rideUrl, directionsUrl } from '@/lib/affiliate';
import { COLORS, FONTS, FONT_SIZE, SPACING, RADIUS, SHADOWS, AVATAR_COLORS, WEB_JOIN_URL } from '@/constants';
import { NavHead, HButton, Avatar, AvatarRow, Label, Card, VibeChip, StatePill, ProgressBar, SkeletonList } from '@/components/ui';
import { LiveMap, type LiveMember } from '@/components/LiveMap';
import type { PlanRow, PlanMemberRow, UserRow, DepartureStatus, VenueCandidateRow } from '@/types/database';

type MemberWithUser = PlanMemberRow & { users: UserRow };

// "Sam's pick: Tacos. Settles Fri, 4:30 PM unless the crew picks something else."
function voteSummary(info: { pickName: string | null; decideAt: string | null }, isHost: boolean, hostName?: string | null): string {
  const settled = info.decideAt
    ? new Date(info.decideAt).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })
    : null;
  if (!info.pickName) return `Most likes wins. Settles ${settled}.`;
  const whose = isHost ? 'Your pick' : `${hostName ?? 'The host'}'s pick`;
  return settled
    ? `${whose}: ${info.pickName}. Settles ${settled} unless the crew picks something else.`
    : `${whose}: ${info.pickName}, unless the crew picks something else.`;
}

export default function PlanDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [plan, setPlan] = useState<PlanRow | null>(null);
  const [members, setMembers] = useState<MemberWithUser[]>([]);
  const [venueDetails, setVenueDetails] = useState<VenueCandidateRow | null>(null);
  const [swipeProgress, setSwipeProgress] = useState({ swiped: 0, total: 0 });
  const [tieCount, setTieCount] = useState(0);
  const [voteInfo, setVoteInfo] = useState<{ pickName: string | null; decideAt: string | null }>({ pickName: null, decideAt: null });
  const [lastMessage, setLastMessage] = useState<{ body: string; name: string } | null>(null);
  const [memberLocations, setMemberLocations] = useState<LiveMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [settingArrival, setSettingArrival] = useState(false);
  const [arrivalDate, setArrivalDate] = useState<Date>(new Date());
  const router = useRouter();

  useEffect(() => {
    supabase.auth.getUser().then(({ data: { user } }) => setCurrentUserId(user?.id ?? null));
    const channel = supabase
      .channel(`plan-${id}`)
      .on('broadcast', { event: 'plan_updated' }, () => fetchAll())
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'plans', filter: `id=eq.${id}` }, () => fetchAll())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'plan_members', filter: `plan_id=eq.${id}` }, () => fetchAll())
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'location_points' }, () => fetchMemberLocations())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'eta_snapshots', filter: `plan_id=eq.${id}` }, () => fetchMemberLocations())
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [id]);

  useFocusEffect(useCallback(() => { fetchAll(); fetchMemberLocations(); }, [id]));

  async function fetchAll() {
    const [planRes, membersRes] = await Promise.all([
      supabase.from('plans').select('*').eq('id', id!).single(),
      supabase.from('plan_members').select('*, users(id, display_name, avatar_url)').eq('plan_id', id!),
    ]);
    if (planRes.data) {
      setPlan(planRes.data);
      // Fetch venue details if locked. Primary: match by place_id. Fallback:
      // resolve via the latest selection event (stores the stable venue row id),
      // which is immune to place_id drift across providers.
      if (planRes.data.selected_place_id) {
        let v: VenueCandidateRow | null = null;
        const { data: byPlace } = await supabase
          .from('venue_candidates')
          .select('*')
          .eq('plan_id', id!)
          .eq('place_id', planRes.data.selected_place_id)
          .maybeSingle();
        v = byPlace ?? null;
        if (!v) {
          const { data: sel } = await supabase
            .from('venue_selection_events')
            .select('venue_candidate_id')
            .eq('plan_id', id!)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          if (sel?.venue_candidate_id) {
            const { data: byId } = await supabase
              .from('venue_candidates')
              .select('*')
              .eq('id', sel.venue_candidate_id)
              .maybeSingle();
            v = byId ?? null;
          }
        }
        if (v) setVenueDetails(v);
      }
    }
    if (membersRes.data) setMembers(membersRes.data as unknown as MemberWithUser[]);

    // Swipe progress
    const { count: total } = await supabase
      .from('venue_candidates')
      .select('*', { count: 'exact', head: true })
      .eq('plan_id', id!);
    const uid = (await supabase.auth.getUser()).data.user?.id;
    const { count: swiped } = await supabase
      .from('venue_swipes')
      .select('*', { count: 'exact', head: true })
      .eq('plan_id', id!)
      .eq('user_id', uid!);
    setSwipeProgress({ swiped: swiped ?? 0, total: total ?? 0 });

    // Where the vote stands: a tie for the host to break, the host's pick (the
    // default if the crew doesn't choose) and when the plan settles itself.
    if (planRes.data?.state === 'open') {
      const { data: vs } = await supabase.rpc('vote_status', { p_plan_id: id! }).maybeSingle();
      setTieCount(vs?.tie ? vs.leader_ids.length : 0);
      let pickName: string | null = null;
      if (vs?.host_pick_candidate_id) {
        const { data: pick } = await supabase.from('venue_candidates').select('name').eq('id', vs.host_pick_candidate_id).maybeSingle();
        pickName = pick?.name ?? null;
      }
      setVoteInfo({ pickName, decideAt: vs?.decide_at ?? null });
    } else {
      setTieCount(0);
      setVoteInfo({ pickName: null, decideAt: null });
    }

    // Last chat message, skipping anyone this user has blocked.
    const blocked = await refreshBlockedIds();
    const { data: msgs } = await supabase
      .from('plan_messages')
      .select('body, user_id, users(display_name)')
      .eq('plan_id', id!)
      .order('created_at', { ascending: false })
      .limit(10);
    const last = (msgs ?? []).find((m) => !blocked.has(m.user_id));
    setLastMessage(last ? { body: last.body, name: (last.users as any)?.display_name ?? '?' } : null);

    setLoading(false);
  }

  async function fetchMemberLocations() {
    const { data: sessions } = await supabase
      .from('location_share_sessions')
      .select('id, user_id, users(display_name)')
      .eq('plan_id', id!)
      .eq('status', 'active');
    if (!sessions || sessions.length === 0) { setMemberLocations([]); return; }

    const { data: etas } = await supabase
      .from('eta_snapshots')
      .select('user_id, duration_seconds, computed_at')
      .eq('plan_id', id!)
      .order('computed_at', { ascending: false });
    const etaByUser = new Map<string, number>();
    for (const e of etas ?? []) {
      if (!etaByUser.has(e.user_id) && e.duration_seconds != null) {
        etaByUser.set(e.user_id, Math.round(e.duration_seconds / 60));
      }
    }

    const locations: LiveMember[] = [];
    for (let i = 0; i < sessions.length; i++) {
      const session = sessions[i];
      const { data: point } = await supabase
        .from('location_points')
        .select('lat, lng')
        .eq('session_id', session.id)
        .order('captured_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!point) continue;
      const user = session.users as unknown as { display_name: string } | null;
      const memberIdx = members.findIndex((m) => m.user_id === session.user_id);
      const member = members.find((m) => m.user_id === session.user_id);
      locations.push({
        user_id: session.user_id,
        display_name: user?.display_name ?? 'Friend',
        index: memberIdx >= 0 ? memberIdx : i,
        lat: point.lat,
        lng: point.lng,
        departure_status: member?.departure_status ?? 'not_left',
        eta_minutes: etaByUser.get(session.user_id) ?? null,
      });
    }
    setMemberLocations(locations);
  }

  async function shareInviteLink() {
    if (!currentUserId || !plan) return;
    const { data: invite } = await supabase
      .from('plan_invites')
      .insert({ plan_id: id!, inviter_user_id: currentUserId, status: 'pending', expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() })
      .select().single();
    if (!invite) return;
    logEvent('invite_shared', { planId: id!, properties: { method: 'share', invite_id: invite.id, from: 'crew_row' } });
    Share.share({ message: `Pull up with us: ${plan.title}\n${WEB_JOIN_URL}/${invite.token}` });
  }

  function notifyMembers(event: string, extra?: Record<string, string>) {
    if (!currentUserId || !plan) return;
    const myName = members.find(m => m.user_id === currentUserId)?.users?.display_name ?? 'Someone';
    supabase.functions.invoke('notify', {
      body: { event, plan_id: id, actor_user_id: currentUserId, extra: { actor_name: myName, plan_title: plan.title, ...extra } },
    });
  }

  async function activatePlan() {
    const { data, error } = await supabase
      .from('plans')
      .update({ state: 'active' })
      .eq('id', id!)
      .select()
      .single();
    if (error) { Alert.alert('Could not start plan', error.message); return; }
    if (!data) { Alert.alert('Could not start plan', 'You may not have permission. Only the plan creator can start it.'); return; }
    logEvent('plan_state_changed', { planId: id!, properties: { from: plan?.state, to: 'active' } });
    notifyMembers('plan_activated');
    fetchAll();
  }

  async function reopenVoting() {
    Alert.alert('Re-open voting?', 'The locked venue stays as a suggestion in the deck; the crew can swipe again or add more.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Re-open', onPress: async () => {
        const { error } = await supabase.from('plans').update({
          state: 'open',
          selected_place_id: null,
          selected_place_name: null,
          selected_place_lat: null,
          selected_place_lng: null,
        }).eq('id', id!);
        if (error) { Alert.alert('Could not re-open voting', error.message); return; }
        logEvent('plan_state_changed', { planId: id!, properties: { from: plan?.state, to: 'open' } });
        notifyMembers('voting_reopened');
        fetchAll();
      }},
    ]);
  }

  async function endPlan() {
    Alert.alert('End plan?', 'This marks the plan as done for everyone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'End it', style: 'destructive', onPress: async () => {
        const { data: updated, error } = await supabase.from('plans').update({ state: 'completed' }).eq('id', id!).select('id').maybeSingle();
        if (error || !updated) { Alert.alert('Could not end plan', error?.message ?? 'Only the plan creator can do this.'); return; }
        logEvent('plan_state_changed', { planId: id!, properties: { from: plan?.state, to: 'completed' } });
        notifyMembers('plan_ended');
        router.back();
      }},
    ]);
  }

  async function cancelPlan() {
    Alert.alert('Cancel plan?', 'This cancels the plan for everyone.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Cancel plan', style: 'destructive', onPress: async () => {
        const { data: updated, error } = await supabase.from('plans').update({ state: 'cancelled' }).eq('id', id!).select('id').maybeSingle();
        if (error || !updated) { Alert.alert('Could not cancel plan', error?.message ?? 'Only the plan creator can do this.'); return; }
        logEvent('plan_state_changed', { planId: id!, properties: { from: plan?.state, to: 'cancelled' } });
        notifyMembers('plan_cancelled');
        router.back();
      }},
    ]);
  }

  async function planAnother() {
    if (!currentUserId || !plan) return;
    const { data: newPlan, error } = await supabase
      .from('plans')
      .insert({
        creator_user_id: currentUserId,
        title: plan.title,
        state: 'open',
        travel_mode_default: plan.travel_mode_default,
        vibe: plan.vibe,
      })
      .select()
      .single();
    if (error || !newPlan) {
      Alert.alert('Could not create plan', error?.message ?? 'Try again.');
      return;
    }
    await supabase.from('plan_members').insert({
      plan_id: newPlan.id,
      user_id: currentUserId,
      role: 'host',
      rsvp_status: 'going',
    });

    // RLS only lets people add themselves, so the crew re-joins via a
    // push that deep-links straight to the new plan's join token.
    const { data: invite } = await supabase.from('plan_invites').insert({
      plan_id: newPlan.id,
      inviter_user_id: currentUserId,
      status: 'pending',
      expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    }).select('token').single();
    if (invite) notifyMembers('crew_reinvite', { join_token: invite.token });

    logEvent('plan_created', { planId: newPlan.id, properties: { redo_of: id } });
    router.push(`/plan/${newPlan.id}`);
  }

  function openArrivalPicker() {
    const seed = plan?.arrival_time
      ? new Date(plan.arrival_time)
      : plan?.scheduled_for
      ? new Date(plan.scheduled_for)
      : new Date();
    setArrivalDate(isNaN(seed.getTime()) ? new Date() : seed);
    setSettingArrival(true);
  }

  async function saveArrivalTime() {
    const { error } = await supabase
      .from('plans')
      .update({ arrival_time: arrivalDate.toISOString() })
      .eq('id', id!);
    if (error) { Alert.alert('Could not save arrival time', error.message); return; }
    setSettingArrival(false);
    fetchAll();
  }

  // Put the settled plan back where the crew actually talks. The web link's
  // preview shows the spot, and works for people without the app.
  async function sendSpotToChat() {
    if (!currentUserId || !plan?.selected_place_name) return;
    const { data: invite } = await supabase
      .from('plan_invites')
      .insert({ plan_id: id!, inviter_user_id: currentUserId, status: 'pending', expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() })
      .select().single();
    if (!invite) return;
    const at = plan.arrival_time ?? plan.scheduled_for;
    const when = at ? `, ${new Date(at).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : '';
    logEvent('spot_shared', { planId: id!, properties: { invite_id: invite.id } });
    Share.share({ message: `📍 ${plan.selected_place_name}${when}\n${WEB_JOIN_URL}/${invite.token}` });
  }

  async function updateDepartureStatus(status: DepartureStatus) {
    if (!currentUserId) return;
    const { error } = await supabase
      .from('plan_members')
      .update({ departure_status: status })
      .eq('plan_id', id!)
      .eq('user_id', currentUserId);
    if (error) { Alert.alert('Could not update status', error.message); return; }
    notifyMembers(status === 'leaving' ? 'leaving' : 'arrived');
    if (status === 'leaving') logEvent('departure_leaving', { planId: id! });
    if (status === 'arrived') logEvent('departure_arrived', { planId: id! });
    fetchAll();
    // When you mark yourself as leaving, land on the live map so ETA sharing
    // can start, and offer turn-by-turn navigation on top. Sharing is
    // foreground-only, so we always route through the ETA screen first.
    if (status === 'leaving') {
      router.push(`/plan/${id}/eta`);
      const lat = plan?.selected_place_lat ?? venueDetails?.lat;
      const lng = plan?.selected_place_lng ?? venueDetails?.lng;
      if (lat != null && lng != null) {
        Alert.alert("You're on your way!", 'Want turn-by-turn directions too?', [
          { text: 'Stay on live map', style: 'cancel' },
          {
            text: 'Open Google Maps',
            onPress: () => {
              logEvent('navigate_click', { planId: id!, properties: { travel_mode: plan?.travel_mode_default ?? 'drive' } });
              Linking.openURL(directionsUrl({ name: venueDetails?.name ?? 'Destination', lat, lng }, plan?.travel_mode_default));
            },
          },
        ]);
      }
    }
  }

  // High-intent commerce CTA (get a ride). Opens the partner and records the
  // click so we can measure conversion from plan → ride. "Book a table" was
  // removed: Google doesn't expose the Maps reserve link, and an OpenTable
  // name-search dead-ends outside its coverage — the Website button already
  // serves booking intent.
  function openCommerce(type: 'ride', venue: { name: string; lat: number; lng: number }) {
    logEvent('affiliate_click', { planId: id!, properties: { type, venue: venue.name } });
    Linking.openURL(rideUrl(venue));
  }

  const isHost     = members.find(m => m.user_id === currentUserId)?.role === 'host';
  const myMember   = members.find(m => m.user_id === currentUserId);
  const isActive   = plan?.state === 'active';
  const isTerminal = plan?.state === 'completed' || plan?.state === 'cancelled';
  const hasVenue   = !!plan?.selected_place_id;

  if (loading) return (
    <SafeAreaView style={styles.container}>
      <SkeletonList />
    </SafeAreaView>
  );

  if (!plan) return (
    <SafeAreaView style={styles.container}>
      <Text style={{ textAlign: 'center', marginTop: 80, color: COLORS.textSecondary }}>Plan not found.</Text>
    </SafeAreaView>
  );

  const isLocked = plan?.state === 'venue_locked';
  const overflowMenu = isHost ? (
    <TouchableOpacity
      onPress={() => Alert.alert('Options', '', [
        { text: 'Edit plan', onPress: () => router.push(`/plan/${id}/edit`) },
        ...(isLocked ? [{ text: 'Re-open voting', onPress: reopenVoting }] : []),
        { text: 'Cancel plan', style: 'destructive', onPress: cancelPlan },
        ...(isActive ? [{ text: 'End plan', style: 'destructive' as const, onPress: endPlan }] : []),
        { text: 'Dismiss', style: 'cancel' },
      ])}
    >
      <Feather name="more-horizontal" size={22} color={COLORS.textSecondary} />
    </TouchableOpacity>
  ) : undefined;

  // ── PLANNING state ────────────────────────────────────────────────────────
  if (plan.state === 'open') {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.header}>
          <NavHead onBack={() => router.back()} title={plan.title} right={
            <View style={styles.headerRight}>
              <StatePill state={plan.state} />
              {overflowMenu}
            </View>
          } />
          <View style={styles.metaRow}>
            {plan.vibe && <VibeChip vibe={plan.vibe} selected small />}
            {plan.scheduled_for && (
              <Text style={styles.metaText}>
                {new Date(plan.scheduled_for).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}
              </Text>
            )}
          </View>
        </View>
        <ScrollView contentContainerStyle={styles.body}>
          {/* Tie banner */}
          {tieCount > 1 && (
            <TouchableOpacity
              style={styles.tieBanner}
              onPress={() => isHost && router.push(`/plan/${id}/faceoff`)}
              activeOpacity={isHost ? 0.85 : 1}
            >
              <Text style={styles.tieEmoji}>⚡️</Text>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={styles.tieTitle}>It&apos;s a tie!</Text>
                <Text style={styles.tieSub}>
                  {isHost
                    ? `${tieCount} spots are equally loved — tap to break the tie`
                    : 'Waiting for the host to pick the winner'}
                </Text>
              </View>
              {isHost && <Feather name="chevron-right" size={18} color={COLORS.warningDeep} />}
            </TouchableOpacity>
          )}

          {/* Voting card */}
          <View style={styles.votingCard}>
            <Text style={styles.votingTitle}>Find the spot</Text>
            {!plan.voting_enabled ? (
              <Text style={styles.votingSub}>
                {isHost ? 'Host mode: you pick the spot.' : 'The host is picking the spot. Suggest one if you have an idea.'}
              </Text>
            ) : swipeProgress.total > 0 ? (
              <>
                <Text style={styles.votingSub}>
                  {swipeProgress.swiped} of {swipeProgress.total} venues swiped
                </Text>
                <ProgressBar progress={swipeProgress.swiped / swipeProgress.total} color={COLORS.primary} />
              </>
            ) : (
              <Text style={styles.votingSub}>Browse venues and vote with your crew</Text>
            )}
            {plan.voting_enabled && (voteInfo.pickName || voteInfo.decideAt) && (
              <Text style={styles.votingSub}>{voteSummary(voteInfo, isHost, members.find((m) => m.role === 'host')?.users?.display_name)}</Text>
            )}
            {(plan.voting_enabled || isHost) && (
              <HButton
                label={plan.voting_enabled ? 'Swipe venues' : 'Pick the spot'}
                variant="primary"
                size="md"
                fullWidth
                onPress={() => router.push(`/plan/${id}/venues`)}
              />
            )}
            <TouchableOpacity onPress={() => router.push(`/plan/${id}/suggest`)} style={styles.suggestLink}>
              <Feather name="plus" size={13} color={COLORS.primary} strokeWidth={2.4} />
              <Text style={styles.suggestLinkText}>Suggest a place</Text>
            </TouchableOpacity>
          </View>

          {/* Crew */}
          <View style={styles.section}>
            <Label>Crew · {members.length}</Label>
            <View style={styles.crewRow}>
              {members.map((m, i) => (
                <TouchableOpacity
                  key={m.id}
                  activeOpacity={0.7}
                  disabled={m.user_id === currentUserId}
                  onPress={() => openModerationMenu({ userId: m.user_id, userName: m.users?.display_name ?? 'Someone', planId: id! })}
                >
                  <Avatar name={m.users?.display_name ?? '?'} index={i} size={38} />
                </TouchableOpacity>
              ))}
              <TouchableOpacity style={styles.addCircle} onPress={shareInviteLink}>
                <Feather name="plus" size={17} color={COLORS.textSecondary} />
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.divider} />

          {/* Bottom actions */}
          <View style={styles.actionRow}>
            <HButton label="Chat" variant="ghost" size="sm" fullWidth onPress={() => router.push(`/plan/${id}/chat`)} />
            {isHost && (
              <HButton label="Edit plan" variant="ghost" size="sm" fullWidth onPress={() => router.push(`/plan/${id}/edit`)} />
            )}
          </View>

          <Text style={styles.footerHint}>Map, ETA and arrivals appear once the plan is locked.</Text>
        </ScrollView>
      </SafeAreaView>
    );
  }

  // ── LOCKED state ──────────────────────────────────────────────────────────
  if (plan.state === 'venue_locked') {
    const venuePhoto = (venueDetails?.photo_urls as string[] | null)?.[0];
    const daysTo = plan.scheduled_for
      ? Math.ceil((new Date(plan.scheduled_for).getTime() - Date.now()) / 86_400_000)
      : null;

    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.header}>
          <NavHead onBack={() => router.back()} title={plan.title} right={
            <View style={styles.headerRight}>
              <StatePill state={plan.state} />
              {overflowMenu}
            </View>
          } />
        </View>
        <ScrollView contentContainerStyle={styles.body}>
          {/* Venue card */}
          <Card pad={0} style={{ overflow: 'hidden' }}>
            {venuePhoto ? (
              <Image source={{ uri: venuePhoto }} style={styles.venuePhoto} resizeMode="cover" />
            ) : (
              <View style={[styles.venuePhoto, { backgroundColor: COLORS.primaryLight, alignItems: 'center', justifyContent: 'center' }]}>
                <Text style={{ fontSize: 60, fontFamily: FONTS.extrabold, color: COLORS.primary, opacity: 0.25 }}>
                  {plan.selected_place_name?.[0]}
                </Text>
              </View>
            )}
            <View style={{ padding: 16, gap: SPACING.sm }}>
              <View style={styles.venueTitleRow}>
                <Text style={styles.venueCardName}>{plan.selected_place_name}</Text>
                {venueDetails?.eta_seconds != null && (
                  <View style={styles.etaChip}>
                    <Text style={styles.etaChipText}>{Math.round(venueDetails.eta_seconds / 60)} min away</Text>
                  </View>
                )}
              </View>
              {venueDetails?.address && (
                <Text style={styles.venueAddress}>{venueDetails.address}</Text>
              )}
              <View style={styles.actionRow}>
                {venueDetails?.maps_url && (
                  <HButton label="Directions" variant="primary" size="sm" fullWidth onPress={() => Linking.openURL(venueDetails.maps_url!)} />
                )}
                {venueDetails?.website_url && (
                  <HButton label="Website" variant="ghost" size="sm" fullWidth onPress={() => Linking.openURL(venueDetails.website_url!)} />
                )}
              </View>
              <HButton label="Send to the chat" variant="ghost" size="sm" fullWidth onPress={sendSpotToChat} />
            </View>
          </Card>

          {/* Countdown */}
          {daysTo != null && daysTo > 0 && (
            <View style={styles.countdownStrip}>
              <Text style={styles.countdownText}>
                {daysTo === 1 ? 'Tomorrow!' : `${daysTo} days to go`}
              </Text>
            </View>
          )}

          {/* Arrival time */}
          <View style={styles.section}>
            {plan.arrival_time ? (
              <View style={styles.arrivalRow}>
                <Text style={styles.arrivalLabel}>Arrive by</Text>
                <Text style={styles.arrivalTime}>
                  {new Date(plan.arrival_time).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                </Text>
                {isHost && <TouchableOpacity onPress={openArrivalPicker}><Text style={styles.editLink}>Edit</Text></TouchableOpacity>}
              </View>
            ) : isHost && !settingArrival ? (
              <TouchableOpacity onPress={openArrivalPicker}>
                <Text style={styles.setArrivalLink}>+ Set arrival time</Text>
              </TouchableOpacity>
            ) : null}
            {settingArrival && (
              <View style={{ gap: SPACING.sm }}>
                <DateTimePicker
                  value={arrivalDate}
                  mode="datetime"
                  display={Platform.OS === 'ios' ? 'inline' : 'default'}
                  onChange={(_, date) => {
                    if (date) setArrivalDate(date);
                    if (Platform.OS !== 'ios') setSettingArrival(false);
                  }}
                  minimumDate={new Date()}
                />
                <View style={styles.arrivalInputRow}>
                  <HButton label="Save" variant="primary" size="sm" onPress={saveArrivalTime} />
                  <TouchableOpacity onPress={() => setSettingArrival(false)}><Text style={styles.editLink}>Cancel</Text></TouchableOpacity>
                </View>
              </View>
            )}
          </View>

          {/* Who's in */}
          <View style={styles.section}>
            <Label>Who's in</Label>
            <View style={styles.crewRow}>
              {members.map((m, i) => (
                // Tap someone else to report or block them.
                <TouchableOpacity
                  key={m.id}
                  style={{ alignItems: 'center', gap: 4 }}
                  activeOpacity={0.7}
                  disabled={m.user_id === currentUserId}
                  onPress={() => openModerationMenu({ userId: m.user_id, userName: m.users?.display_name ?? 'Someone', planId: id! })}
                >
                  <Avatar name={m.users?.display_name ?? '?'} index={i} size={42} />
                  <Text style={styles.memberLabel}>{m.role === 'host' ? 'Host' : 'In'}</Text>
                </TouchableOpacity>
              ))}
              <TouchableOpacity style={[styles.addCircle, { width: 42, height: 42, borderRadius: 21 }]} onPress={() => router.push(`/plan/${id}/invite`)}>
                <Feather name="plus" size={17} color={COLORS.textSecondary} />
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.divider} />

          <View style={styles.actionRow}>
            <HButton label="Chat" variant="ghost" size="sm" fullWidth onPress={() => router.push(`/plan/${id}/chat`)} />
            <HButton label="Share ETA" variant="ghost" size="sm" fullWidth onPress={() => router.push(`/plan/${id}/eta`)} />
          </View>

          {isHost && (
            <HButton label="Start plan — happening now" variant="primary" size="lg" fullWidth onPress={activatePlan} />
          )}
        </ScrollView>
      </SafeAreaView>
    );
  }

  // ── LIVE state ────────────────────────────────────────────────────────────
  if (plan.state === 'active') {
    const arrived   = members.filter(m => m.departure_status === 'arrived');
    const onTheWay  = members.filter(m => m.departure_status === 'leaving');
    const notLeft   = members.filter(m => m.departure_status === 'not_left');
    const myStatus  = myMember?.departure_status;

    const venueLat = plan.selected_place_lat ?? venueDetails?.lat;
    const venueLng = plan.selected_place_lng ?? venueDetails?.lng;
    const destination = venueLat != null && venueLng != null
      ? { lat: venueLat, lng: venueLng, name: plan.selected_place_name ?? undefined }
      : null;

    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.header}>
          <NavHead onBack={() => router.back()} title={plan.title} right={
            <View style={styles.headerRight}>
              <StatePill state={plan.state} />
              {overflowMenu}
            </View>
          } />
          {plan.selected_place_name && (
            <Text style={styles.metaText}>{plan.selected_place_name}{plan.arrival_time ? ` · arrive by ${new Date(plan.arrival_time).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : ''}</Text>
          )}
        </View>
        <ScrollView contentContainerStyle={styles.body}>
          {/* Live map */}
          {destination && (
            <LiveMap destination={destination} members={memberLocations} style={styles.mapCard} />
          )}
          {destination && memberLocations.length === 0 && (
            <Text style={styles.mapHint}>Tap "Share ETA" so your crew can see you on the map.</Text>
          )}

          {/* Status rows */}
          {[
            { label: 'Arrived',    list: arrived,  bg: COLORS.successTint, fg: COLORS.successDeep },
            { label: 'On the way', list: onTheWay, bg: COLORS.warningTint, fg: COLORS.warningDeep },
            { label: 'Not left',   list: notLeft,  bg: COLORS.border,      fg: COLORS.textSecondary },
          ].map(({ label, list, bg, fg }) => list.length > 0 && (
            <View key={label} style={[styles.statusRow, SHADOWS.card]}>
              <View style={[styles.statusPill, { backgroundColor: bg }]}>
                <Text style={[styles.statusPillText, { color: fg }]}>{label}</Text>
              </View>
              <AvatarRow names={list.map(m => m.users?.display_name ?? '?')} size={26} />
            </View>
          ))}

          {/* Chat peek */}
          {lastMessage && (
            <TouchableOpacity style={styles.chatPeek} onPress={() => router.push(`/plan/${id}/chat`)}>
              <Avatar name={lastMessage.name} size={26} index={0} />
              <Text style={styles.chatPeekText} numberOfLines={1}>
                <Text style={{ fontFamily: FONTS.semibold }}>{lastMessage.name}: </Text>
                {lastMessage.body}
              </Text>
              <Feather name="chevron-right" size={16} color={COLORS.textFaint} />
            </TouchableOpacity>
          )}

          {/* See everyone's ETA */}
          <View style={styles.actionRow}>
            <HButton label="Who's close" variant="ghost" size="sm" fullWidth onPress={() => router.push(`/plan/${id}/eta`)} />
            <HButton label="Chat" variant="ghost" size="sm" fullWidth onPress={() => router.push(`/plan/${id}/chat`)} />
          </View>

          {/* Departure action */}
          <View style={styles.departureSection}>
            {myStatus !== 'arrived' ? (
              <HButton
                label={myStatus === 'not_left' ? "I'm leaving" : "I've arrived"}
                variant="primary"
                size="lg"
                fullWidth
                onPress={() => updateDepartureStatus(myStatus === 'not_left' ? 'leaving' : 'arrived')}
              />
            ) : (
              <View style={styles.arrivedBanner}>
                <Feather name="check" size={18} color={COLORS.successDeep} />
                <Text style={styles.arrivedText}>You're here</Text>
              </View>
            )}
            <Text style={styles.footerHint}>
              {myStatus === 'not_left' ? "Tap when you leave — your crew will know." : "Share your ETA and you're marked here when you arrive."}
            </Text>
            {myStatus === 'not_left' && destination && (
              <HButton
                label={`Get a ride to ${plan.selected_place_name ?? 'the spot'}`}
                variant="tint"
                size="md"
                fullWidth
                onPress={() => openCommerce('ride', { name: destination.name ?? 'Destination', lat: destination.lat, lng: destination.lng })}
              />
            )}
          </View>
        </ScrollView>
      </SafeAreaView>
    );
  }

  // ── DONE / CANCELLED state ────────────────────────────────────────────────
  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <NavHead onBack={() => router.back()} title={plan.title} right={<StatePill state={plan.state} />} />
      </View>
      <ScrollView contentContainerStyle={[styles.body, { alignItems: 'center' }]}>
        <View style={{ flex: 1 }} />
        <View style={{ alignItems: 'center', gap: 6 }}>
          <Text style={styles.recapHeadline}>
            {plan.state === 'completed' ? 'That was fun.' : 'Plan cancelled.'}
          </Text>
          <Text style={styles.recapMeta}>
            {plan.title}{plan.selected_place_name ? ` · ${plan.selected_place_name}` : ''}
          </Text>
        </View>

        <Card style={{ width: '100%' }}>
          <View style={{ gap: SPACING.md }}>
            <View style={styles.crewRow}>
              <AvatarRow names={members.map(m => m.users?.display_name ?? '?')} size={30} />
              <Text style={styles.madeItText}>{members.length} attended</Text>
            </View>
            <View style={styles.addPicsArea}>
              <Feather name="image" size={20} color={COLORS.textFaint} />
              <Text style={styles.addPicsText}>Add pics from the night</Text>
            </View>
          </View>
        </Card>

        {plan.state === 'completed' && (
          <HButton label="Plan another with this crew" variant="primary" size="lg" fullWidth onPress={planAnother} />
        )}
        <HButton label="View chat" variant="ghost" size="md" fullWidth onPress={() => router.push(`/plan/${id}/chat`)} />
        <View style={{ flex: 1 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },

  header: {
    backgroundColor: COLORS.surface,
    paddingHorizontal: SPACING.lg,
    paddingTop: SPACING.md,
    paddingBottom: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap: SPACING.xs,
  },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, paddingLeft: 46 },
  metaText: { fontSize: FONT_SIZE.sm, fontFamily: FONTS.regular, color: COLORS.textSecondary, includeFontPadding: false },

  body: { padding: SPACING.lg, gap: SPACING.md, paddingBottom: SPACING.xxl },

  // Planning
  tieBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
    backgroundColor: COLORS.warningTint,
    borderRadius: RADIUS.card,
    borderWidth: 1.5,
    borderColor: '#F2D9A8',
    padding: SPACING.md,
  },
  tieEmoji: { fontSize: 24 },
  tieTitle: { fontSize: FONT_SIZE.md, fontFamily: FONTS.bold, color: COLORS.warningDeep, includeFontPadding: false },
  tieSub: { fontSize: FONT_SIZE.sm, fontFamily: FONTS.regular, color: COLORS.warningDeep, includeFontPadding: false },

  votingCard: {
    backgroundColor: COLORS.primaryFaint,
    borderWidth: 1.5,
    borderColor: '#DDD8FA',
    borderRadius: RADIUS.card,
    padding: 18,
    gap: SPACING.sm,
  },
  votingTitle: { fontSize: FONT_SIZE.xl, fontFamily: FONTS.extrabold, color: COLORS.text, includeFontPadding: false },
  votingSub: { fontSize: FONT_SIZE.sm, fontFamily: FONTS.regular, color: COLORS.textSecondary, includeFontPadding: false },
  suggestLink: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingVertical: 6, marginTop: -SPACING.xs },
  suggestLinkText: { fontSize: FONT_SIZE.sm, fontFamily: FONTS.semibold, color: COLORS.primary, includeFontPadding: false },

  section: { backgroundColor: COLORS.surface, borderRadius: RADIUS.card, padding: SPACING.md, gap: SPACING.sm, ...SHADOWS.card },
  crewRow: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.sm, alignItems: 'center' },
  addCircle: {
    width: 38, height: 38, borderRadius: 19,
    borderWidth: 1.5, borderColor: COLORS.textFaint,
    borderStyle: 'dashed',
    backgroundColor: COLORS.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  memberLabel: { fontSize: 11.5, fontFamily: FONTS.semibold, color: COLORS.textSecondary, includeFontPadding: false },

  divider: { height: 1, backgroundColor: COLORS.border },
  actionRow: { flexDirection: 'row', gap: SPACING.sm },

  footerHint: {
    fontSize: FONT_SIZE.sm,
    fontFamily: FONTS.regular,
    color: COLORS.textFaint,
    textAlign: 'center',
    includeFontPadding: false,
  },

  // Locked
  venuePhoto: { width: '100%', height: 165 },
  venueTitleRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  venueCardName: { flex: 1, fontSize: 23, fontFamily: FONTS.extrabold, color: COLORS.text, includeFontPadding: false },
  etaChip: { backgroundColor: COLORS.background, borderRadius: RADIUS.chip, paddingHorizontal: SPACING.sm, paddingVertical: 3 },
  etaChipText: { fontSize: FONT_SIZE.xs, fontFamily: FONTS.medium, color: COLORS.text, includeFontPadding: false },
  venueAddress: { fontSize: FONT_SIZE.sm, fontFamily: FONTS.regular, color: COLORS.textSecondary, includeFontPadding: false },

  countdownStrip: {
    backgroundColor: COLORS.primaryFaint,
    borderRadius: RADIUS.card,
    padding: 12,
    alignItems: 'center',
  },
  countdownText: { fontSize: FONT_SIZE.lg, fontFamily: FONTS.bold, color: COLORS.primary, includeFontPadding: false },

  arrivalRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  arrivalLabel: { fontSize: FONT_SIZE.sm, fontFamily: FONTS.regular, color: COLORS.textSecondary, includeFontPadding: false },
  arrivalTime: { flex: 1, fontSize: FONT_SIZE.xl, fontFamily: FONTS.bold, color: COLORS.text, includeFontPadding: false },
  editLink: { fontSize: FONT_SIZE.sm, fontFamily: FONTS.semibold, color: COLORS.primary, includeFontPadding: false },
  setArrivalLink: { fontSize: FONT_SIZE.sm, fontFamily: FONTS.semibold, color: COLORS.primary, includeFontPadding: false },
  arrivalInputRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  arrivalInput: {
    flex: 1,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    borderRadius: RADIUS.input,
    paddingHorizontal: SPACING.md,
    paddingVertical: 10,
    fontSize: FONT_SIZE.md,
    fontFamily: FONTS.regular,
    color: COLORS.text,
  },

  // Live
  mapCard: { width: '100%', height: 196, borderRadius: RADIUS.card, overflow: 'hidden' },
  mapHint: { fontSize: FONT_SIZE.sm, fontFamily: FONTS.regular, color: COLORS.textFaint, textAlign: 'center', marginTop: -SPACING.xs, includeFontPadding: false },

  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.card,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: SPACING.sm,
  },
  statusPill: {
    borderRadius: RADIUS.pill,
    paddingHorizontal: 11,
    paddingVertical: 3,
    width: 96,
    alignItems: 'center',
  },
  statusPillText: { fontSize: 12, fontFamily: FONTS.bold, includeFontPadding: false },

  chatPeek: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.card,
    padding: 14,
    ...SHADOWS.card,
  },
  chatPeekText: { flex: 1, fontSize: FONT_SIZE.sm, fontFamily: FONTS.regular, color: COLORS.text, includeFontPadding: false },

  departureSection: { gap: SPACING.sm, marginTop: SPACING.sm },
  arrivedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACING.sm,
    padding: SPACING.md,
    backgroundColor: COLORS.successTint,
    borderRadius: RADIUS.button,
  },
  arrivedText: { fontSize: FONT_SIZE.lg, fontFamily: FONTS.bold, color: COLORS.successDeep, includeFontPadding: false },

  // Done
  recapHeadline: {
    fontSize: 32,
    fontFamily: FONTS.extrabold,
    color: COLORS.text,
    letterSpacing: -0.6,
    transform: [{ rotate: '-1.5deg' }],
    includeFontPadding: false,
  },
  recapMeta: { fontSize: FONT_SIZE.sm, fontFamily: FONTS.regular, color: COLORS.textSecondary, includeFontPadding: false },
  madeItText: { fontSize: FONT_SIZE.sm, fontFamily: FONTS.semibold, color: COLORS.textSecondary, marginLeft: 8, includeFontPadding: false },
  addPicsArea: {
    borderWidth: 1.5,
    borderColor: COLORS.textFaint,
    borderStyle: 'dashed',
    borderRadius: RADIUS.card,
    height: 130,
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACING.sm,
  },
  addPicsText: { fontSize: 13.5, fontFamily: FONTS.semibold, color: COLORS.textSecondary, includeFontPadding: false },
});
