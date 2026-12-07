import { NextResponse } from "next/server";
import { ClassHubService } from "@/lib/services/classhub.service";
import {
  ClasshubAuthError,
  logSuperAdminClasshubAudit,
  resolveClasshubTargetUid,
} from "@/lib/services/classhub/auth";

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const targetUidParam = searchParams.get("targetUid");
    const { targetUid } = await resolveClasshubTargetUid(req, targetUidParam);
    const { state, hasCredentials } = await ClassHubService.getAutoConfig(targetUid);
    return NextResponse.json({ success: true, state, data: state, hasCredentials });
  } catch (error: any) {
    if (error instanceof ClasshubAuthError) {
      return NextResponse.json(
        { success: false, error: error.message, message: error.message },
        { status: error.status }
      );
    }
    return NextResponse.json(
      { success: false, error: error.message, message: error.message },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const requestedTargetUid =
      typeof body.targetUid === "string" ? body.targetUid : null;
    const { callerUid, callerEmail, targetUid, isActingAsOther } =
      await resolveClasshubTargetUid(req, requestedTargetUid);

    const state = await ClassHubService.updateAutoConfig(targetUid, {
      dailyCronEnabled: body.dailyCronEnabled,
      inClassAutoEnabled: body.inClassAutoEnabled,
      catchUpDays: body.catchUpDays,
      lastRunDate: body.lastRunDate,
      lastScoutDate: body.lastScoutDate,
    });

    if (isActingAsOther) {
      await logSuperAdminClasshubAudit({
        callerUid,
        callerEmail,
        targetUid,
        action: "CLASSHUB_SUPER_ADMIN_CONFIG",
        details: `Super Admin cập nhật cấu hình tự động điểm danh cho GV [${targetUid}]`,
      });
    }

    return NextResponse.json({ success: true, state, data: state });
  } catch (error: any) {
    if (error instanceof ClasshubAuthError) {
      return NextResponse.json(
        { success: false, error: error.message, message: error.message },
        { status: error.status }
      );
    }
    return NextResponse.json(
      { success: false, error: error.message, message: error.message },
      { status: 500 }
    );
  }
}

