import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getDictionaries } from '@/lib/productParser';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [{ flatBases, flatColors, flatSizes }, products] = await Promise.all([
      getDictionaries(),
      prisma.product.findMany({
        include: { aliases: true },
      }),
    ]);

    const aliasToCanonical: Record<string, string> = {};
    products.forEach((p: any) => {
      aliasToCanonical[p.name.toLowerCase()] = p.name;
      p.aliases.forEach((a: any) => {
        aliasToCanonical[a.alias.toLowerCase()] = p.name;
      });
    });

    return NextResponse.json({
      success: true,
      data: {
        flatBases,
        flatColors,
        flatSizes,
        aliasToCanonical,
      },
    });
  } catch (error: any) {
    console.error('Error fetching product dictionaries:', error);
    return NextResponse.json(
      { success: false, error: error.message },
      { status: 500 }
    );
  }
}
