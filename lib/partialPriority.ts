import {
  ProductDictionariesPayload,
  resolveCanonicalProductKey,
} from './productNameUtils';

export interface PriorityRank {
  /**
   * 1 = Past VU (tagDate < today)
   * 2 = Past D  (tagDate < today)
   * 3 = Today VU (tagDate === today or plain VU on today)
   * 4 = Today D  (tagDate === today)
   * 5 = Tomorrow(Friday) VU on Thursday
   * 6 = Tomorrow(Friday) D on Thursday
   * 7 = Regular / Standard order (no active future hold tag)
   * 8 = Future-scheduled VU/D (beyond today, or beyond Friday on Thursday)
   */
  tier: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  tagKind: 'VU' | 'D' | null;
  tagDay: number | null;
  tagDateISO: string;
  orderDateISO: string;
  label: string;
}

export interface PendingPriorityRow {
  sheetOrder: any;
  orderId: string;
  orderDateISO: string;
  ageDays: number | null;
  rank: PriorityRank;
  reasons: string[];
  products: { name: string; orderedQty: number }[];
}

export interface PriorityConflictMatch {
  source: 'partial' | 'sheet';
  orderId: string;
  serialNumber: number | null;
  orderDateISO: string;
  note: string;
  rawProductName: string;
  neededQty: number;
  rank: PriorityRank;
}

/**
 * Returns today's date in Asia/Dhaka formatted as YYYY-MM-DD.
 */
export function getDhakaTodayISO(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Dhaka',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
}

/**
 * Parses a Google Sheet date cell / formatted string / Excel serial into YYYY-MM-DD.
 */
export function getISODate(serialOrDate: any): string {
  if (serialOrDate === null || serialOrDate === undefined || serialOrDate === '') {
    return '';
  }

  const numeric = Number(serialOrDate);
  if (!isNaN(numeric) && typeof serialOrDate !== 'boolean' && String(serialOrDate).trim() !== '') {
    const epoch = new Date(Date.UTC(1899, 11, 30));
    const d = new Date(epoch.getTime() + Math.floor(numeric) * 86400000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  }

  const str = String(serialOrDate).trim();

  // Direct ISO prefix match (e.g. "2026-10-28 23:45:33 +0600" or "2026-12-04 12:40")
  // Note: skip if it ends with Z (explicit UTC timestamp) so Z timestamps convert to Asia/Dhaka
  const isoPrefix = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoPrefix && !/z$/i.test(str)) {
    return `${isoPrefix[1]}-${isoPrefix[2].padStart(2, '0')}-${isoPrefix[3].padStart(2, '0')}`;
  }

  // DD/MM/YYYY or D/M/YY
  const dmyMatch = str.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (dmyMatch) {
    const day = dmyMatch[1].padStart(2, '0');
    const month = dmyMatch[2].padStart(2, '0');
    const year = dmyMatch[3].length === 2 ? '20' + dmyMatch[3] : dmyMatch[3];
    return `${year}-${month}-${day}`;
  }

  const cleanStr = str.replace(/at\s+/i, '');
  const dateObj = new Date(cleanStr);
  if (isNaN(dateObj.getTime())) return '';

  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Dhaka',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(dateObj);
  } catch {
    return `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}-${String(dateObj.getDate()).padStart(2, '0')}`;
  }
}

