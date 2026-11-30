const assert = require('node:assert/strict');
const test = require('node:test');

const parser = import('../src/lib/parseReceipt.ts');

test('recovers a date with missing separators when layout retains the transaction time', async () => {
  const { parseReceipt } = await parser;
  const raw = 'INDOMARET\n17 08 24-09:35/SAMPLE\nTOTAL 15000';
  const reconstructedLines = raw.split('\n');

  assert.equal(parseReceipt(raw).date, null);
  assert.equal(parseReceipt(raw, { corrections: false, reconstructedLines }).date, null);
  assert.equal(parseReceipt(raw, { reconstructedLines }).date, '2024-08-17');
});

test('requires a valid date and clock at the start of the line or after the date label', async () => {
  const { parseReceipt } = await parser;
  for (const line of [
    'ITEM 17 08 24-09:35',
    '17 08 24',
    '31 02 24 09:35',
    '17 08 24-25:35',
    '17 08 2409:35',
  ]) {
    assert.equal(parseReceipt(line, { reconstructedLines: [line] }).date, null);
  }

  const dated = 'Tanggal: 17 08 2024 09:35';
  assert.equal(parseReceipt(dated, { reconstructedLines: [dated] }).date, '2024-08-17');
});
test('store-owned footer context supplies a missing merchant without replacing a printed name', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const indomaret = ['KONTAKQJNDOMARET.C0.ID', 'BELANJA LEBIH MUDAH DI KLIKINDOMARE'];
  const alfamart = ['STRUK ANDA DIKIRIM KE APLIKASI ALFAGIFT'];
  assert.equal(parseReceipt('', { reconstructedLines: indomaret }).merchant, 'Indomaret');
  assert.equal(parseReceipt('', { reconstructedLines: alfamart }).merchant, 'Alfamart');
  assert.equal(parseReceipt('', { reconstructedLines: [...indomaret, ...alfamart] }).merchant, null);
  assert.equal(parseReceipt('Alfamidi', { reconstructedLines: alfamart }).merchant, 'Alfamidi');
});

test('corporate entity names and exclusive POS identifiers resolve missing store headers without altering baseline', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const alfamidiCorp = 'PT, MIOI UTANA INDONESIA TBK\nTOTAL 26.000';
  assert.equal(parseReceipt(alfamidiCorp, { corrections: false }).merchant, null);
  assert.equal(parseReceipt(alfamidiCorp).merchant, 'Alfamidi');

  assert.equal(parseReceipt('', { reconstructedLines: ['Bon BF25-632-120438V6 Kasir : ANI', 'SB MIDI REG L 1 500 500'] }).merchant, 'Alfamidi');
  assert.equal(parseReceipt('', { reconstructedLines: ['Bcn D72-403-1911Z7H3 Kasir : ANI', 'Merber : A-Menber'] }).merchant, 'Alfamart');
  assert.equal(parseReceipt('', { reconstructedLines: ['10.04.24-18:44/3.0.14/TQLT 99335/ANI/02', 'HARGA JUAL : 15,000'] }).merchant, 'Indomaret');
});

test('cross-validates single-digit dropped date components against Bon DDMM and TRXID timestamps', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const bonLines = ['Bon 0772-403-1911DT36 Kasir : DINA', 'Tgl, 1-1-2024 14:39:11 V.2024.9.4'];
  assert.equal(parseReceipt(bonLines.join('\n'), { reconstructedLines: bonLines }).date, '2024-11-19');

  const trxLines = ['1.10.21-12:43/2.1.96/TREH 14739/TARY/03', 'I, SAKU-POINKU-TRXID:TREH2110211243260103'];
  assert.equal(parseReceipt(trxLines.join('\n'), { reconstructedLines: trxLines }).date, '2021-10-21');
});
