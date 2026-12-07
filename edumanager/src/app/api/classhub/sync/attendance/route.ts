import { NextResponse } from "next/server";
import { ClassHubService } from "@/lib/services/classhub.service";
import {
  ClasshubAuthError,
  logSuperAdminClasshubAudit,
  resolveClasshubTargetUid,
} from "@/lib/services/classhub/auth";

// Vercel Hobby mặc định timeout 10s — nâng lên 60s để đủ xử lý Cold Session retry
export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const requestedTargetUid =
      typeof body.targetUid === "string" ? body.targetUid : null;
    const { callerUid, callerEmail, targetUid, isActingAsOther } =
      await resolveClasshubTargetUid(request, requestedTargetUid);

    const forceSync = body.forceSync === true;
    const ignoreBlock = body.ignoreBlock === true;
    const dryRun = body.dryRun === true;
    const catchUpDays = body.catchUpDays ? Number(body.catchUpDays) : undefined;
    const targetClasses = Array.isArray(body.targetClasses) ? body.targetClasses : [];
    const targetKeys = Array.isArray(body.targetKeys) ? body.targetKeys : [];
    const classId = body.classId ? String(body.classId) : undefined;
    const triggerSource = body.triggerSource || "manual";

    const result = await ClassHubService.pushAttendance(targetUid, {
      forceSync,
      ignoreBlock,
      dryRun,
      catchUpDays,
      targetClasses,
      targetKeys,
      classId,
      triggerSource,
    });

    if (isActingAsOther && !dryRun) {
      await logSuperAdminClasshubAudit({
        callerUid,
        callerEmail,
        targetUid,
        action: "CLASSHUB_SUPER_ADMIN_ATTEND",
        details: `Super Admin điểm danh hộ GV [${targetUid}] (source=${triggerSource}, catchUpDays=${catchUpDays ?? "default"}, success=${Boolean((result as any)?.success)})`,
      });
    }

    return NextResponse.json(result);
  } catch (error: any) {
    if (error instanceof ClasshubAuthError) {
      return NextResponse.json(
        { success: false, error: error.message, message: error.message },
        { status: error.status }
      );
    }
    console.error("[Attendance API Error]:", error);
    return NextResponse.json(
      {
        success: false,
        error: error.message || "Lỗi đồng bộ điểm danh",
        message: error.message || "Lỗi đồng bộ điểm danh",
      },
      { status: 500 }
    );
  }
}
