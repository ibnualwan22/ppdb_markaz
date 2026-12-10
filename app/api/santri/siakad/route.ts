import prisma from "@/lib/prisma";
import { NextResponse } from "next/server";

/**
 * GET /api/santri/siakad
 * 
 * Endpoint khusus untuk Sistem Akademik (Siakad) Markaz Arabiyah.
 * Mengembalikan SEMUA santri aktif tanpa pagination,
 * dalam format flat array (backward-compatible dengan API lama).
 * 
 * Query Params:
 *   - filter: "AKTIF" (default) | "ALL" | dufahId (number)
 *   - key: API key untuk autentikasi sederhana
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    
    // ==========================================
    // 1. AUTENTIKASI SEDERHANA
    // ==========================================
    const apiKey = searchParams.get("key");
    // Fase 7: kunci fallback hardcoded DIHAPUS — SIAKAD_API_KEY wajib ada
    // di env (sudah terisi; nilai yang sama dipakai Siakad + Bawwabah).
    const validKey = process.env.SIAKAD_API_KEY;
    if (!validKey) {
      return NextResponse.json(
        { error: "SIAKAD_API_KEY belum dikonfigurasi" },
        { status: 500 }
      );
    }

    if (apiKey !== validKey) {
      return NextResponse.json(
        { error: "Unauthorized. Sertakan parameter ?key=YOUR_API_KEY" },
        { status: 401 }
      );
    }

    // ==========================================
    // 2. FILTER
    // ==========================================
    const filter = searchParams.get("filter") || "AKTIF";

    let filterPencarian: any = {};

    if (filter === "AKTIF") {
      // Hanya kirim santri yang aktif DAN memiliki riwayat pada Duf'ah yang sedang aktif.
      // Mencegah pendaftar Duf'ah mendatang (mis. Duf'ah 96 yg belum aktif / belum mulai)
      // bocor masuk ke SIAKAD sebelum Duf'ah tersebut diaktifkan.
      filterPencarian = {
        isAktif: true,
        riwayat: {
          some: {
            dufah: { isActive: true },
          },
        },
      };
    } else if (filter === "ALL") {
      filterPencarian = {};
    } else {
      const dufahId = parseInt(filter);
      if (!isNaN(dufahId)) {
        filterPencarian = {
          riwayat: {
            some: { dufahId: dufahId }
          }
        };
      }
    }

    // Base filter: hanya santri valid (punya NIS / riwayat / transaksi lunas)
    const baseFilter = {
      OR: [
        { nis: { not: null } },
        { riwayat: { some: {} } },
        { transaksi: { some: { statusPembayaran: { in: ["PAID", "KSU_GRATIS", "KLAIM_PAKET"] } } } }
      ]
    };

    const finalFilter = {
      AND: [baseFilter, filterPencarian]
    };

    // ==========================================
    // 3. AMBIL SEMUA DATA (Tanpa Pagination)
    // ==========================================
    const dataSantri = await prisma.santri.findMany({
      where: finalFilter,
      include: {
        program: {
          select: { id: true, nama: true, kategoriProgram: true, siakadProgramNama: true, durasiBulan: true }
        },
        riwayat: {
          include: {
            dufah: true,
            program: {
              select: { id: true, nama: true, kategoriProgram: true, siakadProgramNama: true, durasiBulan: true }
            },
            lemari: { include: { kamar: { include: { sakan: true } } } }
          },
          orderBy: { dufahId: 'desc' as const }
        },
        transaksi: {
          include: { program: true },
          orderBy: { createdAt: 'desc' as const },
          take: 1
        }
      },
      orderBy: { nama: 'asc' }
    });

    // ==========================================
    // 4. SORT RIWAYAT (aktif dulu)
    // ==========================================
    const requestedDufahId = (filter !== "AKTIF" && filter !== "ALL") ? parseInt(filter) : null;

    const result = dataSantri.map((santri: any) => {
      if (santri.riwayat && santri.riwayat.length > 1) {
        santri.riwayat.sort((a: any, b: any) => {
          if (requestedDufahId && !isNaN(requestedDufahId)) {
            if (a.dufahId === requestedDufahId && b.dufahId !== requestedDufahId) return -1;
            if (a.dufahId !== requestedDufahId && b.dufahId === requestedDufahId) return 1;
          }
          if (a.dufah?.isActive && !b.dufah?.isActive) return -1;
          if (!a.dufah?.isActive && b.dufah?.isActive) return 1;
          return b.dufahId - a.dufahId;
        });
      }

      // Format nomor WA agar bisa langsung dikirim via API WA (format internasional 62)
      let formattedWaWali = santri.noWaOrtu;
      if (formattedWaWali) {
        formattedWaWali = formattedWaWali.replace(/\D/g, ""); // hilangkan karakter non-angka
        if (formattedWaWali.startsWith("0")) {
          formattedWaWali = "62" + formattedWaWali.substring(1);
        } else if (formattedWaWali.startsWith("8")) {
          formattedWaWali = "628" + formattedWaWali.substring(1);
        }
      }

      const activeRiwayat = requestedDufahId
        ? santri.riwayat?.find((r: any) => r.dufahId === requestedDufahId)
        : santri.riwayat?.find((r: any) => r.dufah?.isActive);
      const resolvedProg =
        activeRiwayat?.program ||
        santri.program ||
        santri.transaksi?.[0]?.program ||
        null;

      return {
        ...santri,
        noWaWali: formattedWaWali || santri.noWaOrtu, // tambahan field khusus agar mempermudah pengiriman WA
        programAktifObj: resolvedProg
          ? {
              id: resolvedProg.id,
              nama: resolvedProg.nama,
              kategoriProgram: resolvedProg.kategoriProgram,
              siakadProgramNama: resolvedProg.siakadProgramNama,
              durasiBulan: resolvedProg.durasiBulan,
            }
          : null,
      };
    });

    // ==========================================
    // 5. RETURN: Flat array (kompatibel dengan API lama)
    // ==========================================
    return NextResponse.json(result, {
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
        "Pragma": "no-cache",
        "Expires": "0",
      }
    });

  } catch (error) {
    console.error("Error GET /api/santri/siakad:", error);
    return NextResponse.json(
      { error: "Gagal mengambil data santri untuk Siakad" },
      { status: 500 }
    );
  }
}
