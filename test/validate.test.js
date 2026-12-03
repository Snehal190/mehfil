import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { validateWorkbook } from '../server/validate.js';
import { buildWorkbook } from '../server/template.js';

const has = (arr, re) => arr.some((x) => re.test(x));

test('template file is valid', async () => {
  const v = await validateWorkbook(await buildWorkbook(), 't.xlsx');
  assert.equal(v.ok, true, v.errors.join('; '));
  assert.equal(v.guests[0].vip, true);
  assert.equal(v.event.capacity, 60);
});

test('V1/V2 missing sheets', async () => {
  const v1 = await validateWorkbook(await buildWorkbook({ omit: ['guests'] }), 'x.xlsx');
  assert.ok(has(v1.errors, /guest sheet is missing/i));
  const v2 = await validateWorkbook(await buildWorkbook({ omit: ['event'] }), 'x.xlsx');
  assert.ok(has(v2.errors, /event sheet is missing/i));
  assert.equal(v2.hostEmailUsable, false); // V5 knock-on: error must show on screen
});

test('V3 empty guest list', async () => {
  const v = await validateWorkbook(await buildWorkbook({ guests: [] }), 'x.xlsx');
  assert.ok(has(v.errors, /Guest list is empty/));
});

test('V4/V6/V7/V8/V9/V10 report ALL guest problems at once', async () => {
  const v = await validateWorkbook(await buildWorkbook({
    guests: [
      ['G001', 'A', '', 'Yes'], ['G002', 'B', 'neha@', 'No'], ['G002', 'C', 'c@example.com', 'No'],
      ['G004', 'D', 'neha.example.com', 'TRUE'], ['', 'E', 'e@example.com', 'No'],
      ['G006', 'F', 'same@example.com', 'yes '], ['G007', '', 'SAME@example.com', 'NO'], ['G012', 'H', '  ', 'No'],
    ],
  }), 'x.xlsx');
  assert.equal(v.ok, false);
  assert.ok(has(v.errors, /G001, G012 have no email/));
  assert.ok(has(v.errors, /Badly formatted email for G002.*G004/));
  assert.ok(has(v.errors, /Duplicate guest_id: G002/));
  assert.ok(has(v.errors, /same email.*same@example.com \(G006, G007\)/));
  assert.ok(has(v.errors, /no guest_id/));
  assert.ok(has(v.errors, /vip must be Yes or No for G004/));
  assert.ok(!has(v.errors, /G006.*vip|vip.*G006/)); // "yes " normalised
  assert.ok(has(v.warnings, /No name for G007/)); // V22
});

test('V5/V11/V12/V15 event field problems', async () => {
  const v = await validateWorkbook(await buildWorkbook({ event: ['', 'Dinner', 'sixty', 'host@', 0, -5] }), 'x.xlsx');
  assert.ok(has(v.errors, /event_id is blank/));
  assert.ok(has(v.errors, /host_email .* not a valid/));
  assert.ok(has(v.errors, /venue_capacity/));
  assert.ok(has(v.errors, /reminder_gap_minutes/));
  assert.ok(has(v.errors, /rsvp_window_minutes/));
  assert.equal(v.hostEmailUsable, false);
  const d = await validateWorkbook(await buildWorkbook({ event: ['EV-1', 'D', 12.5, 'h@example.com', 15, 45] }), 'x.xlsx');
  assert.ok(has(d.errors, /venue_capacity/));
});

test('V13/V14 warn but run; V21 more guests than seats is valid', async () => {
  const v = await validateWorkbook(await buildWorkbook({ event: ['EV-1', 'D', 1, 'h@example.com', 160, 150], guests: [['G1', 'a', 'a@example.com', 'No'], ['G2', 'b', 'b@example.com', 'No']] }), 'x.xlsx');
  assert.equal(v.ok, true);
  assert.ok(has(v.warnings, /no reminder will go out/));
  assert.ok(has(v.warnings, /longer than the 2 hours/));
  assert.ok(has(v.warnings, /may be waitlisted/));
});

test('V16 two event rows', async () => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await buildWorkbook());
  wb.getWorksheet('Event').addRow(['EV-02', 'X', 10, 'h@example.com', 5, 10]);
  const v = await validateWorkbook(Buffer.from(await wb.xlsx.writeBuffer()), 'x.xlsx');
  assert.ok(has(v.errors, /exactly one/));
});

test('V17/V18 headers matched by name, reordered, extra columns and sheets ignored', async () => {
  const wb = new ExcelJS.Workbook();
  const g = wb.addWorksheet('People');
  g.addRow(['Email', 'VIP', 'Notes', 'Guest ID', 'Name']);
  g.addRow(['  Neha.Joshi@Example.com ', 'yes', 'x', 'G001', 'Neha']);
  const e = wb.addWorksheet('Details');
  e.addRow(['host_email', 'event_id', 'event_name', 'venue_capacity', 'reminder_gap_minutes', 'rsvp_window_minutes']);
  e.addRow(['host@example.com', 'EV-01', 'Dinner', 60, 15, 45]);
  wb.addWorksheet('Scratch').addRow(['whatever']);
  const v = await validateWorkbook(Buffer.from(await wb.xlsx.writeBuffer()), 'x.xlsx');
  assert.equal(v.ok, true, v.errors.join('; '));
  assert.equal(v.guests[0].email, 'neha.joshi@example.com'); // V19
});

