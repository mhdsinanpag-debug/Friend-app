CREATE EXTENSION IF NOT EXISTS postgis;
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), phone text UNIQUE NOT NULL,
  name text NOT NULL DEFAULT 'New friend', discoverable boolean NOT NULL DEFAULT false,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('member','celebrity','admin'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users,
  expires timestamptz NOT NULL DEFAULT now() + interval '30 days'
);
CREATE TABLE IF NOT EXISTS friendships (
  low uuid NOT NULL REFERENCES users, high uuid NOT NULL REFERENCES users,
  sender uuid NOT NULL REFERENCES users, accepted boolean NOT NULL DEFAULT false,
  PRIMARY KEY (low,high), CHECK(low < high), CHECK(sender IN (low,high))
);
CREATE TABLE IF NOT EXISTS blocks (
  owner uuid REFERENCES users, target uuid REFERENCES users, PRIMARY KEY(owner,target)
);
CREATE TABLE IF NOT EXISTS conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text, direct_key text UNIQUE
);
CREATE TABLE IF NOT EXISTS members (
  conversation_id uuid REFERENCES conversations, user_id uuid REFERENCES users,
  PRIMARY KEY(conversation_id,user_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid NOT NULL REFERENCES conversations,
  author uuid NOT NULL REFERENCES users, content text NOT NULL,
  created timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS message_history ON messages(conversation_id,created DESC,id DESC);
CREATE TABLE IF NOT EXISTS calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid NOT NULL REFERENCES conversations,
  creator uuid NOT NULL REFERENCES users, video boolean NOT NULL,
  expires timestamptz NOT NULL DEFAULT now() + interval '45 seconds', ended boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS call_members (
  call_id uuid REFERENCES calls, user_id uuid REFERENCES users,
  status text NOT NULL CHECK(status IN ('ringing','joined','declined','left')),
  PRIMARY KEY(call_id,user_id)
);
CREATE TABLE IF NOT EXISTS devices (token text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users);
CREATE TABLE IF NOT EXISTS reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reporter uuid NOT NULL REFERENCES users,
  target uuid REFERENCES users, message_id uuid REFERENCES messages, reason text NOT NULL,
  created timestamptz NOT NULL DEFAULT now(), resolved boolean NOT NULL DEFAULT false,
  CHECK(target IS NOT NULL OR message_id IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS products (
  id text PRIMARY KEY, celebrity_id uuid UNIQUE REFERENCES users,
  amount_paise integer NOT NULL CHECK(amount_paise > 0),
  razorpay_plan text UNIQUE, play_product text UNIQUE, enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS purchases (
  provider text NOT NULL CHECK(provider IN ('razorpay','play')),
  reference text NOT NULL, user_id uuid NOT NULL REFERENCES users,
  product_id text NOT NULL REFERENCES products, starts timestamptz, ends timestamptz,
  active boolean NOT NULL DEFAULT false, pending_until timestamptz,
  provider_version timestamptz, next_cycle timestamptz, revoked boolean NOT NULL DEFAULT false,
  PRIMARY KEY(provider,reference)
);
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS next_cycle timestamptz;
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS revoked boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS purchase_access ON purchases(user_id,product_id,ends);
CREATE TABLE IF NOT EXISTS webhook_events (
  provider text NOT NULL, event_id text NOT NULL, PRIMARY KEY(provider,event_id)
);
CREATE TABLE IF NOT EXISTS slots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), celebrity_id uuid NOT NULL REFERENCES users,
  starts timestamptz NOT NULL, UNIQUE(celebrity_id,starts)
);
CREATE TABLE IF NOT EXISTS bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slot_id uuid NOT NULL REFERENCES slots,
  user_id uuid NOT NULL REFERENCES users, product_id text NOT NULL REFERENCES products,
  cycle_start timestamptz NOT NULL, provider text NOT NULL, purchase_reference text NOT NULL,
  video boolean NOT NULL, cancelled boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX IF NOT EXISTS slot_booking ON bookings(slot_id) WHERE NOT cancelled;
CREATE UNIQUE INDEX IF NOT EXISTS cycle_booking ON bookings(user_id,product_id,provider,purchase_reference,cycle_start) WHERE NOT cancelled;
CREATE TABLE IF NOT EXISTS events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner uuid NOT NULL REFERENCES users,
  title text NOT NULL, description text NOT NULL, organizer text NOT NULL,
  online boolean NOT NULL, city text, venue text, location geography(Point,4326),
  capacity integer NOT NULL CHECK(capacity>0), starts timestamptz NOT NULL, ends timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','cancelled')),
  CHECK(ends>starts), CHECK(NOT online OR capacity<=50)
);
CREATE INDEX IF NOT EXISTS event_location ON events USING gist(location);
CREATE TABLE IF NOT EXISTS rsvps (
  event_id uuid REFERENCES events, user_id uuid REFERENCES users, PRIMARY KEY(event_id,user_id)
);
