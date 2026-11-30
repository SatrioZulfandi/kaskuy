// src/lib/parseReceipt.ts
// Parser v1: mengubah teks hasil OCR struk menjadi data transaksi.
// Murni TypeScript (tanpa library native), jadi bisa diuji tanpa HP.

import { RECEIPT_PRODUCT_NAMES } from "../constants/receiptProductNames.js";
import { RECEIPT_CATALOG_PRODUCT_NAMES, RECEIPT_PRODUCT_ALIASES } from "../constants/receiptProductCatalog.js";
import type { ReceiptItem } from "../types";

export type Confidence = "high" | "medium" | "low";

export type ParsedReceipt = {
  merchant: string | null;
  date: string | null; // format YYYY-MM-DD
  total: number | null;
  tunai: number | null;
  kembali: number | null;
  items: ReceiptItem[];
  // true jika tunai - kembali == total, false jika tidak cocok, null jika tidak bisa dicek
  arithmeticOk: boolean | null;
  confidence: Confidence;
  needsConfirmation: boolean; // true -> tampilkan layar konfirmasi ke pengguna
  amountCandidates: number[]; // semua angka uang yang ditemukan (untuk debug/evaluasi)
  notes: string[];
};

// Daftar merchant dikenal (kunci HURUF BESAR tanpa spasi). Silakan tambah sendiri.
const KNOWN_MERCHANTS: Record<string, string> = {
  INDOMARET: "Indomaret",
  ALFAMART: "Alfamart",
  ALFAMIDI: "Alfamidi",
  ALFARIA: "Alfamart", // PT Sumber Alfaria Trijaya = Alfamart
};

const CORRECTION_MERCHANTS: Record<string, string> = {
  ...KNOWN_MERCHANTS,
  MIDIUTAMA: "Alfamidi", // PT Midi Utama Indonesia Tbk = Alfamidi
  INDOMARCO: "Indomaret", // PT Indomarco Prismatama = Indomaret
};

// Baris yang berisi angka non-uang (NPWP, telepon, dll) dilewati saat mencari nominal.
const SKIP_LINE = /NPWP|TELP|TLP|SMS|\bWA\b|KONTAK|\.CO\.ID/i;

// Huruf yang sering tertukar dengan angka oleh OCR.
const CONFUSABLE: Record<string, string> = {
  O: "0",
  o: "0",
  e: "0",
  E: "0",
  I: "1",
  l: "1",
  S: "5",
  s: "5",
  B: "8",
  Z: "2",
};

// ---------- utilitas kecil ----------

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function levenshtein(a: string, b: string): number {
  const dp: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost,
      );
    }
  }
  return dp[a.length][b.length];
}

function lettersOnly(line: string): string {
  return line.toUpperCase().replace(/[^A-Z]/g, "");
}

function isLabel(compact: string): boolean {
  return /TOTAL|TUNAI|CASH|KEMBALI|CHANGE|BAYAR|DPP|PPN|HARGAJUAL|DISKON/.test(
    compact,
  );
}

// ---------- merchant ----------

function findMerchant(lines: string[], corrections: boolean): string | null {
  const keys = Object.keys(KNOWN_MERCHANTS);

  // 1) cocokkan sebagai potongan teks pada baris yang dipadatkan (menangani "KLIKINDOMARET")
  for (const line of lines) {
    const compact = lettersOnly(line);
    for (const k of keys) {
      if (compact.includes(k)) return KNOWN_MERCHANTS[k];
    }
  }

  if (!corrections) return null;

  const extraKeys = Object.keys(CORRECTION_MERCHANTS).filter((k) => !(k in KNOWN_MERCHANTS));
  for (const line of lines) {
    const compact = lettersOnly(line);
    for (const k of extraKeys) {
      if (compact.includes(k)) return CORRECTION_MERCHANTS[k];
    }
  }

  // 2) pencocokan mirip (toleran 1-2 salah huruf) per kata dan pasangan kata berurutan
  const allKeys = Object.keys(CORRECTION_MERCHANTS);
  let best: { name: string; dist: number } | null = null;
  for (const line of lines) {
    const words = line.toUpperCase().split(/[^A-Z]+/).filter(Boolean);
    const candidates = [
      ...words.filter((w) => w.length >= 5),
      ...words.slice(0, -1).map((w, i) => w + words[i + 1]).filter((p) => p.length >= 7 && p.length <= 12),
    ];
    for (const w of candidates) {
      for (const k of allKeys) {
        const d = levenshtein(w, k);
        const limit = k.length <= 8 ? 1 : 2;
        if (d <= limit && (best === null || d < best.dist)) {
          best = { name: CORRECTION_MERCHANTS[k], dist: d };
        }
      }
    }
  }
  return best ? best.name : null;
}

function findMerchantInFooter(lines: string[]): string | null {
  const matches = new Set<string>();
  const normalized = lines.map((line) =>
    line.toUpperCase().normalize("NFKD").replace(/[\u0300-\u036F]/g, ""),
  );
  const hasAlfaPos = normalized.some((text) =>
    /\bB[O0CE]N\b.*\bKASIR\b/.test(text) || /\b1500\s*959\b/.test(text),
  );
  const hasIndomaretPos = normalized.some((text) =>
    /\d{1,2}\s*:\s*\d{2}\s*\/\s*\d+\.\d+/.test(text),
  );
  const hasHargaJual = normalized.some((text) =>
    /\bHARGA\s*J[A-Z0-9]{2,4}\b/.test(text),
  );

  for (const text of normalized) {
    if (/\bAPLIKASI\s+ALFAGIFT\b/.test(text) || /ALFACARE.{0,2}SAT\b/.test(text) ||
        /\bA-\s*(?:ME[MN]BER|P[O0][I1]N)\b/.test(text) || /\b336[\s.,]*238[\s.,]*9\b/.test(text) ||
        (hasAlfaPos && (/\b0817\s*111\s*234\b/.test(text) || /\bKP\s+BR(?:[DO0]|ANDING)\b/.test(text)))) {
      matches.add("Alfamart");
    }
    if (/ALFACARE.{0,2}MU\b/.test(text) || /\bALFAONL\s*INE\b/.test(text) ||
        /\b672[\s.,]*927[\s.,]*7\b/.test(text) || /\bS[B8H]\s+MIDI\s+REG\b/.test(text)) {
      matches.add("Alfamidi");
    }
    const url = text.replace(/[^A-Z0-9]/g, "").match(/^KONTAK[A-Z0-9]*?([A-Z]{9})C[O0]ID$/);
    const shop = text.match(/\bKLIK\s*([A-Z]{8,10})\b/);
    if ((url && levenshtein(url[1], "INDOMARET") <= 1) ||
        (shop && levenshtein(shop[1], "INDOMARET") <= 1) ||
        /\bGRATIS\s+ONGKIR\s+1\s*JAM\b/.test(text) ||
        /\b1500\s*280\b/.test(text) ||
        /\b3[\s.,]*37[\s.,]*994[\s.,]*[68][\s.,-]*092\b/.test(text)) {
      matches.add("Indomaret");
    }
  }
  if (hasIndomaretPos && hasHargaJual) matches.add("Indomaret");
  return matches.size === 1 ? (matches.values().next().value ?? null) : null;
}

// ---------- tanggal ----------

