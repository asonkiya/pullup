# Moderation

Chat messages, plan titles and display names are written by users and shown to
other users, so App Store guideline 1.2 applies. Four things are in place.

| Requirement | How |
|---|---|
| Terms before sign-in | The sign-in screen has a required "I agree to the Terms of Use and Privacy Policy" box (`app/(auth)/login.tsx`). Web guests see the same links under **I'm in**. Terms: heypullup.com/terms |
| Filter | `clean_text()` replaces listed words with `***` before a message, plan title or display name is stored (triggers on `plan_messages`, `plans`, `users`). The list is the `blocked_terms` table |
| Report | Chat: hold a message or tap the dots beside the sender. Plan screen: tap a person. Both open Report / Block (`lib/moderation.ts` → `report_content()`) |
| Block | Same menu. Hides the person's messages at once, stops their chat pushes (`notify`), and files a report (`user_blocks` trigger). Unblock from the Profile tab |

Every report sends a push to each account in the `moderators` table.

## Handling a report (within 24 hours)

Every report sends a push; tapping it opens the **Moderation** screen
(`app/moderation.tsx`). It is also on the Profile tab, as a "Moderation" card
with the number of open reports. Only accounts in `moderators` see the card,
and the server checks again on every call.

Each open report shows what was reported, who by, and how long ago (red once it
is 18 hours old). Three actions, each behind a confirmation:

| Action | What it does |
|---|---|
| **Remove content** | Deletes the message, or replaces the plan title with "Plan" or the name with "Someone". Closes the report |
| **Eject user** | Signs the person out for good, deletes their messages, removes them from every plan, cancels plans they host, and closes every open report about them. Asks twice. A moderator can't be ejected this way |
| **Dismiss** | Closes the report with nothing removed |

A report of kind `block` has no single item to remove: read the content (the
person's last messages in the plans they share with the blocker), then eject or
dismiss.

An ejected person's access token keeps working until it expires (up to an
hour); their content is already gone.

The screen calls `mod_list_reports()` and `mod_act()`, which check the caller
is a moderator and then use the tools below.

### Without the app

The same tools from the Supabase SQL editor:

```sql
-- What's waiting
select * from moderation_queue;

-- Remove the reported message / plan title / display name
select mod_remove_content('<report id>');

-- Eject the person
select mod_eject_user('<reported_user_id>');

-- Nothing wrong
select mod_dismiss('<report id>');
```

There is no un-eject in the app. To reverse one, clear `banned_until` on the
person's row in `auth.users`; their messages and plan seats are not restored.

## Tuning the filter

```sql
insert into blocked_terms (term) values ('word');   -- lower-case letters only
delete from blocked_terms where term = 'word';
```

Whole words only, plus the endings s, es, ed, er, ers, ing, in. Don't add a
word whose endings collide with an ordinary one ("spic" + "es").

## Adding a moderator

```sql
insert into moderators (user_id) select id from users where email = 'someone@example.com';
```

They need the app installed with notifications on to get the push. The
Moderation card appears on their Profile tab the next time they open it.
