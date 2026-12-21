-- 201_broker_former_phone.sql — A member who left can give their number back (services/team.js invite): the old record keeps
-- its name and history, the number moves to former_phone, and the phone can join this or another agency as someone new.
ALTER TABLE brokers ALTER COLUMN phone_number DROP NOT NULL;
ALTER TABLE brokers ADD COLUMN IF NOT EXISTS former_phone text;