function findDate(lines: string[]): string | null {
  // dd.mm.yy / dd-mm-yyyy / dd/mm/yyyy
  const reDMY = /(?:^|[^\d])(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4}|\d{2})(?!\d)/g;
  // yyyy-mm-dd
  const reYMD = /(?:^|[^\d])(20\d{2})[.\-/](\d{1,2})[.\-/](\d{1,2})(?!\d)/g;

  for (const line of lines) {
    for (const m of line.matchAll(reDMY)) {
      const d = Number(m[1]);
      const mo = Number(m[2]);
      let y = Number(m[3]);
      if (m[3].length === 2) y += 2000;
      if (d >= 1 && d <= 31 && mo >= 1 && mo <= 12 && y >= 2015 && y <= 2099) {
        return `${y}-${pad(mo)}-${pad(d)}`;
      }
    }
    for (const m of line.matchAll(reYMD)) {
      const y = Number(m[1]);
      const mo = Number(m[2]);
      const d = Number(m[3]);
      if (d >= 1 && d <= 31 && mo >= 1 && mo <= 12) {
        return `${y}-${pad(mo)}-${pad(d)}`;
      }
    }
  }
  return null;
}

function findTransactionDate(lines: string[]): string | null {
  const dateWithSeparators = /(?:^|[^\d])(\d{1,2})\s*[.,\-/]\s*(\d{1,2})\s*[.,\-/]\s*(20\d{2}|\d{2})(?!\d)/g;
  // OCR kadang menghilangkan pemisah tanggal. Bentuk ini harus mengawali baris transaksi yang memuat jam.
  const dateWithoutSeparators = /^(?:(tgl|tsl|gl|tanggal|date)\s*[.:,]?\s*)?(\d{1,2})\s+(\d{1,2})\s+(20\d{2}|\d{2})(?:\s*-\s*|\s+)(?=(?:[01]?\d|2[0-3])\s*:\s*[0-5]\d\b)/i;
  const bonDates = new Map<string, { day: string; month: string }>();
  const trxDates = new Map<string, { year: number; month: string; day: string; time: string }>();
  for (const line of lines) {
    const bon = line.match(/\bB[o0ce]n\s+[A-Z0-9]{2,5}\s*-\s*[A-Z0-9]{2,4}\s*-\s*-?\s*(\d{2})(\d{2})[A-Z0-9]{3,5}\b/i);
    if (bon) {
      const d = Number(bon[1]);
      const m = Number(bon[2]);
      if (d >= 1 && d <= 31 && m >= 1 && m <= 12) bonDates.set(`${bon[1]}-${bon[2]}`, { day: bon[1], month: bon[2] });
    }
    const trx = line.match(/\bTRXID\s*[:;.]?\s*[A-Z0-9]{4}(2\d)(\d{2})(\d{2})([01]\d|2[0-3])([0-5]\d)[0-5]\d/i);
    if (trx) {
      const year = 2000 + Number(trx[1]);
      const m = Number(trx[2]);
      const d = Number(trx[3]);
      if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        trxDates.set(`${year}-${trx[2]}-${trx[3]}`, { year, month: trx[2], day: trx[3], time: `${trx[4]}:${trx[5]}` });
      }
    }
  }
  const uniqueBon = bonDates.size === 1 ? (bonDates.values().next().value ?? null) : null;
  const uniqueTrx = trxDates.size === 1 ? (trxDates.values().next().value ?? null) : null;

  const labeled = new Set<string>();
  const timed = new Set<string>();
  const addDate = (
    dayText: string,
    monthText: string,
    yearText: string,
    hasLabel: boolean,
    timeText: string | null = null,
  ) => {
    const year = Number(yearText) + (yearText.length === 2 ? 2000 : 0);
    let resolvedDay = dayText;
    let resolvedMonth = monthText;
    if (dayText.length === 1 || monthText.length === 1) {
      if (uniqueBon &&
          (dayText.length === 2 ? dayText === uniqueBon.day : uniqueBon.day.includes(dayText)) &&
          (monthText.length === 2 ? monthText === uniqueBon.month : uniqueBon.month.includes(monthText))) {
        resolvedDay = uniqueBon.day;
        resolvedMonth = uniqueBon.month;
      } else if (uniqueTrx && uniqueTrx.year === year && (timeText === null || timeText === uniqueTrx.time) &&
          (dayText.length === 2 ? dayText === uniqueTrx.day : uniqueTrx.day.includes(dayText)) &&
          (monthText.length === 2 ? monthText === uniqueTrx.month : uniqueTrx.month.includes(monthText))) {
        resolvedDay = uniqueTrx.day;
        resolvedMonth = uniqueTrx.month;
      }
    }
    const day = Number(resolvedDay);
    const month = Number(resolvedMonth);
    if (year < 2015 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) return;
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCMonth() !== month - 1) return;
    (hasLabel ? labeled : timed).add(`${year}-${pad(month)}-${pad(day)}`);
  };

  for (const line of lines) {
    const unpunctuated = line.match(dateWithoutSeparators);
    if (unpunctuated) {
      const [, label, day, month, year] = unpunctuated;
      addDate(day, month, year, Boolean(label));
    }
    for (const match of line.matchAll(dateWithSeparators)) {
      const head = line.slice(0, match.index + 1);
      const tail = line.slice(match.index + match[0].length);
      const hasLabel = /\b(?:tgl|tsl|gl|tanggal|date)\s*[.:,]?\s*$/i.test(head);
      const timeMatch = tail.match(/^\s*[- ]?\s*(\d{1,2})\s*:\s*(\d{2})\b/);
      if (!hasLabel && !timeMatch) continue;
      const normTime = timeMatch ? `${pad(Number(timeMatch[1]))}:${timeMatch[2]}` : null;
      addDate(match[1], match[2], match[3], hasLabel, normTime);
    }
  }
  const candidates = labeled.size ? labeled : timed;
  return candidates.size === 1 ? (candidates.values().next().value ?? null) : null;
}

// ---------- nominal ----------

// Memperbaiki salah baca huruf->angka hanya pada token yang "tampak seperti angka".
function normalizeToken(tok: string): string {
  if (!/\d/.test(tok)) return tok;
  if (!/^[0-9OoeEIlSsBZ.,]+$/.test(tok)) return tok;
  return tok.replace(/[OoeEIlSsBZ]/g, (c) => CONFUSABLE[c]);
}

function baselineAmountsIn(line: string): number[] {
  if (SKIP_LINE.test(line)) return [];
  const out: number[] = [];
  for (const raw of line.split(" ")) {
    let tok = raw
      .replace(/^Rp\.?/i, "")
      .replace(/^[^0-9A-Za-z]+|[^0-9A-Za-z]+$/g, "");
    if (!tok) continue;
    tok = tok.replace(/[.,]00$/, "");
    if (/^\d{1,3}([.,]\d{3})+$/.test(tok)) {
      out.push(Number(tok.replace(/[.,]/g, "")));
    } else if (/^[1-9]\d{3,}$/.test(tok)) {
      out.push(Number(tok));
    }
  }
  return out;
}

// Mencari angka yang menyertai sebuah kata kunci: di baris yang sama,
// atau di 1-2 baris berikutnya (karena OCR sering memisahkan label dan angka).
function baselineAmountAfterKeyword(
  lines: string[],
  test: (compact: string) => boolean,
): number | null {
  for (let i = 0; i < lines.length; i++) {
    if (!test(lettersOnly(lines[i]))) continue;
    for (let j = i; j <= Math.min(i + 2, lines.length - 1); j++) {
      if (j > i && isLabel(lettersOnly(lines[j]))) break; // sudah masuk label lain
      const nums = baselineAmountsIn(lines[j]);
      if (nums.length > 0) return nums[nums.length - 1];
    }
  }
  return null;
}

