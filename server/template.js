// Builds the upload template (and the sample files) in the same shape as the
// agency's template: a Guests sheet and an Event sheet.
import ExcelJS from 'exceljs';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { GUEST_COLS, EVENT_COLS } from './validate.js';

const HEAD = { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF264535' } } };

export async function buildWorkbook({ guests = [['G001', 'Neha Joshi', 'neha.joshi@example.com', 'Yes']], event = ['EV-01', 'Annual Client Dinner', 60, 'host@example.com', 15, 45], omit = [] } = {}) {
  const wb = new ExcelJS.Workbook();
  if (!omit.includes('guests')) {
    const ws = wb.addWorksheet('Guests');
    ws.addRow(GUEST_COLS);
    guests.forEach((g) => ws.addRow(g));
    ws.getRow(1).eachCell((c) => Object.assign(c, HEAD));
    ws.columns.forEach((c, i) => { c.width = [12, 24, 34, 8][i]; });
  }
  if (!omit.includes('event')) {
    const ws = wb.addWorksheet('Event');
    ws.addRow(EVENT_COLS);
    if (event) ws.addRow(event);
    ws.getRow(1).eachCell((c) => Object.assign(c, HEAD));
    ws.columns.forEach((c, i) => { c.width = [10, 26, 16, 26, 22, 22][i]; });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const FIRST = ['Neha', 'Raj', 'Aarti', 'Vikram', 'Priya', 'Sameer', 'Anjali', 'Rohan', 'Kavya', 'Arjun', 'Meera', 'Siddharth', 'Pooja', 'Karan', 'Isha', 'Nikhil', 'Sneha', 'Aditya', 'Riya', 'Varun'];
const LAST = ['Joshi', 'Kulkarni', 'Deshpande', 'Patil', 'Shah', 'Mehta', 'Iyer', 'Nair', 'Gokhale', 'Rao'];

export function sampleGuests(n = 20) {
  return Array.from({ length: n }, (_, i) => {
    const first = FIRST[i % FIRST.length];
    const last = LAST[(i * 3) % LAST.length];
    return [`G${String(i + 1).padStart(3, '0')}`, `${first} ${last}`, `${first}.${last}${i >= FIRST.length ? i : ''}@example.com`.toLowerCase(), i % 6 === 0 ? 'Yes' : 'No'];
  });
}

// `npm run template` writes the template and demo files to samples/
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  fs.mkdirSync('samples', { recursive: true });
  fs.writeFileSync('samples/guest_template.xlsx', await buildWorkbook());
  fs.writeFileSync('samples/demo_20_guests_capacity_12.xlsx', await buildWorkbook({ guests: sampleGuests(20), event: ['EV-01', 'Annual Client Dinner', 12, 'host@example.com', 15, 45] }));
  fs.writeFileSync('samples/broken_file.xlsx', await buildWorkbook({
    guests: [['G001', 'Neha Joshi', '', 'Yes'], ['G002', 'Raj Kulkarni', 'raj@', 'Y'], ['G002', '', 'aarti.example.com', 'No']],
    event: ['EV-02', 'Offsite', 0, 'host@example.com', 15, 45],
  }));
  console.log('Wrote samples/guest_template.xlsx, samples/demo_20_guests_capacity_12.xlsx, samples/broken_file.xlsx');
}
