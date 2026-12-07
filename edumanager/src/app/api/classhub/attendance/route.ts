import { NextResponse } from "next/server";
import { ClassHubService } from "@/lib/services/classhub.service";
import {
  ClasshubAuthError,
  logSuperAdminClasshubAudit,
  resolveClasshubTargetUid,
} from "@/lib/services/classhub/auth";

export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const requestedTargetUid =
      typeof body.targetUid === "string" ? body.targetUid : null;
    const { callerUid, callerEmail, targetUid, isActingAsOther } =
      await resolveClasshubTargetUid(request, requestedTargetUid);

    const forceSync = Boolean(body.forceSync);
    const dryRun = Boolean(body.dryRun);
    const targetKeys = Array.isArray(body.targetKeys) ? body.targetKeys : undefined;
    const targetClasses = Array.isArray(body.targetClasses) ? body.targetClasses : undefined;

    const result = await ClassHubService.pushAttendance(targetUid, {
      forceSync,
      dryRun,
      targetKeys,
      targetClasses,
    });

    if (isActingAsOther && !dryRun) {
      await logSuperAdminClasshubAudit({
        callerUid,
        callerEmail,
        targetUid,
        action: "CLASSHUB_SUPER_ADMIN_ATTEND",
        details: `Super Admin điểm danh hộ GV [${targetUid}] (success=${Boolean((result as any)?.success)})`,
      });
    }

    return NextResponse.json(result);
  } catch (error: any) {
    if (error instanceof ClasshubAuthError) {
      return NextResponse.json(
        { success: false, message: error.message },
        { status: error.status }
      );
    }
    console.error("Auto Attendance Error:", error);
    return NextResponse.json(
      { success: false, message: error.message || "Lỗi hệ thống khi điểm danh tự động" },
      { status: 500 }
    );
  }
}