type AmountRole = "total" | "subtotal" | "itemsTotal" | "discount" | "tunai" | "kembali" | "electronic" | "savings" | "changeAllocation";
type Amounts = Pick<ParsedReceipt, "total" | "tunai" | "kembali">;

const AMOUNT_LABELS: Partial<Record<string, AmountRole>> = {
  TOTAL: "total", TOTALBELANJA: "total", TOTALBAYAR: "total", TOTALTAGIHAN: "total",
  TOTALHARGA: "total", TOTALPEMBAYARAN: "total", GRANDTOTAL: "total", JUMLAH: "total",
  JUMLAHBAYAR: "total", JUMLAHPEMBAYARAN: "total", JUMLAHBELANJA: "total", TAGIHAN: "total",
  HARGAJUAL: "subtotal", SUBTOTAL: "subtotal", TOTALITEM: "itemsTotal",
  TUNAI: "tunai", BAYARTUNAI: "tunai", PEMBAYARANTUNAI: "tunai", UANGTUNAI: "tunai", CASH: "tunai",
  KEMBALI: "kembali", KEMBALIAN: "kembali", UANGKEMBALI: "kembali", CHANGE: "kembali",
  DANA: "electronic", DANAQRIS: "electronic", QRIS: "electronic", SHOPEEPAY: "electronic",
  GOPAY: "electronic", OVO: "electronic", DEBIT: "electronic", KARTUDEBIT: "electronic", KARTUKREDIT: "electronic",
  ANDAHEMAT: "savings", TOTALHEMAT: "savings", PENGHEMATAN: "savings",
};
const FUZZY_AMOUNT_LABELS = ["TOTAL", "TOTALBELANJA", "TOTALITEM", "TUNAI", "KEMBALI", "KEMBALIAN", "DANAQRIS"];

type AmountLabel = { role: AmountRole; clipped: boolean };
type AmountLine = { label: AmountLabel | null; inline: number | null; standalone: number | null; token: string; isolated: boolean };

function amountLabel(key: string, layout = false): AmountLabel | null {
  const exact = AMOUNT_LABELS[key];
  if (exact) return { role: exact, clipped: false };
  if (layout) {
    if (key === "VOUCHER" || key === "CARD") return { role: "electronic", clipped: false };
    if (/^TOTAL(?:DISC|DISKON)$/.test(key)) return { role: "discount", clipped: false };
    if (/^TOPUP(?:UANG)?KE[MN]BALIAN/.test(key)) return { role: "changeAllocation", clipped: false };
    if (/^HA[A-Z]{2,3}JUAL$/.test(key) || /^HARGA[A-Z]{4}$/.test(key) && levenshtein(key, "HARGAJUAL") <= 2) {
      return { role: "subtotal", clipped: false };
    }
  }
  if (key.length >= 5 && key.length <= 14) {
    const sameRole = new Set(FUZZY_AMOUNT_LABELS.filter((name) => {
      const limit = name.length >= 9 ? 2 : 1;
      return Math.abs(key.length - name.length) <= limit && levenshtein(key, name) <= limit;
    }).map((name) => AMOUNT_LABELS[name]));
    const role = sameRole.values().next().value;
    if (sameRole.size === 1 && role) return { role, clipped: false };
  }

  // Tepi cetakan yang terpotong hanya dipakai sebagai petunjuk untuk satu blok pembayaran.
  if (layout) {
    if (/^U[NR]AI$/.test(key)) return { role: "tunai", clipped: true };
    if (/^K[EI][A-Z]{4,6}$/.test(key) && levenshtein(key, "KEMBALI") <= 2) return { role: "kembali", clipped: true };
    if (/^[A-Z]{1,2}TAL$/.test(key) || /^(?!.*(?:SUB|DISC|ITEM|HEMAT|PAJAK))[A-Z]{1,5}TOTAL$/.test(key)) {
      return { role: "total", clipped: true };
    }
  }
  if (key === "NAI") return { role: "tunai", clipped: true };
  if (/^[A-Z]{0,3}BALIAN$/.test(key)) return { role: "kembali", clipped: true };
  if (/^(?:T?AL)ITE[MN]$/.test(key)) return { role: "itemsTotal", clipped: true };
  return null;
}

function readAmount(token: string): number | null {
  const amount = normalizeToken(token.replace(/^Rp\.?/i, "").replace(/[.,]-$/, "")).replace(/[.,]00$/, "");
  if (!/^(?:\d+|\d{1,3}(?:[.,]\d{3})+)$/.test(amount)) return null;
  const value = Number(amount.replace(/[.,]/g, ""));
  return Number.isSafeInteger(value) ? value : null;
}

function readAmountLine(line: string, layout = false): AmountLine {
  // Pada baris berkoordinat, pertahankan kelompok digit yang tidak lengkap sebagai satu token.
  const joined = layout
    ? line.replace(/(\d)\s*([.,])\s*(?=[0-9OoeEIlSsBZC)\]!]{1,3}(?:[.,]|\s|$))/g, "$1$2")
    : line.replace(/([0-9OoeEIlSsBZ])\s*([.,])\s*(?=[0-9OoeEIlSsBZ]{3}(?:[.,]|\b))/g, "$1$2");
  const tokens = joined
    .split(/[\s:=]+/)
    .filter((token) => token && !/^Rp\.?$/i.test(token));
  const firstNumber = tokens.findIndex((token) => /^(?:Rp\.?)?[+(-]?\d/i.test(token) || readAmount(token) !== null);
  const prefix = tokens.slice(0, firstNumber < 0 ? undefined : firstNumber).join("");
  const key = lettersOnly(layout ? prefix.replace(/!$/, "I").replace(/([a-z])0(?=[a-z])/gi, "$1O") : prefix);
  const label = amountLabel(key, layout);
  const last = tokens.at(-1) ?? "";
  // Sebagian kasir mencetak kode kelas pajak berupa satu huruf sesudah nominal.
  const lastToken = firstNumber > 0 && /^[A-Z]$/.test(last) ? (tokens.at(-2) ?? "") : last;
  const token = layout && /\d[.,][0-9C)\]!]+$/i.test(lastToken) ? lastToken.replace(/[C)\]!]/g, "0") : lastToken;
  const ambiguousGroup = layout && /^\d{1,3}[.,]00$/.test(token);
  const amount = ambiguousGroup ? null : readAmount(token);
  const isItemCount = label?.role === "itemsTotal" && /^\d{1,3}$/.test(lastToken) && !/\brp\.?\s*/i.test(line);
  return {
    label,
    inline: firstNumber > 0 && label && !label.clipped && !isItemCount ? amount : null,
    standalone: tokens.length === 1 ? amount : null,
    token: firstNumber >= 0 && !isItemCount ? token : "",
    isolated: tokens.length === 1 && firstNumber === 0,
  };
}

function linkedAmount(rows: AmountLine[], index: number): number | null {
  const row = rows[index];
  if (!row?.label || row.label.clipped) return null;
  if (row.inline !== null) return row.inline;
  const neighboring = rows[index + 1]?.standalone ?? null;
  if (neighboring === null || rows[index + 2]?.standalone != null) return null;
  // Angka kecil sesudah TOTAL ITEM bisa berupa jumlah barang.
  return row.label.role === "itemsTotal" && neighboring < 1000 ? null : neighboring;
}

