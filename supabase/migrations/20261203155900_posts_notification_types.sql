-- Posts and polls, step 1 of 2. Run this FIRST, on its own, in the Supabase SQL Editor.
-- New enum values cannot be added and used inside one transaction.
alter type public.notification_type add value if not exists 'post_reply';
alter type public.notification_type add value if not exists 'post_like';
