import prisma from "@/lib/prisma";
import { NextResponse } from "next/server";
import { notifySiakadWebhook } from "@/app/lib/webhook-siakad";


export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body = await request.json();
    const { nama, harga, durasiBulan, isActive, kategoriProgram, siakadProgramNama, tanggalMulaiDefault, tanggalTutupDefault, targetDufahId } = body;

    const program = await prisma.program.update({
      where: { id },
      data: {
        nama: nama !== undefined ? String(nama).trim() : undefined,
        kategoriProgram: kategoriProgram !== undefined ? kategoriProgram : undefined,
        siakadProgramNama:
          siakadProgramNama !== undefined
            ? siakadProgramNama === null || String(siakadProgramNama).trim() === ""
              ? null
              : String(siakadProgramNama).trim()
            : undefined,
        harga: harga !== undefined ? parseFloat(harga) : undefined,
        durasiBulan:
          durasiBulan !== undefined ? parseInt(durasiBulan) : undefined,
        isActive: isActive !== undefined ? isActive : undefined,
        tanggalMulaiDefault: tanggalMulaiDefault !== undefined ? tanggalMulaiDefault : undefined,
        tanggalTutupDefault: tanggalTutupDefault !== undefined ? tanggalTutupDefault : undefined,
        targetDufahId: targetDufahId !== undefined ? (targetDufahId === null || targetDufahId === "" ? null : parseInt(targetDufahId)) : undefined
      },
    });

    notifySiakadWebhook("sync_programs").catch(() => {});

    return NextResponse.json(
      { message: "Program berhasil diperbarui", data: program },
      { status: 200 }
    );
  } catch (error) {
    console.error("Error PATCH Program:", error);
    return NextResponse.json(
      { error: "Gagal memperbarui program" },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;

    await prisma.program.delete({
      where: { id },
    });

    return NextResponse.json(
      { message: "Program berhasil dihapus" },
      { status: 200 }
    );
  } catch (error) {
    console.error("Error DELETE Program:", error);
    return NextResponse.json(
      { error: "Gagal menghapus program" },
      { status: 500 }
    );
  }
}