function detachedAmounts(
  rows: AmountLine[],
  start: number,
  labeled: Amounts,
): Amounts | null {
  const from = Math.max(0, start - 6);
  const to = start + 10;
  const nearby = rows.slice(from, to);
  const paymentRoles = new Set(["tunai", "kembali", "electronic"]);
  const roles = new Set(nearby.map((row) => row.label?.role));
  const hasCash = roles.has("tunai");
  const hasChange = roles.has("kembali");
  const hasElectronic = roles.has("electronic");
  if ((!hasCash && !hasElectronic) || (!hasChange && !hasCash)) return null;

  const afterLabels = rows.findLastIndex((row, i) => i >= from && i < to &&
    row.label !== null && paymentRoles.has(row.label.role));
  const trailing = rows.slice(afterLabels + 1, afterLabels + 41);
  const nextTotal = trailing.findIndex((row) => row.label?.role === "total" || row.label?.role === "itemsTotal");
  const values = (nextTotal < 0 ? trailing : trailing.slice(0, nextTotal)).flatMap(({ standalone }, i) =>
    standalone === null ? [] : [{ amount: standalone, line: i }]);
  const candidates = new Map<string, Amounts>();
  const endOffsets = roles.has("savings") ? [0, 1] : [0];
  const electronicAndCash = hasElectronic && hasCash;
  const width = hasChange ? (electronicAndCash ? 4 : 3) : 2;
  for (const offset of endOffsets) {
    const end = values.length - offset;
    const index = end - width;
    if (index < 0) continue;
    const group = values.slice(index, end);
    if (group.some((entry, i) => i > 0 && entry.line - group[i - 1].line > 3)) continue;
    const [total, paid, third, fourth] = group.map(({ amount }) => amount);
    const kembali = hasChange ? (electronicAndCash ? fourth : third) : null;
    // Dua pembayaran lepas tidak menunjukkan mana yang tunai, kecuali label tunai terbaca bersama nilainya.
    const tunai = electronicAndCash ? labeled.tunai : hasCash ? paid : null;
    const sumPaid = electronicAndCash ? paid + third : paid;
    if (total <= 0 || sumPaid - (kembali ?? 0) !== total) continue;
    if (electronicAndCash && tunai !== null && tunai !== paid && tunai !== third) continue;
    if (!hasChange && (hasElectronic || (labeled.total === null && labeled.tunai === null &&
        (!roles.has("subtotal") || values[index - 1]?.amount !== total)))) continue;
    if ((labeled.total !== null && labeled.total !== total) || (labeled.tunai !== null && labeled.tunai !== tunai) ||
        (labeled.kembali !== null && labeled.kembali !== kembali)) continue;
    const candidate = { total, tunai, kembali };
    candidates.set(JSON.stringify(candidate), candidate);
  }
  return candidates.size === 1 ? (candidates.values().next().value ?? null) : null;
}

function correctedAmounts(lines: string[], notes: string[]) {
  const rows = lines.map((line) => readAmountLine(line));
  const indexFor = (role: AmountRole) => rows.findIndex((row) => row.label?.role === role);
  const totalIndex = indexFor("total");
  const itemsIndex = indexFor("itemsTotal");
  const summaryIndex = totalIndex >= 0 ? totalIndex : itemsIndex;
  const cashIndex = indexFor("tunai");
  const changeIndex = indexFor("kembali");
  const amountCandidates = rows.flatMap(({ standalone, inline }) => standalone ?? inline ?? []);
  const hasElectronic = indexFor("electronic") >= 0;
  const labeled: Amounts = {
    total: linkedAmount(rows, totalIndex),
    tunai: linkedAmount(rows, cashIndex),
    kembali: linkedAmount(rows, changeIndex),
  };

  const inline: Amounts = {
    total: rows[summaryIndex]?.inline ?? null,
    tunai: rows[cashIndex]?.inline ?? null,
    kembali: rows[changeIndex]?.inline ?? null,
  };
  if (summaryIndex >= 0 && (inline.total === null || inline.tunai === null || inline.kembali === null)) {
    const detached = detachedAmounts(rows, summaryIndex, inline);
    if (detached) {
      notes.push("Label dan nominal pembayaran terbaca terpisah. Periksa pasangan nominal yang disarankan.");
      return { ...detached, amountCandidates, foundByLabel: true, inferred: true, hasElectronic };
    }
  }
  if (labeled.total !== null) return { ...labeled, amountCandidates, foundByLabel: true, inferred: false, hasElectronic };

  if (!hasElectronic && labeled.tunai !== null && labeled.kembali !== null) {
    const total = labeled.tunai - labeled.kembali;
    if (total > 0 && (inline.total === total || rows.some((row) => row.standalone === total))) {
      notes.push("Label total tidak terbaca; nominal total cocok dengan selisih tunai dan kembalian.");
      return { ...labeled, total, amountCandidates, foundByLabel: false, inferred: true, hasElectronic };
    }
  }
  if (summaryIndex < 0 && cashIndex < 0 && changeIndex < 0 && !hasElectronic && amountCandidates.length === 1) {
    const total = amountCandidates[0];
    if (total >= 100 && lines.some((line, i) => /[.,]|^Rp/i.test(line) && rows[i].standalone === total)) {
      notes.push("Label total tidak terbaca; satu nominal yang ditemukan ditampilkan untuk diperiksa.");
      return { ...labeled, total, amountCandidates, foundByLabel: false, inferred: false, hasElectronic };
    }
  }
  notes.push("Total belanja belum dapat dipasangkan dengan nominal.");
  return { ...labeled, amountCandidates, foundByLabel: false, inferred: false, hasElectronic };
}

function reconciledCash({ total, tunai, kembali }: Amounts): boolean {
  return total !== null && total > 0 && tunai !== null && kembali !== null && tunai - kembali === total;
}

function supportsAmount(token: string, amount: number): boolean {
  if (!Number.isSafeInteger(amount) || amount < 0) return false;
  if (readAmount(token) === amount) return true;
  // A short final group can confirm a calculated value, never supply its missing digits alone.
  const pattern = normalizeToken(token.replace(/^Rp\.?/i, ""));
  if (/^\d{1,3}(?:[.,]\d{3})+[.,]$/.test(pattern)) {
    const digits = pattern.replace(/[.,]/g, "");
    return String(amount).length === digits.length + 1 && String(amount).endsWith(digits);
  }
  if (!/^\d{1,3}(?:[.,]\d{3})*[.,]\d{1,2}$/.test(pattern)) return false;
  const digits = pattern.replace(/[.,]/g, "");
  const expected = String(amount);
  const finalGroupLength = pattern.length - Math.max(pattern.lastIndexOf(","), pattern.lastIndexOf(".")) - 1;
  return expected.length === digits.length + 3 - finalGroupLength && expected.startsWith(digits);
}

const POST_PAYMENT_FOOTER =
  /^(?:tgl|tsl|gl)[.,:\s]+\d{1,2}\s*[.,\-/]\s*\d{1,2}\s*[.,\-/]|(?:\bV\s*[.,]\s*20\d{2}\s*[.,]\s*\d)|\b(?:A-POIN|POTENSI\s+(?:POIN|CASHBACK)|POIN\s+ANDA|LAYANAN\s+KONSUMEN|KRITIK\s*[&2£E]?\s*SARAN)\b/i;

