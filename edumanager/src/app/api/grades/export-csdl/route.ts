import { NextResponse } from "next/server";
import { adminAuth } from "@/lib/firebase/admin";
import {
  buildCsdlGradebookWorkbook,
  buildHomeroomSummaryWorkbook,
  type CsdlGradebookExportRequest,
  type HomeroomSummaryExportRequest,
} from "@/lib/services/csdlGradeExport.server";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const authHeader = request.headers.get("authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return NextResponse.json(
        { success: false, message: "Unauthorized" },
        { status: 401 }
      );
    }

    const token = authHeader.split("Bearer ")[1];
    await adminAuth.verifyIdToken(token);

    const body = (await request.json()) as
      | CsdlGradebookExportRequest
      | HomeroomSummaryExportRequest;

    let buffer: Buffer;
    let fileName = "Bang_Diem_CSDL.xlsx";

    if (body?.type === "homeroom-summary") {
      buffer = await buildHomeroomSummaryWorkbook(body);
      fileName = `Tong_Hop_Diem_${body.className || "Lop"}_TT22.xlsx`;
    } else if (body?.type === "gradebook") {
      if (!Array.isArray(body.sheets) || body.sheets.length === 0) {
        return NextResponse.json(
          { success: false, message: "Thiếu dữ liệu sheet để xuất Excel." },
          { status: 400 }
        );
      }
      buffer = await buildCsdlGradebookWorkbook(body);
      const first = body.sheets[0];
      fileName =
        body.fileName ||
        (first.isTemplate
          ? `Mau_Nhap_Diem_CSDL_${first.className}_${first.subject}_HK${first.semester}.xlsx`
          : `Bang_Diem_CSDL_${first.className}_${first.subject}_HK${first.semester}.xlsx`);
    } else {
      return NextResponse.json(
        { success: false, message: "Loại xuất Excel không hợp lệ." },
        { status: 400 }
      );
    }

    const encodedFileName = encodeURIComponent(fileName);

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="gradebook.xlsx"; filename*=UTF-8''${encodedFileName}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error: unknown) {
    console.error("Export CSDL Excel error:", error);
    const message =
      error instanceof Error ? error.message : "Lỗi khi tạo file Excel chuẩn CSDL.";
    return NextResponse.json(
      {
        success: false,
        message,
      },
      { status: 500 }
    );
  }
}
