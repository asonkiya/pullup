export type Json = string | number | boolean | null | { [key: string]: Json } | Json[];

export type PlanState = 'open' | 'venue_locked' | 'active' | 'completed' | 'cancelled';
export type DepartureStatus = 'not_left' | 'leaving' | 'arrived';
export type RsvpStatus = 'pending' | 'going' | 'maybe' | 'not_going';
export type MemberRole = 'host' | 'member';
export type InviteStatus = 'pending' | 'accepted' | 'expired';
export type SwipeDirection = 'right' | 'left';
export type SelectionType = 'auto' | 'host';
export type ShareStatus = 'active' | 'stopped' | 'expired';
export type ShareMode = 'foreground';
export type TravelMode = 'drive' | 'walk';

// Use `type` (not `interface`) so that mapped types like Omit/Partial
// produce implicit index signatures compatible with supabase-js generics.

export type UserRow = {
  id: string;
  display_name: string;
  avatar_url: string | null;
  phone_e164: string | null;
  email: string | null;
  push_token: string | null;
  created_at: string;
};

export type PlanRow = {
  id: string;
  creator_user_id: string;
  title: string;
  state: PlanState;
  scheduled_for: string | null;
  anchor_lat: number | null;
  anchor_lng: number | null;
  selected_place_id: string | null;
  selected_place_name: string | null;
  selected_place_lat: number | null;
  selected_place_lng: number | null;
  travel_mode_default: TravelMode;
  vibe: string | null;
  arrival_time: string | null;
  voting_enabled: boolean;
  // False: never auto-started, auto-ended or reminded (see run_plan_automation).
  automation: boolean;
  // The first spot the host liked: the default if the crew doesn't pick another.
  host_pick_candidate_id: string | null;
  created_at: string;
};

export type PlanMemberRow = {
  id: string;
  plan_id: string;
  user_id: string;
  role: MemberRole;
  rsvp_status: RsvpStatus;
  departure_status: DepartureStatus;
  joined_at: string;
};

export type PlanInviteRow = {
  id: string;
  plan_id: string;
  token: string;
  inviter_user_id: string;
  invitee_contact: string | null;
  status: InviteStatus;
  expires_at: string;
};

export type VenueProvider = 'google' | 'mapbox';

export type VenueCandidateRow = {
  id: string;
  plan_id: string;
  place_id: string;
  provider: VenueProvider;
  name: string;
  lat: number;
  lng: number;
  price_level: number | null;
  rating: number | null;
  category: string | null;
  source: string;
  eta_seconds: number | null;
  photo_urls: string[] | null;
  address: string | null;
  website_url: string | null;
  maps_url: string | null;
  user_rating_count: number | null;
  is_open: boolean | null;
  suggested_by_user_id: string | null;
  created_at: string;
};

export type VenueSwipeRow = {
  id: string;
  plan_id: string;
  user_id: string;
  venue_candidate_id: string;
  direction: SwipeDirection;
  created_at: string;
};

export type VenueSelectionEventRow = {
  id: string;
  plan_id: string;
  venue_candidate_id: string;
  selected_by_user_id: string | null;
  selection_type: SelectionType;
  created_at: string;
};

export type LocationShareSessionRow = {
  id: string;
  plan_id: string;
  user_id: string;
  status: ShareStatus;
  started_at: string;
  expires_at: string;
  stopped_at: string | null;
  consent_version: string;
  share_mode: ShareMode;
  eta_only: boolean;
};

export type LocationPointRow = {
  id: string;
  session_id: string;
  user_id: string;
  lat: number;
  lng: number;
  accuracy_m: number | null;
  captured_at: string;
};

export type EtaSnapshotRow = {
  id: string;
  plan_id: string;
  user_id: string;
  destination_place_id: string;
  duration_seconds: number | null;
  distance_meters: number | null;
  status: string;
  mode: TravelMode;
  computed_at: string;
};

export type PlanMessageRow = {
  id: string;
  plan_id: string;
  user_id: string;
  message_type: string;
  body: string;
  created_at: string;
};

export type UserBlockRow = {
  blocker_user_id: string;
  blocked_user_id: string;
  created_at: string;
};

export type ReportKind = 'message' | 'user' | 'plan';

// A report as a moderator sees it (mod_list_reports). 'block' reports are
// filed by the database when someone blocks a person.
export type ReportStatus = 'open' | 'actioned' | 'dismissed';
export type ModAction = 'remove' | 'eject' | 'dismiss';
export type ModReport = {
  id: string;
  created_at: string;
  kind: ReportKind | 'block';
  reason: string | null;
  content: string | null;
  status: ReportStatus;
  resolution: string | null;
  resolved_at: string | null;
  reporter: string | null;
  reported_user_id: string | null;
  reported: string | null;
  plan_id: string | null;
  plan_title: string | null;
};

export type AnalyticsEventRow = {
  id: string;
  user_id: string | null;
  plan_id: string | null;
  event_name: string;
  properties_json: Json | null;
  created_at: string;
};

// Helper: make certain keys optional for insert (fields with DB defaults or nullable)
type OptionalFields<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

// ─── Supabase Database type ───────────────────────────────────────────────────

