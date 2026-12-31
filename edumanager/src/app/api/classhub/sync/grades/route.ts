import { NextResponse } from "next/server";
import { adminAuth } from "@/lib/firebase/admin";
import { ClassHubService } from "@/lib/services/classhub.service";
import type { ClasshubGradeSyncPayload } from "@/lib/services/classhub/gradeSyncTypes";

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
    const decodedToken = await adminAuth.verifyIdToken(token);
    const uid = decodedToken.uid;

    const body = (await request.json()) as ClasshubGradeSyncPayload;
    const result = await ClassHubService.pushGrades(uid, body);

    const status = result.success
      ? 200
      : result.code === "INVALID_PAYLOAD"
      ? 400
      : result.code === "PHASE_2_PENDING"
      ? 501
      : 500;

    return NextResponse.json(result, { status });
  } catch (error: unknown) {
    console.error("Sync Grades Error:", error);
    const message =
      error instanceof Error
        ? error.message
        : "Lỗi hệ thống khi chuẩn bị đẩy điểm lên ClassHub";
    return NextResponse.json(
      {
        success: false,
        message,
      },
      { status: 500 }
    );
  }
}
