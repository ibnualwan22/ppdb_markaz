import prisma from "@/lib/prisma";
import { NextResponse } from "next/server";
import { notifySiakadWebhook } from "@/app/lib/webhook-siakad";


export async function GET() {
  try {
    const programs = await prisma.program.findMany({
      orderBy: { createdAt: "asc" },
    });
    return NextResponse.json(programs);
  } catch (error) {
    console.error("Error GET Program:", error);
    return NextResponse.json(
      { error: "Gagal mengambil data program" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { nama, harga, durasiBulan, isActive, kategoriProgram, siakadProgramNama, tanggalMulaiDefault, tanggalTutupDefault, targetDufahId } = body;

    if (!nama || harga === undefined || durasiBulan === undefined) {
      return NextResponse.json(
        { error: "Nama, harga, dan durasi bulan wajib diisi" },
        { status: 400 }
      );
    }

    const newProgram = await prisma.program.create({
      data: {
        nama: String(nama).trim(),
        kategoriProgram: kategoriProgram || "REGULER",
        siakadProgramNama: siakadProgramNama ? String(siakadProgramNama).trim() : null,
        harga: parseFloat(harga),
        durasiBulan: parseInt(durasiBulan),
        isActive: isActive !== undefined ? isActive : true,
        tanggalMulaiDefault,
        tanggalTutupDefault,
        targetDufahId: targetDufahId ? parseInt(targetDufahId) : null
      },
    });

    notifySiakadWebhook("sync_programs").catch(() => {});

    return NextResponse.json(newProgram, { status: 201 });
  } catch (error) {
    console.error("Error POST Program:", error);
    return NextResponse.json(
      { error: "Gagal menambahkan program" },
      { status: 500 }
    );
  }
}
