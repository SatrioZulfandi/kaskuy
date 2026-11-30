// src/db/repositories/scanResultRepo.ts
import { getDatabase, withDatabaseTransaction } from '../database';
import { parseReceipt } from '../../lib/parseReceipt';
import { reconstructReceiptLines } from '../../lib/reconstructReceiptLines';
import type { Confidence, ReceiptItem, ScanResult } from '../../types';
import { learnMerchantCorrection } from './merchantDictRepo';
import { recordCorrection } from './ocrCorrectionRepo';
import { createTransactionInDatabase } from './transactionRepo';

export async function createScanResult(data: {
  image_uri: string;
  raw_ocr_text: string;
  reconstructed_lines: string;
  parsed_data: string;
  confidence: Confidence;
  needs_confirmation: number;
  ocr_duration_ms: number;
}): Promise<ScanResult> {
  const db = await getDatabase();
  const result = await db.runAsync(
    `INSERT INTO scan_results (
      image_uri, raw_ocr_text, reconstructed_lines, parsed_data,
      confidence, needs_confirmation, ocr_duration_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      data.image_uri,
      data.raw_ocr_text,
      data.reconstructed_lines,
      data.parsed_data,
      data.confidence,
      data.needs_confirmation,
      data.ocr_duration_ms,
    ]
  );

  const created = await getScanResultById(result.lastInsertRowId);
  if (!created) throw new Error('Failed to retrieve created scan result');
  return created;
}

export async function getScanResultById(id: number): Promise<ScanResult | null> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<ScanResult>(
    'SELECT * FROM scan_results WHERE id = ?',
    [id]
  );
  return row ?? null;
}

type ScanConfirmation = { merchant: string | null; total: number | null; items: ReceiptItem[] };
type ScannedTransactionInput = Parameters<typeof createTransactionInDatabase>[1] & { scan_result_id: number };

export async function saveScannedTransaction(
  data: ScannedTransactionInput,
  original: ScanConfirmation,
  confirmed: { merchant: string; items: ReceiptItem[] }
) {
  return withDatabaseTransaction(async (db) => {
    const scanId = data.scan_result_id;
    const existing = await db.getFirstAsync<{ id: number }>(
      'SELECT id FROM transactions WHERE scan_result_id = ? LIMIT 1', [scanId]
    );
    if (existing) throw new Error('Struk ini sudah disimpan.');

    const transaction = await createTransactionInDatabase(db, data);
    const merchant = confirmed.merchant.trim();
    const merchantChanged = merchant !== (original.merchant ?? '').trim();
    const totalChanged = original.total !== data.amount;
    const originalItems = JSON.stringify(original.items);
    const confirmedItems = JSON.stringify(confirmed.items);
    const itemsChanged = originalItems !== confirmedItems;

    if (merchantChanged) {
      await recordCorrection(scanId, 'merchant', original.merchant, merchant, db);
      if (merchant) await learnMerchantCorrection(original.merchant || merchant, merchant, db);
    }
    if (totalChanged) {
      await recordCorrection(scanId, 'total', original.total?.toString() ?? null, String(data.amount), db);
    }
    if (itemsChanged) {
      await recordCorrection(scanId, 'items', originalItems, confirmedItems, db);
    }
    if (merchantChanged || totalChanged || itemsChanged) {
      await db.runAsync(
        'UPDATE scan_results SET was_corrected = 1, corrected_data = ? WHERE id = ?',
        [JSON.stringify({ merchant, total: data.amount, date: data.date, note: data.note, items: confirmed.items }), scanId]
      );
    }
    return transaction;
  });
}

function readJson(value: string | null): unknown {
  try {
    return value === null ? null : JSON.parse(value);
  } catch {
    return null;
  }
}

function readStoredItems(value: string | null): ReceiptItem[] | null {
  const data = readJson(value);
  if (!data || typeof data !== 'object' || !('items' in data) || !Array.isArray(data.items)) return null;
  const items = data.items.flatMap((item: unknown) => {
    if (!item || typeof item !== 'object') return [];
    const { name, qty, price, total, needsConfirmation, nameSuggestions } = item as Partial<ReceiptItem>;
    if (typeof name !== 'string' || !name.trim()) return [];
    const validQty = typeof qty === 'number' && Number.isFinite(qty) && qty > 0 ? qty : null;
    const validPrice = typeof price === 'number' && Number.isSafeInteger(price) && price >= 0 ? price : null;
    const validTotal = typeof total === 'number' && Number.isSafeInteger(total) && total >= 0 ? total : null;
    const suggestions = Array.isArray(nameSuggestions)
      ? nameSuggestions.filter((suggestion) => typeof suggestion === 'string' && suggestion.trim())
      : [];
    return [{
      name: name.trim(),
      qty: validQty,
      price: validPrice,
      total: validTotal,
      needsConfirmation: needsConfirmation === true,
      ...(suggestions.length ? { nameSuggestions: suggestions } : {}),
    }];
  });
  // An explicitly empty array can mean the user removed all suggested items.
  return items.length || data.items.length === 0 ? items : null;
}

export async function getReceiptItemsByScanId(id: number): Promise<ReceiptItem[]> {
  const scan = await getScanResultById(id);
  if (!scan) return [];
  const items = readStoredItems(scan.corrected_data) ?? readStoredItems(scan.parsed_data);
  if (items !== null) return items;

  const layout = readJson(scan.reconstructed_lines);
  const reconstructedLines = Array.isArray(layout) && layout.every((line) => typeof line === 'string')
    ? layout
    : reconstructReceiptLines({ blocks: layout });
  return parseReceipt(scan.raw_ocr_text, { reconstructedLines }).items
    .map((item) => ({ ...item, needsConfirmation: true }));
}

export async function getAllScanResults(limit: number = 50): Promise<ScanResult[]> {
  const db = await getDatabase();
  return await db.getAllAsync<ScanResult>(
    'SELECT * FROM scan_results ORDER BY id DESC LIMIT ?',
    [limit]
  );
}

// Statistical aggregation for Dashboard 8 (Research Output)
export async function getOcrEvaluationStats(): Promise<{
  totalScans: number;
  highConfidence: number;
  mediumConfidence: number;
  lowConfidence: number;
  correctedCount: number;
  uncorrectedCount: number;
  avgDurationMs: number;
  accuracyRate: number; // percentage not requiring manual correction
}> {
  const db = await getDatabase();

  const totalRow = await db.getFirstAsync<{ count: number; avg_ms: number | null }>(
    'SELECT count(*) as count, AVG(ocr_duration_ms) as avg_ms FROM scan_results'
  );
  const totalScans = totalRow?.count ?? 0;
  const avgDurationMs = Math.round(totalRow?.avg_ms ?? 0);

  if (totalScans === 0) {
    return {
      totalScans: 0,
      highConfidence: 0,
      mediumConfidence: 0,
      lowConfidence: 0,
      correctedCount: 0,
      uncorrectedCount: 0,
      avgDurationMs: 0,
      accuracyRate: 100,
    };
  }

  const confRows = await db.getAllAsync<{ confidence: Confidence; count: number }>(
    'SELECT confidence, count(*) as count FROM scan_results GROUP BY confidence'
  );

  let high = 0;
  let medium = 0;
  let low = 0;
  for (const r of confRows) {
    if (r.confidence === 'high') high = r.count;
    if (r.confidence === 'medium') medium = r.count;
    if (r.confidence === 'low') low = r.count;
  }

  const correctedRow = await db.getFirstAsync<{ count: number }>(
    'SELECT count(*) as count FROM scan_results WHERE was_corrected = 1'
  );
  const correctedCount = correctedRow?.count ?? 0;
  const uncorrectedCount = totalScans - correctedCount;
  const accuracyRate = Math.round((uncorrectedCount / totalScans) * 100);

  return {
    totalScans,
    highConfidence: high,
    mediumConfidence: medium,
    lowConfidence: low,
    correctedCount,
    uncorrectedCount,
    avgDurationMs,
    accuracyRate,
  };
}