export type Database = {
  public: {
    Tables: {
      users: {
        Row: UserRow;
        Insert: OptionalFields<Omit<UserRow, 'created_at'>, 'avatar_url' | 'phone_e164' | 'email' | 'push_token'>;
        Update: Partial<Omit<UserRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      plans: {
        Row: PlanRow;
        Insert: OptionalFields<Omit<PlanRow, 'id' | 'created_at'>, 'state' | 'scheduled_for' | 'anchor_lat' | 'anchor_lng' | 'selected_place_id' | 'selected_place_name' | 'selected_place_lat' | 'selected_place_lng' | 'travel_mode_default' | 'vibe' | 'arrival_time' | 'voting_enabled' | 'automation' | 'host_pick_candidate_id'>;
        Update: Partial<Omit<PlanRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      plan_members: {
        Row: PlanMemberRow;
        Insert: OptionalFields<Omit<PlanMemberRow, 'id' | 'joined_at'>, 'role' | 'rsvp_status' | 'departure_status'>;
        Update: Partial<Omit<PlanMemberRow, 'id' | 'joined_at'>>;
        Relationships: [];
      };
      plan_invites: {
        Row: PlanInviteRow;
        Insert: OptionalFields<Omit<PlanInviteRow, 'id'>, 'token' | 'invitee_contact' | 'status'>;
        Update: Partial<Omit<PlanInviteRow, 'id'>>;
        Relationships: [];
      };
      venue_candidates: {
        Row: VenueCandidateRow;
        Insert: OptionalFields<Omit<VenueCandidateRow, 'id' | 'created_at'>, 'provider' | 'price_level' | 'rating' | 'category' | 'source' | 'eta_seconds' | 'photo_urls' | 'address' | 'website_url' | 'maps_url' | 'user_rating_count' | 'is_open' | 'suggested_by_user_id'>;
        Update: Partial<Omit<VenueCandidateRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      venue_swipes: {
        Row: VenueSwipeRow;
        Insert: Omit<VenueSwipeRow, 'id' | 'created_at'>;
        Update: Partial<Omit<VenueSwipeRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      venue_selection_events: {
        Row: VenueSelectionEventRow;
        Insert: Omit<VenueSelectionEventRow, 'id' | 'created_at'>;
        Update: Partial<Omit<VenueSelectionEventRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      location_share_sessions: {
        Row: LocationShareSessionRow;
        Insert: OptionalFields<Omit<LocationShareSessionRow, 'id' | 'started_at'>, 'stopped_at' | 'status' | 'share_mode' | 'eta_only'>;
        Update: Partial<Omit<LocationShareSessionRow, 'id' | 'started_at'>>;
        Relationships: [];
      };
      location_points: {
        Row: LocationPointRow;
        Insert: OptionalFields<Omit<LocationPointRow, 'id'>, 'accuracy_m'>;
        Update: Partial<Omit<LocationPointRow, 'id'>>;
        Relationships: [];
      };
      eta_snapshots: {
        Row: EtaSnapshotRow;
        Insert: OptionalFields<Omit<EtaSnapshotRow, 'id'>, 'duration_seconds' | 'distance_meters' | 'status' | 'mode' | 'computed_at'>;
        Update: Partial<Omit<EtaSnapshotRow, 'id'>>;
        Relationships: [];
      };
      plan_messages: {
        Row: PlanMessageRow;
        Insert: OptionalFields<Omit<PlanMessageRow, 'id' | 'created_at'>, 'message_type'>;
        Update: Partial<Omit<PlanMessageRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
      user_blocks: {
        Row: UserBlockRow;
        Insert: OptionalFields<UserBlockRow, 'created_at'>;
        Update: Partial<UserBlockRow>;
        Relationships: [];
      };
      analytics_events: {
        Row: AnalyticsEventRow;
        Insert: OptionalFields<Omit<AnalyticsEventRow, 'id' | 'created_at'>, 'user_id' | 'plan_id' | 'properties_json'>;
        Update: Partial<Omit<AnalyticsEventRow, 'id' | 'created_at'>>;
        Relationships: [];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      claim_guest: {
        Args: { p_code: string };
        Returns: number;
      };
      report_content: {
        Args: {
          p_kind: ReportKind;
          p_reported_user_id?: string | null;
          p_plan_id?: string | null;
          p_message_id?: string | null;
          p_reason?: string | null;
        };
        Returns: string;
      };
      is_moderator: {
        Args: Record<string, never>;
        Returns: boolean;
      };
      mod_list_reports: {
        Args: { p_status?: ReportStatus };
        Returns: ModReport[];
      };
      mod_act: {
        Args: { p_report_id: string; p_action: ModAction };
        Returns: string;
      };
      join_plan: {
        Args: { p_token: string };
        Returns: { plan_id: string; joined: boolean; invite_id: string; inviter_user_id: string }[];
      };
      cast_vote: {
        Args: { p_candidate_id: string; p_direction: SwipeDirection };
        Returns: { locked: boolean; tie: boolean; place_name: string | null }[];
      };
      vote_status: {
        Args: { p_plan_id: string };
        Returns: {
          members: number;
          voters: number;
          tie: boolean;
          leader_ids: string[];
          host_pick_candidate_id: string | null;
          decide_at: string | null;
        }[];
      };
    };
    Enums: {
      [_ in never]: never;
    };
  };
};
