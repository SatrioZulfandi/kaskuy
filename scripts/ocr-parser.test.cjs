const assert = require('node:assert/strict');
const { test } = require('node:test');

async function parseBoth(text) {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  return {
    baseline: parseReceipt(text, { corrections: false }),
    corrected: parseReceipt(text),
  };
}

test('both modes extract identical values from clear labeled text', async () => {
  const { baseline, corrected } = await parseBoth([
    'INDOMARET', '18/11/2024', 'TOTAL BELANJA:', 'Rp 23.500,00',
    'TUNAI: 50.000', 'KE MBALI: 26.500',
  ].join('\n'));

  assert.deepEqual(baseline, corrected);
  assert.equal(baseline.merchant, 'Indomaret');
  assert.equal(baseline.date, '2024-11-18');
  assert.equal(baseline.total, 23500);
  assert.equal(baseline.tunai, 50000);
  assert.equal(baseline.kembali, 26500);
  assert.equal(baseline.arithmeticOk, true);
});

test('only corrected mode repairs a misspelled merchant and confusable amount digits', async () => {
  const { baseline, corrected } = await parseBoth('INDOMRET\n18/11/2024\nTOTAL 23.5O0');

  assert.equal(baseline.merchant, null);
  assert.equal(baseline.total, null);
  assert.deepEqual(baseline.amountCandidates, []);
  assert.equal(corrected.merchant, 'Indomaret');
  assert.equal(corrected.total, 23500);
  assert.equal(corrected.date, baseline.date);
});

test('only corrected mode infers a missing total from consistent amounts', async () => {
  const { baseline, corrected } = await parseBoth('ALFAMART\n23.500\nTUNAI 50.000\nKEMBALI 26.500');

  assert.equal(baseline.total, null);
  assert.equal(baseline.tunai, 50000);
  assert.equal(baseline.kembali, 26500);
  assert.equal(baseline.arithmeticOk, null);
  assert.equal(corrected.total, 23500);
  assert.equal(corrected.arithmeticOk, true);
});

test('only corrected mode suggests a solitary unlabeled amount for confirmation', async () => {
  const { baseline, corrected } = await parseBoth('ALFAMART\n18/11/2024\n27.500');

  assert.equal(baseline.total, null);
  assert.equal(corrected.total, 27500);
  assert.equal(corrected.confidence, 'low');
  assert.equal(corrected.needsConfirmation, true);
});

test('separated payment columns select the settlement near the end and keep zero or short change', async () => {
  for (const [cash, change] of [['Rp 23.500', '0'], ['23, 800', '300']]) {
    const { corrected } = await parseBoth([
      'ALFAMART', '18/11/2024', 'TOTAL ITEM 3', 'TOTAL BELANJA', 'IUNAI', '2',
      'KENBALIAN', 'PPN ( 2.328)', '8.500', '15.000', '23, 500', cash, change,
    ].join('\n'));
    assert.equal(corrected.total, 23500);
    assert.equal(corrected.tunai, 23500 + Number(change));
    assert.equal(corrected.kembali, Number(change));
    assert.equal(corrected.arithmeticOk, true);
    assert.equal(corrected.needsConfirmation, true);
  }
});

test('savings and tax stay outside the cash settlement and missing change stays empty', async () => {
  const { corrected } = await parseBoth([
    'INDOMARET', 'HARGA JUAL', 'TOTAL', 'TUNAI', 'ANDA HEMAT', 'PPN: DPP=7.658 PPN=842',
    '3.100', '(1.000)', '8.500', '8.500', '8.500', '1.000',
  ].join('\n'));
  assert.equal(corrected.total, 8500);
  assert.equal(corrected.tunai, 8500);
  assert.equal(corrected.kembali, null);
  assert.equal(corrected.arithmeticOk, null);
});

test('cashless and mixed tenders preserve the total without guessing the cash column', async () => {
  const cashless = await parseBoth('TOTAL BELANJA\nSHOPEEPAY\nKEMBALI\n6.000\n6.000\n0');
  const mixed = await parseBoth('TOTAL BELANJA\nQRIS\nTUNAI\nKEMBALI\n6.000\n3.500\n2.500\n0');

  for (const { corrected } of [cashless, mixed]) {
    assert.equal(corrected.total, 6000);
    assert.equal(corrected.tunai, null);
    assert.equal(corrected.kembali, 0);
    assert.equal(corrected.arithmeticOk, null);
    assert.equal(corrected.needsConfirmation, true);
  }
});

