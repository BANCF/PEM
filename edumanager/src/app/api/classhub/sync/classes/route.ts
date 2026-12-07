import { NextResponse } from "next/server";
import { ClassHubService } from "@/lib/services/classhub.service";
import {
  ClasshubAuthError,
  resolveClasshubTargetUid,
} from "@/lib/services/classhub/auth";

export const maxDuration = 60;

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const targetUidParam = searchParams.get("targetUid");
    const { targetUid } = await resolveClasshubTargetUid(request, targetUidParam);

    const forceSync = searchParams.get("forceSync") === "true";
    const catchUpDaysParam = searchParams.get("catchUpDays");
    const catchUpDays = catchUpDaysParam ? parseInt(catchUpDaysParam, 10) : undefined;
    const triggerSourceParam = searchParams.get("triggerSource");
    const allowedTriggerSources = ["cron", "daily_1615", "in_class", "manual"] as const;
    type TriggerSource = (typeof allowedTriggerSources)[number];
    const triggerSource: TriggerSource = allowedTriggerSources.includes(
      triggerSourceParam as TriggerSource
    )
      ? (triggerSourceParam as TriggerSource)
      : "manual";

    const result = await ClassHubService.fetchClasses(targetUid, forceSync, catchUpDays, {
      triggerSource,
    });

    const { sessionCookie: _sc, ...safeResult } = result as any;
    return NextResponse.json(safeResult);
  } catch (error: any) {
    if (error instanceof ClasshubAuthError) {
      return NextResponse.json(
        { success: false, message: error.message },
        { status: error.status }
      );
    }
    console.error("Sync Classes Error:", error);
    return NextResponse.json(
      { success: false, message: error.message || "Lỗi hệ thống khi lấy danh sách lớp" },
      { status: 500 }
    );
  }
}
