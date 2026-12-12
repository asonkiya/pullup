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

Run these in the Supabase SQL editor.

```sql
-- What's waiting
select * from moderation_queue;

-- Remove the reported message / plan title / display name
select mod_remove_content('<report id>');

-- Eject the person: signed out, can't sign back in, messages deleted,
-- removed from every plan, their open reports closed
select mod_eject_user('<reported_user_id>');

-- Nothing wrong
select mod_dismiss('<report id>');
```

A report of kind `block` has no single item to remove: read `content` (the
person's last messages in the plans they share with the blocker), then eject or
dismiss.

An ejected person's access token keeps working until it expires (up to an
hour); their content is already gone.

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

They need the app installed with notifications on to get the push.