test('unlabeled prices, tax, and pre-discount subtotal cannot fabricate a payment', async () => {
  const { corrected } = await parseBoth([
    'INDOMARET', 'SUBTOTAL 20.000', 'TOTAL ITEM 4', 'PPN 1.980', '-2.000', '8.000', '10.000', '2.000',
  ].join('\n'));
  assert.equal(corrected.total, null);
  assert.equal(corrected.tunai, null);
  assert.equal(corrected.kembali, null);
  assert.equal(corrected.needsConfirmation, true);
});

test('a labeled total accepts standard rupiah punctuation and a trailing tax-class suffix', async () => {
  const { corrected } = await parseBoth('INDOMARET\nTOTAL PEMBAYARAN Rp 21 . 500,- A\nTUNAI 25.000\nKEMBALI 3.500');
  assert.equal(corrected.total, 21500);
  assert.equal(corrected.tunai, 25000);
  assert.equal(corrected.kembali, 3500);
  assert.equal(corrected.arithmeticOk, true);
});

test('reconstructed payment rows recover a mixed payment without guessing cash order', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const raw = 'ALFAMART\nTOTAL BELANJA\nQRIS\nTUNAI\nKEMBALI\n6.000\n3.500\n2.500\n0';
  const reconstructedLines = ['TOTAL BELANJA 6.000', 'QRIS 3.500', 'TUNAI 2.500', 'KEMBALI 0'];
  assert.equal(parseReceipt(raw).tunai, null);
  const corrected = parseReceipt(raw, { reconstructedLines });
  assert.deepEqual([corrected.total, corrected.tunai, corrected.kembali], [6000, 2500, 0]);
  assert.equal(corrected.arithmeticOk, null);
  assert.deepEqual(parseReceipt(raw, { corrections: false, reconstructedLines }), parseReceipt(raw, { corrections: false }));
});

test('mismatched isolated layout amounts do not replace a reconciled cash settlement', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const raw = 'ALFAMART\nTOTAL 12.000\nTUNAI 20.000\nKEMBALI 8.000';
  assert.deepEqual(parseReceipt(raw, { reconstructedLines: ['TOTAL 21.000'] }), parseReceipt(raw));
});

test('receipt date near the transaction time takes precedence over the version date', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const raw = 'ALFAMART\nTgl. 17-06- 2020 12:30 V.2020.3.2';
  assert.equal(parseReceipt(raw, { reconstructedLines: ['Tgl. 17-06-2020 12:30'] }).date, '2020-06-17');
  assert.equal(parseReceipt('INDOMARET\n17,11.24-14:41', { reconstructedLines: ['INDOMARET', '17,11.24-14:41'] }).date, '2024-11-17');
});

test('payment arithmetic can complete a clipped total when its printed digits match', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const reconstructedLines = ['TOTAL BELANJA 31, 40', 'TUNAI 50.000', 'KEMBALIAN 18.600'];
  const corrected = parseReceipt('ALFAMART', { reconstructedLines });
  assert.deepEqual([corrected.total, corrected.tunai, corrected.kembali], [31400, 50000, 18600]);
  assert.equal(corrected.needsConfirmation, true);
});

test('a printed change label and a fully paid electronic total can establish zero', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const layout = ['TOTAL BELANJA 25.000', 'VOUCHER 25.000'];
  assert.equal(parseReceipt('ALFAMART', { reconstructedLines: layout }).kembali, null);
  const result = parseReceipt('ALFAMART', { reconstructedLines: [...layout, 'KEMBALIAN'] });
  assert.equal(result.kembali, 0);
  assert.equal(result.tunai, null);
  assert.equal(result.needsConfirmation, true);
});

test('cash change excludes an explicitly allocated top-up and can confirm the item total', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const reconstructedLines = ['TOTAL ITEM 2 31.700', 'TUNAI 40.000', 'TOP UP KEMBALIAN DOMPET 300', 'KEMBALIAN 8, 00'];
  const corrected = parseReceipt('ALFAMART', { reconstructedLines });
  assert.deepEqual([corrected.total, corrected.tunai, corrected.kembali], [31700, 40000, 8000]);
  assert.equal(corrected.arithmeticOk, true);
  assert.equal(corrected.needsConfirmation, true);
});

test('a column of shortened thousands groups cannot validate a fabricated low-value payment', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const reconstructedLines = ['TOTAL 16, 00', 'TUNAI 50, 00', 'KEMBALI 34, 00'];
  const corrected = parseReceipt('INDOMARET\n06/03/2024', { reconstructedLines });
  assert.deepEqual([corrected.total, corrected.tunai, corrected.kembali], [null, null, null]);
  assert.equal(corrected.needsConfirmation, true);
});