test('V17 missing required column', async () => {
  const wb = new ExcelJS.Workbook();
  const g = wb.addWorksheet('Guests'); g.addRow(['guest_id', 'name', 'vip']); g.addRow(['G1', 'a', 'No']);
  const e = wb.addWorksheet('Event'); e.addRow(['event_id', 'event_name', 'venue_capacity', 'host_email', 'reminder_gap_minutes', 'rsvp_window_minutes']); e.addRow(['EV', 'D', 5, 'h@example.com', 5, 10]);
  const v = await validateWorkbook(Buffer.from(await wb.xlsx.writeBuffer()), 'x.xlsx');
  assert.ok(has(v.errors, /missing column\(s\): email/));
});

test('V20 wrong type and corrupt file', async () => {
  const a = await validateWorkbook(Buffer.from('a,b'), 'guests.csv');
  assert.ok(has(a.errors, /not an .xlsx/));
  const b = await validateWorkbook(Buffer.from('garbage'), 'guests.xlsx');
  assert.ok(has(b.errors, /could not be read|password/));
});

// The EV-02 validation pack: every V file must be rejected, every W file accepted.
import fs from 'node:fs';
test('EV-02 validation pack: 16 bad files rejected, 3 warning files accepted', async () => {
  const dir = new URL('./fixtures/ev02/', import.meta.url);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.xlsx')).sort();
  assert.equal(files.length, 19);
  const wrong = [];
  for (const f of files) {
    const v = await validateWorkbook(fs.readFileSync(new URL(f, dir)), f);
    if (v.ok !== f.startsWith('W')) wrong.push(`${f}: ${v.ok ? 'accepted' : 'rejected'} ${v.errors.join('; ')}`);
    if (!v.ok && v.errors.length === 0) wrong.push(`${f}: rejected without a reason`);
  }
  const v16 = await validateWorkbook(fs.readFileSync(new URL('V16_multiple_errors.xlsx', dir)), 'V16.xlsx');
  assert.ok(v16.errors.length >= 4, 'all problems are reported at once');
  assert.deepEqual(wrong, []);
});

test('no capacity in the sheet -> default 60 with a warning; 0, negative, text still rejected', async () => {
  const blank = await validateWorkbook(await buildWorkbook({ event: ['EV-1', 'D', '', 'h@example.com', 15, 45] }), 'x.xlsx');
  assert.equal(blank.ok, true, blank.errors.join('; '));
  assert.equal(blank.event.capacity, 60);
  assert.ok(has(blank.warnings, /default of 60 seats/));
  const wb = new ExcelJS.Workbook();
  const g = wb.addWorksheet('Guests'); g.addRow(['guest_id', 'name', 'email', 'vip']); g.addRow(['G1', 'a', 'a@example.com', 'No']);
  const e = wb.addWorksheet('Event'); e.addRow(['event_id', 'event_name', 'host_email', 'reminder_gap_minutes', 'rsvp_window_minutes']); e.addRow(['EV', 'D', 'h@example.com', 5, 10]);
  const noCol = await validateWorkbook(Buffer.from(await wb.xlsx.writeBuffer()), 'x.xlsx');
  assert.equal(noCol.ok, true, noCol.errors.join('; '));
  assert.equal(noCol.event.capacity, 60);
  for (const bad of [0, -5, 'sixty', 12.5]) {
    const v = await validateWorkbook(await buildWorkbook({ event: ['EV-1', 'D', bad, 'h@example.com', 15, 45] }), 'x.xlsx');
    assert.ok(has(v.errors, /venue_capacity/), `capacity ${bad} should be rejected`);
  }
});

test('no reminder gap / RSVP window in the sheet -> defaults 5 and 30 minutes; bad values still rejected', async () => {
  const blank = await validateWorkbook(await buildWorkbook({ event: ['EV-1', 'D', 20, 'h@example.com', '', ''] }), 'x.xlsx');
  assert.equal(blank.ok, true, blank.errors.join('; '));
  assert.equal(blank.event.gap, 5);
  assert.equal(blank.event.window, 30);
  assert.ok(has(blank.warnings, /every 5 minutes/));
  assert.ok(has(blank.warnings, /after 30 minutes/));
  const wb = new ExcelJS.Workbook();
  const g = wb.addWorksheet('Guests'); g.addRow(['guest_id', 'name', 'email', 'vip']); g.addRow(['G1', 'a', 'a@example.com', 'No']);
  const e = wb.addWorksheet('Event'); e.addRow(['event_id', 'event_name', 'host_email']); e.addRow(['EV', 'D', 'h@example.com']);
  const onlyBasics = await validateWorkbook(Buffer.from(await wb.xlsx.writeBuffer()), 'x.xlsx');
  assert.equal(onlyBasics.ok, true, onlyBasics.errors.join('; '));
  assert.deepEqual([onlyBasics.event.capacity, onlyBasics.event.gap, onlyBasics.event.window], [60, 5, 30]);
  for (const bad of [0, -45, 'soon']) {
    const v = await validateWorkbook(await buildWorkbook({ event: ['EV-1', 'D', 20, 'h@example.com', 15, bad] }), 'x.xlsx');
    assert.ok(has(v.errors, /rsvp_window_minutes/), `window ${bad} should be rejected`);
  }
});
