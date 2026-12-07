import { NextResponse } from "next/server";
import { ClassHubService } from "@/lib/services/classhub.service";
import {
  ClasshubAuthError,
  logSuperAdminClasshubAudit,
  resolveClasshubTargetUid,
} from "@/lib/services/classhub/auth";

export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const requestedTargetUid =
      typeof body.targetUid === "string" ? body.targetUid : null;
    const { callerUid, callerEmail, targetUid, isActingAsOther } =
      await resolveClasshubTargetUid(req, requestedTargetUid);

    const previewOnly = Boolean(body.previewOnly);
    const result = await ClassHubService.revertFutureClassesDev(targetUid, {
      includeMyTick: Boolean(body.includeMyTick),
      includeStudentTicks: Boolean(body.includeStudentTicks),
      targetKeys: Array.isArray(body.targetKeys) ? body.targetKeys : undefined,
      fromYmd: typeof body.fromYmd === "string" ? body.fromYmd : undefined,
      untilTs: body.untilTs !== undefined ? Number(body.untilTs) : undefined,
      previewOnly,
    });

    if (isActingAsOther && !previewOnly) {
      await logSuperAdminClasshubAudit({
        callerUid,
        callerEmail,
        targetUid,
        action: "CLASSHUB_SUPER_ADMIN_REVERT",
        details: `Super Admin hủy chốt sổ test hộ GV [${targetUid}] (count=${(result as any)?.count ?? 0})`,
      });
    }

    return NextResponse.json(result);
  } catch (error: any) {
    if (error instanceof ClasshubAuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