test('sale and total rows corroborate clipped payment labels', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const reconstructedLines = ['HAFA JUAL: 15.400', 'T0TAL: 15.400', 'UNAI: 20.000', 'KENBALI: 4.600'];
  const corrected = parseReceipt('INDOMARET', { reconstructedLines });
  assert.deepEqual([corrected.total, corrected.tunai, corrected.kembali], [15400, 20000, 4600]);
  assert.equal(corrected.needsConfirmation, true);
});

test('an independent item total and discount can restore a missing leading digit', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const reconstructedLines = ['TOTAL ITEM 2 23.500', 'TOTAL DISC 2.000', 'TOTAL BELANJA 1.500'];
  const corrected = parseReceipt('ALFAMART', { reconstructedLines });
  assert.equal(corrected.total, 21500);
  assert.equal(corrected.needsConfirmation, true);
});

test('promotional voucher footers after receipt timestamp do not block clipped cash reconciliation', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const reconstructedLines = [
    'otal Belan ja 18.900',
    'unai 20.000',
    'enbalian 1.100',
    'gl. 04-11-2024 20:07:32 V.2024.9.0',
    'A-POIN ANDA 7593',
    'Voucher Rp 4.000',
  ];
  const corrected = parseReceipt('ALFAMART', { reconstructedLines });
  assert.deepEqual([corrected.total, corrected.tunai, corrected.kembali], [18900, 20000, 1100]);
  assert.equal(corrected.needsConfirmation, true);
});

test('item-level arithmetic repairs right-column digit defects without chaining two clipped fields', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const singleDefect = [
    'RAJA BRS 5KG 1 69,5)0 69,503',
    'SQ CSH 58G 1 18,100 18,10)',
    'Disc. -8,100',
    'Total Item 2 87, 60!',
    'Total Disc. 8, 103',
    'Total Belanja 79,503',
    'Tunai 100,00)',
    '(enbal ian 20,503',
  ];
  const fixedSingle = parseReceipt('ALFAMART', { reconstructedLines: singleDefect });
  assert.deepEqual([fixedSingle.total, fixedSingle.tunai, fixedSingle.kembali], [79500, 100000, 20500]);
  assert.equal(fixedSingle.needsConfirmation, true);

  const doubleClipped = [
    'ITEM A 2 3,200 6,400',
    'ITEM B 1 200 200',
    'Total Item 2 6,60',
    'Tunai 10, 00',
    'Kembalian 3,401',
  ];
  const refusedDouble = parseReceipt('ALFAMART', { reconstructedLines: doubleClipped });
  assert.equal(refusedDouble.total, null);
  assert.equal(refusedDouble.tunai, null);
});

test('receipt items preserve the product name and printed unit and line prices before the summary', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const reconstructedLines = [
    'ALFAMART',
    'JL. MELATI 12.345',
    'SUSU UHT 2 7,500 15, 000 A',
    'ROTI TAWAR 4X15',
    '1 12.000',
    '12.000',
    'SC. 1.000',
    'PPN 2.000',
    'btal lten 3 27,000',
    'otal Disc. 1.000',
    'TOTAL BELANJA 26.000',
    'PROMO KEMASAN 4.500',
  ];
  const result = parseReceipt('ALFAMART\nTOTAL BELANJA 26.000', { reconstructedLines });

  assert.equal(result.total, 26000);
  assert.deepEqual(result.items, [
    { name: 'SUSU UHT', qty: 2, price: 7500, total: 15000, needsConfirmation: false },
    { name: 'ROTI TAWAR 4X15', qty: 1, price: 12000, total: 12000, needsConfirmation: false },
  ]);
});

test('receipt items flag clipped and inconsistent amounts and allow a subtotal-only line', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const result = parseReceipt([
    'ALFAMIDI',
    'SUSU UHT 2 7.500 15,OO',
    'TEH BOTOL 2 3.000 5.000',
    'ROTI TAWAR Rp 12.000',
    'TOTAL BELANJA 32.000',
  ].join('\n'));

  assert.deepEqual(result.items, [
    { name: 'SUSU UHT', qty: 2, price: 7500, total: null, needsConfirmation: true },
    { name: 'TEH BOTOL', qty: 2, price: 3000, total: 5000, needsConfirmation: true },
    { name: 'ROTI TAWAR', qty: null, price: null, total: 12000, needsConfirmation: false },
  ]);
});

