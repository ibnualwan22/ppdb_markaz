
import prisma from "@/lib/prisma";
import { NextResponse } from "next/server";
import { checkRateLimit } from "@/app/lib/rateLimit";
import { emitDataUpdate, sendGlobalNotification, logActivity } from "@/app/lib/pusherServer";
import { notifySiakadWebhook } from "@/app/lib/webhook-siakad";
import { isAkbarnasProgramName, isAkbarnasBulan2OnlyProgram } from "@/lib/akbarnas-daftar-ulang";


function generateInvoiceNumber(dufahId: number) {
  const date = new Date();
  const dateString = `${date.getFullYear()}${(date.getMonth() + 1).toString().padStart(2, '0')}${date.getDate().toString().padStart(2, '0')}`;
  const randomStr = Math.floor(1000 + Math.random() * 9000); // 4 digit acak
  return `INV-${dufahId}-${dateString}-${randomStr}`;
}

function toTitleCase<T extends string | undefined | null>(str: T): T {
  if (!str) return str;
  const cleaned = str.trim().replace(/\s+/g, ' ');
  return cleaned.toLowerCase().split(' ').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ') as T;
}

export async function POST(request: Request) {
  try {
    const ip = request.headers.get("x-forwarded-for") || request.headers.get("x-real-ip") || "unknown";
    const rateLimit = checkRateLimit(ip);

    if (!rateLimit.success) {
      return NextResponse.json({ error: "Terlalu banyak permintaan. Silakan coba lagi setelah 5 menit." }, { status: 429 });
    }

    const body = await request.json();
    const {
      gender, tanggalLahir,
      noWaOrtu, noWaSantri,
      programId,
      dufahTujuanId,
      turnstileToken
    } = body;

    // Validasi Turnstile di server
    if (!turnstileToken) {
      return NextResponse.json({ error: "Verifikasi keamanan diperlukan." }, { status: 400 });
    }

    const turnstileRes = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        secret: process.env.TURNSTILE_SECRET_KEY,
        response: turnstileToken,
        remoteip: ip,
      }),
    });
    const turnstileData = await turnstileRes.json();

    if (!turnstileData.success) {
      return NextResponse.json({ error: "Verifikasi keamanan gagal. Silakan coba lagi." }, { status: 403 });
    }

    const nama = toTitleCase(body.nama);
    const tempatLahir = toTitleCase(body.tempatLahir);
    const namaOrtu = toTitleCase(body.namaOrtu);
    const provinsi = toTitleCase(body.provinsi);
    const kabupaten = toTitleCase(body.kabupaten);
    const kecamatan = toTitleCase(body.kecamatan);
    const desa = toTitleCase(body.desa);
    const detailAlamat = toTitleCase(body.detailAlamat);

    // 1. Validasi Program
    const program = await prisma.program.findUnique({ where: { id: programId } });
    if (!program) {
      return NextResponse.json({ error: "Program tidak ditemukan" }, { status: 404 });
    }

    const allDufahs = await prisma.dufah.findMany({ orderBy: { id: 'desc' } });
    const now = new Date();

    let targetDufah;
    if (dufahTujuanId) {
      targetDufah = allDufahs.find(df => {
        if (df.id !== dufahTujuanId) return false;
        if (!df.tanggalBuka || !df.tanggalTutup) return false;
        return now >= new Date(df.tanggalBuka) && now <= new Date(df.tanggalTutup);
      });
    } else {
      targetDufah = allDufahs.find(df => {
        if (!df.tanggalBuka || !df.tanggalTutup) return false;
        return now >= new Date(df.tanggalBuka) && now <= new Date(df.tanggalTutup);
      });
    }

    if (!targetDufah) {
      return NextResponse.json({ error: "Pendaftaran saat ini sedang ditutup. Tidak ada periode Duf'ah yang buka." }, { status: 400 });
    }

    // Proteksi server-side: Akbarnas Bulan 2 tidak dibuka untuk pendaftaran umum
    if (
      isAkbarnasBulan2OnlyProgram(program.nama) ||
      (targetDufah.akbarnasBulan === 2 && isAkbarnasProgramName(program.nama))
    ) {
      return NextResponse.json(
        {
          error:
            "Program Akbarnas tidak dibuka untuk pendaftaran umum pada periode Bulan 2. Khusus santri Akbarnas Bulan 1 silakan mendaftar ulang melalui Portal Santri SIAKAD.",
        },
        { status: 403 }
      );
    }

    const finalDufahTujuanId = targetDufah.id;

    // 2b. Peringatan duplikat PENDING: nama + tanggalLahir + namaOrtu + alamat sama.
    // Hanya bila pemohon belum mengonfirmasi (confirmDuplicate !== true).
    if (body.confirmDuplicate !== true) {
      const norm = (s: string | null | undefined) => (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
      const parsedTanggalLahir = new Date(tanggalLahir);
      const alamatBaru = norm([provinsi, kabupaten, kecamatan, desa, detailAlamat].join(" "));
      const kandidat = await prisma.santri.findMany({
        where: { nama, tanggalLahir: parsedTanggalLahir },
        include: {
          transaksi: {
            where: { statusPembayaran: "PENDING", dufahTujuanId: finalDufahTujuanId },
            orderBy: { createdAt: "desc" },
            take: 1,
          },
        },
      });
      for (const k of kandidat) {
        const existing = k.transaksi[0];
        if (!existing) continue;
        const alamatLama = norm([k.provinsi, k.kabupaten, k.kecamatan, k.desa, k.detailAlamat].join(" "));
        if (norm(k.namaOrtu) === norm(namaOrtu) && alamatLama === alamatBaru) {
          return NextResponse.json(
            {
              error: "Pendaftaran dengan data yang sama sudah ada dan masih menunggu pembayaran.",
              duplicateWarning: true,
              existing: {
                noKwitansi: existing.noKwitansi,
                santriNama: k.nama,
                dufahNama: targetDufah.nama,
                totalTagihan: existing.totalTagihan,
                createdAt: existing.createdAt,
              },
            },
            { status: 409 }
          );
        }
      }
    }

    // 3. Hitung Kode Unik & Total
    const kodeUnik = Math.floor(Math.random() * 900) + 100; // 100-999
    const totalTagihan = program.harga + kodeUnik;

    // 4. Proses Simpan Transaksi (Prisma Transaction)
    const result = await prisma.$transaction(async (tx) => {
      // Cek berdasarkan Nama & Tanggal Lahir (karena NIK dihapus)
      const parsedTanggalLahir = new Date(tanggalLahir);
      let santri = await tx.santri.findFirst({
        where: {
          nama,
          tanggalLahir: parsedTanggalLahir
        }
      });

      if (!santri) {
        // Buat Santri Baru
        santri = await tx.santri.create({
          data: {
            nama, gender, tempatLahir,
            tanggalLahir: parsedTanggalLahir,
            namaOrtu, noWaOrtu, noWaSantri,
            provinsi, kabupaten, kecamatan, desa, detailAlamat,
            kategori: "BARU", // Pendaftar umum defaultnya BARU
            batasAktifDufah: 0 // Belum aktif secara asrama sampai dibayar
          }
        });
      } else {
        // Update data santri lama jika daftar ulang
        santri = await tx.santri.update({
          where: { id: santri.id },
          data: {
            noWaOrtu, noWaSantri, provinsi, kabupaten, kecamatan, desa, detailAlamat
          }
        });
      }

      // Buat Transaksi
      const noKwitansi = generateInvoiceNumber(finalDufahTujuanId);
      const transaksi = await tx.transaksiPendaftaran.create({
        data: {
          noKwitansi,
          santriId: santri.id,
          programId: program.id,
          dufahTujuanId: finalDufahTujuanId,
          nominalProgram: program.harga,
          kodeUnik,
          totalTagihan,
          statusPembayaran: "PENDING"
        }
      });

      return { santri, transaksi, program, noKwitansi, dufah: targetDufah };
    });

    emitDataUpdate("pendaftaran-baru");

    // Kirim notifikasi global ke Admin Keuangan
    await sendGlobalNotification(
      "Pendaftaran Baru 📝",
      `Santri a.n ${result.santri.nama} telah mendaftar. Menunggu pembayaran sebesar Rp ${new Intl.NumberFormat('id-ID').format(result.transaksi.totalTagihan)}.`,
      "view_keuangan", // Notifikasi ini dikirim ke siapa saja yang punya akses view_keuangan
      "/admin/pendaftaran"
    );

    await logActivity({
      aksi: "CREATE",
      modul: "Pendaftaran",
      deskripsi: `Pendaftaran baru a.n ${result.santri.nama} — Program: ${result.program.nama} — Total: Rp ${new Intl.NumberFormat('id-ID').format(result.transaksi.totalTagihan)}`,
      namaUser: "Sistem (Form Publik)",
      targetId: result.santri.id,
    });

    await notifySiakadWebhook();

    return NextResponse.json({
      message: "Pendaftaran berhasil, silakan lakukan pembayaran.",
      data: result
    }, { status: 201 });

  } catch (error: any) {
    console.error("Error Pendaftaran Publik:", error);
    return NextResponse.json({ error: "Gagal memproses pendaftaran", details: error.message }, { status: 500 });
  }
}

export async function GET() {
  try {
    const transaksi = await prisma.transaksiPendaftaran.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        santri: true,
        program: true,
        admin: { select: { nama: true } },
        rombongan: true
      }
    });

    const allRombongan = await prisma.rombongan.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        admin: { select: { nama: true } },
        dufahTujuan: true,
        transaksi: {
          include: {
            santri: true,
            program: true
          }
        }
      }
    });

    const programs = await prisma.program.findMany({
      where: { isActive: true },
      orderBy: { nama: 'asc' }
    });

    const allDufah = await prisma.dufah.findMany({
      orderBy: { id: 'asc' }
    });

    // Ambil daftar riwayat santri lama yang belum lunas (isLunas: false)
    const daftarUlang = await prisma.riwayatDufah.findMany({
      where: { isLunas: false },
      include: {
        santri: true,
        dufah: true
      },
      orderBy: { updatedAt: "desc" }
    });

    return NextResponse.json({
      transaksi,
      allDufah,
      daftarUlang,
      allRombongan,
      programs
    });
  } catch (error) {
    return NextResponse.json({ error: "Gagal mengambil data transaksi" }, { status: 500 });
  }
}