function trimPostPaymentLines(lines: string[]): string[] {
  let seenSummary = false;
  const out: string[] = [];
  for (const line of lines) {
    if (SKIP_LINE.test(line)) continue;
    if (seenSummary && POST_PAYMENT_FOOTER.test(line)) break;
    const row = readAmountLine(line, true);
    if (row.label !== null) seenSummary = true;
    out.push(line);
  }
  return out;
}

type LayoutItemSummary = {
  itemsSum: number;
  discountSum: number;
  netAmount: number;
  corruptedZeroOffsets: Map<number, number>;
};

function recordZeroDefect(defects: Map<number, number>, actual: number, expected: number): void {
  const a = String(actual);
  const b = String(expected);
  if (a.length !== b.length) return;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i] && b[i] === "0") {
      const offset = a.length - 1 - i;
      defects.set(offset, (defects.get(offset) ?? 0) + 1);
    }
  }
}

function zeroDigitAt(amount: number, offsetFromRight: number): number {
  const chars = String(amount).split("");
  const idx = chars.length - 1 - offsetFromRight;
  if (idx <= 0 || idx >= chars.length) return amount;
  chars[idx] = "0";
  return Number(chars.join(""));
}

function joinItemAmountGroups(line: string): string {
  return line.replace(/(^|[\s:=([+-])(\d{1,3})\s*([.,])\s*(?=[0-9OoeEIlSsBZC)\]!]{1,3}(?:[.,]|\s|\)|$))/g, "$1$2$3");
}

function summarizeLayoutItems(lines: string[], rows: AmountLine[]): LayoutItemSummary | null {
  const firstSummaryIdx = rows.findIndex((row) => row.label !== null);
  if (firstSummaryIdx <= 0) return null;

  const items: { qty: number; amount: number }[] = [];
  const corruptedZeroOffsets = new Map<number, number>();
  let discountSum = 0;

  for (let i = 0; i < firstSummaryIdx; i++) {
    const joined = joinItemAmountGroups(lines[i]);

    const alfaDisc = joined.match(/^(?:disc|diskon|potongan|dis|isc)[.,:\s]+-\s*([0-9OoeEIlSsBZC)\][.,]+)$/i);
    const indoDisc = joined.match(/:\s*\(\s*([0-9OoeEIlSsBZC)\][.,]+)\s*\)$/);
    const discToken = (alfaDisc?.[1] ?? indoDisc?.[1])?.replace(/[C)\]!]/g, "0");
    if (discToken) {
      const discVal = readAmount(discToken);
      if (discVal !== null && discVal > 0) discountSum += discVal;
      continue;
    }

    const tokens = joined.split(/\s+/).filter(Boolean);
    if (tokens.length < 4) continue;
    const qtyTok = tokens.at(-3) ?? "";
    const unitTok = (tokens.at(-2) ?? "").replace(/[C)\]!]/g, "0");
    const lineTok = (tokens.at(-1) ?? "").replace(/[C)\]!]/g, "0");
    if (!/^[1-9]\d?$/.test(qtyTok)) continue;
    const qty = Number(qtyTok);
    const unit = readAmount(unitTok);
    const rawLine = readAmount(lineTok);
    if (unit === null || unit < 50 || rawLine === null || rawLine < 50) continue;
    const expectedLine = qty * unit;
    const exact = rawLine === expectedLine;
    const oneDigitOff = !exact && String(rawLine).length === String(expectedLine).length &&
      levenshtein(String(rawLine), String(expectedLine)) === 1;
    if (!exact && !oneDigitOff) continue;
    if (oneDigitOff) recordZeroDefect(corruptedZeroOffsets, rawLine, expectedLine);
    items.push({ qty, amount: expectedLine });
  }

  if (items.length === 0) return null;

  const itemsSum = items.reduce((sum, item) => sum + item.amount, 0);
  const itemsRowIdx = rows.findIndex((row) => row.label?.role === "itemsTotal");
  if (itemsRowIdx >= 0) {
    const countMatch = lines[itemsRowIdx].match(/\b(?:total|otal|tal)\s+ite[mn]\s+(\d{1,2})\b/i);
    const totalQty = items.reduce((sum, item) => sum + item.qty, 0);
    if (countMatch) {
      const expectedCount = Number(countMatch[1]);
      if (expectedCount !== items.length && expectedCount !== totalQty) return null;
    }
    const itemsToken = rows[itemsRowIdx].token.replace(/!$/, "0");
    const itemsInline = rows[itemsRowIdx].inline ?? readAmount(itemsToken);
    if (itemsInline !== null) {
      if (itemsInline !== itemsSum) {
        if (String(itemsInline).length !== String(itemsSum).length ||
            levenshtein(String(itemsInline), String(itemsSum)) > 1) return null;
        recordZeroDefect(corruptedZeroOffsets, itemsInline, itemsSum);
      }
    } else if (itemsToken && !supportsAmount(itemsToken, itemsSum)) {
      return null;
    }
  }

  const discRowIdx = rows.findIndex((row) => row.label?.role === "discount");
  if (discRowIdx >= 0 && rows[discRowIdx].inline !== null) {
    const printedDisc = rows[discRowIdx].inline!;
    if (printedDisc !== discountSum) {
      if (discountSum === 0 || String(printedDisc).length !== String(discountSum).length ||
          levenshtein(String(printedDisc), String(discountSum)) > 1) return null;
      recordZeroDefect(corruptedZeroOffsets, printedDisc, discountSum);
    }
  }

  const netAmount = itemsSum - discountSum;
  return netAmount > 0 ? { itemsSum, discountSum, netAmount, corruptedZeroOffsets } : null;
}

