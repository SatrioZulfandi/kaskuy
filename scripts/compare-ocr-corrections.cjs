const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { parseArgs } = require('node:util');
const { HEADERS, toCsvRow, validateResult } = require('./ocr-batch.cjs');
const { parseCsv, writeCsv } = require('./lib/ocr-csv.cjs');
const { scoreOcrBatch } = require('./score-ocr-batch.cjs');

const ROOT = path.resolve(__dirname, '..');
const FIELDS = ['merchant', 'date', 'total', 'tunai', 'kembali'];
const SPLITS = {
  dev: { manifest: 'development', truth: 'development', capture: 'layout-development', classification: 'diagnosis' },
  final: { manifest: 'final-holdout', truth: 'final', capture: 'layout-final-reevaluation', classification: 'diagnosis' },
  validation: { manifest: 'validation', truth: 'validation', capture: 'layout-validation', classification: 'diagnosis' },
  confirmation: { manifest: 'confirmation', truth: 'confirmation', capture: 'layout-confirmation', classification: 'out-of-tuning' },
  extension: { manifest: 'extension', truth: 'extension', capture: 'layout-extension', classification: 'out-of-tuning' },
};
const METHOD = {
  baseline: 'parseReceipt(rawText, { corrections: false })',
  corrected: 'parseReceipt(rawText, { reconstructedLines: reconstructReceiptLines({ blocks }) })',
  eligibility: 'Verified reference fields marked readable; OCR errors count as incorrect. Zero is eligible only when explicitly labelled readable.',
  receipt_exact_match: 'Every eligible reference field on a receipt must match; receipts without eligible fields are excluded.',
  ocr_calls_during_evaluation: 0,
  classification_note: 'Diagnosis sets were used for development or error analysis. Out-of-tuning describes declared parser-tuning history; it does not establish external representativeness or receipt independence.',
};
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function indexRows(rows, label) {
  assert.ok(rows.length > 0, `${label} kosong.`);
  const result = new Map();
  for (const row of rows) {
    assert.ok(typeof row.id === 'string' && row.id.trim() === row.id && row.id, `ID ${label} tidak valid.`);
    assert.ok(!result.has(row.id), `ID ganda pada ${label}: ${row.id}.`);
    result.set(row.id, row);
  }
  return result;
}

function sameIds(actual, expected, label) {
  assert.ok(actual.size === expected.size && [...expected.keys()].every((id) => actual.has(id)), `ID ${label} tidak lengkap atau berbeda dari manifest.`);
}

function receiptSummary(rows) {
  const eligible = rows.filter((row) => row.eligible_fields > 0);
  const baseline = eligible.filter((row) => row.baseline_receipt_exact).length;
  const corrected = eligible.filter((row) => row.corrected_receipt_exact).length;
  const pct = (value) => eligible.length ? Math.round(value / eligible.length * 10000) / 100 : null;
  return {
    eligible_receipts: eligible.length,
    excluded_receipts: rows.length - eligible.length,
    baseline_exact: baseline,
    corrected_exact: corrected,
    baseline_accuracy_pct: pct(baseline),
    corrected_accuracy_pct: pct(corrected),
    delta_percentage_points: pct(corrected - baseline),
    improved: eligible.filter((row) => !row.baseline_receipt_exact && row.corrected_receipt_exact).length,
    regressed: eligible.filter((row) => row.baseline_receipt_exact && !row.corrected_receipt_exact).length,
    both_correct: eligible.filter((row) => row.baseline_receipt_exact && row.corrected_receipt_exact).length,
    both_incorrect: eligible.filter((row) => !row.baseline_receipt_exact && !row.corrected_receipt_exact).length,
  };
}

