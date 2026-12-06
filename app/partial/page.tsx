"use client";

import React, { useEffect, useState, useRef, useMemo } from "react";
import {
  ProductDictionariesPayload,
  resolveCanonicalProductKey,
} from "@/lib/productNameUtils";
import {
  getDhakaTodayISO,
  getISODate,
  getOrderTimestampDhaka,
  isThursdayISO,
  getPendingPriorityOrders,
  findPriorityConflictsByProductKey,
  detectSheetOrderDiff,
  PriorityConflictMatch,
} from "@/lib/partialPriority";

interface ProductItem {
  name: string;
  orderedQty: number;
  packedQty: number;
}

interface PartialPackageRecord {
  id: string;
  serialNumber: number | null;
  previousSerial: number | null;
  orderId: string;
  rowIndex: number;
  date: string | null;
  note: string | null;
  customerName: string | null;
  phone: string | null;
  address: string | null;
  rawProducts: { name: string; orderedQty: number }[];
  packedProducts: { name: string; packedQty: number }[];
  isFulfilled: boolean;
  fulfilledAt: string | null;
  sheetColor: string | null;
  notFoundInSheet?: boolean;
  sheetUpdated?: boolean;
  sheetChangeSummary?: string | null;
  rawCells: any[] | null;
  createdAt: string;
  updatedAt: string;
}

const NOTE_WARNING_REGEX = /(cancelled|cancel|hold|see message|see m|see whatsapp|see wa|pos update need|pos update needed|call before dispatch)/i;