function amountsFromLayout(lines: string[], original: ReturnType<typeof correctedAmounts>) {
  const paymentLines = trimPostPaymentLines(lines);
  const rows = paymentLines.map((line) => readAmountLine(line, true));
  const hasLabel = (role: AmountRole) => rows.some((row) => row.label?.role === role);
  const uniqueInline = (role: AmountRole) => {
    const values = new Set(rows.flatMap((row) => row.label?.role === role && row.inline !== null ? [row.inline] : []));
    return values.size === 1 ? (values.values().next().value ?? null) : null;
  };
  const matchesPrinted = (role: AmountRole, amount: number) => rows.some((row, i) => {
    if (row.label?.role !== role) return false;
    if (row.token) return supportsAmount(row.token, amount);
    const neighboring = [rows[i - 1], rows[i + 1]];
    return neighboring.some((candidate) => candidate?.isolated && supportsAmount(candidate.token, amount));
  });
  let tunai = uniqueInline("tunai");
  let kembali = uniqueInline("kembali");
  const electronic = uniqueInline("electronic");
  const hasElectronic = hasLabel("electronic") || original.hasElectronic;
  const allocatedChange = uniqueInline("changeAllocation") ?? 0;
  const hasCash = hasLabel("tunai");
  const hasChange = hasLabel("kembali");
  const noncash = hasElectronic ? electronic : 0;
  const directlyReadTotal = uniqueInline("total");
  const rawItemTotal = uniqueInline("itemsTotal");
  const saleAmount = uniqueInline("subtotal");
  const discount = uniqueInline("discount");
  const itemSummary = summarizeLayoutItems(paymentLines, rows);
  const itemTotal = rawItemTotal ?? (discount === null && itemSummary !== null && itemSummary.discountSum === 0 &&
    matchesPrinted("itemsTotal", itemSummary.itemsSum) ? itemSummary.itemsSum : null);
  const itemTotalWasClipped = rawItemTotal === null && itemTotal !== null;
  const netAmount = itemTotal !== null && discount !== null && discount > 0 && discount < itemTotal ? itemTotal - discount : null;
  const leadingDigitMissing = directlyReadTotal !== null && netAmount !== null &&
    String(netAmount).length === String(directlyReadTotal).length + 1 && String(netAmount).endsWith(String(directlyReadTotal));

  const cashReconcilesDirect = !hasElectronic && directlyReadTotal !== null && tunai !== null && kembali !== null &&
    tunai - kembali - allocatedChange === directlyReadTotal;
  const subtotalIdx = rows.findIndex((row) => row.label?.role === "subtotal");
  const totalRowIdx = rows.findIndex((row) => row.label?.role === "total");
  const noPostSubtotalAdjustment = subtotalIdx >= 0 && totalRowIdx === subtotalIdx + 1;
  const singleDigitCorroboratedTotal = !cashReconcilesDirect && directlyReadTotal !== null
    ? [
        itemSummary?.netAmount ?? null,
        noPostSubtotalAdjustment && itemSummary?.netAmount === saleAmount ? saleAmount : null,
      ].find((candidate): candidate is number =>
        candidate !== null && candidate !== directlyReadTotal &&
        String(candidate).length === String(directlyReadTotal).length &&
        levenshtein(String(candidate), String(directlyReadTotal)) === 1) ?? null
    : null;
  if (singleDigitCorroboratedTotal !== null && directlyReadTotal !== null && itemSummary) {
    recordZeroDefect(itemSummary.corruptedZeroOffsets, directlyReadTotal, singleDigitCorroboratedTotal);
  }

  const corroboratedTotal = saleAmount !== null && matchesPrinted("total", saleAmount) ? saleAmount : null;
  const statedTotal = leadingDigitMissing
    ? netAmount
    : singleDigitCorroboratedTotal ?? directlyReadTotal ?? corroboratedTotal;
  const totalHint = statedTotal ?? itemTotal;
  let inferred = directlyReadTotal !== statedTotal || itemTotal !== rawItemTotal;

  // Repair systematic vertical-column zero defects first, then single-digit OCR error on change or cash.
  if (!hasElectronic && statedTotal !== null && tunai !== null && kembali !== null &&
      tunai - kembali - allocatedChange !== statedTotal) {
    let repairedColumn = false;
    if (itemSummary) {
      for (const [offset, count] of itemSummary.corruptedZeroOffsets) {
        if (count < 2 || offset > 1) continue;
        const fixedCash = zeroDigitAt(tunai, offset);
        const fixedChange = zeroDigitAt(kembali, offset);
        if (fixedCash - fixedChange - allocatedChange === statedTotal) {
          tunai = fixedCash;
          kembali = fixedChange;
          inferred = true;
          repairedColumn = true;
          break;
        }
      }
    }
    if (!repairedColumn) {
      const expectedChange = tunai - statedTotal - allocatedChange;
      const expectedCash = statedTotal + kembali + allocatedChange;
      if (singleDigitCorroboratedTotal !== null && expectedChange >= 0 &&
          String(kembali).length === String(expectedChange).length &&
          levenshtein(String(kembali), String(expectedChange)) === 1) {
        kembali = expectedChange;
        inferred = true;
      } else if ((corroboratedTotal !== null || singleDigitCorroboratedTotal !== null) &&
          String(tunai).length === String(expectedCash).length &&
          levenshtein(String(tunai), String(expectedCash)) === 1) {
        tunai = expectedCash;
        inferred = true;
      }
    }
  }

  // If two amounts have independent labels, use the equation to confirm one damaged or detached value.
  if (tunai === null && hasCash && totalHint !== null && !itemTotalWasClipped && kembali !== null && noncash !== null) {
    const cash = totalHint + kembali + allocatedChange - noncash;
    if (cash > 0 && matchesPrinted("tunai", cash)) {
      tunai = cash;
      inferred = true;
    }
  }
  if (tunai === null && !hasCash && !hasElectronic && hasChange && totalHint !== null) {
    const summaryIdx = totalRowIdx >= 0 ? totalRowIdx : rows.findIndex((row) => row.label?.role === "itemsTotal");
    const changeIdx = rows.findIndex((row) => row.label?.role === "kembali");
    const middleCash = summaryIdx >= 0 && changeIdx === summaryIdx + 2 ? rows[summaryIdx + 1]?.standalone ?? null : null;
    const changeUnattached = changeIdx >= 0 && !rows[changeIdx].token && !rows[changeIdx + 1]?.isolated;
    if (middleCash !== null && middleCash >= totalHint) {
      if (kembali !== null && middleCash - kembali - allocatedChange === totalHint) {
        tunai = middleCash;
        inferred = true;
      } else if (kembali === null && changeUnattached && middleCash - allocatedChange === totalHint) {
        tunai = middleCash;
        kembali = 0;
        inferred = true;
      }
    }
  }
  if (tunai === null && kembali === null && hasCash && hasChange && totalHint !== null && noncash !== null) {
    const candidates = rows.flatMap((row) => row.standalone === null ? [] : [row.standalone]).filter((value) =>
      matchesPrinted("kembali", value) && matchesPrinted("tunai", totalHint + value + allocatedChange - noncash));
    const changes = new Set(candidates);
    if (changes.size === 1) {
      kembali = candidates[0];
      tunai = totalHint + kembali + allocatedChange - noncash;
      inferred = true;
    }
  }
  const paid = noncash !== null && (tunai !== null || (hasElectronic && !hasCash)) ? noncash + (tunai ?? 0) : null;
  if (kembali === null && hasChange && totalHint !== null && paid !== null) {
    const change = paid - allocatedChange - totalHint;
    const blankChange = rows.every((row, i) => row.label?.role !== "kembali" ||
      (!row.token && !rows[i - 1]?.isolated && !rows[i + 1]?.isolated));
    if (change >= 0 && (matchesPrinted("kembali", change) || (change === 0 && blankChange))) {
      kembali = change;
      inferred = true;
    }
  }

  const confirmsTotal = (total: number | null) => total !== null && total > 0 && paid !== null &&
    (kembali !== null ? paid - kembali - allocatedChange === total : hasElectronic && !hasCash && paid === total);
  let total = statedTotal !== null && statedTotal > 0 ? statedTotal : confirmsTotal(itemTotal) ? itemTotal : null;
  if (total === null && paid !== null && kembali !== null) {
    const computed = paid - kembali - allocatedChange;
    const consistentWithItems = !hasLabel("total") && itemTotal !== null &&
      String(itemTotal).length === String(computed).length && levenshtein(String(itemTotal), String(computed)) === 1;
    if (computed > 0 && (matchesPrinted("total", computed) || consistentWithItems)) {
      total = computed;
      inferred = true;
    }
  }
  if (total === null && tunai === null && kembali === null) return null;

  const confirmedLayout = confirmsTotal(total);
  const agrees = (value: number | null, previous: number | null) => value === null || previous === null || value === previous;
  if (!confirmedLayout && !original.hasElectronic && reconciledCash(original) &&
      (!agrees(total, original.total) || !agrees(tunai, original.tunai) || !agrees(kembali, original.kembali))) return null;

  return {
    total: total ?? original.total,
    tunai: tunai ?? original.tunai,
    kembali: kembali ?? original.kembali,
    amountCandidates: [...new Set([...original.amountCandidates, ...rows.flatMap((row) => row.inline ?? row.standalone ?? [])])],
    foundByLabel: total !== null || original.foundByLabel,
    inferred: inferred || (!confirmedLayout && original.inferred),
    hasElectronic,
    allocatedChange,
  };
}

