import { test } from 'node:test';
import assert from 'node:assert/strict';

// Gmail configured but not signed in yet (or its sign-in failed): emails must be HELD.
process.env.SMTP_HOST = 'smtp.example.invalid';
process.env.SMTP_PASS = 'not-a-real-password';
process.env.MAIL_PROVIDER = 'smtp';
delete process.env.RESEND_API_KEY;
process.env.PARSER = 'rules';

const T = await import('../server/email/transport.js');
const { resetDbForTests, getDb } = await import('../server/db.js');
const E = await import('../server/engine.js');
const { validateWorkbook } = await import('../server/validate.js');
const { buildWorkbook } = await import('../server/template.js');

test('a configured but unsigned-in provider holds emails instead of marking them practice', async () => {
  assert.equal(T.mailMode(), 'pending');
  await assert.rejects(() => T.deliver({ to_addr: 'a@example.com', subject: 'x', body: 'y', message_id: '<m@x>' }), (e) => e.retryLater === true);

  resetDbForTests();
  const v = await validateWorkbook(await buildWorkbook({ guests: [['G001', 'A', 'a@example.com', 'No']], event: ['EV-01', 'D', 10, 'host@example.com', 5, 30] }), 'x.xlsx');
  E.createEvent(v, 'x.xlsx');
  await E.dispatch();
  const statuses = getDb().prepare(`SELECT status FROM messages WHERE direction = 'out'`).all().map((r) => r.status);
  assert.deepEqual(statuses, ['queued']); // still waiting to go, not 'practice', not 'failed'
});

test('practice mode only when no provider is configured at all', async () => {
  const saved = { h: process.env.SMTP_HOST, p: process.env.SMTP_PASS };
  delete process.env.SMTP_HOST; delete process.env.SMTP_PASS;
  try {
    assert.equal(T.mailMode(), 'mock');
  } finally {
    process.env.SMTP_HOST = saved.h; process.env.SMTP_PASS = saved.p;
  }
});
