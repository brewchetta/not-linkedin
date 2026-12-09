-- "Email me a code" (email one-time password) logins: alert rules for the security log.
--
-- WHAT THIS MIGRATION DOES, AND WHAT IT DELIBERATELY DOES NOT
-- Signing in with a code uses Supabase Auth's built-in email OTP: Supabase generates the code,
-- emails it, and checks it (supabase/config.jsonc, supabase/templates/magic_link.html). That needs
-- NO new table and NO new column: the person is identified by the email they already have, and
-- the security log (0015) already has an `email_hash` column for fingerprints of emails.
--
-- What the app DOES need from the database is alerts. The app logs three new events
-- (src/lib/security-log.ts):
--   auth.otp_sent          a code was requested and Supabase accepted it
--   auth.otp_failed        a wrong code, or a request for an email with no account
--   auth.otp_rate_limited  our own limits (src/lib/login-limits.ts) refused the attempt
-- but the existing `brute_force_*` rules (0015) only count `auth.signin_*` events, so without
-- the rules below, guessing codes or flooding inboxes would leave no alert at all. A code has
-- only a million possible values, so guessing is the main risk; the second is someone using the
-- "Email me a code" form to send many emails (to one victim, or to burn our sending quota).
--
-- Like every rule in 0015, "rate limited" events count too: once our limits kick in, a guesser
-- stops producing "failed" events and produces "rate limited" ones instead.
-- Tune like the others, no deploy needed:
--   update security_alert_rules set threshold = 15 where rule = 'otp_brute_force_account';
--
-- `on conflict do nothing` makes re-running this harmless.
insert into security_alert_rules
  (rule, description, event_types, subject_filter, group_by, threshold, window_minutes, severity)
values
  ('otp_brute_force_account',
   'Many failed or refused sign-in-code attempts for ONE email: someone may be guessing its code, or probing it.',
   array['auth.otp_failed', 'auth.otp_rate_limited'], null, 'email_hash', 10, 15, 'critical'),
  ('otp_brute_force_source',
   'Many failed or refused sign-in-code attempts from ONE place, across emails: probing for accounts or codes.',
   array['auth.otp_failed', 'auth.otp_rate_limited'], null, 'ip_hash', 30, 15, 'critical'),
  ('otp_send_flood',
   'One place asked us to email many sign-in codes in an hour: flooding inboxes, or using up our email quota.',
   array['auth.otp_sent'], null, 'ip_hash', 8, 60, 'warn')
on conflict (rule) do nothing;
