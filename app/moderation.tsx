import { useCallback, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  SafeAreaView,
  Alert,
  ScrollView,
  RefreshControl,
  ActivityIndicator,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { supabase } from '@/lib/supabase';
import { COLORS, FONTS, FONT_SIZE, SPACING, RADIUS } from '@/constants';
import { NavHead, Card, Label } from '@/components/ui';
import type { ModAction, ModReport } from '@/types/database';

const KIND_LABEL: Record<ModReport['kind'], string> = {
  message: 'Message',
  user: 'Person',
  plan: 'Plan title',
  block: 'Block',
};

// Reports have to be handled within 24 hours; flag the ones running close.
const LATE_AFTER_HOURS = 18;

function hoursSince(iso: string): number {
  return (Date.now() - new Date(iso).getTime()) / 3_600_000;
}

function ageLabel(iso: string): string {
  const hours = hoursSince(iso);
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min ago`;
  if (hours < 48) return `${Math.round(hours)} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

// Moderators only (docs/moderation.md). The server checks on every call, so
// anyone else who lands here sees an empty "Moderators only" screen.
export default function ModerationScreen() {
  const router = useRouter();
  const [reports, setReports] = useState<ModReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [denied, setDenied] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('mod_list_reports', { p_status: 'open' });
    if (error) {
      setDenied(true);
      setReports([]);
    } else {
      setDenied(false);
      setReports(data ?? []);
    }
    setLoading(false);
  }, []);

  // Reload whenever the screen comes back into view, so a report that arrived
  // while it was open in the background shows up.
  useFocusEffect(useCallback(() => { load(); }, [load]));

  async function refresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  async function act(report: ModReport, action: ModAction) {
    setBusyId(report.id);
    const { data, error } = await supabase.rpc('mod_act', { p_report_id: report.id, p_action: action });
    setBusyId(null);
    if (error) {
      Alert.alert('That didn\'t work', error.message);
    } else if (action === 'eject') {
      Alert.alert(data ?? 'Done', `${report.reported ?? 'They'} can no longer use Pull Up.`);
    }
    // Ejecting someone closes every open report about them, so reload the list.
    load();
  }

  function confirmRemove(report: ModReport) {
    const what =
      report.kind === 'message' ? 'This deletes the message for everyone.'
      : report.kind === 'plan' ? 'This replaces the plan\'s title with "Plan".'
      : 'This replaces their name with "Someone".';
    Alert.alert('Remove this content?', what, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => act(report, 'remove') },
    ]);
  }

  function confirmEject(report: ModReport) {
    const name = report.reported ?? 'this person';
    Alert.alert(
      `Eject ${name}?`,
      'They are signed out and can\'t sign back in. All their messages are deleted, they leave every plan, and plans they host are cancelled. This can\'t be undone from the app.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Continue', style: 'destructive', onPress: () => confirmEjectAgain(report, name) },
      ],
    );
  }

  function confirmEjectAgain(report: ModReport, name: string) {
    Alert.alert(`Eject ${name} for good?`, 'Only do this for content that clearly breaks the terms.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Eject', style: 'destructive', onPress: () => act(report, 'eject') },
    ]);
  }

  function confirmDismiss(report: ModReport) {
    Alert.alert('Dismiss this report?', 'Nothing is removed and nobody is told.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Dismiss', onPress: () => act(report, 'dismiss') },
    ]);
  }

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView
        contentContainerStyle={styles.inner}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={COLORS.primary} />}
      >
        <NavHead title="Moderation" onBack={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)'))} />

        {loading ? (
          <ActivityIndicator style={styles.spinner} color={COLORS.primary} />
        ) : denied ? (
          <Text style={styles.empty}>Moderators only.</Text>
        ) : reports.length === 0 ? (
          <Text style={styles.empty}>No open reports. Pull down to check again.</Text>
        ) : (
          <>
            <Text style={styles.sub}>
              {reports.length} open {reports.length === 1 ? 'report' : 'reports'}, oldest first. Each needs an answer within 24 hours.
            </Text>
            {reports.map((report) => {
              const late = hoursSince(report.created_at) >= LATE_AFTER_HOURS;
              const busy = busyId === report.id;
              return (
                <Card key={report.id}>
                  <View style={styles.topRow}>
                    <Label>{KIND_LABEL[report.kind]}{report.reason && report.kind !== 'block' ? ` · ${report.reason}` : ''}</Label>
                    <Text style={[styles.age, late && styles.ageLate]}>{ageLabel(report.created_at)}</Text>
                  </View>

                  <Text style={styles.who}>
                    {report.reported ?? 'Deleted account'}
                    <Text style={styles.whoFaint}>
                      {report.kind === 'block' ? ' blocked by ' : ' reported by '}
                      {report.reporter ?? 'a deleted account'}
                    </Text>
                  </Text>

                  <View style={styles.contentBox}>
                    <Text style={styles.contentText}>{report.content || '(nothing to show)'}</Text>
                  </View>
                  {report.kind === 'block' && (
                    <Text style={styles.note}>Their last messages in the plans the two share.</Text>
                  )}
                  {report.plan_title && report.kind !== 'plan' && (
                    <Text style={styles.note}>In the plan “{report.plan_title}”</Text>
                  )}

                  {busy ? (
                    <ActivityIndicator style={styles.actionsBusy} color={COLORS.primary} />
                  ) : (
                    <View style={styles.actions}>
                      {report.kind !== 'block' && (
                        <TouchableOpacity style={styles.action} onPress={() => confirmRemove(report)}>
                          <Text style={styles.actionText}>Remove content</Text>
                        </TouchableOpacity>
                      )}
                      {report.reported_user_id && (
                        <TouchableOpacity style={styles.action} onPress={() => confirmEject(report)}>
                          <Text style={[styles.actionText, styles.actionDanger]}>Eject user</Text>
                        </TouchableOpacity>
                      )}
                      <TouchableOpacity style={styles.action} onPress={() => confirmDismiss(report)}>
                        <Text style={[styles.actionText, styles.actionQuiet]}>Dismiss</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </Card>
              );
            })}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  inner: { padding: SPACING.lg, gap: SPACING.md, paddingBottom: SPACING.xxl },
  spinner: { marginTop: SPACING.xxl },
  empty: {
    marginTop: SPACING.xxl,
    textAlign: 'center',
    fontSize: FONT_SIZE.md,
    fontFamily: FONTS.regular,
    color: COLORS.textSecondary,
  },
  sub: { fontSize: FONT_SIZE.sm, fontFamily: FONTS.regular, color: COLORS.textSecondary },

  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: SPACING.sm },
  age: { fontSize: FONT_SIZE.sm, fontFamily: FONTS.regular, color: COLORS.textFaint, includeFontPadding: false },
  ageLate: { color: COLORS.error, fontFamily: FONTS.semibold },

  who: { marginTop: SPACING.xs, fontSize: FONT_SIZE.md, fontFamily: FONTS.semibold, color: COLORS.text },
  whoFaint: { fontFamily: FONTS.regular, color: COLORS.textSecondary },

  contentBox: {
    marginTop: SPACING.sm,
    padding: SPACING.sm + 4,
    borderRadius: RADIUS.input,
    backgroundColor: COLORS.background,
  },
  contentText: { fontSize: FONT_SIZE.md, fontFamily: FONTS.regular, color: COLORS.text },
  note: { marginTop: SPACING.xs, fontSize: FONT_SIZE.sm, fontFamily: FONTS.regular, color: COLORS.textFaint },

  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.md, marginTop: SPACING.md },
  actionsBusy: { marginTop: SPACING.md, alignSelf: 'flex-start' },
  action: { paddingVertical: SPACING.xs },
  actionText: { fontSize: FONT_SIZE.sm, fontFamily: FONTS.semibold, color: COLORS.primary, includeFontPadding: false },
  actionDanger: { color: COLORS.error },
  actionQuiet: { color: COLORS.textSecondary },
});