export default function PartialPackagingPage() {
  // Data state
  const [partialPackages, setPartialPackages] = useState<PartialPackageRecord[]>([]);
  const [sheetOrders, setSheetOrders] = useState<any[]>([]);
  const [dictionaries, setDictionaries] = useState<ProductDictionariesPayload | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [pendingSearchQuery, setPendingSearchQuery] = useState<string>("");

  // Scanner & Modal state
  const [scannerOpen, setScannerOpen] = useState<boolean>(false);
  const [manualOrderId, setManualOrderId] = useState<string>("");
  const [modalOpen, setModalOpen] = useState<boolean>(false);
  const [editingOrder, setEditingOrder] = useState<any | null>(null);
  const [modalProducts, setModalProducts] = useState<ProductItem[]>([]);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Navigation & Shortage Filter state
  const [activeTab, setActiveTab] = useState<'table' | 'pending' | 'shortages'>('table');
  const [excludedDates, setExcludedDates] = useState<string[]>([]);
  const [activeTagFilters, setActiveTagFilters] = useState<string[]>([]);
  const [isTagDropdownOpen, setIsTagDropdownOpen] = useState<boolean>(false);

  const scannerRef = useRef<any>(null);
  const autoSyncedRef = useRef<boolean>(false);

  // Show temporary toast
  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3000);
  };

  // 1. Fetch partial packages from database
  const fetchPartialPackages = async (syncWithSheet = false) => {
    try {
      if (syncWithSheet) setIsSyncing(true);
      const res = await fetch(`/api/partial${syncWithSheet ? '?sync=true' : ''}`, {
        cache: 'no-store'
      });
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        setPartialPackages(json.data);
        if (syncWithSheet) {
          await Promise.all([fetchSheetOrders(), fetchDictionaries()]);
          const missingCount = json.data.filter((p: any) => p.notFoundInSheet).length;
          const editedCount = Array.isArray(json.newlyEditedOrders) ? json.newlyEditedOrders.length : 0;
          if (editedCount > 0) {
            showToast(`📝 ${editedCount}টি অর্ডার গুগল শিটে এডিট হয়েছে! হাইলাইট চেক করে POS পেপার আপডেট করুন।`);
          } else if (missingCount > 0) {
            showToast(`⚠️ Synced: ${missingCount} order(s) not found in Google Sheet (see table)`);
          } else {
            showToast("Synced with Google Sheet successfully!");
          }
        }
      } else {
        console.error("Failed to load partial packages:", json.error);
      }
    } catch (err) {
      console.error("Fetch error:", err);
    } finally {
      setIsLoading(false);
      setIsSyncing(false);
    }
  };

  // 2. Fetch sheet orders for lookup
  const fetchSheetOrders = async () => {
    try {
      const res = await fetch('/api/orders', { cache: 'no-store' });
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        setSheetOrders(json.data);
      }
    } catch (err) {
      console.error("Error loading sheet orders:", err);
    }
  };

  // 3. Fetch product dictionaries & aliases for accurate variant matching
  const fetchDictionaries = async () => {
    try {
      const res = await fetch('/api/partial/dictionaries', { cache: 'no-store' });
      const json = await res.json();
      if (json.success && json.data) {
        setDictionaries(json.data);
      }
    } catch (err) {
      console.error("Error loading product dictionaries:", err);
    }
  };

  useEffect(() => {
    fetchPartialPackages();
    fetchSheetOrders();
    fetchDictionaries();
  }, []);

  // Auto-sync once when live sheetOrders reveals edits made in Google Sheet since last sync
  useEffect(() => {
    if (autoSyncedRef.current || isLoading || isSyncing) return;
    if (partialPackages.length === 0 || sheetOrders.length === 0) return;

    const sheetById = new Map<string, any>();
    sheetOrders.forEach((o) => {
      const id = String(o.colB || '').trim().toLowerCase();
      if (id) sheetById.set(id, o);
    });

    const hasUnsyncedSheetChanges = partialPackages.some((pkg) => {
      if (pkg.isFulfilled) return false;
      const liveRow = sheetById.get(String(pkg.orderId || '').trim().toLowerCase());
      if (!liveRow) return !pkg.notFoundInSheet;
      const diff = detectSheetOrderDiff(
        pkg,
        liveRow.cells || [],
        liveRow.colC,
        liveRow.cells?.[3]?.value,
        liveRow.cells?.[4]?.value,
        liveRow.cells?.[5]?.value
      );
      return diff.hasChanges;
    });

    if (hasUnsyncedSheetChanges) {
      autoSyncedRef.current = true;
      fetchPartialPackages(true);
    } else {
      autoSyncedRef.current = true;
    }
  }, [partialPackages, sheetOrders, isLoading, isSyncing]);

  // Initialize html5-qrcode scanner when modal opens
  useEffect(() => {
    let html5QrcodeScanner: any = null;

    if (scannerOpen) {
      const loadScanner = async () => {
        try {
          const { Html5QrcodeScanner } = await import('html5-qrcode');
          html5QrcodeScanner = new Html5QrcodeScanner(
            "partial-qr-reader",
            { fps: 10, qrbox: { width: 250, height: 250 } },
            false
          );

          html5QrcodeScanner.render(
            (decodedText: string) => {
              handleScannedCode(decodedText);
              html5QrcodeScanner.clear().catch((e: any) => console.error(e));
              setScannerOpen(false);
            },
            (err: any) => {
              // Ignore frame read failures
            }
          );
          scannerRef.current = html5QrcodeScanner;
        } catch (err) {
          console.error("Scanner init error:", err);
        }
      };
      loadScanner();
    }

    return () => {
      if (scannerRef.current) {
        scannerRef.current.clear().catch((e: any) => console.error(e));
        scannerRef.current = null;
      }
    };
  }, [scannerOpen]);

  // Extract products from sheet row cells
  const extractProductsFromCells = (cells: any[]) => {
    const products: { name: string; orderedQty: number }[] = [];
    if (!cells || !Array.isArray(cells)) return products;
    for (let i = 11; i < cells.length; i += 2) {
      const name = cells[i]?.value;
      const qty = cells[i + 1]?.value;
      if (name && String(name).trim() !== "" && name !== "NaN") {
        products.push({
          name: String(name).trim(),
          orderedQty: parseInt(String(qty || "1"), 10) || 1
        });
      }
    }
    return products;
  };

  // Check if order is Cyan in Google Sheet
  const isOrderCyanInSheet = (order: any): boolean => {
    if (!order || !Array.isArray(order.cells)) return false;
    return order.cells.some((c: any) => {
      const bg = String(c?.backgroundColor || '').toLowerCase();
      if (bg === 'rgb(0, 255, 255)' || bg === '#00ffff' || c?.isCyan) return true;
      const m = bg.match(/rgb\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/);
      if (m) {
        const r = parseInt(m[1], 10);
        const g = parseInt(m[2], 10);
        const b = parseInt(m[3], 10);
        if (r < 30 && g > 230 && b > 230) return true;
      }
      return false;
    });
  };

  // Check if order is Partial (#88f7af) in Google Sheet
  const isOrderPartialInSheet = (order: any): boolean => {
    if (!order || !Array.isArray(order.cells)) return false;
    return order.cells.some((c: any) => {
      const bg = String(c?.backgroundColor || '').toLowerCase();
      if (bg === 'rgb(136, 247, 175)' || bg === '#88f7af' || c?.isPartial) return true;
      const m = bg.match(/rgb\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/);
      if (m) {
        const r = parseInt(m[1], 10);
        const g = parseInt(m[2], 10);
        const b = parseInt(m[3], 10);
        if (Math.abs(r - 136) < 25 && Math.abs(g - 247) < 25 && Math.abs(b - 175) < 25) return true;
      }
      return false;
    });
  };

  // Get next available serial/bag number
  const getNextAvailableBagNumber = (currentOrderId?: string): number => {
    const used = new Set<number>();
    partialPackages.forEach(p => {
      if (!p.isFulfilled && typeof p.serialNumber === 'number' && p.orderId.toLowerCase() !== (currentOrderId || '').toLowerCase()) {
        used.add(p.serialNumber);
      }
    });
    let candidate = 1;
    while (used.has(candidate)) {
      candidate++;
    }
    return candidate;
  };

  // Validate before marking as full (Check sheet, cyan, and sensitive notes)
  const validateBeforeMarkFull = (orderId: string, note?: string | null): boolean => {
    const cleanId = String(orderId).trim();
    const sheetOrder = sheetOrders.find(o => String(o.colB).trim().toLowerCase() === cleanId.toLowerCase());

    // 1. Check if order exists in Google Sheet
    if (!sheetOrder) {
      alert(`⚠️ WARNING: Order [${cleanId}] was not found in your Google Sheet! Cannot mark as full.`);
      return false;
    }

    // 2. Check if already cyan-colored in Google Sheet
    if (isOrderCyanInSheet(sheetOrder)) {
      alert(`⚠️ ALREADY CYAN: Order [${cleanId}] is already cyan-colored in your Google Sheet.`);
      return false;
    }

    // 3. Check if note has sensitive keywords: cancelled|cancel|hold|see message|see m|see whatsapp|see wa|pos update need|pos update needed|call before dispatch
    const effectiveNote = String(sheetOrder.colC || note || '').trim();
    if (NOTE_WARNING_REGEX.test(effectiveNote)) {
      const proceed = confirm(
        `⚠️ SENSITIVE NOTE WARNING for Order [${cleanId}]:\n\n"${effectiveNote}"\n\nThis order has a sensitive note (Hold / Cancel / POS Update / Call). Are you sure you want to proceed and mark it as Full (Cyan)?`
      );
      if (!proceed) return false;
    }

    return true;
  };

  // Open packaging modal for an order (either from scan or table edit)
  const openPackagingModalForOrder = (orderId: string, sheetOrderFallback?: any, isNewScan = false) => {
    const cleanId = String(orderId).trim();
    const existingPkg = partialPackages.find(p => p.orderId.toLowerCase() === cleanId.toLowerCase());
    const sheetOrder = sheetOrderFallback || sheetOrders.find(o => String(o.colB).trim().toLowerCase() === cleanId.toLowerCase());

    // 1. If order does not exist in Google Sheet, show warning message!
    if (!sheetOrder) {
      alert(`⚠️ WARNING: Order [${cleanId}] was not found in your Google Sheet!\n\nPlease check the Order ID or click "Sync with Sheet".`);
      return;
    }

    // 2. If it is scanning a QR code or adding a new order:
    if (isNewScan) {
      const isAlreadyCyan = isOrderCyanInSheet(sheetOrder) || (existingPkg?.isFulfilled ?? false);
      const isAlreadyPartial = isOrderPartialInSheet(sheetOrder) || (existingPkg && !existingPkg.isFulfilled);

      if (isAlreadyCyan) {
        const proceed = confirm(`⚠️ ALREADY FULFILLED / CYAN: Order [${cleanId}] is already cyan-colored in your Google Sheet.\n\nDo you still want to open and modify this order?`);
        if (!proceed) return;
      } else if (isAlreadyPartial) {
        const bagNum = existingPkg?.serialNumber ? ` (Bag #${existingPkg.serialNumber})` : '';
        alert(`ℹ️ ALREADY PARTIAL: Order [${cleanId}] is already partial-colored in your Google Sheet${bagNum}.`);
      }
    }

    // 3. Determine bag number: if active partial pkg exists, keep its serial; otherwise compute next available
    const assignedBag = (existingPkg && !existingPkg.isFulfilled && existingPkg.serialNumber)
      ? existingPkg.serialNumber
      : getNextAvailableBagNumber(cleanId);

    // Determine raw products & packed products (prefer live Google Sheet row if edited!)
    let rawProducts: { name: string; orderedQty: number }[] = [];
    const packedMap = new Map<string, number>();

    let modalSheetUpdated = Boolean(existingPkg?.sheetUpdated);
    let modalSheetChangeSummary = existingPkg?.sheetChangeSummary || "";

    if (existingPkg && !existingPkg.isFulfilled && sheetOrder && sheetOrder.cells) {
      const liveDiff = detectSheetOrderDiff(
        existingPkg,
        sheetOrder.cells,
        sheetOrder.colC,
        sheetOrder.cells?.[3]?.value,
        sheetOrder.cells?.[4]?.value,
        sheetOrder.cells?.[5]?.value
      );
      if (liveDiff.hasChanges) {
        rawProducts = liveDiff.liveProducts;
        liveDiff.adjustedPackedProducts.forEach(p =>
          packedMap.set(String(p.name).trim().toLowerCase(), Number(p.packedQty) || 0)
        );
        modalSheetUpdated = true;
        modalSheetChangeSummary = liveDiff.summary;
      } else {
        rawProducts = Array.isArray(existingPkg.rawProducts) && existingPkg.rawProducts.length > 0
          ? existingPkg.rawProducts
          : extractProductsFromCells(sheetOrder.cells);
        if (Array.isArray(existingPkg.packedProducts)) {
          existingPkg.packedProducts.forEach(p =>
            packedMap.set(String(p.name).trim().toLowerCase(), Number(p.packedQty) || 0)
          );
        }
      }
    } else if (existingPkg && Array.isArray(existingPkg.rawProducts) && existingPkg.rawProducts.length > 0) {
      rawProducts = existingPkg.rawProducts;
      if (Array.isArray(existingPkg.packedProducts)) {
        existingPkg.packedProducts.forEach(p =>
          packedMap.set(String(p.name).trim().toLowerCase(), Number(p.packedQty) || 0)
        );
      }
    } else if (sheetOrder && sheetOrder.cells) {
      rawProducts = extractProductsFromCells(sheetOrder.cells);
    }

    const items: ProductItem[] = rawProducts.map(rp => ({
      name: rp.name,
      orderedQty: rp.orderedQty,
      packedQty: packedMap.get(rp.name.trim().toLowerCase()) || 0
    }));

    const orderContext = existingPkg ? {
      orderId: existingPkg.orderId,
      colA: sheetOrder?.colA || existingPkg.date,
      rawDateScore: sheetOrder?.rawDateScore,
      colB: existingPkg.orderId,
      colC: sheetOrder?.colC ?? existingPkg.note,
      colD: sheetOrder?.cells?.[3]?.value ?? existingPkg.customerName,
      colE: sheetOrder?.cells?.[4]?.value ?? existingPkg.phone,
      colF: sheetOrder?.cells?.[5]?.value ?? existingPkg.address,
      cells: sheetOrder?.cells ?? existingPkg.rawCells,
      rowIndex: sheetOrder?.originalRowIndex ?? existingPkg.rowIndex,
      serialNumber: assignedBag,
      assignedBagNumber: assignedBag,
      isFulfilled: existingPkg.isFulfilled,
      sheetUpdated: modalSheetUpdated,
      sheetChangeSummary: modalSheetChangeSummary
    } : {
      orderId: sheetOrder.colB,
      colA: sheetOrder.colA,
      rawDateScore: sheetOrder.rawDateScore,
      colB: sheetOrder.colB,
      colC: sheetOrder.colC,
      colD: sheetOrder.cells?.[3]?.value || "",
      colE: sheetOrder.cells?.[4]?.value || "",
      colF: sheetOrder.cells?.[5]?.value || "",
      cells: sheetOrder.cells,
      rowIndex: sheetOrder.originalRowIndex,
      serialNumber: assignedBag,
      assignedBagNumber: assignedBag,
      isFulfilled: false,
      sheetUpdated: false,
      sheetChangeSummary: ""
    };

    setEditingOrder(orderContext);
    setModalProducts(items);
    setModalOpen(true);
  };

  // Handle scanned code
  const handleScannedCode = (code: string) => {
    const clean = code.trim();
    if (!clean) return;
    openPackagingModalForOrder(clean, undefined, true);
  };

  // Save changes from modal
  const handleSaveModal = async (forceFulfilled = false) => {
    if (!editingOrder) return;

    // Check if all packed
    const allPacked = modalProducts.length > 0 && modalProducts.every(p => {
      return (forceFulfilled ? p.orderedQty : p.packedQty) >= p.orderedQty;
    });

    const isFulfilled = forceFulfilled || allPacked;

    // Requirement 4: Validate before marking as full
    if (isFulfilled) {
      if (!validateBeforeMarkFull(editingOrder.orderId, editingOrder.colC)) {
        return;
      }
    }

    setIsSaving(true);

    try {
      const rawProducts = modalProducts.map(p => ({
        name: p.name,
        orderedQty: p.orderedQty
      }));

      const packedProducts = modalProducts.map(p => ({
        name: p.name,
        packedQty: forceFulfilled ? p.orderedQty : p.packedQty
      }));

      const payload = {
        orderId: editingOrder.orderId,
        serialNumber: editingOrder.assignedBagNumber || editingOrder.serialNumber,
        packedProducts,
        rawProducts,
        isFulfilled,
        orderData: {
          rowIndex: editingOrder.rowIndex,
          colA: editingOrder.colA,
          colB: editingOrder.colB,
          colC: editingOrder.colC,
          colD: editingOrder.colD,
          colE: editingOrder.colE,
          colF: editingOrder.colF,
          cells: editingOrder.cells
        }
      };

      const res = await fetch('/api/partial', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const json = await res.json();
      if (json.success) {
        showToast(isFulfilled ? `Order ${editingOrder.orderId} marked as Fulfilled!` : `Order ${editingOrder.orderId} saved as Partial (Bag #${editingOrder.assignedBagNumber || editingOrder.serialNumber})!`);
        setModalOpen(false);
        fetchPartialPackages();
      } else {
        alert("Error saving: " + (json.error || "Unknown error"));
      }
    } catch (err: any) {
      alert("Error: " + err.message);
    } finally {
      setIsSaving(false);
    }
  };

  // One-click "Mark as Full" from table
  const handleMarkAsFullDirect = async (pkg: PartialPackageRecord) => {
    // Requirement 4: Validate before marking as full
    if (!validateBeforeMarkFull(pkg.orderId, pkg.note)) return;

    if (!confirm(`Mark Order [${pkg.orderId}] as completely fulfilled and color Cyan in Google Sheet?`)) return;

    try {
      const raw = Array.isArray(pkg.rawProducts) ? pkg.rawProducts : [];
      const packed = raw.map(rp => ({ name: rp.name, packedQty: rp.orderedQty }));

      const res = await fetch('/api/partial', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: pkg.orderId,
          packedProducts: packed,
          rawProducts: raw,
          isFulfilled: true,
          orderData: {
            rowIndex: pkg.rowIndex,
            colA: pkg.date,
            colB: pkg.orderId,
            colC: pkg.note,
            colD: pkg.customerName,
            colE: pkg.phone,
            colF: pkg.address,
            cells: pkg.rawCells
          }
        })
      });

      const json = await res.json();
      if (json.success) {
        showToast(`Order ${pkg.orderId} marked Fulfilled (Cyan)!`);
        fetchPartialPackages();
      } else {
        alert("Error: " + json.error);
      }
    } catch (err: any) {
      alert("Error: " + err.message);
    }
  };

  // Acknowledge Google Sheet edit (clear POS update highlight after physical POS is updated)
  const handleAcknowledgeSheetUpdate = async (orderId: string) => {
    try {
      const res = await fetch('/api/partial', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId, action: 'acknowledgeSheetUpdate' }),
      });
      const json = await res.json();
      if (json.success) {
        setPartialPackages(prev =>
          prev.map(p =>
            p.orderId === orderId
              ? { ...p, sheetUpdated: false, sheetChangeSummary: null }
              : p
          )
        );
        if (editingOrder && editingOrder.orderId === orderId) {
          setEditingOrder((prev: any) =>
            prev ? { ...prev, sheetUpdated: false, sheetChangeSummary: "" } : prev
          );
        }
        showToast(`Order ${orderId} marked as POS Updated!`);
      } else {
        alert("Error: " + (json.error || "Unknown error"));
      }
    } catch (err: any) {
      alert("Error: " + err.message);
    }
  };

  // Delete a single row
  const handleDeleteRow = async (orderId: string) => {
    if (!confirm(`Delete Order [${orderId}] from the partial package list?`)) return;

    try {
      const res = await fetch(`/api/partial?orderId=${encodeURIComponent(orderId)}`, {
        method: 'DELETE'
      });
      const json = await res.json();
      if (json.success) {
        showToast(`Deleted ${orderId}`);
        fetchPartialPackages();
      } else {
        alert("Error deleting: " + json.error);
      }
    } catch (err: any) {
      alert("Error: " + err.message);
    }
  };

  // Bulk remove all fulfilled rows
  const handleRemoveAllFulfilled = async () => {
    const fulfilledCount = partialPackages.filter(p => p.isFulfilled).length;
    if (fulfilledCount === 0) {
      alert("There are no fulfilled orders to remove.");
      return;
    }

    if (!confirm(`Remove all ${fulfilledCount} fulfilled orders from the partial table?`)) return;

    try {
      const res = await fetch('/api/partial?action=clearFulfilled', {
        method: 'DELETE'
      });
      const json = await res.json();
      if (json.success) {
        showToast(`Removed ${json.count || fulfilledCount} fulfilled orders.`);
        fetchPartialPackages();
      } else {
        alert("Error: " + json.error);
      }
    } catch (err: any) {
      alert("Error: " + err.message);
    }
  };

  // -------------------------------------------------------------
  // SHORTAGE CALCULATION & FILTERING ENGINE
  // -------------------------------------------------------------

  // Helper for checking if VU/D tag is due today or earlier
  const isTagDueTodayOrEarlier = (colC: string, orderDateStr: string, todayDateStr: string): boolean => {
    const tagMatches = [...colC.matchAll(/\b(?:VU|D|dispatch)[-\s]*(\d+)\b/gi)];
    if (tagMatches.length === 0) {
      return /\bVU\b/i.test(colC);
    }
    const [todayY, todayM, todayD] = todayDateStr.split('-').map(Number);
    return tagMatches.some(m => {
      const tagDay = parseInt(m[1], 10);
      if (orderDateStr) {
        const [orderY, orderM, orderD] = orderDateStr.split('-').map(Number);
        if (orderY === todayY && orderM === todayM) {
          return tagDay <= todayD;
        }
        let tagY = orderY;
        let tagM = orderM;
        if (tagDay < orderD) {
          tagM += 1;
          if (tagM > 12) { tagM = 1; tagY += 1; }
        }
        const tagDate = `${tagY}-${String(tagM).padStart(2, '0')}-${String(tagDay).padStart(2, '0')}`;
        return tagDate <= todayDateStr;
      }
      return tagDay <= todayD;
    });
  };

  // Available tags strictly from scanned partial orders
  const availablePartialTags = useMemo(() => {
    const tags = new Set<string>();
    partialPackages.forEach(pkg => {
      const note = String(pkg.note || "");
      const matches = note.match(/\b(VU\d+|D\d+|fast)\b/gi);
      if (matches) {
        matches.forEach(t => tags.add(t.toUpperCase()));
      }
    });
    return Array.from(tags).sort();
  }, [partialPackages]);

  // Filtered active partial packages for shortages
  const filteredPartialOrdersForShortages = useMemo(() => {
    const todayStr = getDhakaTodayISO();

    return partialPackages.filter(pkg => {
      // Shortages only apply to unfulfilled packages
      if (pkg.isFulfilled) return false;

      // 1. Tag filter
      if (activeTagFilters.length > 0) {
        const note = String(pkg.note || "").toUpperCase();
        const matchesTag = activeTagFilters.some(f => note.includes(f));
        if (!matchesTag) return false;
      }

      // 2. Date exclusion filter (matches Factory Report)
      if (excludedDates.length > 0) {
        const orderIso = getISODate(pkg.date);
        if (excludedDates.includes(orderIso)) {
          // Excluded date: check VU/D urgent exception
          const colC = String(pkg.note || "");
          const isUrgent = isTagDueTodayOrEarlier(colC, orderIso, todayStr);
          if (!isUrgent) {
            return false; // Excluded!
          }
        }
      }

      return true;
    });
  }, [partialPackages, activeTagFilters, excludedDates]);

  // Calculate aggregated shortages
  const consolidatedShortages = useMemo(() => {
    const shortageMap = new Map<string, number>();

    filteredPartialOrdersForShortages.forEach(pkg => {
      const packedMap = new Map<string, number>();
      if (Array.isArray(pkg.packedProducts)) {
        pkg.packedProducts.forEach(p => packedMap.set(String(p.name).trim().toLowerCase(), Number(p.packedQty) || 0));
      }

      if (Array.isArray(pkg.rawProducts)) {
        pkg.rawProducts.forEach(rp => {
          const ordered = Number(rp.orderedQty) || 1;
          const packed = packedMap.get(String(rp.name).trim().toLowerCase()) || 0;
          const missing = ordered - packed;
          if (missing > 0) {
            const key = rp.name.trim();
            shortageMap.set(key, (shortageMap.get(key) || 0) + missing);
          }
        });
      }
    });

    const list = Array.from(shortageMap.entries()).map(([variantName, shortageQty]) => ({
      variantName,
      shortageQty
    }));

    return list.sort((a, b) => a.variantName.localeCompare(b.variantName));
  }, [filteredPartialOrdersForShortages]);

  const totalShortageUnits = useMemo(() => {
    return consolidatedShortages.reduce((sum, item) => sum + item.shortageQty, 0);
  }, [consolidatedShortages]);

  // Copy Shortages formatted for Google Sheets (TSV)
  const handleCopyShortagesForSheet = () => {
    if (consolidatedShortages.length === 0) {
      alert("No shortages to copy.");
      return;
    }

    let tsv = "SL\tProduct Variant\tShortage Quantity\n";
    consolidatedShortages.forEach((item, index) => {
      tsv += `${index + 1}\t${item.variantName}\t${item.shortageQty}\n`;
    });

    navigator.clipboard.writeText(tsv).then(() => {
      showToast("Copied Shortages Table! You can paste directly into Google Sheets.");
    }).catch(err => {
      console.error(err);
      alert("Failed to copy: " + err.message);
    });
  };

  // Helper to parse VU / D tag and dispatch day for priority ordering
  const parseTagInfo = (note: string | null) => {
    if (!note) return { type: 3, day: Infinity };
    const str = String(note).trim();

    // 1. Check VU first (e.g. VU15, VU 15, VU-15, VU)
    const vuMatch = str.match(/\bvu[-\s]*(\d*)\b/i);
    if (vuMatch) {
      const day = vuMatch[1] ? parseInt(vuMatch[1], 10) : 0;
      return { type: 1, day };
    }

    // 2. Check D or dispatch (e.g. D15, D 15, D-15, dispatch 15)
    const dMatch = str.match(/\b(?:d|dispatch)[-\s]*(\d+)\b/i);
    if (dMatch) {
      const day = parseInt(dMatch[1], 10);
      return { type: 2, day };
    }

    // 3. Other orders
    return { type: 3, day: Infinity };
  };

  // Sort: VU orders first, then D orders, then oldest orders first
  const sortPartialPackages = (list: PartialPackageRecord[]): PartialPackageRecord[] => {
    return [...list].sort((a, b) => {
      // Active orders before Fulfilled orders
      if (a.isFulfilled !== b.isFulfilled) {
        return a.isFulfilled ? 1 : -1;
      }

      const tagA = parseTagInfo(a.note);
      const tagB = parseTagInfo(b.note);

      // 1. VU orders (type 1) before D orders (type 2) before Other orders (type 3)
      if (tagA.type !== tagB.type) {
        return tagA.type - tagB.type;
      }

      // 2. Within VU or D orders, sort by dispatch day ascending
      if (tagA.day !== tagB.day) {
        return tagA.day - tagB.day;
      }

      // 3. Oldest orders first (smaller timestamp = earlier / older)
      const timeA = getOrderTimestampDhaka(a.date, a.rowIndex);
      const timeB = getOrderTimestampDhaka(b.date, b.rowIndex);
      if (timeA !== timeB) {
        return timeA - timeB;
      }

      return (a.rowIndex || 0) - (b.rowIndex || 0);
    });
  };

  // Filtered & Sorted list for the main table: VU first, then D, then oldest orders first
  const displayedPackages = useMemo(() => {
    let list = partialPackages;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      list = list.filter(p => {
        return (
          p.orderId.toLowerCase().includes(q) ||
          (p.customerName && p.customerName.toLowerCase().includes(q)) ||
          (p.phone && p.phone.includes(q)) ||
          (p.note && p.note.toLowerCase().includes(q)) ||
          (p.serialNumber && String(p.serialNumber).includes(q)) ||
          (p.previousSerial && String(p.previousSerial).includes(q)) ||
          (Array.isArray(p.rawProducts) && p.rawProducts.some(rp => rp.name.toLowerCase().includes(q)))
        );
      });
    }
    return sortPartialPackages(list);
  }, [partialPackages, searchQuery]);

  // Pending & Priority Orders computed from live Google Sheet rows + DB partial list
  const todayISO = getDhakaTodayISO();
  const isTodayThursday = isThursdayISO(todayISO);

  const pendingPriorityOrders = useMemo(() => {
    return getPendingPriorityOrders(sheetOrders, partialPackages, todayISO);
  }, [sheetOrders, partialPackages, todayISO]);

  const displayedPendingOrders = useMemo(() => {
    if (!pendingSearchQuery.trim()) return pendingPriorityOrders;
    const q = pendingSearchQuery.toLowerCase();
    return pendingPriorityOrders.filter(item => {
      const o = item.sheetOrder;
      const customer = String(o.cells?.[3]?.value || "").toLowerCase();
      const phone = String(o.cells?.[4]?.value || "").toLowerCase();
      const note = String(o.colC || "").toLowerCase();
      return (
        item.orderId.toLowerCase().includes(q) ||
        customer.includes(q) ||
        phone.includes(q) ||
        note.includes(q) ||
        item.reasons.some(r => r.toLowerCase().includes(q)) ||
        item.products.some(p => p.name.toLowerCase().includes(q))
      );
    });
  }, [pendingPriorityOrders, pendingSearchQuery]);

  // Real-time Priority Conflict Check for the scanned / open modal order
  const modalPriorityConflicts: Record<string, PriorityConflictMatch[]> = useMemo(() => {
    if (!modalOpen || !editingOrder) return {};
    return findPriorityConflictsByProductKey(
      {
        orderId: editingOrder.orderId,
        colA: editingOrder.colA,
        rawDateScore: editingOrder.rawDateScore,
        colC: editingOrder.colC,
      },
      modalProducts.map(p => p.name),
      partialPackages,
      sheetOrders,
      dictionaries,
      todayISO
    );
  }, [modalOpen, editingOrder, modalProducts, partialPackages, sheetOrders, dictionaries, todayISO]);

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900 font-sans pb-16">
      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed top-5 right-5 z-50 bg-gray-900 text-white px-5 py-3 rounded-lg shadow-xl font-bold flex items-center gap-2 border border-gray-700 animate-bounce">
          <span>🔔</span> {toastMessage}
        </div>
      )}

      {/* HEADER BAR */}
      <header className="bg-white border-b border-gray-200 sticky top-0 z-30 shadow-sm print:hidden">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3.5 flex flex-wrap justify-between items-center gap-4">
          <div className="flex items-center gap-3">
            <span className="text-3xl">📦</span>
            <div>
              <h1 className="text-2xl font-black text-gray-900 tracking-tight">Partial Packaging Center</h1>
              <p className="text-xs text-gray-500 font-medium">Manage incomplete orders, assign poly bag serial numbers, track shortages</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setScannerOpen(true)}
              className="bg-purple-600 hover:bg-purple-700 text-white font-bold px-3.5 py-2 rounded-lg shadow transition flex items-center gap-1.5 text-sm"
            >
              📷 Scan Package
            </button>

            <button
              onClick={() => fetchPartialPackages(true)}
              disabled={isSyncing}
              className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold px-3.5 py-2 rounded-lg shadow transition flex items-center gap-1.5 text-sm"
              title="Refresh and sync row indices, notes, and colors with Google Sheet"
            >
              {isSyncing ? "🔄 Syncing..." : "🔄 Sync with Sheet"}
            </button>

            <button
              onClick={() => setActiveTab('table')}
              className={`font-bold px-3.5 py-2 rounded-lg shadow transition flex items-center gap-1.5 text-sm border ${
                activeTab === 'table'
                  ? 'bg-gray-900 text-white border-gray-900'
                  : 'bg-white hover:bg-gray-100 text-gray-800 border-gray-300'
              }`}
            >
              📋 Partial Table
            </button>

            <button
              onClick={() => setActiveTab('pending')}
              className={`font-bold px-3.5 py-2 rounded-lg shadow transition flex items-center gap-1.5 text-sm border ${
                activeTab === 'pending'
                  ? 'bg-rose-600 text-white border-rose-600'
                  : 'bg-rose-50 hover:bg-rose-100 text-rose-800 border-rose-300'
              }`}
            >
              <span>⏳ Pending & Priority</span>
              <span className={`px-1.5 py-0.5 rounded-full text-xs font-black ${
                activeTab === 'pending' ? 'bg-white text-rose-700' : 'bg-rose-600 text-white'
              }`}>
                {pendingPriorityOrders.length}
              </span>
            </button>

            <button
              onClick={() => setActiveTab('shortages')}
              className={`font-bold px-3.5 py-2 rounded-lg shadow transition flex items-center gap-1.5 text-sm border ${
                activeTab === 'shortages'
                  ? 'bg-amber-600 text-white border-amber-600'
                  : 'bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300'
              }`}
            >
              🖨️ Shortages & Print
            </button>

            <button
              onClick={handleRemoveAllFulfilled}
              className="bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 font-bold px-3 py-2 rounded-lg shadow-sm transition text-sm"
              title="Remove all completed orders from the visual history"
            >
              🗑️ Clear Fulfilled
            </button>

            <button
              onClick={() => window.location.href = '/'}
              className="bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold px-3 py-2 rounded-lg shadow-sm transition text-sm"
            >
              🏠 Home
            </button>
          </div>
        </div>
      </header>

      {/* ========================================================= */}
      {/* VIEW A: MAIN PARTIAL ORDERS TABLE                         */}
      {/* ========================================================= */}
      {activeTab === 'table' && (
        <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 mt-6">
          {/* Top Info & Quick Search */}
          <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-4 mb-6 flex flex-col md:flex-row justify-between items-center gap-4">
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                <span className="w-3.5 h-3.5 rounded-full bg-[#88f7af] border border-green-500 inline-block"></span>
                <span className="text-xs font-bold text-gray-700">
                  Active Partial: {partialPackages.filter(p => !p.isFulfilled).length}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-3.5 h-3.5 rounded-full bg-[#00ffff] border border-cyan-500 inline-block"></span>
                <span className="text-xs font-bold text-cyan-800">
                  Fulfilled History: {partialPackages.filter(p => p.isFulfilled).length}
                </span>
              </div>
              {partialPackages.some(p => p.sheetUpdated && !p.isFulfilled) && (
                <div className="flex items-center gap-1.5 bg-amber-100 border border-amber-400 text-amber-900 px-2.5 py-1 rounded-full animate-pulse">
                  <span className="text-xs font-black">
                    📝 Sheet Edited (Update POS): {partialPackages.filter(p => p.sheetUpdated && !p.isFulfilled).length}
                  </span>
                </div>
              )}
            </div>

            {/* Quick manual entry input */}
            <div className="flex items-center gap-2 w-full md:w-auto">
              <input
                type="text"
                placeholder="Scan / Type Order ID (e.g. SC53358)..."
                value={manualOrderId}
                onChange={e => setManualOrderId(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && manualOrderId.trim()) {
                    handleScannedCode(manualOrderId);
                    setManualOrderId('');
                  }
                }}
                className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm font-semibold outline-none focus:ring-2 focus:ring-purple-500 w-full md:w-64"
              />
              <button
                onClick={() => {
                  if (manualOrderId.trim()) {
                    handleScannedCode(manualOrderId);
                    setManualOrderId('');
                  }
                }}
                className="bg-gray-800 hover:bg-black text-white px-3 py-1.5 rounded-lg text-sm font-bold shadow"
              >
                Pack
              </button>
            </div>

            {/* Search filter for table */}
            <div className="w-full md:w-64">
              <input
                type="text"
                placeholder="🔍 Search in table..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm font-semibold outline-none focus:ring-2 focus:ring-blue-500 w-full"
              />
            </div>
          </div>

          {/* MAIN TABLE */}
          <div className="bg-white rounded-xl shadow-md border border-gray-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead className="bg-gray-800 text-white uppercase text-xs tracking-wider">
                  <tr>
                    <th className="p-3 border-r border-gray-700 text-center w-24">Serial #</th>
                    <th className="p-3 border-r border-gray-700 min-w-[220px]">Products & Status</th>
                    <th className="p-3 border-r border-gray-700 text-center whitespace-nowrap">Actions</th>
                    <th className="p-3 border-r border-gray-700">Status / Note (C)</th>
                    <th className="p-3 border-r border-gray-700 whitespace-nowrap">Date (A)</th>
                    <th className="p-3 border-r border-gray-700 whitespace-nowrap">Order ID (B)</th>
                    <th className="p-3 border-r border-gray-700">Customer (D)</th>
                    <th className="p-3 border-r border-gray-700">Phone (E)</th>
                    <th className="p-3 min-w-[140px]">Address (F)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {isLoading ? (
                    <tr>
                      <td colSpan={9} className="p-12 text-center text-gray-500 font-semibold animate-pulse">
                        Loading partial orders...
                      </td>
                    </tr>
                  ) : displayedPackages.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="p-12 text-center text-gray-400 italic">
                        {searchQuery ? "No matching partial packages found." : "No partial packages yet. Click 'Scan Package' or enter an Order ID above to begin!"}
                      </td>
                    </tr>
                  ) : (
                    displayedPackages.map((pkg) => {
                      const isFulfilled = pkg.isFulfilled;
                      const hasNoteWarning = pkg.note && NOTE_WARNING_REGEX.test(pkg.note);

                      // Build product summary
                      const packedMap = new Map<string, number>();
                      if (Array.isArray(pkg.packedProducts)) {
                        pkg.packedProducts.forEach(p => packedMap.set(String(p.name).trim().toLowerCase(), Number(p.packedQty) || 0));
                      }

                      const totalOrdered = Array.isArray(pkg.rawProducts)
                        ? pkg.rawProducts.reduce((sum, p) => sum + (Number(p.orderedQty) || 1), 0)
                        : 0;
                      const totalPacked = Array.isArray(pkg.packedProducts)
                        ? pkg.packedProducts.reduce((sum, p) => sum + (Number(p.packedQty) || 0), 0)
                        : 0;

                      return (
                        <tr
                          key={pkg.id}
                          className={`transition-colors ${
                            pkg.notFoundInSheet
                              ? 'bg-red-50/70 hover:bg-red-100/70 border-l-4 border-l-red-500'
                              : pkg.sheetUpdated && !isFulfilled
                              ? 'bg-amber-100/85 hover:bg-amber-200/75 border-l-4 border-l-amber-600'
                              : isFulfilled
                              ? 'bg-[#00ffff]/20 hover:bg-[#00ffff]/30'
                              : 'bg-white hover:bg-green-50/50'
                          }`}
                        >
                          {/* 1. SERIAL NUMBER */}
                          <td className="p-3 border-r border-gray-200 text-center font-bold">
                            {isFulfilled ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-black bg-cyan-100 text-cyan-800 border border-cyan-400">
                                ✓ Full {pkg.previousSerial ? `(was #${pkg.previousSerial})` : ''}
                              </span>
                            ) : (
                              <span className="inline-flex items-center justify-center font-black text-sm bg-amber-500 text-white w-8 h-8 rounded-full shadow-sm">
                                #{pkg.serialNumber}
                              </span>
                            )}
                          </td>

                          {/* 2. PRODUCTS & STATUS */}
                          <td className="p-3 border-r border-gray-200">
                            <div className="space-y-1">
                              {pkg.sheetUpdated && !isFulfilled && (
                                <div className="mb-2 p-2 rounded-lg bg-amber-50 border-2 border-amber-500 text-amber-950 shadow-sm space-y-1">
                                  <div className="flex items-center justify-between gap-2 flex-wrap">
                                    <span className="text-[11px] font-black text-red-700 flex items-center gap-1 animate-pulse">
                                      📝 SHEET EDITED — UPDATE POS!
                                    </span>
                                    <button
                                      onClick={() => handleAcknowledgeSheetUpdate(pkg.orderId)}
                                      className="bg-amber-600 hover:bg-amber-700 text-white text-[10px] font-black px-2 py-0.5 rounded shadow transition"
                                      title="পস পেপার আপডেট করা হয়ে গেলে এখানে ক্লিক করে হাইলাইট সরিয়ে ফেলুন"
                                    >
                                      ✓ POS Updated
                                    </button>
                                  </div>
                                  {pkg.sheetChangeSummary && (
                                    <p className="text-[11px] font-bold text-amber-950 leading-snug break-words">
                                      {pkg.sheetChangeSummary}
                                    </p>
                                  )}
                                </div>
                              )}
                              <div className="flex items-center gap-2 mb-1">
                                <span className={`text-[10px] font-black uppercase px-1.5 py-0.5 rounded ${
                                  isFulfilled ? 'bg-cyan-200 text-cyan-900' : 'bg-green-100 text-green-800 border border-green-300'
                                }`}>
                                  {totalPacked}/{totalOrdered} Units Packed
                                </span>
                              </div>
                              {Array.isArray(pkg.rawProducts) && pkg.rawProducts.map((rp, i) => {
                                const packed = packedMap.get(rp.name.trim().toLowerCase()) || 0;
                                const isComplete = packed >= rp.orderedQty;
                                return (
                                  <div key={i} className="text-xs flex items-center justify-between gap-2 border-b border-gray-100 last:border-b-0 py-0.5">
                                    <span className={`truncate ${isComplete ? 'text-gray-500 line-through' : 'font-bold text-gray-900'}`}>
                                      {rp.name}
                                    </span>
                                    <span className="font-mono text-[11px] whitespace-nowrap">
                                      <span className={packed > 0 ? 'text-green-700 font-bold' : 'text-gray-400'}>{packed}</span>
                                      <span className="text-gray-400">/{rp.orderedQty}</span>
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          </td>

                          {/* 3. ACTIONS */}
                          <td className="p-3 border-r border-gray-200 text-center whitespace-nowrap">
                            <div className="flex items-center justify-center gap-1.5">
                              <button
                                onClick={() => openPackagingModalForOrder(pkg.orderId)}
                                className="bg-gray-100 hover:bg-gray-200 text-gray-800 p-1.5 rounded text-xs font-bold border border-gray-300"
                                title="Edit Packed Items"
                              >
                                ✏️ Edit
                              </button>

                              {!isFulfilled && (
                                <button
                                  onClick={() => handleMarkAsFullDirect(pkg)}
                                  className="bg-green-600 hover:bg-green-700 text-white px-2 py-1.5 rounded text-xs font-bold shadow"
                                  title="Mark as Full Directly (Cyan)"
                                >
                                  ✅ Mark as Full
                                </button>
                              )}

                              <button
                                onClick={() => handleDeleteRow(pkg.orderId)}
                                className="bg-red-50 hover:bg-red-100 text-red-600 p-1.5 rounded text-xs font-bold border border-red-200"
                                title="Delete from Partial Table"
                              >
                                🗑️
                              </button>
                            </div>
                          </td>

                          {/* 4. NOTE / STATUS (Col C) with eye-catching flag */}
                          <td className="p-3 border-r border-gray-200">
                            {pkg.note ? (
                              hasNoteWarning ? (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-black bg-red-600 text-white shadow animate-pulse">
                                  ⚠️ {pkg.note}
                                </span>
                              ) : (
                                <span className="font-semibold text-xs text-slate-800 bg-slate-100 border border-slate-300 px-2.5 py-1 rounded">
                                  {pkg.note}
                                </span>
                              )
                            ) : (
                              <span className="text-gray-400 italic text-xs">—</span>
                            )}
                          </td>

                          {/* 5. DATE (Col A) */}
                          <td className="p-3 border-r border-gray-200 whitespace-nowrap text-gray-800 font-semibold text-xs">
                            {pkg.date || "—"}
                          </td>

                          {/* 6. ORDER ID (Col B) */}
                          <td className="p-3 border-r border-gray-200 whitespace-nowrap">
                            <div className="flex flex-col">
                              <span className="font-black text-base text-blue-800">{pkg.orderId}</span>
                              {pkg.notFoundInSheet && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-black text-red-700 bg-red-100 border border-red-300 px-1.5 py-0.5 rounded shadow-sm mt-1 animate-pulse" title="This order row was not found in Column B of Google Sheet">
                                  ⚠️ Not found in Sheet
                                </span>
                              )}
                            </div>
                          </td>

                          {/* 7. CUSTOMER NAME (Col D) */}
                          <td className="p-3 border-r border-gray-200 font-semibold text-gray-900 text-sm">
                            {pkg.customerName || "—"}
                          </td>

                          {/* 8. PHONE (Col E) */}
                          <td className="p-3 border-r border-gray-200 font-mono text-xs text-gray-700 whitespace-nowrap">
                            {pkg.phone || "—"}
                          </td>

                          {/* 9. ADDRESS (Col F) */}
                          <td className="p-3 text-xs text-gray-600 max-w-[180px] truncate" title={pkg.address || ""}>
                            {pkg.address || "—"}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </main>
      )}

      {/* ========================================================= */}
      {/* VIEW C: PENDING & PRIORITY ORDERS TABLE                   */}
      {/* ========================================================= */}
      {activeTab === 'pending' && (
        <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 mt-6">
          <div className="bg-white rounded-xl shadow-md border border-gray-200 p-5 mb-6">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <h2 className="text-xl font-black text-gray-900 flex items-center gap-2">
                  <span>⏳</span> Pending & Priority Orders (Google Sheet)
                </h2>
                <p className="text-xs text-gray-600 mt-1">
                  Sorted by Priority: <strong>VU (Past) &gt; D (Past) &gt; VU (Today) &gt; D (Today){isTodayThursday ? ' > Fri VU > Fri D' : ''} &gt; Oldest Date (3+ Days)</strong> — Today: <span className="font-mono font-bold text-gray-800">{todayISO}</span>
                </p>
                {isTodayThursday && (
                  <div className="mt-2 inline-flex items-center gap-1.5 bg-amber-100 text-amber-900 border border-amber-300 px-3 py-1 rounded-md text-xs font-bold">
                    <span>🗓️</span>
                    <span>বৃহস্পতিবার বিশেষ নিয়ম সক্রিয়: আগামীকাল শুক্রবার ফ্যাক্টরি বন্ধ থাকায় শুক্রবারের VU ও D অর্ডারগুলোও যুক্ত করা হয়েছে।</span>
                  </div>
                )}
              </div>

              <div className="w-full md:w-72">
                <input
                  type="text"
                  placeholder="🔍 Search pending orders..."
                  value={pendingSearchQuery}
                  onChange={e => setPendingSearchQuery(e.target.value)}
                  className="border border-gray-300 rounded-lg px-3 py-2 text-sm font-semibold outline-none focus:ring-2 focus:ring-rose-500 w-full"
                />
              </div>
            </div>

            {/* Priority summary pills */}
            <div className="flex flex-wrap items-center gap-2 mt-4 pt-3 border-t border-gray-100 text-xs font-bold">
              <span className="bg-gray-100 text-gray-800 px-2.5 py-1 rounded-md border border-gray-300">
                Total: {displayedPendingOrders.length}
              </span>
              <span className="bg-red-50 text-red-700 px-2.5 py-1 rounded-md border border-red-200">
                Past VU/D: {displayedPendingOrders.filter(r => r.rank.tier === 1 || r.rank.tier === 2).length}
              </span>
              <span className="bg-orange-50 text-orange-700 px-2.5 py-1 rounded-md border border-orange-200">
                Today VU/D: {displayedPendingOrders.filter(r => r.rank.tier === 3 || r.rank.tier === 4).length}
              </span>
              {isTodayThursday && (
                <span className="bg-amber-50 text-amber-800 px-2.5 py-1 rounded-md border border-amber-200">
                  Fri VU/D (Thu Dispatch): {displayedPendingOrders.filter(r => r.rank.tier === 5 || r.rank.tier === 6).length}
                </span>
              )}
              <span className="bg-purple-50 text-purple-700 px-2.5 py-1 rounded-md border border-purple-200">
                3+ Days Pending: {displayedPendingOrders.filter(r => r.ageDays !== null && r.ageDays >= 3).length}
              </span>
            </div>
          </div>

          <div className="bg-white rounded-xl shadow-md border border-gray-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead className="bg-gray-800 text-white uppercase text-xs tracking-wider">
                  <tr>
                    <th className="p-3 border-r border-gray-700 text-center w-14">#</th>
                    <th className="p-3 border-r border-gray-700 whitespace-nowrap">Priority / Reason</th>
                    <th className="p-3 border-r border-gray-700 whitespace-nowrap">Date (A)</th>
                    <th className="p-3 border-r border-gray-700 whitespace-nowrap">Order ID (B)</th>
                    <th className="p-3 border-r border-gray-700">Status / Note (C)</th>
                    <th className="p-3 border-r border-gray-700 min-w-[220px]">Products</th>
                    <th className="p-3 border-r border-gray-700">Customer (D)</th>
                    <th className="p-3 border-r border-gray-700">Phone (E)</th>
                    <th className="p-3 min-w-[140px]">Address (F)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {sheetOrders.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="p-12 text-center text-gray-500 font-semibold animate-pulse">
                        Loading Google Sheet orders...
                      </td>
                    </tr>
                  ) : displayedPendingOrders.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="p-12 text-center text-gray-400 italic">
                        {pendingSearchQuery ? "No matching pending orders found." : "All priority & 3+ day orders are already partial or fulfilled!"}
                      </td>
                    </tr>
                  ) : (
                    displayedPendingOrders.map((item, idx) => {
                      const o = item.sheetOrder;
                      const noteStr = String(o.colC || "");
                      const hasNoteWarning = noteStr && NOTE_WARNING_REGEX.test(noteStr);
                      const customerName = o.cells?.[3]?.value || "";
                      const phone = o.cells?.[4]?.value || "";
                      const address = o.cells?.[5]?.value || "";

                      let tierBadgeStyle = "bg-purple-100 text-purple-900 border-purple-300";
                      if (item.rank.tier === 1) tierBadgeStyle = "bg-red-600 text-white border-red-700";
                      else if (item.rank.tier === 2) tierBadgeStyle = "bg-rose-500 text-white border-rose-600";
                      else if (item.rank.tier === 3) tierBadgeStyle = "bg-orange-500 text-white border-orange-600";
                      else if (item.rank.tier === 4) tierBadgeStyle = "bg-amber-500 text-white border-amber-600";
                      else if (item.rank.tier === 5 || item.rank.tier === 6) tierBadgeStyle = "bg-yellow-300 text-yellow-950 border-yellow-500";

                      return (
                        <tr key={`${item.orderId}-${idx}`} className="hover:bg-rose-50/40 transition-colors">
                          <td className="p-3 border-r border-gray-200 text-center font-bold text-gray-500">
                            {idx + 1}
                          </td>

                          <td className="p-3 border-r border-gray-200 whitespace-nowrap">
                            <div className="flex flex-col gap-1">
                              {item.reasons.map((reason, rIdx) => (
                                <span
                                  key={rIdx}
                                  className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-black border w-fit ${
                                    rIdx === 0 ? tierBadgeStyle : 'bg-gray-100 text-gray-700 border-gray-300'
                                  }`}
                                >
                                  {reason}
                                </span>
                              ))}
                            </div>
                          </td>

                          <td className="p-3 border-r border-gray-200 whitespace-nowrap text-xs">
                            <div className="font-bold text-gray-900">{item.orderDateISO || "—"}</div>
                            {o.colA && o.colA !== item.orderDateISO && (
                              <div className="text-[10px] text-gray-500">{o.colA}</div>
                            )}
                          </td>

                          <td className="p-3 border-r border-gray-200 whitespace-nowrap font-black text-base text-blue-800">
                            {item.orderId}
                          </td>

                          <td className="p-3 border-r border-gray-200">
                            {noteStr ? (
                              hasNoteWarning ? (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-black bg-red-600 text-white shadow animate-pulse">
                                  ⚠️ {noteStr}
                                </span>
                              ) : (
                                <span className="font-semibold text-xs text-slate-800 bg-slate-100 border border-slate-300 px-2.5 py-1 rounded">
                                  {noteStr}
                                </span>
                              )
                            ) : (
                              <span className="text-gray-400 italic text-xs">—</span>
                            )}
                          </td>

                          <td className="p-3 border-r border-gray-200">
                            {item.products.length === 0 ? (
                              <span className="text-gray-400 italic text-xs">—</span>
                            ) : (
                              <div className="space-y-0.5">
                                {item.products.map((rp, pIdx) => (
                                  <div key={pIdx} className="text-xs flex items-center justify-between gap-2 border-b border-gray-100 last:border-b-0 py-0.5">
                                    <span className="font-bold text-gray-900 truncate">{rp.name}</span>
                                    <span className="font-mono text-[11px] font-bold text-blue-700 whitespace-nowrap">
                                      x{rp.orderedQty}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </td>

                          <td className="p-3 border-r border-gray-200 font-semibold text-gray-900 text-sm">
                            {customerName || "—"}
                          </td>

                          <td className="p-3 border-r border-gray-200 font-mono text-xs text-gray-700 whitespace-nowrap">
                            {phone || "—"}
                          </td>

                          <td className="p-3 text-xs text-gray-600 max-w-[180px] truncate" title={address}>
                            {address || "—"}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </main>
      )}

      {/* ========================================================= */}
      {/* VIEW B: SHORTAGES & PRINTING SECTION                      */}
      {/* ========================================================= */}
      {activeTab === 'shortages' && (
        <main className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 mt-6">
          <div className="bg-white rounded-xl shadow-lg border border-gray-200 p-6">
            {/* Top Toolbar */}
            <div className="flex flex-wrap justify-between items-center gap-4 mb-6 pb-4 border-b border-gray-200">
              <div>
                <h2 className="text-2xl font-black text-gray-900 flex items-center gap-2">
                  <span>📉</span> Partial Shortages & Production Needs
                </h2>
                <p className="text-xs text-gray-500 font-medium">Items preventing active partial packages from being fulfilled</p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={handleCopyShortagesForSheet}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-4 py-2 rounded-lg shadow transition flex items-center gap-1.5 text-sm"
                  title="Copy as TSV ready to paste directly into Google Sheets"
                >
                  📋 Copy for Sheet
                </button>

                <button
                  onClick={() => window.print()}
                  className="bg-gray-800 hover:bg-black text-white font-bold px-4 py-2 rounded-lg shadow transition flex items-center gap-1.5 text-sm"
                >
                  🖨️ Print Shortage List
                </button>
              </div>
            </div>

            {/* FILTERS BAR: Calendar Exclusion & Scanned Tags */}
            <div className="flex flex-wrap items-center gap-3 mb-6 bg-gray-50 p-3 rounded-lg border border-gray-200">
              {/* Date Exclusion Picker */}
              <div className="flex flex-wrap items-center bg-white border border-gray-300 rounded-md p-1 shadow-sm min-h-[38px]">
                <span className="text-gray-400 text-sm mx-1.5" title="Exclude Dates">📅</span>

                {excludedDates.map(date => (
                  <span key={date} className="flex items-center bg-rose-50 text-rose-700 border border-rose-200 text-xs font-semibold px-2 py-0.5 rounded mr-1.5 my-0.5">
                    Exclude: {date}
                    <button
                      onClick={() => setExcludedDates(prev => prev.filter(d => d !== date))}
                      className="ml-1 text-rose-400 hover:text-rose-700 font-bold"
                    >
                      ✕
                    </button>
                  </span>
                ))}

                <input
                  type="date"
                  onChange={e => {
                    const val = e.target.value;
                    if (val && !excludedDates.includes(val)) {
                      setExcludedDates(prev => [...prev, val].sort());
                    }
                    setTimeout(() => { if (e.target) e.target.value = ''; }, 0);
                  }}
                  className="outline-none text-xs font-semibold text-gray-700 bg-transparent cursor-pointer ml-1"
                  title="Pick Date to Exclude"
                />

                {excludedDates.length > 0 && (
                  <button
                    onClick={() => setExcludedDates([])}
                    className="ml-auto mr-1.5 text-xs text-red-500 hover:text-red-700 font-bold"
                  >
                    Clear
                  </button>
                )}
              </div>

              {/* Tag Filters (strictly from scanned partial orders) */}
              <div className="relative">
                <div className="flex flex-wrap items-center bg-white border border-gray-300 rounded-md p-1 shadow-sm min-h-[38px]">
                  <span className="text-gray-400 text-sm mx-1.5">🏷️</span>

                  {activeTagFilters.map(tag => (
                    <span key={tag} className="flex items-center bg-blue-100 text-blue-800 text-xs font-bold px-2 py-0.5 rounded mr-1.5 my-0.5">
                      {tag}
                      <button
                        onClick={() => setActiveTagFilters(prev => prev.filter(t => t !== tag))}
                        className="ml-1 text-blue-500 hover:text-blue-700 font-bold"
                      >
                        ✕
                      </button>
                    </span>
                  ))}

                  <button
                    onClick={() => setIsTagDropdownOpen(!isTagDropdownOpen)}
                    className="text-xs font-bold text-gray-700 hover:text-blue-600 px-2 py-1 flex items-center gap-1"
                  >
                    + Add Filter ▾
                  </button>

                  {activeTagFilters.length > 0 && (
                    <button
                      onClick={() => setActiveTagFilters([])}
                      className="ml-1 text-xs text-red-500 hover:text-red-700 font-bold mr-1"
                    >
                      Clear
                    </button>
                  )}
                </div>

                {/* Dropdown Options */}
                {isTagDropdownOpen && (
                  <div className="absolute left-0 mt-1 w-48 bg-white border border-gray-200 rounded-lg shadow-xl z-50 py-1 max-h-56 overflow-y-auto">
                    {availablePartialTags.length === 0 ? (
                      <div className="p-3 text-xs text-gray-400 italic text-center">
                        No tags found in partial orders
                      </div>
                    ) : (
                      availablePartialTags
                        .filter(t => !activeTagFilters.includes(t))
                        .map(tag => (
                          <button
                            key={tag}
                            onClick={() => {
                              setActiveTagFilters(prev => [...prev, tag]);
                              setIsTagDropdownOpen(false);
                            }}
                            className="w-full text-left px-3 py-1.5 text-xs font-bold text-gray-800 hover:bg-blue-50 hover:text-blue-700"
                          >
                            {tag}
                          </button>
                        ))
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Consolidated Shortages Table */}
            <div className="overflow-hidden border border-gray-300 rounded-lg">
              <table className="w-full text-left border-collapse text-sm">
                <thead className="bg-gray-100 text-gray-800 text-xs uppercase font-bold border-b border-gray-300">
                  <tr>
                    <th className="p-3 border-r border-gray-300 text-center w-16">SL</th>
                    <th className="p-3 border-r border-gray-300">B (Product Variant)</th>
                    <th className="p-3 text-center w-36">C (Shortage Qty)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {consolidatedShortages.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="p-8 text-center text-gray-400 italic">
                        No shortages! All items in active packages are packed or no orders match current filters.
                      </td>
                    </tr>
                  ) : (
                    consolidatedShortages.map((item, idx) => (
                      <tr key={idx} className="hover:bg-gray-50 transition-colors">
                        <td className="p-3 border-r border-gray-200 text-center font-bold text-gray-500">
                          {idx + 1}
                        </td>
                        <td className="p-3 border-r border-gray-200 font-bold text-gray-900">
                          {item.variantName}
                        </td>
                        <td className="p-3 text-center font-black text-red-600 text-base">
                          {item.shortageQty}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                {consolidatedShortages.length > 0 && (
                  <tfoot className="bg-amber-50 font-black text-gray-900 border-t-2 border-gray-300">
                    <tr>
                      <td colSpan={2} className="p-3 text-right uppercase tracking-wider">
                        Total Shortage Units:
                      </td>
                      <td className="p-3 text-center text-xl text-red-700 font-black">
                        {totalShortageUnits}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        </main>
      )}

      {/* ========================================================= */}
      {/* MODAL 1: QR CODE SCANNER MODAL                            */}
      {/* ========================================================= */}
      {scannerOpen && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full overflow-hidden border border-gray-200">
            <div className="bg-purple-700 text-white p-4 flex justify-between items-center">
              <h3 className="font-black text-lg flex items-center gap-2">
                <span>📷</span> Scan Order QR Code
              </h3>
              <button
                onClick={() => setScannerOpen(false)}
                className="text-white hover:text-gray-200 font-bold text-xl"
              >
                ✕
              </button>
            </div>

            <div className="p-4">
              <p className="text-xs text-gray-500 mb-3 text-center">
                Point your camera at the POS QR code on the order bag or paper.
              </p>
              <div id="partial-qr-reader" className="w-full"></div>
            </div>

            <div className="p-4 bg-gray-50 border-t border-gray-200 flex justify-end">
              <button
                onClick={() => setScannerOpen(false)}
                className="bg-gray-300 hover:bg-gray-400 text-gray-800 font-bold px-4 py-2 rounded-lg text-sm"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* MODAL 2: PACK PRODUCTS MODAL (WITH DYNAMIC QTY INPUT)     */}
      {/* ========================================================= */}
      {modalOpen && editingOrder && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden border border-gray-200">
            {/* Header */}
            <div className="bg-gray-900 text-white p-5 flex justify-between items-start">
              <div>
                <div className="flex items-center gap-3 flex-wrap">
                  <h3 className="font-black text-2xl text-blue-400">{editingOrder.orderId}</h3>
                  <span className="bg-amber-500 text-white font-black text-xs px-3 py-1 rounded-full shadow flex items-center gap-1.5 border border-amber-400">
                    🛍️ Bag #{editingOrder.assignedBagNumber || editingOrder.serialNumber || 1}
                  </span>
                  {editingOrder.isFulfilled && (
                    <span className="bg-cyan-500 text-gray-900 font-black text-xs px-2.5 py-1 rounded-full">
                      ✓ Fulfilled
                    </span>
                  )}
                  {editingOrder.colA && (
                    <span className="bg-gray-800 text-gray-200 border border-gray-600 font-mono text-xs px-2 py-0.5 rounded">
                      📅 {getISODate(editingOrder.rawDateScore ?? editingOrder.colA) || editingOrder.colA}
                    </span>
                  )}
                </div>
                <p className="text-sm text-gray-300 mt-1 font-semibold">{editingOrder.colD || "No Name"} • {editingOrder.colE || "No Phone"}</p>
                <p className="text-xs text-gray-400 truncate max-w-md">{editingOrder.colF || "No Address"}</p>
              </div>

              <button
                onClick={() => setModalOpen(false)}
                className="text-gray-400 hover:text-white font-bold text-2xl"
              >
                ✕
              </button>
            </div>

            {/* Note Banner */}
            {editingOrder.colC && (
              <div className={`p-3 text-xs font-bold border-b flex items-center gap-2 ${
                NOTE_WARNING_REGEX.test(editingOrder.colC)
                  ? 'bg-red-600 text-white shadow-md animate-pulse'
                  : 'bg-slate-100 text-slate-800 border-slate-200'
              }`}>
                <span>{NOTE_WARNING_REGEX.test(editingOrder.colC) ? '🚨 CRITICAL NOTE / HOLD:' : '📝 Note:'}</span>
                <span>{editingOrder.colC}</span>
              </div>
            )}

            {/* Sheet Edited Banner inside Modal */}
            {editingOrder.sheetUpdated && !editingOrder.isFulfilled && (
              <div className="p-3 bg-amber-100 border-b-2 border-amber-500 text-amber-950 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs space-y-0.5 flex-1 min-w-0">
                  <div className="font-black text-red-700 flex items-center gap-1.5">
                    <span>📝</span>
                    <span>গুগল শিটে অর্ডার এডিট করা হয়েছে — আপনার হাতের পস পেপার আপডেট করুন!</span>
                  </div>
                  {editingOrder.sheetChangeSummary && (
                    <div className="font-bold text-amber-950 break-words">
                      {editingOrder.sheetChangeSummary}
                    </div>
                  )}
                </div>
                <button
                  onClick={() => handleAcknowledgeSheetUpdate(editingOrder.orderId)}
                  className="bg-amber-600 hover:bg-amber-700 text-white text-xs font-black px-3 py-1.5 rounded-lg shadow shrink-0"
                >
                  ✓ POS Updated
                </button>
              </div>
            )}

            {/* Products Selection List */}
            <div className="p-6 overflow-y-auto flex-1">
              {/* Top Vertical Priority Alert Banner (when any item has higher-priority conflicts) */}
              {(() => {
                const conflictCount = modalProducts.filter(p => {
                  const k = resolveCanonicalProductKey(p.name, dictionaries);
                  return k && (modalPriorityConflicts[k]?.length || 0) > 0;
                }).length;
                if (conflictCount === 0) return null;
                return (
                  <div className="mb-4 p-3.5 rounded-xl bg-amber-50 border-2 border-amber-500 text-amber-950 shadow-sm space-y-1">
                    <div className="font-black text-sm text-red-700 flex items-center gap-2">
                      <span>🚨</span>
                      <span>প্রায়োরিটি সতর্কতা: {conflictCount}টি আইটেম বেশি প্রায়োরিটির অর্ডার / পার্শিয়াল ব্যাগে প্রয়োজন!</span>
                    </div>
                    <p className="text-xs text-amber-900 font-medium">
                      নিচে হলুদ/কমলা রঙে হাইলাইট করা আইটেমগুলোর ঠিক নিচে কোন পার্শিয়াল ব্যাগ বা অর্ডার আগে যাবে তা দেখানো হয়েছে।
                    </p>
                  </div>
                );
              })()}

              <div className="flex justify-between items-center mb-3">
                <h4 className="text-sm font-black uppercase text-gray-700 tracking-wider">
                  Select Packed Products
                </h4>
                <div className="flex gap-2">
                  <button
                    onClick={() => {
                      setModalProducts(prev => prev.map(p => ({ ...p, packedQty: p.orderedQty })));
                    }}
                    className="text-xs font-bold text-blue-600 hover:text-blue-800"
                  >
                    Select All
                  </button>
                  <span className="text-gray-300">|</span>
                  <button
                    onClick={() => {
                      setModalProducts(prev => prev.map(p => ({ ...p, packedQty: 0 })));
                    }}
                    className="text-xs font-bold text-red-600 hover:text-red-800"
                  >
                    Unselect All
                  </button>
                </div>
              </div>

              {modalProducts.length === 0 ? (
                <div className="p-8 text-center text-gray-400 italic">
                  No products parsed for this order in Google Sheets.
                </div>
              ) : (
                <div className="space-y-3">
                  {modalProducts.map((p, index) => {
                    const isFullyPacked = p.packedQty >= p.orderedQty;
                    const isPartiallyPacked = p.packedQty > 0 && p.packedQty < p.orderedQty;
                    const canonicalKey = resolveCanonicalProductKey(p.name, dictionaries);
                    const conflicts = canonicalKey ? (modalPriorityConflicts[canonicalKey] || []) : [];
                    const hasConflict = conflicts.length > 0;

                    return (
                      <div
                        key={index}
                        className={`p-3.5 rounded-xl border transition-colors flex flex-col gap-2.5 ${
                          hasConflict
                            ? 'bg-amber-50 border-2 border-amber-500 ring-2 ring-amber-200 shadow-sm'
                            : isFullyPacked
                            ? 'bg-green-50 border-green-300'
                            : isPartiallyPacked
                            ? 'bg-yellow-50 border-yellow-300'
                            : 'bg-gray-50 border-gray-200'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-3 w-full">
                          {/* Checkbox & Product Name */}
                          <div className="flex items-center gap-3 flex-1 min-w-0">
                            <input
                              type="checkbox"
                              checked={p.packedQty > 0}
                              onChange={e => {
                                const checked = e.target.checked;
                                setModalProducts(prev => {
                                  const next = [...prev];
                                  next[index] = {
                                    ...next[index],
                                    packedQty: checked ? next[index].orderedQty : 0
                                  };
                                  return next;
                                });
                              }}
                              className="w-5 h-5 text-green-600 rounded border-gray-300 cursor-pointer focus:ring-green-500 shrink-0"
                            />

                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <p className="font-bold text-sm text-gray-900 break-words">{p.name}</p>
                                {hasConflict && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-red-600 text-white shadow-sm">
                                    ⚠️ Higher Priority Exists
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-gray-500 font-semibold">Ordered: {p.orderedQty} units</p>
                            </div>
                          </div>

                          {/* Quantity Control: If ordered > 1, show numeric input field */}
                          <div className="flex items-center gap-2 shrink-0">
                            {p.orderedQty > 1 ? (
                              <div className="flex items-center gap-1.5 bg-white border border-gray-300 rounded-lg p-1 shadow-sm">
                                <span className="text-xs text-gray-500 font-bold px-1">Packed:</span>
                                <input
                                  type="number"
                                  min={0}
                                  max={p.orderedQty}
                                  value={p.packedQty}
                                  onChange={e => {
                                    const val = Math.max(0, Math.min(p.orderedQty, parseInt(e.target.value, 10) || 0));
                                    setModalProducts(prev => {
                                      const next = [...prev];
                                      next[index] = { ...next[index], packedQty: val };
                                      return next;
                                    });
                                  }}
                                  className="w-14 text-center font-bold text-sm outline-none border-b border-gray-300 focus:border-green-600"
                                />
                                <span className="text-xs text-gray-400 font-bold">/ {p.orderedQty}</span>
                              </div>
                            ) : (
                              <span className="text-xs font-bold text-gray-500 px-2">
                                {p.packedQty === 1 ? '✓ 1 Packed' : '0 Packed'}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Vertical Priority Breakdown BELOW the item (No horizontal scrolling) */}
                        {hasConflict && (
                          <div className="pt-2 border-t border-amber-300/80 space-y-1.5 w-full">
                            <div className="text-[11px] font-black text-red-800 uppercase tracking-wide flex items-center gap-1">
                              <span>🚨 আগে প্রাধান্য পাবে ({conflicts.length}):</span>
                            </div>
                            <div className="space-y-1 max-h-40 overflow-y-auto pr-1">
                              {conflicts.map((c, cIdx) => (
                                <div
                                  key={cIdx}
                                  className={`text-xs px-2.5 py-1.5 rounded-lg border flex flex-wrap items-center gap-x-2 gap-y-1 ${
                                    c.source === 'partial'
                                      ? 'bg-orange-100/90 border-orange-300 text-orange-950'
                                      : 'bg-red-50 border-red-200 text-red-950'
                                  }`}
                                >
                                  {c.source === 'partial' ? (
                                    <span className="font-black bg-amber-600 text-white px-2 py-0.5 rounded-full text-[11px]">
                                      🎒 Bag #{c.serialNumber ?? '?'}
                                    </span>
                                  ) : (
                                    <span className="font-black bg-red-600 text-white px-2 py-0.5 rounded-full text-[11px]">
                                      📄 Unfulfilled Order
                                    </span>
                                  )}
                                  <span className="font-black text-blue-900">{c.orderId}</span>
                                  <span className="text-[11px] font-bold text-gray-700">
                                    (Need: {c.neededQty})
                                  </span>
                                  {c.orderDateISO && (
                                    <span className="text-[11px] bg-white/80 border border-gray-300 px-1.5 py-0.5 rounded font-mono text-gray-800">
                                      📅 {c.orderDateISO}
                                    </span>
                                  )}
                                  {c.rank?.label && (
                                    <span className="text-[11px] font-bold text-purple-900 bg-purple-100 border border-purple-200 px-1.5 py-0.5 rounded">
                                      {c.note ? `${c.note} • ${c.rank.label}` : c.rank.label}
                                    </span>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Informative Hint */}
              <p className="text-xs text-gray-500 mt-4 italic bg-blue-50 border border-blue-200 p-2.5 rounded-lg">
                💡 Tip: If no products have arrived yet, you can leave all items unchecked (0 packed) and click <strong>"Save Partial"</strong> to register the bag serial number.
              </p>
            </div>

            {/* Modal Actions */}
            <div className="p-4 bg-gray-100 border-t border-gray-200 flex flex-wrap justify-between items-center gap-3">
              <button
                onClick={() => setModalOpen(false)}
                className="bg-gray-300 hover:bg-gray-400 text-gray-800 font-bold px-4 py-2 rounded-lg text-sm transition"
              >
                Cancel
              </button>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleSaveModal(false)}
                  disabled={isSaving}
                  className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold px-5 py-2 rounded-lg text-sm shadow transition"
                >
                  {isSaving ? "Saving..." : "💾 Save Partial (#88f7af)"}
                </button>

                <button
                  onClick={() => handleSaveModal(true)}
                  disabled={isSaving}
                  className="bg-cyan-600 hover:bg-cyan-700 disabled:opacity-50 text-white font-bold px-5 py-2 rounded-lg text-sm shadow transition"
                  title="Marks all products as packed and colors Cyan in Google Sheet"
                >
                  {isSaving ? "Saving..." : "✅ Mark as Full (Cyan)"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
