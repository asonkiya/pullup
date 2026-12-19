# App Review Notes — paste into App Store Connect → App Review Information

## Demo account
The app requires sign-in. Please use:

- **Email:** `demo@pullup.app`
- **Password:** `PullUp2026!`

(Seeded directly in the backend with a full demo world — live plan, locked
plan, open plan with a venue deck — so the reviewer lands in a working app
that matches the screenshots. Plan dates roll forward automatically, so the
plans are always current.)

Sign in with Apple is also available on the login screen and creates a fresh,
empty account.

## What the app does
Pull Up is a group-planning app. A user creates a plan, invites friends, and the
group votes on a venue by swiping through nearby spots. Once a venue is locked,
members can optionally share their live ETA to that location.

## How to test the core flow
1. Sign in with the demo account.
2. Tap **+** to create a plan: pick a vibe and a time (the name fills itself
   in). After creating it, the app explains and then asks for notification
   permission.
3. On the plan screen, tap **Swipe venues** to vote on nearby places.
4. Open **Taco Tuesday** (live now) and tap **Share ETA** to see the live map.
   You can then switch to Apple Maps; sharing continues in the background
   (blue location indicator) until you tap Stop or the plan ends.

## Location usage (important)
Location is used for two things:
- **Finding nearby venues**, while the app is open.
- **Sharing your ETA for one plan**, only after you tap **Share ETA**.

Background use is limited to ETA sharing:
- Sharing is always started by the user, for one plan, and the app asks only
  for **"While Using"** permission. The app never requests "Always".
- While sharing, updates continue if the user switches to a navigation app or
  locks the phone, so friends see an ETA that keeps moving. iOS shows the blue
  location indicator the whole time.
- Sharing stops when the user taps Stop, when the plan ends, or automatically
  after a few hours. When no share is active, the app does not use location in
  the background.
- The user can choose **ETA only**, which shows friends the minutes away
  without a map pin.

`UIBackgroundModes` includes `location` for this purpose only.

## Sign in with Apple
Offered alongside email sign-up. Only the name (first sign-in) and the email
or private relay address Apple provides are used, for the account itself.

## Account deletion
Account + all associated data (plans, messages, location history) can be deleted
in-app from the Profile tab → "Delete account" (double-confirmed).

## User-generated content (guideline 1.2)
Chat messages, plan titles and display names are user-generated. Precautions:

- **Terms:** the sign-in screen requires ticking "I agree to the Terms of Use
  and Privacy Policy" before signing in or creating an account. The terms
  (https://heypullup.com/terms) state there is no tolerance for objectionable
  content or abusive users.
- **Filter:** objectionable words are replaced with `***` on the server before
  a message, plan title or display name is stored.
- **Report:** in a plan's group chat, hold a message (or tap the "…" beside the
  sender's name) → **Report message** or **Report <name>**. On the plan screen,
  tap a person under "Who's in" for the same menu.
- **Block:** same menu → **Block <name>**. Their messages disappear from the
  blocker's chat immediately, their notifications stop, and we are notified of
  the block with their recent messages. Unblock from the Profile tab.
- **Action within 24 hours:** every report and block is pushed to us at once.
  We remove the content and eject the user (account banned, content deleted).

To see it with the demo account: open the plan **Taco Tuesday**, tap the chat,
and hold any message from another member.

A screen recording of the terms, report and block flows is attached.

## Privacy policy
https://heypullup.com/privacy-policy

## Terms of use
https://heypullup.com/terms

---

# App Privacy "nutrition label" — answers for App Store Connect → App Privacy

Declare these data types as **collected**. None are used for tracking or
third-party advertising. All are "linked to the user" and used for **App
Functionality** only.

| Data type | Collected | Linked to user | Used for tracking | Purpose |
|---|---|---|---|---|
| Email address | Yes | Yes | No | App Functionality (account/auth) |
| Name (display name) | Yes | Yes | No | App Functionality |
| Precise location | Yes | Yes | No | App Functionality (venue search; live ETA while the user is sharing) |
| User content (chat messages) | Yes | Yes | No | App Functionality |
| Other user content (plans, venue votes) | Yes | Yes | No | App Functionality |
| Device ID (push token) | Yes | Yes | No | App Functionality (notifications) |

Not collected: contacts, photos, health, financial info, browsing history,
search history, advertising data, audio, or any sensor data other than GPS.

**Tracking:** No. The app does not track users across apps or websites and
contains no third-party advertising or analytics SDKs.

**Export compliance:** `ITSAppUsesNonExemptEncryption` is set to `false` in
app.json (standard HTTPS only), so no export-compliance documentation is needed.

---

# Reply to the 1.2 rejection (5 Dec 2026) — paste into the Resolution Center

Hello,

Thank you for the review. Build 8 adds the precautions required by guideline 1.2:

1. Terms of use: users must tick "I agree to the Terms of Use and Privacy
   Policy" on the sign-in screen before signing in or creating an account. The
   terms (https://heypullup.com/terms) state that there is no tolerance for
   objectionable content or abusive users.
2. Filtering: objectionable words in chat messages, plan titles and display
   names are filtered on our server before they are stored or shown.
3. Flagging: users can report any chat message or any person in a plan (hold a
   message in the group chat, or tap a person on the plan screen).
4. Blocking: the same menu blocks a user. The blocked user's messages are
   removed from the blocker's view instantly, and we are notified of the block
   together with that user's recent content.
5. Moderation: every report reaches us immediately by push notification. We act
   within 24 hours by removing the content and ejecting the user who posted it.

The attached screen recording, captured on a physical iPhone, shows the terms
agreement at sign-in, reporting a message, and blocking a user.

# Screen recording script (physical iPhone, about 40 seconds)

1. Signed out: show the sign-in screen, tap **Terms of Use** (page opens),
   come back, tick the box, sign in as the demo account.
2. Open **Taco Tuesday** → chat. Hold a message from another member →
   **Report message** → pick a reason → "Thanks for the report".
3. Hold another of their messages → **Block <name>** → **Block**. Their
   messages vanish.
4. Profile tab → **Blocked people** → shows them. (Tap **Unblock** after
   recording so the demo account is clean for the reviewer.)