function cleanLine(line: string): string {
  return line.replace(/[\u25A1\uFFFD]/g, " ").replace(/\s+/g, " ").trim();
}

const NON_ITEM_LINE = /^(?:(?:NP[WV]P|JL|JLN|JALAN|ALAMAT|GEDUNG|RUKO|KEC|KEL|KOTA|KAB|PT|TEL|TANGGAL|KASIR|CASHIER|STRUK|BON|TRXID|NO|NOTA|JUMLAH|DPP|PPN|PB1|PAJAK|DISKON|DISC|ISC|SC\.|POTONGAN|PROMO|HEMAT|POIN|SALDO|TERIMA KASIH|GRATIS ONGKIR|LAYANAN KONSUMEN)(?=\s|[.:=]|$)|\d{2}[./-]\d{2}[./-]\d)/i;
const CLIPPED_ITEM_SUMMARY = /^(?:[a-z]?tal|t[o0]tal)\s+(?:[i1l]te[mn]|d[i1l]sc|diskon|belan\s*ja)\b/i;
const ITEM_AMOUNT_TOKEN = /^(?:rp\.?)?(?=[\dOoeEIlSsBZC)\]!.,-]*\d)[\dOoeEIlSsBZC)\]!]+(?:[.,][\dOoeEIlSsBZC)\]!]+)*(?:[.,]-)?$/i;

function readItemAmount(token = "") {
  if (!ITEM_AMOUNT_TOKEN.test(token)) return null;
  const digits = token.replace(/^rp\.?/i, "").replace(/[C)\]!]/g, "0");
  // A short group may be a clipped thousands group, e.g. 25,50 for 25,500.
  const value = /^\d{1,3}[.,]\d{1,2}$/.test(normalizeToken(digits)) ? null : readAmount(digits);
  return {
    value,
    formatted: /^rp/i.test(token) || /[.,]/.test(digits),
    uncertain: value === null || /[^\d.,-]/.test(token.replace(/^rp\.?/i, "")),
  };
}

function readItemQuantity(token = ""): number | null {
  return /^\d{1,3}(?:[.,]\d{1,3})?$/.test(token) ? Number(token.replace(",", ".")) || null : null;
}

function readItemRow(line: string): ReceiptItem | null {
  const joined = joinItemAmountGroups(line)
    .replace(/\bRp\.?\s+(?=\d)/gi, "Rp")
    .replace(/(\d) [A-Z]$/, "$1");

  const rate = joined.match(/^(?:(.*?) )?(\d{1,3}(?:[.,]\d{1,3})?)(\s*[x×@]\s*)(\S+)(?:\s+(?:=\s*)?(\S+))?$/i);
  const unit = readItemAmount(rate?.[4]);
  const rateTotal = readItemAmount(rate?.[5]);
  // Compact X can be part of a product label, e.g. 4X15.
  const multiplication = rate && unit && (
    rate[3].toLowerCase() !== "x" || unit.formatted ||
    (unit.value !== null && Math.round(Number(rate[2].replace(",", ".")) * unit.value) === rateTotal?.value)
  ) ? rate : null;
  const tokens = joined.split(" ");
  const name = multiplication ? (multiplication[1] ?? "") : tokens.slice(0, -3).join(" ");
  const qty = readItemQuantity(multiplication ? multiplication[2] : tokens.at(-3));
  const price = multiplication ? unit : readItemAmount(tokens.at(-2));
  const total = multiplication ? rateTotal : readItemAmount(tokens.at(-1));
  if (qty !== null && price && (total || (multiplication && !multiplication[5]))) {
    const expected = price.value === null ? null : Math.round(qty * price.value);
    const subtotal = total ? total.value : Number.isSafeInteger(expected) ? expected : null;
    return {
      name,
      qty,
      price: price.value,
      total: subtotal,
      needsConfirmation: price.uncertain || (total?.uncertain ?? false) || subtotal === null || expected !== subtotal,
    };
  }

  // A single printed amount is the line subtotal. Leave quantity and unit price unset.
  const single = readItemAmount(tokens.at(-1));
  if (!single?.formatted || tokens.length < 2) return null;
  const previous = readItemAmount(tokens.at(-2));
  if (tokens.length >= 3 && single.value !== null && single.value >= 100 && previous?.value === single.value) {
    return { name: tokens.slice(0, -2).join(" "), qty: null, price: previous.value, total: single.value, needsConfirmation: true };
  }
  return { name: tokens.slice(0, -1).join(" "), qty: null, price: null, total: single.value, needsConfirmation: single.uncertain };
}

function hasConsistentItemAmounts({ qty, price, total }: ReceiptItem): boolean {
  return qty !== null && price !== null && total !== null && Math.round(qty * price) === total;
}

function extractItemsFromLines(lines: string[], merchant: string | null, rawOrder = false): ReceiptItem[] {
  const items: ReceiptItem[] = [];
  const merchantKey = lettersOnly(merchant ?? "");
  const isItemName = (name: string) =>
    /\p{L}{2}/u.test(name) && lettersOnly(name) !== merchantKey && !SKIP_LINE.test(name) && !NON_ITEM_LINE.test(name);
  let afterSummary = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (CLIPPED_ITEM_SUMMARY.test(line) || readAmountLine(line, true).label) {
      if (!rawOrder) break;
      afterSummary = true;
      continue;
    }
    if (!isItemName(line)) continue;

    let item = readItemRow(line);
    if (item?.qty == null) {
      // OCR may put the product label and its three numeric columns on separate lines.
      for (let count = 1; count <= 3; count++) {
        const following = lines[i + count];
        if (!following || !/^\d/.test(following) || readAmountLine(following, true).label) break;
        const numbers = readItemRow(lines.slice(i + 1, i + count + 1).join(" "));
        if (numbers?.name === "" && hasConsistentItemAmounts(numbers)) {
          item = { ...numbers, name: line };
          i += count;
          break;
        }
      }
    }
    // Without coordinates, blocks can arrive out of order. Past a summary label,
    // accept only fully corroborated rows to avoid mistaking footer prices for items.
    if (item && isItemName(item.name) && (!afterSummary || hasConsistentItemAmounts(item))) {
      items.push(item);
    }
  }
  return items;
}

