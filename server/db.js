// SQLite persistence (Node's built-in node:sqlite). Every piece of per-guest
// state lives here so a restart mid-window never re-sends invites or a third
// reminder (case M9).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  event_code    TEXT,
  name          TEXT,
  capacity      INTEGER,
  host_email    TEXT,
  gap_minutes   INTEGER,
  window_minutes INTEGER,
  minute_ms     INTEGER NOT NULL DEFAULT 60000,
  status        TEXT NOT NULL,          -- rejected | running | closed
  file_name     TEXT,
  errors        TEXT NOT NULL DEFAULT '[]',
  warnings      TEXT NOT NULL DEFAULT '[]',
  started_at    INTEGER,
  closes_at     INTEGER,
  closed_at     INTEGER,
  report        TEXT,
  host_notes    TEXT NOT NULL DEFAULT '[]',
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS guests (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id        INTEGER NOT NULL REFERENCES events(id),
  guest_code      TEXT NOT NULL,
  name            TEXT,
  email           TEXT NOT NULL,
  vip             INTEGER NOT NULL DEFAULT 0,
  row_order       INTEGER NOT NULL,
  -- live state
  state           TEXT NOT NULL DEFAULT 'pending', -- pending | attending | declined | unclear | bounced
  party_size      INTEGER NOT NULL DEFAULT 0,
  count_confirmed INTEGER NOT NULL DEFAULT 1,
  dietary         TEXT NOT NULL DEFAULT '[]',     -- [{person, categories[], other}]
  committed_at    INTEGER,                        -- queue position timestamp
  last_reply_at   INTEGER,
  reply_count     INTEGER NOT NULL DEFAULT 0,
  auto_reply_only INTEGER NOT NULL DEFAULT 0,
  reminders_sent  INTEGER NOT NULL DEFAULT 0,
  invite_sent     INTEGER NOT NULL DEFAULT 0,
  clarify_sent    INTEGER NOT NULL DEFAULT 0,
  clarify_reason  TEXT,
  awaiting_clarify INTEGER NOT NULL DEFAULT 0,
  opted_out       INTEGER NOT NULL DEFAULT 0,      -- never email again
  no_reminders    INTEGER NOT NULL DEFAULT 0,      -- attending but "stop chasing me"
  bounced         INTEGER NOT NULL DEFAULT 0,
  do_not_email    INTEGER NOT NULL DEFAULT 0,      -- declined or opted out: never email again (T4)
  unclear_final   INTEGER NOT NULL DEFAULT 0,      -- still unclear after the one clarification (C3)
  notes           TEXT NOT NULL DEFAULT '[]',
  -- outcome at close
  final_status    TEXT,
  final_count     INTEGER,
  UNIQUE(event_id, guest_code)
);

-- Outbox pattern: state change + queued email commit in one transaction,
-- a dispatcher delivers. A crash can't double-send or lose an email.
CREATE TABLE IF NOT EXISTS messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id    INTEGER,
  guest_id    INTEGER,
  direction   TEXT NOT NULL,           -- out | in
  kind        TEXT NOT NULL,           -- invite reminder clarify ack confirm waitlist report escalation rejection | reply auto_reply bounce late unmatched host_reply
  to_addr     TEXT,
  from_addr   TEXT,
  subject     TEXT,
  body        TEXT,
  message_id  TEXT,
  in_reply_to TEXT,
  status      TEXT NOT NULL DEFAULT 'queued', -- queued | sent | failed | received
  error       TEXT,
  parsed      TEXT,
  dedupe_key  TEXT UNIQUE,
  created_at  INTEGER NOT NULL,
  sent_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_msg_event ON messages(event_id);
CREATE INDEX IF NOT EXISTS idx_msg_mid ON messages(message_id);
CREATE INDEX IF NOT EXISTS idx_guest_email ON guests(email);
`;

let db;
let dbFile;

export function openDb(file = dbFile || process.env.DB_FILE || 'data/rsvp.db') {
  if (db) return db;
  dbFile = file;
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  // Migrations for databases created by earlier versions.
  const cols = db.prepare('PRAGMA table_info(guests)').all().map((c) => c.name);
  if (!cols.includes('rsvp_token')) db.exec('ALTER TABLE guests ADD COLUMN rsvp_token TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_guest_token ON guests(rsvp_token)');
  const mcols = db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
  if (!mcols.includes('attempts')) db.exec('ALTER TABLE messages ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0');
  if (!mcols.includes('next_attempt_at')) db.exec('ALTER TABLE messages ADD COLUMN next_attempt_at INTEGER');
  if (!mcols.includes('provider_id')) db.exec('ALTER TABLE messages ADD COLUMN provider_id TEXT');
  if (!mcols.includes('html')) db.exec('ALTER TABLE messages ADD COLUMN html TEXT');
  const ecols = db.prepare('PRAGMA table_info(events)').all().map((c) => c.name);
  if (!ecols.includes('paused')) db.exec('ALTER TABLE events ADD COLUMN paused INTEGER NOT NULL DEFAULT 0');
  if (!ecols.includes('is_sample')) db.exec('ALTER TABLE events ADD COLUMN is_sample INTEGER NOT NULL DEFAULT 0');
  if (!ecols.includes('followup_seconds')) db.exec('ALTER TABLE events ADD COLUMN followup_seconds INTEGER');
  const gcols = db.prepare('PRAGMA table_info(guests)').all().map((c) => c.name);
  if (!gcols.includes('followup_at')) db.exec('ALTER TABLE guests ADD COLUMN followup_at INTEGER');
  if (!gcols.includes('followup_about')) db.exec('ALTER TABLE guests ADD COLUMN followup_about TEXT');
  if (!gcols.includes('clarify_sent_at')) db.exec('ALTER TABLE guests ADD COLUMN clarify_sent_at INTEGER');
  if (!gcols.includes('final_waitlisted')) db.exec('ALTER TABLE guests ADD COLUMN final_waitlisted INTEGER NOT NULL DEFAULT 0');
  if (!gcols.includes('acked_size')) db.exec('ALTER TABLE guests ADD COLUMN acked_size INTEGER');
  if (!gcols.includes('followup_question')) db.exec('ALTER TABLE guests ADD COLUMN followup_question TEXT');
  return db;
}

export function getDb() {
  return db || openDb();
}

export const currentDbFile = () => dbFile;

export function closeDb() {
  if (db) { try { db.close(); } catch { /* already closed */ } }
  db = undefined;
}

// Close and reopen (used when a newer copy of the database file was downloaded).
export function reopenDb() {
  closeDb();
  return openDb(dbFile);
}

// How many rows this connection has changed since it was opened.
export const totalChanges = () => getDb().prepare('SELECT total_changes() AS n').get().n;

export function resetDbForTests() {
  if (db) db.close();
  db = undefined;
  return openDb(':memory:');
}

export function tx(fn) {
  const d = getDb();
  d.exec('BEGIN IMMEDIATE');
  try {
    const r = fn(d);
    d.exec('COMMIT');
    return r;
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
}

export const J = {
  parse(s, fallback) {
    try { return s ? JSON.parse(s) : fallback; } catch { return fallback; }
  },
  str: (v) => JSON.stringify(v ?? null),
};
