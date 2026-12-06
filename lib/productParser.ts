import { prisma } from '@/lib/prisma';
export { parseProductName } from './productNameUtils';

let cachedDictionaries: any = null;
let lastCacheTime = 0;
const CACHE_TTL = 1000 * 60; // 1 minute

export async function getDictionaries() {
  if (cachedDictionaries && (Date.now() - lastCacheTime) < CACHE_TTL) {
    return cachedDictionaries;
  }

  const bases = await prisma.baseProduct.findMany();
  const colors = await prisma.color.findMany();
  const sizes = await prisma.size.findMany();

  const flatBases = bases.flatMap(b => [b.name, ...b.aliases].map(v => ({ 
    canonical: b.name, 
    variant: v.toLowerCase(), 
    updatedAt: b.updatedAt,
    colorOrder: b.colorOrder,
    sizeOrder: b.sizeOrder
  })));
  flatBases.sort((a, b) => {
    const lenDiff = b.variant.length - a.variant.length;
    return lenDiff !== 0 ? lenDiff : new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
  });

  const flatColors = colors.flatMap(c => [c.name, ...c.aliases].map(v => ({ 
    canonical: c.name, variant: v.toLowerCase(), updatedAt: c.updatedAt 
  })));
  flatColors.sort((a, b) => {
    const lenDiff = b.variant.length - a.variant.length;
    return lenDiff !== 0 ? lenDiff : new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
  });

  const flatSizes = sizes.flatMap(s => [s.name, ...s.aliases].map(v => ({ 
    canonical: s.name, variant: v.toLowerCase(), updatedAt: s.updatedAt 
  })));
  flatSizes.sort((a, b) => {
    const lenDiff = b.variant.length - a.variant.length;
    return lenDiff !== 0 ? lenDiff : new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
  });

  cachedDictionaries = { flatBases, flatColors, flatSizes };
  lastCacheTime = Date.now();
  return cachedDictionaries;
}
