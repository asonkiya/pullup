import { useEffect, useState } from 'react';
import { Alert } from 'react-native';
import { supabase } from './supabase';
import type { ReportKind } from '@/types/database';

/**
 * Report and block (App Store guideline 1.2).
 *
 * Blocking hides the person's messages on this device straight away, stops
 * their chat pushes, and files a report (a database trigger). Reports go to
 * the moderators as a push; docs/moderation.md says how they're handled.
 */

// One shared copy of who the signed-in user has blocked, so every screen
// hides the same people the moment a block lands.
let blockedIds = new Set<string>();
const listeners = new Set<(ids: Set<string>) => void>();

function publish(next: Set<string>) {
  blockedIds = next;
  listeners.forEach((fn) => fn(next));
}

export async function refreshBlockedIds(): Promise<Set<string>> {
  const { data } = await supabase.from('user_blocks').select('blocked_user_id');
  if (data) publish(new Set(data.map((r) => r.blocked_user_id)));
  return blockedIds;
}

/** The ids the signed-in user has blocked. Re-renders when the list changes. */
export function useBlockedIds(): Set<string> {
  const [ids, setIds] = useState(blockedIds);
  useEffect(() => {
    listeners.add(setIds);
    refreshBlockedIds();
    return () => { listeners.delete(setIds); };
  }, []);
  return ids;
}

export async function blockUser(userId: string): Promise<boolean> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return false;
  // Hide first; the write follows.
  publish(new Set([...blockedIds, userId]));
  const { error } = await supabase
    .from('user_blocks')
    .upsert({ blocker_user_id: session.user.id, blocked_user_id: userId }, { ignoreDuplicates: true });
  if (error) {
    await refreshBlockedIds();
    return false;
  }
  return true;
}

export async function unblockUser(userId: string): Promise<void> {
  const next = new Set(blockedIds);
  next.delete(userId);
  publish(next);
  await supabase.from('user_blocks').delete().eq('blocked_user_id', userId);
}

const REASONS = ['Harassment or bullying', 'Hate or abuse', 'Sexual or violent content', 'Spam'];

type Target = {
  userId: string;
  userName: string;
  planId: string;
  /** Set when the menu was opened on a chat message. */
  messageId?: string;
};

async function sendReport(kind: ReportKind, target: Target, reason: string) {
  const { error } = await supabase.rpc('report_content', {
    p_kind: kind,
    p_reported_user_id: target.userId,
    p_plan_id: target.planId,
    p_message_id: target.messageId ?? null,
    p_reason: reason,
  });
  if (error) {
    Alert.alert('Could not send the report', 'Check your connection and try again.');
    return;
  }
  Alert.alert(
    'Thanks for the report',
    `We review every report within 24 hours and remove anything that breaks the rules. You can also block ${target.userName} so you stop seeing their messages.`,
    [
      { text: `Block ${target.userName}`, style: 'destructive', onPress: () => confirmBlock(target) },
      { text: 'Done', style: 'cancel' },
    ],
  );
}

function pickReason(kind: ReportKind, target: Target) {
  Alert.alert(
    kind === 'message' ? 'Report this message' : `Report ${target.userName}`,
    "What's wrong?",
    [
      ...REASONS.map((reason) => ({ text: reason, onPress: () => { sendReport(kind, target, reason); } })),
      { text: 'Cancel', style: 'cancel' as const },
    ],
  );
}

export function confirmBlock(target: Target) {
  Alert.alert(
    `Block ${target.userName}?`,
    "You won't see their messages or get notifications about them. We'll be told about the block so we can review their behavior. You can unblock them from your profile.",
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Block',
        style: 'destructive',
        onPress: async () => {
          const ok = await blockUser(target.userId);
          if (!ok) Alert.alert('Could not block', 'Check your connection and try again.');
        },
      },
    ],
  );
}

/** Report / Block menu for a person, or for one of their chat messages. */
export function openModerationMenu(target: Target) {
  const isBlocked = blockedIds.has(target.userId);
  Alert.alert(target.userName, undefined, [
    ...(target.messageId
      ? [{ text: 'Report message', onPress: () => pickReason('message', target) }]
      : []),
    { text: `Report ${target.userName}`, onPress: () => pickReason('user', { ...target, messageId: undefined }) },
    isBlocked
      ? { text: `Unblock ${target.userName}`, onPress: () => { unblockUser(target.userId); } }
      : { text: `Block ${target.userName}`, style: 'destructive' as const, onPress: () => confirmBlock(target) },
    { text: 'Cancel', style: 'cancel' as const },
  ]);
}
