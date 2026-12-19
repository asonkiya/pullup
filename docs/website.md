# Website (heypullup.com)

Static site in `site/`, hosted on Vercel. The Vercel project is linked to this
repo with Root Directory `site`, so every push to `main` deploys production and
every PR gets a preview URL. No build step; `site/vercel.json` holds the routing.

| Path | What |
|---|---|
| `/` | Landing page |
| `/privacy-policy` | Privacy policy |
| `/support` | Support + FAQ (App Store Connect support URL) |
| `/terms` | Terms of use, including the no-abuse rules and how to report (App Store guideline 1.2) |
| `/join/<token>` | Guest join page (`api/join.js` renders `join.html` + `join.js`); see below |
| `/join/<token>/calendar.ics` | The plan as a calendar event with a 1-hour reminder (`api/calendar.js`) |
| `/.well-known/apple-app-site-association` | Universal links: `/join/*` opens the app |

With the app installed, iOS opens `https://heypullup.com/join/<token>` straight
in the app; the page is only seen without it.

## DNS (Squarespace → Domains → heypullup.com → DNS)

| Host | Type | Data |
|---|---|---|
| @ | A | 76.76.21.21 |
| www | CNAME | cname.vercel-dns.com |

`www` redirects to the apex (set on the Vercel domain). The Squarespace
"Email Security" preset stays: it stops anyone sending mail as @heypullup.com.

## Old GitHub Pages URLs

`asonkiya.github.io/pullup` (legacy Pages build of `docs/`) stays up: build 7
links to `/privacy-policy` there and its App Store Support URL is the root.
Once every live build and App Store Connect point at heypullup.com, turn off
Pages and delete `docs/index.md`, `docs/support.md`, `docs/privacy-policy.md`
and `docs/_config.yml`.

## Guest join page

People without the app join from the browser with just a name:

1. `api/join.js` calls `invite_preview(token)` with the anon key and renders
   `join.html` with the plan's title, host and place in the Open Graph tags, so
   the link preview in iMessage/WhatsApp shows the actual plan.
2. The invite card has the name field on it: name → **I'm in** → Supabase
   **anonymous sign-in** (`display_name` in user metadata; `handle_new_user`
   creates the profile) → `join_plan(token)`, which joins as "going". A browser
   that has joined a plan before skips the name, so it's one tap.
3. The plan view: RSVP, the spot, who's coming, and a nudge to get the app for
   ETA sharing on the day.

A guest never has to vote. If the host has a pick, the page leads with it:
"Sam's pick: Tacos on Franklin. Going here unless the crew wants something
else", one tap on **Works for me**, and the other spots behind "I'd rather go
somewhere else". With no pick it lists the spots to like. Lists show four
spots (the crew's favourites, then the best rated, plus any the guest liked)
with "Show N more" for the rest. Either way the plan
settles itself at `vote_status().decide_at` (see "How a plan decides" in
edge-functions.md). If the plan has an area but no spots yet, the page calls
`search-venues` itself.

Two things keep a guest in the loop without the app. **Add to calendar** (shown
whenever the plan has a time) opens the `.ics` above, or a Google Calendar link
on Android. Once the spot is locked, **Send to the chat** opens the share sheet
with "📍 Tacos on Franklin, Fri 7:30 PM" and the join link, whose preview shows
the spot; without a share sheet it copies the text.

A guest who gets the app keeps their plans. Once a guest has joined, the
"I have the app" links become `pullup://join/<token>?claim=<code>`
(`create_guest_claim()`). The app passes the code to `claim_guest()`, which
moves the guest's seats, votes and messages to the signed-in account, gives a
freshly made account the guest's name, and deletes the guest. It only works
from the browser the guest joined in, since that is where the guest lives.

The session is kept in localStorage, so reopening the link returns to the plan.
Anonymous accounts can't create plans (`plans_insert_creator`). Web guests get
no push notifications.

Vercel env vars: `SUPABASE_URL`, `SUPABASE_ANON_KEY` (both public).

## Later
- Turn on CAPTCHA for anonymous sign-ins if spam shows up (Supabase rate-limits
  them per IP by default).
- ETA sharing from the web page (browser geolocation while the tab is open).
- An email at the domain (e.g. hello@heypullup.com) instead of the personal
  Gmail on the support and privacy pages.