async function compareOcrCorrections({ splits, output, inputs = {}, classifications = {}, rawRoot = path.join(ROOT, 'dataset/raw') }) {
  assert.ok(Array.isArray(splits) && splits.length && new Set(splits).size === splits.length, 'Pilih set unik melalui --splits.');
  assert.ok(output, 'Pilih folder keluaran baru melalui --output.');
  const outputDir = path.resolve(output);
  assert.ok(!fs.existsSync(outputDir), 'Folder keluaran sudah ada; pilih folder baru.');
  for (const split of splits) assert.ok(Object.hasOwn(SPLITS, split), `Set ${split} tidak dikenali.`);
  for (const split of [...Object.keys(inputs), ...Object.keys(classifications)]) assert.ok(splits.includes(split), `Opsi ${split} tidak termasuk set yang dipilih.`);
  const snapshots = new Map();
  const readFrozen = (file) => {
    const resolved = fs.realpathSync(file);
    const bytes = fs.readFileSync(resolved);
    const hash = sha256(bytes);
    if (snapshots.has(resolved)) assert.equal(hash, snapshots.get(resolved), `Sumber berubah: ${resolved}.`);
    snapshots.set(resolved, hash);
    return { bytes, sha256: hash, path: resolved };
  };
  const root = fs.realpathSync(rawRoot);
  const allIds = new Set();
  const allImages = new Set();
  const sources = [];
  const allReferences = [];

  // Freeze all labels, metadata and OCR captures before importing or executing a parser.
  for (const split of splits) {
    const defaults = SPLITS[split];
    const options = inputs[split] ?? {};
    const classification = classifications[split] ?? defaults.classification;
    assert.ok(['diagnosis', 'out-of-tuning'].includes(classification), `Klasifikasi ${split} tidak valid.`);
    const captureDir = path.resolve(options.captureDir ?? path.join(ROOT, 'dataset/results', defaults.capture));
    const manifest = readFrozen(options.manifestFile ?? path.join(ROOT, 'dataset/manifests', `${defaults.manifest}.csv`));
    const truth = readFrozen(options.truthFile ?? path.join(ROOT, 'dataset/ground-truth', `${defaults.truth}.verified.csv`));
    const capture = readFrozen(path.join(captureDir, 'capture.jsonl'));
    const metadataFile = readFrozen(path.join(captureDir, 'capture-info.json'));
    const metadata = JSON.parse(metadataFile.bytes.toString('utf8'));
    assert.equal(metadata.split, split, `Set metadata ${split} tidak cocok.`);
    assert.ok(typeof metadata.runId === 'string' && metadata.runId.startsWith(`${split}-`), `Run ID ${split} tidak cocok.`);
    assert.equal(metadata.manifestSha256, manifest.sha256, `Hash manifest ${split} berbeda sejak capture.`);
    const items = indexRows(parseCsv(manifest.bytes.toString('utf8')), `manifest ${split}`);
    const references = indexRows(parseCsv(truth.bytes.toString('utf8')), `acuan ${split}`);
    sameIds(references, items, `acuan ${split}`);
    const text = capture.bytes.toString('utf8');
    assert.ok(text.endsWith('\n'), `Capture ${split} memiliki baris terakhir yang tidak lengkap.`);
    const captures = indexRows(text.split(/\r?\n/).filter((line) => line.trim()).map((line) => JSON.parse(line)), `capture ${split}`);
    sameIds(captures, items, `capture ${split}`);
    assert.equal(metadata.imageCount, items.size, `Jumlah metadata ${split} berbeda dari manifest.`);
    for (const [id, item] of items) {
      assert.ok(id.startsWith(`${split}-`) && !allIds.has(id), `ID lintas set tidak valid atau ganda: ${id}.`);
      allIds.add(id);
      assert.ok(/^[a-f0-9]{64}$/.test(item.sha256) && !allImages.has(item.sha256), `Hash gambar tidak valid atau berulang lintas set: ${id}.`);
      allImages.add(item.sha256);
      assert.ok(typeof item.brand === 'string' && item.brand.trim(), `Merek ${id} kosong.`);
      assert.match(item.relative_path, /^dataset\/raw\/.+\.(?:jpe?g|png)$/i);
      const imageFile = fs.realpathSync(path.resolve(root, item.relative_path.slice('dataset/raw/'.length)));
      const relative = path.relative(root, imageFile);
      assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), `Foto ${id} di luar dataset/raw.`);
      assert.equal(readFrozen(imageFile).sha256, item.sha256, `Hash gambar ${id} berbeda dari manifest.`);
      const reference = references.get(id);
      assert.equal(reference.review_status, 'verified', `Acuan ${id} belum terverifikasi.`);
      const row = captures.get(id);
      assert.equal(row.sha256, item.sha256, `Hash capture ${id} berbeda dari manifest.`);
      assert.equal(row.relativePath, item.relative_path, `Lokasi capture ${id} berbeda dari manifest.`);
      assert.equal(row.brand, item.brand, `Merek capture ${id} berbeda dari manifest.`);
      assert.ok(Number.isSafeInteger(row.ocrMs) && row.ocrMs >= 0, `Waktu OCR ${id} tidak valid.`);
      assert.ok(row.status === 'ok' && typeof row.rawText === 'string' && Array.isArray(row.blocks)
        || row.status === 'error' && typeof row.error === 'string' && row.error.length, `Bentuk capture ${id} tidak valid.`);
    }
    allReferences.push(...references.values());
    sources.push({ split, classification, items, references, captures, metadata, manifest, truth, capture, metadataFile });
  }
  const parser = readFrozen(path.join(ROOT, 'src/lib/parseReceipt.ts'));
  const layout = readFrozen(path.join(ROOT, 'src/lib/reconstructReceiptLines.ts'));
  const readModule = (file) => import(`${pathToFileURL(file.path).href}?sha256=${file.sha256}`);
  const { parseReceipt } = await readModule(parser);
  const { reconstructReceiptLines } = await readModule(layout);
  const runId = `compare-${new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14)}-${randomBytes(4).toString('hex')}`;
  const rows = [];
  const jsonRows = [];
  for (const source of sources) {
    for (const [id, item] of source.items) {
      const captured = source.captures.get(id);
      const record = { runId, id, status: captured.status, ocrMs: captured.ocrMs,
        rawText: captured.rawText ?? null, baseline: null, corrected: null, error: captured.error ?? null };
      if (captured.status === 'ok') {
        record.reconstructedLines = reconstructReceiptLines({ blocks: captured.blocks });
        record.baseline = parseReceipt(captured.rawText, { corrections: false });
        record.corrected = parseReceipt(captured.rawText, { reconstructedLines: record.reconstructedLines });
      }
      const batchItem = { id, brand: item.brand, relativePath: item.relative_path, sha256: item.sha256 };
      assert.ok(validateResult(record, runId, new Map([[id, batchItem]])), `Keluaran ${id} tidak valid.`);
      const row = toCsvRow(batchItem, record);
      // Reuse the exact normalization and eligibility rules of the established scorer.
      const serialized = parseCsv(writeCsv(HEADERS, [row]));
      const reference = source.references.get(id);
      const fieldCount = FIELDS.filter((field) => reference[`${field}_status`] === 'readable').length;
      const scored = fieldCount ? scoreOcrBatch(serialized, [reference]).overall : null;
      // Validate reference shape even when a receipt has no readable field.
      if (!fieldCount) {
        for (const field of FIELDS) {
          assert.ok(['unreadable', 'not_applicable'].includes(reference[`${field}_status`]) && !reference[field]?.trim(), `Acuan ${id}.${field} tidak valid.`);
        }
      }
      const supplement = {
        split: source.split, classification: source.classification, source_run_id: source.metadata.runId,
        eligible_fields: fieldCount,
        baseline_correct_fields: scored?.all_fields.baseline_correct ?? 0,
        corrected_correct_fields: scored?.all_fields.corrected_correct ?? 0,
        baseline_receipt_exact: fieldCount > 0 && scored.all_fields.baseline_correct === fieldCount,
        corrected_receipt_exact: fieldCount > 0 && scored.all_fields.corrected_correct === fieldCount,
      };
      rows.push({ ...row, ...supplement });
      jsonRows.push({ ...record, ...supplement, imageSha256: item.sha256,
        paired_fields: scored?.by_field ?? null });
    }
  }
  const csvHeaders = [...HEADERS, 'split', 'classification', 'source_run_id', 'eligible_fields',
    'baseline_correct_fields', 'corrected_correct_fields', 'baseline_receipt_exact', 'corrected_receipt_exact'];
  const csv = writeCsv(csvHeaders, rows);
  const scoreRows = parseCsv(csv);
  const accuracy = scoreOcrBatch(scoreRows, allReferences);
  const summarize = (subset) => {
    const ids = new Set(subset.map((row) => row.id));
    return { ...scoreOcrBatch(scoreRows.filter((row) => ids.has(row.id)), allReferences.filter((row) => ids.has(row.id))),
      receipt_exact_match: receiptSummary(subset) };
  };
  accuracy.receipt_exact_match = receiptSummary(rows);
  accuracy.by_split = Object.fromEntries(splits.map((split) => [split, summarize(rows.filter((row) => row.split === split))]));
  accuracy.by_classification = Object.fromEntries([...new Set(rows.map((row) => row.classification))]
    .map((classification) => [classification, summarize(rows.filter((row) => row.classification === classification))]));
  accuracy.method = METHOD;
  for (const [file, hash] of snapshots) assert.equal(sha256(fs.readFileSync(file)), hash, `Sumber berubah sebelum hasil disimpan: ${file}.`);
  const provenance = {
    runId, mode: 'correction-comparison', evaluatedAt: new Date().toISOString(),
    parserSha256: parser.sha256, layoutSha256: layout.sha256, evaluatorSha256: sha256(fs.readFileSync(__filename)),
    scorerSha256: sha256(fs.readFileSync(path.join(__dirname, 'score-ocr-batch.cjs'))),
    imageCount: rows.length, ocrCallsDuringEvaluation: 0, method: METHOD,
    sources: sources.map((source) => ({
      split: source.split, classification: source.classification, images: source.items.size,
      captureInfo: source.metadata, manifestFile: source.manifest.path, manifestSha256: source.manifest.sha256,
      verifiedTruthFile: source.truth.path, verifiedTruthSha256: source.truth.sha256,
      captureFile: source.capture.path, captureSha256: source.capture.sha256,
      captureInfoSha256: source.metadataFile.sha256,
    })),
  };
  fs.mkdirSync(outputDir, { recursive: true });
  const write = (name, bytes) => fs.writeFileSync(path.join(outputDir, name), bytes, { flag: 'wx' });
  write('results.csv', csv);
  write('results.jsonl', `${jsonRows.map((row) => JSON.stringify(row)).join('\n')}\n`);
  write('accuracy.json', `${JSON.stringify(accuracy, null, 2)}\n`);
  write('run-info.json', `${JSON.stringify(provenance, null, 2)}\n`);
  return { outputDir, accuracy };
}

