import { NextResponse } from "next/server";
import { adminAuth } from "@/lib/firebase/admin";
import {
  injectGradesIntoCsdlTemplate,
  type CsdlTemplateInjectPayload,
} from "@/lib/services/csdlTemplateInject.server";

export const runtime = "nodejs";

const MAX_TEMPLATE_BYTES = 10 * 1024 * 1024; // 10 MB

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

    const formData = await request.formData();
    const fileEntry = formData.get("file");
    const payloadEntry = formData.get("payload");

    if (!(fileEntry instanceof File)) {
      return NextResponse.json(
        { success: false, message: "Thiếu file Excel mẫu CSDL." },
        { status: 400 }
      );
    }

    if (fileEntry.size === 0 || fileEntry.size > MAX_TEMPLATE_BYTES) {
      return NextResponse.json(
        {
          success: false,
          message: "Dung lượng file mẫu không hợp lệ (tối đa 10 MB).",
        },
        { status: 400 }
      );
    }

    if (typeof payloadEntry !== "string" || !payloadEntry.trim()) {
      return NextResponse.json(
        { success: false, message: "Thiếu dữ liệu điểm để bơm vào file mẫu." },
        { status: 400 }
      );
    }

    const payload = JSON.parse(payloadEntry) as CsdlTemplateInjectPayload & {
      className?: string;
      subject?: string;
    };

    const buffer = Buffer.from(await fileEntry.arrayBuffer());
    const result = await injectGradesIntoCsdlTemplate(
      buffer,
      fileEntry.name || "csdl_template.xlsx",
      payload
    );

    const baseName = fileEntry.name.replace(/\.(xlsx|xls|xlsm)$/i, "");
    const safeTag = payload.className && payload.subject
      ? `${payload.className}_${payload.subject}_HK${payload.semester}`
      : `${baseName}_HK${payload.semester}`;
    const outFileName = `CSDL_NapNguoc_${safeTag}.xlsx`;
    const encodedFileName = encodeURIComponent(outFileName);

    return new NextResponse(new Uint8Array(result.buffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="csdl_inject.xlsx"; filename*=UTF-8''${encodedFileName}`,
        "Cache-Control": "no-store",
        "X-Csdl-Matched-Rows": String(result.summary.matchedRows),
        "X-Csdl-Total-Template-Rows": String(result.summary.totalTemplateRows),
        "X-Csdl-Updated-Cells": String(result.summary.updatedCells),
        "X-Csdl-Unmatched-Template": String(
          result.summary.unmatchedTemplateNames.length
        ),
        "X-Csdl-Unmatched-Pem": String(result.summary.unmatchedPemNames.length),
        "X-Csdl-Format-Kind": result.summary.formatKind,
        "Access-Control-Expose-Headers":
          "X-Csdl-Matched-Rows, X-Csdl-Total-Template-Rows, X-Csdl-Updated-Cells, X-Csdl-Unmatched-Template, X-Csdl-Unmatched-Pem, X-Csdl-Format-Kind, Content-Disposition",
      },
    });
  } catch (error: unknown) {
    console.error("Inject CSDL template error:", error);
    const message =
      error instanceof Error
        ? error.message
        : "Lỗi khi bơm điểm vào file mẫu Excel CSDL.";
    return NextResponse.json(
      {
        success: false,
        message,
      },
      { status: 500 }
    );
  }
}
