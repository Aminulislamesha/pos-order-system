export interface DictionaryItem {
  canonical: string;
  variant: string;
  updatedAt?: string | Date;
  colorOrder?: string[];
  sizeOrder?: string[];
}

export function parseProductName(
  rawName: string,
  flatBases: DictionaryItem[],
  flatColors: DictionaryItem[],
  flatSizes: DictionaryItem[]
) {
  let rawLower = String(rawName || '').toLowerCase();

  // Standardize common size variations to match canonical sizes
  rawLower = rawLower
    .replace(/\bxxxl\b/g, '3xl')
    .replace(/\bxxl\b/g, '2xl')
    .replace(/\blarge\b/g, 'l')
    .replace(/\bmedium\b/g, 'm')
    .replace(/\bsmall\b/g, 's')
    .replace(/\bkid size\b/g, 'kid');

  let matchedBase: string | null = null;
  let matchedColor: string | null = null;
  let matchedSize: string | null = null;
  let matchedBaseObj: DictionaryItem | null = null;

  for (const f of flatBases) {
    if (rawLower.includes(f.variant)) {
      matchedBase = f.canonical;
      matchedBaseObj = f;
      break;
    }
  }

  for (const f of flatColors) {
    if (matchedBaseObj && matchedBaseObj.colorOrder && matchedBaseObj.colorOrder.length > 0) {
      if (!matchedBaseObj.colorOrder.includes(f.canonical)) continue;
    }
    if (rawLower.includes(f.variant)) {
      matchedColor = f.canonical;
      break;
    }
  }

  for (const f of flatSizes) {
    if (matchedBaseObj && matchedBaseObj.sizeOrder && matchedBaseObj.sizeOrder.length > 0) {
      if (!matchedBaseObj.sizeOrder.includes(f.canonical)) continue;
    }
    const safeVariant = f.variant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${safeVariant}\\b`, 'i').test(rawLower)) {
      matchedSize = f.canonical;
      break;
    }
  }

  if (matchedBase && matchedColor && matchedSize) {
    return {
      success: true as const,
      base: matchedBase,
      color: matchedColor,
      size: matchedSize,
      canonicalName: `${matchedBase} - ${matchedColor} / ${matchedSize}`,
      commaName: `${matchedBase} - ${matchedColor}, ${matchedSize}`,
    };
  }

  return {
    success: false as const,
    base: matchedBase,
    color: matchedColor,
    size: matchedSize,
  };
}

export interface ProductDictionariesPayload {
  flatBases: DictionaryItem[];
  flatColors: DictionaryItem[];
  flatSizes: DictionaryItem[];
  aliasToCanonical: Record<string, string>;
}

/**
 * Resolves any raw product name (e.g. "Snuggly Palazzo - Coffee, XXL")
 * into a lowercase normalized canonical key for accurate matching.
 */
export function resolveCanonicalProductKey(
  rawName: string,
  dictionaries?: ProductDictionariesPayload | null
): string {
  const clean = String(rawName || '').trim();
  if (!clean) return '';
  const lower = clean.toLowerCase();

  if (dictionaries) {
    if (dictionaries.aliasToCanonical[lower]) {
      return dictionaries.aliasToCanonical[lower].toLowerCase();
    }
    const parsed = parseProductName(
      clean,
      dictionaries.flatBases || [],
      dictionaries.flatColors || [],
      dictionaries.flatSizes || []
    );
    if (parsed.success && parsed.canonicalName) {
      const canonicalLower = parsed.canonicalName.toLowerCase();
      if (dictionaries.aliasToCanonical[canonicalLower]) {
        return dictionaries.aliasToCanonical[canonicalLower].toLowerCase();
      }
      return canonicalLower;
    }
  }

  // Deterministic fallback normalization (e.g. comma vs slash, xxl vs 2xl)
  return lower
    .replace(/\s*,\s*/g, ' / ')
    .replace(/\s*\/\s*/g, ' / ')
    .replace(/\s+/g, ' ')
    .replace(/\bxxxl\b/g, '3xl')
    .replace(/\bxxl\b/g, '2xl')
    .trim();
}