test('receipt items can recover corroborated rows in out-of-order raw OCR text', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const text = [
    'INDOMARET',
    'TOTAL BELANJA 8.000',
    'MINUMAN JERUK',
    '2',
    '4.000',
    '8.000',
    'SALDO POIN 2.000',
  ].join('\n');
  assert.deepEqual(parseReceipt(text).items, [
    { name: 'MINUMAN JERUK', qty: 2, price: 4000, total: 8000, needsConfirmation: false },
  ]);
  assert.deepEqual(parseReceipt(text, { corrections: false }).items, []);
});

test('the product dictionary corrects AUA in raw and reconstructed receipt rows', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const lines = ['INDOMARET', 'AUA 600ML 2 3.500 7.000', 'TOTAL 7.000'];
  for (const result of [
    parseReceipt(lines.join('\n')),
    parseReceipt('INDOMARET\nTOTAL 7.000', { reconstructedLines: lines }),
  ]) {
    assert.deepEqual(result.items, [
      { name: 'Aqua 600ml', qty: 2, price: 3500, total: 7000, needsConfirmation: false },
    ]);
    assert.equal(result.total, 7000);
  }
});

test('product correction handles multiple words and preserves well-read and unknown names', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const result = parseReceipt([
    'ALFAMART',
    'AQUA 1500ML 1 7.000 7.000',
    'P0CARI SWEAT 500ML 1 8.000 8.000',
    'ROTI TAWR 1 12.000 12.000',
    'XQJZP 1 3.000 3.000',
    'TOTAL 30.000',
  ].join('\n'));
  assert.deepEqual(result.items.map(({ name, nameSuggestions }) => [name, nameSuggestions]), [
    ['AQUA 1500ML', undefined],
    ['Pocari Sweat 500ml', undefined],
    ['Roti Tawar', undefined],
    ['XQJZP', undefined],
  ]);
});

test('equally close product names remain suggestions without overwriting the OCR name', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const { items } = parseReceipt('ALFAMIDI\nKOS 1 5.000 5.000\nTOTAL 5.000');
  assert.equal(items.length, 1);
  assert.equal(items[0].name, 'KOS');
  assert.deepEqual(new Set(items[0].nameSuggestions), new Set(['Kis', 'SOS']));
});

test('catalog names and verified receipt aliases are matched before generic product prefixes', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const cases = [
    ['AQUA AIR MNRL 600 ML', 'Aqua 600ml'],
    ['ABC KECAP MANIS 620ML', 'ABC Kecap Manis 620ml'],
    ['ABC KECAP MNIS 620ML', 'ABC Kecap Manis 620ml'],
    ['BERAS MAKNUSS 5KG', 'Beras Maknyuss 5kg'],
    ['POCARI SWEAT 500 ML', 'Pocari Sweat 500ml'],
    ['SUNCO MYK 2L', 'Sunco Minyak Goreng 2L'],
    ['YOU C ORG 500ML', 'You C1000 Orange Water 500ml'],
    ['MY ROTI SUSU58G', 'My Roti Susu 58g'],
    ['NSCF CRML 220ML.', 'Nescafé Caramel Macchiato 220ml'],
    ['INDOMIE RDG 91G', 'Indomie Mi Goreng Rendang 91g'],
    ['ULTRA CKT 250ML', 'Ultra Milk Cokelat 250ml'],
    ['ROSE TEPUNG BERAS500', 'Rose Brand Tepung Beras 500g'],
    ['INDOMLK KR.BNANA 180', 'Indomilk Seoul Banana 180ml'],
    ['FIESTA SSG RTG KRN60', 'Fiesta Ready to Go Sosis Spicy Korean 60g'],
    ['FIESTA BKSO AY BBQ60', 'Fiesta Ready to Go Bakso BBQ 60g'],
    ['MIZONE ACTIVE 500ML', 'Mizone Active 500ml'],
  ];
  for (const [printed, expected] of cases) {
    const result = parseReceipt('INDOMARET\n' + printed + ' 1 7.000 7.000\nTOTAL 7.000');
    assert.equal(result.items[0]?.name, expected);
    assert.equal(result.items[0]?.price, 7000);
  }
});

test('catalog matching respects a missing, different or multipack size', async () => {
  const { parseReceipt } = await import('../src/lib/parseReceipt.ts');
  const names = ['AQUA', 'AUA', 'AQUA AIR MNRL 1500ML', 'AQUA 6 X 600ML', 'MILO 1,5KG', 'POCARI SWEAT 900ML'];
  for (const name of names) {
    const { items } = parseReceipt('INDOMARET\n' + name + ' 1 5.000 5.000\nTOTAL 5.000');
    assert.equal(items[0]?.name, name === 'AUA' ? 'AQUA' : name);
  }
});