function productNameKey(name: string): string {
  return name.normalize("NFKD").toUpperCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function productNameDigits(key: string): string {
  return key.match(/\d{2,}/g)?.join(",") ?? "";
}

function catalogProductKey(name: string): string {
  // Preserve decimal separators so 1.5L and 15L cannot share a catalog key.
  const parts = name.normalize("NFKD").toUpperCase().match(/\p{L}|\p{N}+(?:[.,]\p{N}+)?/gu);
  return parts?.join("").replaceAll(",", ".") ?? "";
}

const catalogNameByKey = new Map(RECEIPT_CATALOG_PRODUCT_NAMES.map((name) => [catalogProductKey(name), name]));
const catalogNamesByPackage = new Map<string, { label: string; name: string }[]>();
const CATALOG_PACKAGE_SUFFIX = /(?:\d+(?:\.\d+)?X)?\d+(?:\.\d+)?(?:KG|ML|G|L)$/;
for (const [key, name] of catalogNameByKey) {
  const size = key.match(CATALOG_PACKAGE_SUFFIX)?.[0];
  if (!size) continue;
  const entries = catalogNamesByPackage.get(size) ?? [];
  entries.push({ label: key.slice(0, -size.length), name });
  catalogNamesByPackage.set(size, entries);
}
for (const [alias, name] of Object.entries(RECEIPT_PRODUCT_ALIASES)) {
  catalogNameByKey.set(catalogProductKey(alias), name);
}

const productNamesByLength = new Map<number, { name: string; key: string; digits: string }[]>();
const exactProductNameKeys = new Set<string>();
let maxProductNameLength = 0;
for (const name of RECEIPT_PRODUCT_NAMES) {
  const key = productNameKey(name);
  const group = productNamesByLength.get(key.length) ?? [];
  group.push({ name, key, digits: productNameDigits(key) });
  productNamesByLength.set(key.length, group);
  exactProductNameKeys.add(key);
  maxProductNameLength = Math.max(maxProductNameLength, key.length);
}

function correctProductName(item: ReceiptItem): ReceiptItem {
  const fullKey = catalogProductKey(item.name);
  const exactName = catalogNameByKey.get(fullKey);
  if (exactName !== undefined) return { ...item, name: exactName };

  const size = fullKey.match(CATALOG_PACKAGE_SUFFIX)?.[0];
  if (size) {
    const label = fullKey.slice(0, -size.length);
    const candidates = (catalogNamesByPackage.get(size) ?? []).filter((reference) =>
      Math.abs(label.length - reference.label.length) <= 1 && levenshtein(label, reference.label) === 1
    );
    if (candidates.length === 1) {
      const candidate = candidates[0];
      if (label[0] === candidate.label[0] && label.at(-1) === candidate.label.at(-1)) {
        return { ...item, name: candidate.name };
      }
    }
    if (candidates.length) return { ...item, nameSuggestions: candidates.map(({ name }) => name) };
  }

  let closestDistance = 2;
  const matches = new Map<string, boolean>();
  let key = "";
  for (const word of item.name.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)) {
    key += productNameKey(word[0]);
    if (exactProductNameKeys.has(key)) return item;
    if (key.length < 3) continue;
    if (key.length > maxProductNameLength + 2) break;

    const suffix = item.name.slice(word.index + word[0].length);
    const digits = productNameDigits(key);
    const lowerLength = Math.max(3, key.length - closestDistance);
    const upperLength = key.length + closestDistance;
    for (let length = lowerLength; length <= upperLength; length++) {
      for (const reference of productNamesByLength.get(length) ?? []) {
        if (digits !== reference.digits) continue;
        const shortest = Math.min(length, key.length);
        const limit = shortest <= 8 ? 1 : 2;
        const sameStart = reference.key[0] === key[0];
        const sameEnd = reference.key.at(-1) === key.at(-1);
        if (!sameStart && !sameEnd) continue;
        const distance = levenshtein(reference.key, key);
        if (distance > limit || distance > closestDistance) continue;
        if (distance < closestDistance) {
          matches.clear();
          closestDistance = distance;
        }
        // A one-letter insertion such as AUA → AQUA is strong even on a short name.
        // Short substitutions and marginal matches need a person's confirmation.
        const canApply = distance === 1 && sameStart && sameEnd && (shortest > 4 || key.length !== length);
        const correctedName = reference.name + suffix;
        const name = catalogNameByKey.get(catalogProductKey(correctedName)) ?? correctedName;
        matches.set(name, canApply || matches.get(name) === true);
      }
    }
  }

  const suggestions = [...matches.keys()];
  if (suggestions.length === 1 && matches.get(suggestions[0])) return { ...item, name: suggestions[0] };
  return suggestions.length ? { ...item, nameSuggestions: suggestions } : item;
}

// ---------- fungsi utama ----------

/** Mode tanpa koreksi mempertahankan ekstraksi acuan untuk uji OCR berpasangan. */
export function parseReceipt(
  text: string,
  { corrections = true, reconstructedLines }: { corrections?: boolean; reconstructedLines?: readonly string[] } = {},
): ParsedReceipt {
  const lines = text.split(/\r?\n/).map(cleanLine).filter(Boolean);
  const layout = corrections ? (reconstructedLines?.map(cleanLine).filter(Boolean) ?? []) : [];

  const notes: string[] = [];
  const merchant = findMerchant(lines, corrections) ??
    (layout.length ? findMerchant(layout, true) ?? findMerchantInFooter([...lines, ...layout]) : null);
  const date = (layout.length ? findTransactionDate([...lines, ...layout]) : null) ?? findDate(lines) ??
    (layout.length ? findDate(layout) : null);
  let amounts = corrections ? correctedAmounts(lines, notes) : {
    amountCandidates: lines.flatMap(baselineAmountsIn),
    total: baselineAmountAfterKeyword(lines, (c) =>
      /TOTAL|JUMLAH|TAGIHAN/.test(c) && !/SUBTOTAL|ITEM|DISKON|HEMAT/.test(c)),
    tunai: baselineAmountAfterKeyword(lines, (c) => /TUNAI|CASH/.test(c)),
    kembali: baselineAmountAfterKeyword(lines, (c) => /KEMBALI|CHANGE/.test(c)),
    foundByLabel: true,
    inferred: false,
    hasElectronic: false,
  };
  const fromLayout = layout.length ? amountsFromLayout(layout, amounts) : null;
  if (fromLayout) {
    if (fromLayout.total !== amounts.total || fromLayout.tunai !== amounts.tunai || fromLayout.kembali !== amounts.kembali) {
      if (fromLayout.total !== null) notes.length = 0;
      notes.push(fromLayout.inferred
        ? "Nominal disesuaikan berdasarkan posisi dan aritmetika pembayaran; periksa nilai yang disarankan."
        : "Nominal dipasangkan dengan label berdasarkan posisi pada struk.");
    }
    amounts = fromLayout;
  }
  const { total, tunai, kembali, amountCandidates, foundByLabel, inferred, hasElectronic } = amounts;
  const allocatedChange = fromLayout?.allocatedChange ?? 0;

  let arithmeticOk: boolean | null = null;
  if (!hasElectronic && total !== null && tunai !== null && kembali !== null) {
    arithmeticOk = tunai - kembali - allocatedChange === total;
    if (!arithmeticOk) {
      notes.push(
        `Tidak konsisten: tunai (${tunai}) - kembali (${kembali}) != total (${total}). Salah satu angka kemungkinan salah baca.`,
      );
    }
  }

  let confidence: Confidence;
  if (total === null) confidence = "low";
  else if (inferred) confidence = "medium";
  else if (!foundByLabel) confidence = "low";
  else if (arithmeticOk === true) confidence = !corrections || merchant !== null ? "high" : "medium";
  else if (arithmeticOk === false) confidence = "low";
  else confidence = "medium";

  if (merchant === null) notes.push("Merchant tidak dikenali.");
  if (date === null) notes.push("Tanggal tidak ditemukan.");

  const layoutItems = extractItemsFromLines(layout, merchant);
  const items = corrections && !layoutItems.length ? extractItemsFromLines(lines, merchant, true) : layoutItems;

  return {
    merchant,
    date,
    total,
    tunai,
    kembali,
    items: items.map(correctProductName),
    arithmeticOk,
    confidence,
    needsConfirmation: confidence !== "high" || date === null,
    amountCandidates,
    notes,
  };
}
