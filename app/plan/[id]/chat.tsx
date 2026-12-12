import { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  FlatList,
  StyleSheet,
  SafeAreaView,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { supabase } from '@/lib/supabase';
import { COLORS, FONTS, FONT_SIZE, SPACING, RADIUS } from '@/constants';
import { NavHead } from '@/components/ui';
import { openModerationMenu, useBlockedIds } from '@/lib/moderation';
import type { PlanMessageRow, UserRow } from '@/types/database';

type MessageWithUser = PlanMessageRow & { users: UserRow };

export default function ChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [messages, setMessages] = useState<MessageWithUser[]>([]);
  const [body, setBody]     = useState('');
  const [uid, setUid]       = useState<string | null>(null);
  const [myName, setMyName] = useState('Someone');
  const [planTitle, setPlanTitle] = useState('');
  const blockedIds = useBlockedIds();
  const listRef = useRef<FlatList>(null);
  const router  = useRouter();

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        setUid(user.id);
        const { data: u } = await supabase.from('users').select('display_name').eq('id', user.id).single();
        if (u) setMyName(u.display_name);
      }
      const { data: plan } = await supabase.from('plans').select('title').eq('id', id!).single();
      if (plan) setPlanTitle(plan.title);
    })();
    loadMessages();
    const channel = supabase
      .channel(`chat-${id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'plan_messages', filter: `plan_id=eq.${id}` }, async (payload) => {
        const { data } = await supabase.from('plan_messages').select('*, users(id, display_name, avatar_url)').eq('id', payload.new.id).single();
        if (data) {
          setMessages((prev) => [...prev, data as unknown as MessageWithUser]);
          setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 100);
        }
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [id]);

  async function loadMessages() {
    const { data } = await supabase.from('plan_messages').select('*, users(id, display_name, avatar_url)').eq('plan_id', id!).order('created_at', { ascending: true });
    setMessages((data ?? []) as unknown as MessageWithUser[]);
    setTimeout(() => listRef.current?.scrollToEnd({ animated: false }), 50);
  }

  async function send() {
    const text = body.trim();
    if (!text || !uid) return;
    setBody('');
    // Read the stored body back: the server filters it, and the push should
    // carry the same words the chat shows.
    const { data: saved } = await supabase
      .from('plan_messages')
      .insert({ plan_id: id!, user_id: uid, body: text, message_type: 'text' })
      .select('body')
      .single();
    if (!saved) return;
    supabase.functions.invoke('notify', {
      body: { event: 'chat_message', plan_id: id, actor_user_id: uid, extra: { actor_name: myName, plan_title: planTitle, message_body: saved.body } },
    });
  }

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <NavHead onBack={() => router.back()} title="Group chat" />
      </View>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <FlatList
          ref={listRef}
          data={messages.filter((m) => !blockedIds.has(m.user_id))}
          keyExtractor={(m) => m.id}
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <View style={styles.empty}>
              <Text style={styles.emptyText}>No messages yet. Say hi!</Text>
            </View>
          }
          renderItem={({ item }) => {
            const isMe = item.user_id === uid;
            const name = item.users?.display_name ?? 'Someone';
            // Report or block: hold a message, or tap the dots beside the name.
            const openMenu = () => openModerationMenu({ userId: item.user_id, userName: name, planId: id!, messageId: item.id });
            return (
              <TouchableOpacity
                style={[styles.bubble, isMe ? styles.bubbleMe : styles.bubbleThem]}
                activeOpacity={isMe ? 1 : 0.8}
                onLongPress={isMe ? undefined : openMenu}
                disabled={isMe}
              >
                {!isMe && (
                  <View style={styles.senderRow}>
                    <Text style={styles.senderName}>{name}</Text>
                    <TouchableOpacity
                      onPress={openMenu}
                      hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                      accessibilityLabel={`Report or block ${name}`}
                    >
                      <Feather name="more-horizontal" size={16} color={COLORS.textFaint} />
                    </TouchableOpacity>
                  </View>
                )}
                <Text style={[styles.bubbleText, isMe && styles.bubbleTextMe]}>{item.body}</Text>
                <Text style={[styles.time, isMe && styles.timeMe]}>
                  {new Date(item.created_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
                </Text>
              </TouchableOpacity>
            );
          }}
        />
        <View style={styles.inputRow}>
          <TextInput
            style={styles.input}
            value={body}
            onChangeText={setBody}
            placeholder="Message…"
            placeholderTextColor={COLORS.textFaint}
            multiline
            maxLength={500}
            returnKeyType="send"
            onSubmitEditing={send}
            blurOnSubmit={false}
          />
          <TouchableOpacity
            style={[styles.sendBtn, !body.trim() && styles.sendBtnDisabled]}
            onPress={send}
            disabled={!body.trim()}
          >
            <Feather name="send" size={18} color="#fff" />
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  header: {
    backgroundColor: COLORS.surface,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  list: { padding: SPACING.md, gap: SPACING.sm, flexGrow: 1 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: 80 },
  emptyText: { fontSize: FONT_SIZE.md, fontFamily: FONTS.regular, color: COLORS.textSecondary, includeFontPadding: false },

  bubble: { maxWidth: '80%', borderRadius: 16, padding: SPACING.sm, paddingHorizontal: SPACING.md, marginBottom: SPACING.xs, gap: 2 },
  bubbleThem: { backgroundColor: COLORS.surface, alignSelf: 'flex-start', borderBottomLeftRadius: 4 },
  bubbleMe:   { backgroundColor: COLORS.primary, alignSelf: 'flex-end', borderBottomRightRadius: 4 },
  senderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: SPACING.md },
  senderName: { fontSize: FONT_SIZE.xs, fontFamily: FONTS.semibold, color: COLORS.primary, marginBottom: 2, includeFontPadding: false },
  bubbleText: { fontSize: FONT_SIZE.md, fontFamily: FONTS.regular, color: COLORS.text, lineHeight: 20, includeFontPadding: false },
  bubbleTextMe: { color: '#fff' },
  time: { fontSize: FONT_SIZE.xs, fontFamily: FONTS.regular, color: COLORS.textSecondary, alignSelf: 'flex-end', includeFontPadding: false },
  timeMe: { color: 'rgba(255,255,255,0.65)' },

  inputRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: SPACING.sm,
    padding: SPACING.md,
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  input: {
    flex: 1,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    borderRadius: 20,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    fontSize: FONT_SIZE.md,
    fontFamily: FONTS.regular,
    color: COLORS.text,
    maxHeight: 100,
  },
  sendBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendBtnDisabled: { opacity: 0.4 },
});