function keyedOptions(values, label) {
  const pairs = {};
  for (const value of values ?? []) {
    const index = value.indexOf('=');
    assert.ok(index > 0 && index < value.length - 1, `Gunakan --${label} SET=NILAI.`);
    const key = value.slice(0, index);
    assert.ok(!Object.hasOwn(pairs, key), `Opsi ${label} ${key} ganda.`);
    pairs[key] = value.slice(index + 1);
  }
  return pairs;
}

async function main() {
  const { values } = parseArgs({ options: {
    splits: { type: 'string' }, output: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    capture: { type: 'string', multiple: true }, manifest: { type: 'string', multiple: true },
    truth: { type: 'string', multiple: true }, classification: { type: 'string', multiple: true },
  } });
  if (values.help) {
    console.log('node --experimental-strip-types scripts/compare-ocr-corrections.cjs --splits dev,final,validation,confirmation,extension --output FOLDER_BARU [--capture SET=FOLDER] [--manifest SET=CSV] [--truth SET=CSV] [--classification SET=diagnosis|out-of-tuning]');
    return;
  }
  const inputs = {};
  for (const [flag, field] of [['capture', 'captureDir'], ['manifest', 'manifestFile'], ['truth', 'truthFile']]) {
    for (const [split, value] of Object.entries(keyedOptions(values[flag], flag))) {
      inputs[split] ??= {};
      inputs[split][field] = value;
    }
  }
  const result = await compareOcrCorrections({ splits: values.splits?.split(','), output: values.output,
    inputs, classifications: keyedOptions(values.classification, 'classification') });
  const counts = result.accuracy.overall.all_fields;
  console.log(`${result.outputDir}\n${counts.baseline_correct}/${counts.eligible} (${counts.baseline_accuracy_pct}%) -> ${counts.corrected_correct}/${counts.eligible} (${counts.corrected_accuracy_pct}%)`);
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
module.exports = { compareOcrCorrections, receiptSummary };
