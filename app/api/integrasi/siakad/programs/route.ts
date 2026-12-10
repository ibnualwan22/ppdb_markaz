import prisma from "@/lib/prisma";
import { NextRequest, NextResponse } from "next/server";

/**
 * GET /api/integrasi/siakad/programs
 * Mengembalikan daftar seluruh Program PPDB untuk sinkronisasi master program & durasi ke SIAKAD.
 */
export async function GET(req: NextRequest) {
  try {
    const apiKey = req.headers.get("x-api-key");
    if (!apiKey || apiKey !== process.env.SIAKAD_API_KEY) {
      return NextResponse.json({ error: "Unauthorized: Invalid API Key" }, { status: 403 });
    }

    const programs = await prisma.program.findMany({
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        nama: true,
        kategoriProgram: true,
        siakadProgramNama: true,
        durasiBulan: true,
        isActive: true,
      },
    });

    return NextResponse.json({
      success: true,
      data: programs,
    });
  } catch (error: any) {
    console.error("Error GET /api/integrasi/siakad/programs:", error);
    return NextResponse.json(
      { error: "Gagal mengambil daftar program PPDB", details: error.message },
      { status: 500 }
    );
  }
}
