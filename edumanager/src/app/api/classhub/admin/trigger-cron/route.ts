import { NextResponse } from "next/server";
import {
  ClasshubAuthError,
  logSuperAdminClasshubAudit,
  verifyClasshubCaller,
} from "@/lib/services/classhub/auth";
import { executeClasshubAutoCron } from "@/lib/services/classhub/cronRunner";

export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const caller = await verifyClasshubCaller(request);
    if (!caller.isSuperAdmin) {
      return NextResponse.json(
        {
          success: false,
          error: "Chỉ tài khoản Super Admin mới có quyền kích nhịp Cron thủ công.",
          message: "Chỉ tài khoản Super Admin mới có quyền kích nhịp Cron thủ công.",
        },
        { status: 403 }
      );
    }

    const result = await executeClasshubAutoCron({
      source: "super_admin_manual",
      force: true,
    });

    await logSuperAdminClasshubAudit({
      callerUid: caller.callerUid,
      callerEmail: caller.callerEmail,
      targetUid: "SYSTEM_CRON",
      action: "CLASSHUB_SUPER_ADMIN_TRIGGER_CRON",
      details: `Super Admin kích 1 nhịp Cron (processed=${Number(
        result?.processedCount || 0
      )}, remaining=${Number(result?.remainingTasks || 0)}, skipped=${Boolean(
        result?.skipped
      )}, reason=${String(result?.reason || "ok")})`,
    });

    const statusCode =
      result?.success === false && Number(result?.httpStatus) >= 400
        ? Number(result.httpStatus)
        : 200;

    return NextResponse.json(result, { status: statusCode });
  } catch (error: any) {
    if (error instanceof ClasshubAuthError) {
      return NextResponse.json(
        { success: false, error: error.message, message: error.message },
        { status: error.status }
      );
    }
    console.error("[ClassHub Trigger Cron Error]:", error);
    return NextResponse.json(
      {
        success: false,
        error: error?.message || "Lỗi hệ thống khi kích nhịp Cron",
        message: error?.message || "Lỗi hệ thống khi kích nhịp Cron",
      },
      { status: 500 }
    );
  }
}
