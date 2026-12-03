// Shared database for Vercel. Vercel runs several short-lived copies of the app, each
// with its own /tmp, so a guest's reply link could reach a copy that never saw the
// upload. Here every copy shares one SQLite file kept in a private Vercel Blob store:
//   - before handling a request, download the file if someone else changed it
//   - after a request that changed anything, upload a consistent snapshot
// Requests in one copy run one at a time (a simple lock), and uploads are conditional
// on the version we started from (ETag), so two copies can't silently overwrite each other.
import fs from 'node:fs';
import { head, get, put, BlobNotFoundError } from '@vercel/blob';
import { currentDbFile, closeDb, openDb, getDb, totalChanges } from './db.js';

const PATHNAME = 'mehfil/rsvp.db';
export const blobEnabled = () => Boolean(process.env.VERCEL && process.env.BLOB_READ_WRITE_TOKEN);

let etag = null;     // version of the shared file our local copy matches
let baseline = 0;    // total_changes() when we last matched the shared file

async function remoteHead() {
  try { return await head(PATHNAME); } catch (e) { if (e instanceof BlobNotFoundError) return null; throw e; }
}

// Download the shared file if it is newer than ours. Returns false when there is none yet.
export async function pull() {
  if (!blobEnabled()) return true;
  const h = await remoteHead();
  if (!h) return false;
  if (h.etag === etag) return true;
  const res = await get(PATHNAME, { access: 'private', useCache: false });
  if (!res) return false;
  const buf = Buffer.from(await new Response(res.stream).arrayBuffer());
  const file = currentDbFile();
  closeDb();
  for (const f of [file, `${file}-wal`, `${file}-shm`]) { try { fs.unlinkSync(f); } catch { /* not there */ } }
  fs.writeFileSync(file, buf);
  openDb(file);
  etag = h.etag;
  baseline = totalChanges();
  return true;
}

// Upload a snapshot if this request changed anything.
export async function push({ force = false } = {}) {
  if (!blobEnabled()) return;
  if (!force && totalChanges() === baseline) return;
  const snap = `${currentDbFile()}.snapshot`;
  try { fs.unlinkSync(snap); } catch { /* not there */ }
  getDb().exec(`VACUUM INTO '${snap.replace(/'/g, "''")}'`);
  const body = fs.readFileSync(snap);
  try {
    const r = await put(PATHNAME, body, {
      access: 'private', addRandomSuffix: false, contentType: 'application/octet-stream',
      ...(etag ? { ifMatch: etag } : { allowOverwrite: true }),
    });
    etag = r.etag || (await remoteHead())?.etag || null;
    baseline = totalChanges();
  } catch (e) {
    // Another copy saved first: take theirs so we don't overwrite it. Rare at this traffic.
    console.warn('[dbsync] save conflict, reloading the shared copy:', e.message);
    etag = null;
    await pull();
  }
}

// One request at a time per copy, so a download never swaps the file mid-request.
let chain = Promise.resolve();
export function acquire() {
  let release;
  const next = new Promise((r) => { release = r; });
  const wait = chain;
  chain = chain.then(() => next);
  return wait.then(() => {
    const timer = setTimeout(release, 55_000); // never hold the lock forever
    return () => { clearTimeout(timer); release(); };
  });
}