export function addDaysISO(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

/**
 * Parses a sheet date string or Excel serial into a Dhaka-consistent UTC epoch ms timestamp
 * (so "2026-12-06 12:40" without offset is treated as +06:00, matching "+0600" strings).
 */
export function getOrderTimestampDhaka(dateStr: string | null | undefined, fallbackRow: number = 0): number {
  if (!dateStr) return fallbackRow || 0;
  const num = Number(dateStr);
  if (!isNaN(num) && num > 40000) {
    // Google Sheet serial days are in local Dhaka wall-clock time; shift -6h to align with UTC epoch ms
    return new Date(Date.UTC(1899, 11, 30)).getTime() + num * 86400000 - 6 * 3600000;
  }
  const str = String(dateStr).trim();

  // ISO with date + optional time, no explicit timezone offset -> interpret in Asia/Dhaka (+06:00)
  const isoNoTz = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (isoNoTz) {
    const [, y, m, d, hh = '00', mm = '00', ss = '00'] = isoNoTz;
    return Date.parse(
      `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T${hh.padStart(2, '0')}:${mm}:${ss}+06:00`
    );
  }

  const parts = str.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (parts) {
    const day = parts[1].padStart(2, '0');
    const month = parts[2].padStart(2, '0');
    const year = parts[3].length === 2 ? '20' + parts[3] : parts[3];
    return Date.parse(`${year}-${month}-${day}T00:00:00+06:00`);
  }

  const cleanStr = str.replace(/at\s+/i, '');
  const d = new Date(cleanStr);
  return isNaN(d.getTime()) ? (fallbackRow || 0) : d.getTime();
}

/**
 * Returns integer day difference: laterISO - earlierISO.
 * Example: 2026-12-07 minus 2026-12-04 === 3.
 */
export function diffDaysISO(laterISO: string, earlierISO: string): number {
  if (!laterISO || !earlierISO) return 0;
  const [y1, m1, d1] = laterISO.split('-').map(Number);
  const [y2, m2, d2] = earlierISO.split('-').map(Number);
  const utc1 = Date.UTC(y1, m1 - 1, d1);
  const utc2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((utc1 - utc2) / 86400000);
}

/**
 * Checks if an ISO date (YYYY-MM-DD) falls on a Thursday (when Friday factory closure applies).
 */
export function isThursdayISO(isoDate: string): boolean {
  if (!isoDate) return false;
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 4;
}

export function isCellCyan(cell: any): boolean {
  if (!cell) return false;
  if (cell.isCyan) return true;
  const bg = String(cell.backgroundColor || '').toLowerCase();
  if (bg === 'rgb(0, 255, 255)' || bg === '#00ffff') return true;
  const m = bg.match(/rgb\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/);
  if (m) {
    const r = parseInt(m[1], 10);
    const g = parseInt(m[2], 10);
    const b = parseInt(m[3], 10);
    return r < 30 && g > 230 && b > 230;
  }
  return false;
}

export function isCellPartial(cell: any): boolean {
  if (!cell) return false;
  if (cell.isPartial) return true;
  const bg = String(cell.backgroundColor || '').toLowerCase();
  if (bg === 'rgb(136, 247, 175)' || bg === '#88f7af') return true;
  const m = bg.match(/rgb\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/);
  if (m) {
    const r = parseInt(m[1], 10);
    const g = parseInt(m[2], 10);
    const b = parseInt(m[3], 10);
    return Math.abs(r - 136) < 25 && Math.abs(g - 247) < 25 && Math.abs(b - 175) < 25;
  }
  return false;
}

/**
 * Applies Pending & Priority inclusion & exclusion rules:
 * Excludes cancelled, hold, see message, unreachable, see wa, number off, see whatsapp,
 * cyan, partial, and unconfirmed NN orders. Strikethrough (printed POS) orders remain included if unfulfilled.
 */
export function isValidUnfulfilledSheetOrder(
  row: any,
  partialOrderIdsLower: Set<string>
): boolean {
  if (!row) return false;
  const orderId = String(row.colB || '').trim();
  if (!orderId) return false;

  const orderIdLower = orderId.toLowerCase();
  if (partialOrderIdsLower.has(orderIdLower)) return false;

  const cells: any[] = Array.isArray(row.cells) ? row.cells : [];
  const checkSlice = cells.slice(7, 13);

  const isCyan = checkSlice.some((c) => isCellCyan(c));
  const isPartial = checkSlice.some((c) => isCellPartial(c));
  if (isCyan || isPartial) return false;

  const colC = String(row.colC || '').trim();
  const colCLower = colC.toLowerCase();

  if (
    /cancelled|cancel/i.test(colCLower) ||
    /\bhold\b/i.test(colCLower) ||
    /see message/i.test(colCLower) ||
    /unreachable/i.test(colCLower) ||
    /see wa/i.test(colCLower) ||
    /number off/i.test(colCLower) ||
    /see whatsapp/i.test(colCLower)
  ) {
    return false;
  }

  // Order ID confirmation rule matching Factory Report
  if (orderId.toUpperCase().startsWith('SC')) {
    return true;
  }
  if (orderId.toUpperCase().startsWith('NN')) {
    const hasValidTag = /\b(C|M|WA|confirmed|confirm|confirm form message|confirm from wa|confirm from whatsapp|confirm from M)\b/i.test(
      colC
    );
    const hasValidSuffix = /-exe$/i.test(orderId) || /-exchange$/i.test(orderId);
    return hasValidTag || hasValidSuffix;
  }

  return false;
}

export function extractProductsFromSheetCells(cells: any[]): { name: string; orderedQty: number }[] {
  const products: { name: string; orderedQty: number }[] = [];
  if (!Array.isArray(cells)) return products;
  for (let i = 11; i < cells.length; i += 2) {
    const name = cells[i]?.value;
    const qty = cells[i + 1]?.value;
    if (name && String(name).trim() !== '' && name !== 'NaN') {
      products.push({
        name: String(name).trim(),
        orderedQty: parseInt(String(qty || '1'), 10) || 1,
      });
    }
  }
  return products;
}

function buildClampedISODate(year: number, month: number, day: number): string {
  const lastDayOfMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const safeDay = Math.max(1, Math.min(day, lastDayOfMonth));
  return `${year}-${String(month).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
}

export function resolveTagDateISO(
  tagDay: number,
  orderDateISO: string,
  todayISO: string
): string {
  const [todayY, todayM] = todayISO.split('-').map(Number);

  if (!orderDateISO) {
    return buildClampedISODate(todayY, todayM, tagDay);
  }

  const [orderY, orderM, orderD] = orderDateISO.split('-').map(Number);
  if (orderY === todayY && orderM === todayM) {
    return buildClampedISODate(orderY, orderM, tagDay);
  }

  let tagY = orderY;
  let tagM = orderM;
  if (tagDay < orderD) {
    tagM += 1;
    if (tagM > 12) {
      tagM = 1;
      tagY += 1;
    }
  }
  return buildClampedISODate(tagY, tagM, tagDay);
}

/**
 * Computes the priority rank of an order according to:
 * VU (Past) > D (Past) > VU (Today) > D (Today) > [Fri VU > Fri D on Thu] > Oldest Order Date
 */
export function getOrderPriorityRank(
  colC: string | null | undefined,
  orderDateRaw: string,
  todayISO: string
): PriorityRank {
  const orderDateISO = getISODate(orderDateRaw) || String(orderDateRaw || '');
  const str = String(colC || '').trim();
  const tomorrowISO = addDaysISO(todayISO, 1);
  const isThu = isThursdayISO(todayISO);

  const candidates: PriorityRank[] = [];

  // 1. Parse VU tags (e.g. VU7, VU 7, VU-7, or plain VU)
  const vuMatches = [...str.matchAll(/\bvu[-\s]*(\d*)\b/gi)];
  for (const m of vuMatches) {
    const rawNum = m[1];
    if (rawNum) {
      const tagDay = parseInt(rawNum, 10);
      const tagDateISO = resolveTagDateISO(tagDay, orderDateISO, todayISO);
      let tier: PriorityRank['tier'] = 8;
      let label = `VU${tagDay} (Future)`;
      if (tagDateISO < todayISO) {
        tier = 1;
        label = `VU${tagDay} (Past)`;
      } else if (tagDateISO === todayISO) {
        tier = 3;
        label = `VU${tagDay} (Today)`;
      } else if (isThu && tagDateISO === tomorrowISO) {
        tier = 5;
        label = `VU${tagDay} (Fri/Thu Dispatch)`;
      }
      candidates.push({ tier, tagKind: 'VU', tagDay, tagDateISO, orderDateISO, label });
    } else {
      // Plain VU without number
      const isPastOrder = Boolean(orderDateISO && orderDateISO < todayISO);
      candidates.push({
        tier: isPastOrder ? 1 : 3,
        tagKind: 'VU',
        tagDay: null,
        tagDateISO: isPastOrder ? orderDateISO : todayISO,
        orderDateISO,
        label: isPastOrder ? 'VU (Past)' : 'VU (Today)',
      });
    }
  }

  // 2. Parse D / Dispatch tags (e.g. D7, D 7, dispatch 7)
  const dMatches = [...str.matchAll(/\b(?:d|dispatch)[-\s]*(\d+)\b/gi)];
  for (const m of dMatches) {
    const tagDay = parseInt(m[1], 10);
    const tagDateISO = resolveTagDateISO(tagDay, orderDateISO, todayISO);
    let tier: PriorityRank['tier'] = 8;
    let label = `D${tagDay} (Future)`;
    if (tagDateISO < todayISO) {
      tier = 2;
      label = `D${tagDay} (Past)`;
    } else if (tagDateISO === todayISO) {
      tier = 4;
      label = `D${tagDay} (Today)`;
    } else if (isThu && tagDateISO === tomorrowISO) {
      tier = 6;
      label = `D${tagDay} (Fri/Thu Dispatch)`;
    }
    candidates.push({ tier, tagKind: 'D', tagDay, tagDateISO, orderDateISO, label });
  }

  if (candidates.length === 0) {
    return {
      tier: 7,
      tagKind: null,
      tagDay: null,
      tagDateISO: '',
      orderDateISO,
      label: orderDateISO ? `Order (${orderDateISO})` : 'Standard',
    };
  }

  // Pick the highest-priority (lowest tier, earliest tagDateISO) tag for this order
  candidates.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.tagDateISO !== b.tagDateISO) return a.tagDateISO.localeCompare(b.tagDateISO);
    return 0;
  });

  return candidates[0];
}

/**
 * Compares two priority ranks.
 * Returns < 0 if A has strictly higher priority than B.
 * Same calendar date (YYYY-MM-DD) within the same tier returns 0 (ignores time & sheet row order).
 */
export function compareOrderPriority(a: PriorityRank, b: PriorityRank): number {
  if (a.tier !== b.tier) {
    return a.tier - b.tier;
  }

  if (a.tier === 1 || a.tier === 2 || a.tier === 8) {
    if (a.tagDateISO && b.tagDateISO && a.tagDateISO !== b.tagDateISO) {
      return a.tagDateISO.localeCompare(b.tagDateISO);
    }
    if (a.tier === 8 && a.tagKind !== b.tagKind) {
      return a.tagKind === 'VU' ? -1 : 1;
    }
  }

  if (a.orderDateISO && b.orderDateISO && a.orderDateISO !== b.orderDateISO) {
    return a.orderDateISO.localeCompare(b.orderDateISO);
  }

  return 0;
}

/**
 * Sorts PartialPackage records for the Main Partial Table according to:
 * Active before Fulfilled -> VU (Past) > D (Past) > VU (Today) > D (Today) > [Thu->Fri VU > Fri D] > Oldest Date > Future VU/D.
 */
export function sortPartialPackagesByPriority<
  T extends {
    note: string | null;
    date: string | null;
    rowIndex?: number;
    serialNumber?: number | null;
    isFulfilled: boolean;
  }
>(packages: T[], todayISO: string = getDhakaTodayISO()): T[] {
  return [...packages].sort((a, b) => {
    if (a.isFulfilled !== b.isFulfilled) {
      return a.isFulfilled ? 1 : -1;
    }

    const rankA = getOrderPriorityRank(a.note, a.date || '', todayISO);
    const rankB = getOrderPriorityRank(b.note, b.date || '', todayISO);

    const cmp = compareOrderPriority(rankA, rankB);
    if (cmp !== 0) {
      return cmp;
    }

    const timeA = getOrderTimestampDhaka(a.date, a.rowIndex);
    const timeB = getOrderTimestampDhaka(b.date, b.rowIndex);
    if (timeA !== timeB) {
      return timeA - timeB;
    }

    return (a.rowIndex || 0) - (b.rowIndex || 0);
  });
}

/**
 * Builds the sorted list of Pending & Priority orders from Google Sheet rows.
 */
export function getPendingPriorityOrders(
  sheetOrders: any[],
  partialPackages: { orderId: string }[],
  todayISO: string = getDhakaTodayISO()
): PendingPriorityRow[] {
  const partialOrderIdsLower = new Set<string>();
  partialPackages.forEach((p) => {
    if (p.orderId) partialOrderIdsLower.add(String(p.orderId).trim().toLowerCase());
  });

  const isThu = isThursdayISO(todayISO);
  const results: PendingPriorityRow[] = [];

  for (const row of sheetOrders) {
    if (!isValidUnfulfilledSheetOrder(row, partialOrderIdsLower)) continue;

    const orderId = String(row.colB || '').trim();
    const orderDateISO = getISODate(row.rawDateScore ?? row.colA);
    const ageDays = orderDateISO ? diffDaysISO(todayISO, orderDateISO) : null;
    const rank = getOrderPriorityRank(row.colC, orderDateISO, todayISO);

    const reasons: string[] = [];

    // Condition 1: 3+ days passed (e.g. 4th -> 7th = 3 days)
    if (ageDays !== null && ageDays >= 3) {
      reasons.push(`3+ Days (${ageDays}d)`);
    }

    // Condition 2: Today's or Past VU / D
    if (rank.tier === 1 || rank.tier === 2 || rank.tier === 3 || rank.tier === 4) {
      reasons.push(rank.label);
    }

    // Condition 3: Thursday -> Friday's VU / D
    if (isThu && (rank.tier === 5 || rank.tier === 6)) {
      reasons.push(rank.label);
    }

    if (reasons.length === 0) continue;

    results.push({
      sheetOrder: row,
      orderId,
      orderDateISO,
      ageDays,
      rank,
      reasons,
      products: extractProductsFromSheetCells(row.cells),
    });
  }

  results.sort((a, b) => {
    const cmp = compareOrderPriority(a.rank, b.rank);
    if (cmp !== 0) return cmp;
    return (a.sheetOrder?.originalRowIndex || 0) - (b.sheetOrder?.originalRowIndex || 0);
  });

  return results;
}

/**
 * Checks Active Partial Packages and Unfulfilled Non-Partial Sheet Orders
 * to find strictly higher-priority orders needing any product in the scanned modal order.
 */
export function findPriorityConflictsByProductKey(
  scannedOrder: { orderId: string; colA?: string | null; rawDateScore?: string | number | null; colC?: string | null },
  modalProductNames: string[],
  partialPackages: any[],
  sheetOrders: any[],
  dictionaries?: ProductDictionariesPayload | null,
  todayISO: string = getDhakaTodayISO()
): Record<string, PriorityConflictMatch[]> {
  const targetKeys = new Set<string>();
  modalProductNames.forEach((name) => {
    const key = resolveCanonicalProductKey(name, dictionaries);
    if (key) targetKeys.add(key);
  });

  if (targetKeys.size === 0) return {};

  const scannedIdLower = String(scannedOrder.orderId || '').trim().toLowerCase();
  const scannedDateISO = getISODate(scannedOrder.rawDateScore ?? scannedOrder.colA);
  const scannedRank = getOrderPriorityRank(scannedOrder.colC, scannedDateISO, todayISO);

  // Build quick map of live sheet rows by orderId for freshest colC / colA lookup
  const sheetByOrderId = new Map<string, any>();
  sheetOrders.forEach((row) => {
    const id = String(row.colB || '').trim().toLowerCase();
    if (id) sheetByOrderId.set(id, row);
  });

  const partialOrderIdsLower = new Set<string>();
  partialPackages.forEach((p) => {
    if (p.orderId) partialOrderIdsLower.add(String(p.orderId).trim().toLowerCase());
  });

  const conflictsMap: Record<string, PriorityConflictMatch[]> = {};
  const addConflict = (key: string, match: PriorityConflictMatch) => {
    if (!conflictsMap[key]) conflictsMap[key] = [];
    conflictsMap[key].push(match);
  };

  // Source 1: Active Partial Packages needing this item
  for (const pkg of partialPackages) {
    if (pkg.isFulfilled) continue;
    const pkgId = String(pkg.orderId || '').trim();
    const pkgIdLower = pkgId.toLowerCase();
    if (!pkgId || pkgIdLower === scannedIdLower) continue;

    const liveSheetRow = sheetByOrderId.get(pkgIdLower);
    if (liveSheetRow && Array.isArray(liveSheetRow.cells)) {
      const checkSlice = liveSheetRow.cells.slice(7, 13);
      if (checkSlice.some((c: any) => isCellCyan(c))) {
        continue;
      }
    }

    const effectiveNote = String(liveSheetRow?.colC ?? pkg.note ?? '').trim();
    const effectiveDateRaw = liveSheetRow?.rawDateScore ?? liveSheetRow?.colA ?? pkg.date ?? '';

    // Exclude cancelled/hold/strikethrough if live sheet row exists and is excluded
    if (
      /cancelled|cancel/i.test(effectiveNote) ||
      /\bhold\b/i.test(effectiveNote) ||
      /see message/i.test(effectiveNote) ||
      /unreachable/i.test(effectiveNote) ||
      /see wa/i.test(effectiveNote) ||
      /number off/i.test(effectiveNote) ||
      /see whatsapp/i.test(effectiveNote)
    ) {
      continue;
    }

    const pkgDateISO = getISODate(effectiveDateRaw);
    const pkgRank = getOrderPriorityRank(effectiveNote, pkgDateISO, todayISO);

    if (compareOrderPriority(pkgRank, scannedRank) >= 0) {
      continue;
    }

    const packedByKey = new Map<string, number>();
    if (Array.isArray(pkg.packedProducts)) {
      pkg.packedProducts.forEach((pp: any) => {
        const k = resolveCanonicalProductKey(pp.name, dictionaries);
        if (k) packedByKey.set(k, (packedByKey.get(k) || 0) + (Number(pp.packedQty) || 0));
      });
    }

    const rawList = Array.isArray(pkg.rawProducts) ? pkg.rawProducts : [];
    for (const rp of rawList) {
      const k = resolveCanonicalProductKey(rp.name, dictionaries);
      if (!k || !targetKeys.has(k)) continue;
      const ordered = Number(rp.orderedQty) || 1;
      const packed = packedByKey.get(k) || 0;
      const missing = ordered - packed;
      if (missing > 0) {
        addConflict(k, {
          source: 'partial',
          orderId: pkgId,
          serialNumber: typeof pkg.serialNumber === 'number' ? pkg.serialNumber : null,
          orderDateISO: pkgDateISO,
          note: effectiveNote,
          rawProductName: rp.name,
          neededQty: missing,
          rank: pkgRank,
        });
      }
    }
  }

  // Source 2: Unfulfilled Non-Partial Google Sheet Orders needing this item
  for (const row of sheetOrders) {
    const rowId = String(row.colB || '').trim();
    if (!rowId || rowId.toLowerCase() === scannedIdLower) continue;
    if (!isValidUnfulfilledSheetOrder(row, partialOrderIdsLower)) continue;

    const rowDateISO = getISODate(row.rawDateScore ?? row.colA);
    const rowRank = getOrderPriorityRank(row.colC, rowDateISO, todayISO);

    if (compareOrderPriority(rowRank, scannedRank) >= 0) {
      continue;
    }

    const products = extractProductsFromSheetCells(row.cells);
    for (const prod of products) {
      const k = resolveCanonicalProductKey(prod.name, dictionaries);
      if (!k || !targetKeys.has(k)) continue;
      addConflict(k, {
        source: 'sheet',
        orderId: rowId,
        serialNumber: null,
        orderDateISO: rowDateISO,
        note: String(row.colC || '').trim(),
        rawProductName: prod.name,
        neededQty: prod.orderedQty,
        rank: rowRank,
      });
    }
  }

  // Sort conflicts for each product by highest priority first, then partial bags first when tied
  Object.keys(conflictsMap).forEach((key) => {
    conflictsMap[key].sort((a, b) => {
      const cmp = compareOrderPriority(a.rank, b.rank);
      if (cmp !== 0) return cmp;
      if (a.source !== b.source) return a.source === 'partial' ? -1 : 1;
      if (a.serialNumber !== null && b.serialNumber !== null) {
        return a.serialNumber - b.serialNumber;
      }
      return a.orderId.localeCompare(b.orderId);
    });
  });

  return conflictsMap;
}

export interface SheetOrderDiffResult {
  hasChanges: boolean;
  productsChanged: boolean;
  summary: string;
  liveProducts: { name: string; orderedQty: number }[];
  adjustedPackedProducts: { name: string; packedQty: number }[];
}

/**
 * Compares a stored PartialPackage against a live Google Sheet row
 * to detect any edits (products, quantities, note, customer, phone, address)
 * and builds an adjusted packedProducts list + human-readable change summary.
 */
export function detectSheetOrderDiff(
  pkg: {
    rawProducts?: any;
    packedProducts?: any;
    note?: string | null;
    customerName?: string | null;
    phone?: string | null;
    address?: string | null;
  },
  liveCells: any[],
  liveColC: string | null | undefined,
  liveColD: string | null | undefined,
  liveColE: string | null | undefined,
  liveColF: string | null | undefined
): SheetOrderDiffResult {
  const liveProducts = extractProductsFromSheetCells(liveCells);
  const storedProducts: { name: string; orderedQty: number }[] = Array.isArray(pkg.rawProducts)
    ? pkg.rawProducts.map((p: any) => ({
        name: String(p?.name || '').trim(),
        orderedQty: Number(p?.orderedQty) || 1,
      }))
    : [];

  // Build maps by lowercase name for comparison (handling multiple lines if same name appears)
  const buildProductCounts = (list: { name: string; orderedQty: number }[]) => {
    const map = new Map<string, { displayName: string; qty: number }>();
    list.forEach((p) => {
      const k = p.name.trim().toLowerCase();
      if (!k) return;
      const existing = map.get(k);
      if (existing) {
        existing.qty += p.orderedQty;
      } else {
        map.set(k, { displayName: p.name.trim(), qty: p.orderedQty });
      }
    });
    return map;
  };

  const oldMap = buildProductCounts(storedProducts);
  const newMap = buildProductCounts(liveProducts);

  const removed: string[] = [];
  const added: string[] = [];
  const qtyChanged: string[] = [];

  for (const [k, oldEntry] of oldMap.entries()) {
    const newEntry = newMap.get(k);
    if (!newEntry) {
      removed.push(`${oldEntry.displayName} (x${oldEntry.qty})`);
    } else if (newEntry.qty !== oldEntry.qty) {
      qtyChanged.push(`${newEntry.displayName}: x${oldEntry.qty} → x${newEntry.qty}`);
    }
  }

  for (const [k, newEntry] of newMap.entries()) {
    if (!oldMap.has(k)) {
      added.push(`${newEntry.displayName} (x${newEntry.qty})`);
    }
  }

  const productsChanged = removed.length > 0 || added.length > 0 || qtyChanged.length > 0;
  const changeParts: string[] = [];

  if (removed.length > 0 && added.length > 0 && qtyChanged.length === 0) {
    changeParts.push(`Changed: ${removed.join(', ')} → ${added.join(', ')}`);
  } else {
    if (removed.length > 0) changeParts.push(`Removed: ${removed.join(', ')}`);
    if (added.length > 0) changeParts.push(`Added: ${added.join(', ')}`);
    if (qtyChanged.length > 0) changeParts.push(`Qty: ${qtyChanged.join(', ')}`);
  }

  const norm = (v: any) => String(v || '').trim();
  const oldNote = norm(pkg.note);
  const newNote = norm(liveColC);
  if (oldNote !== newNote) {
    changeParts.push(`Note: "${oldNote || '—'}" → "${newNote || '—'}"`);
  }

  const oldName = norm(pkg.customerName);
  const newName = norm(liveColD);
  if (oldName !== newName) {
    changeParts.push(`Customer updated`);
  }

  const oldPhone = norm(pkg.phone);
  const newPhone = norm(liveColE);
  if (oldPhone !== newPhone) {
    changeParts.push(`Phone updated`);
  }

  const oldAddress = norm(pkg.address);
  const newAddress = norm(liveColF);
  if (oldAddress !== newAddress) {
    changeParts.push(`Address updated`);
  }

  // Adjust packedProducts to keep valid packed quantities for unchanged items,
  // clamp if orderedQty decreased, and remove items no longer in the sheet order.
  const oldPackedMap = new Map<string, number>();
  if (Array.isArray(pkg.packedProducts)) {
    pkg.packedProducts.forEach((pp: any) => {
      const k = String(pp?.name || '').trim().toLowerCase();
      if (k) {
        oldPackedMap.set(k, (oldPackedMap.get(k) || 0) + (Number(pp?.packedQty) || 0));
      }
    });
  }

  const adjustedPackedProducts = liveProducts.map((lp) => {
    const k = lp.name.trim().toLowerCase();
    const prevPacked = oldPackedMap.get(k) || 0;
    const clamped = Math.max(0, Math.min(lp.orderedQty, prevPacked));
    return {
      name: lp.name,
      packedQty: clamped,
    };
  });

  return {
    hasChanges: changeParts.length > 0,
    productsChanged,
    summary: changeParts.join(' | '),
    liveProducts,
    adjustedPackedProducts,
  };
}
