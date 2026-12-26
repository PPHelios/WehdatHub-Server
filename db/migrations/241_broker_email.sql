-- 241_broker_email.sql — Optional email on brokers and pending trial sign-ups (for billing notices and account recovery).
ALTER TABLE public.brokers ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE public.trial_signups ADD COLUMN IF NOT EXISTS email TEXT;
