import { NextResponse } from "next/server";
import { adminAuth } from "@/lib/firebase/admin";
import { ClassHubService } from "@/lib/services/classhub.service";

export const maxDuration = 60;

export async function GET(request: Request) {
  try {
    const authHeader = request.headers.get("authorization");
    
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
    }

    const token = authHeader.split("Bearer ")[1];
    const decodedToken = await adminAuth.verifyIdToken(token);
    const uid = decodedToken.uid;

    const { searchParams } = new URL(request.url);
    const forceSync = searchParams.get('forceSync') === 'true';
    const catchUpDaysParam = searchParams.get('catchUpDays');
    const catchUpDays = catchUpDaysParam ? parseInt(catchUpDaysParam, 10) : undefined;
    const triggerSourceParam = searchParams.get('triggerSource');
    const allowedTriggerSources = ['cron', 'daily_1615', 'in_class', 'manual'] as const;
    type TriggerSource = (typeof allowedTriggerSources)[number];
    const triggerSource: TriggerSource = allowedTriggerSources.includes(triggerSourceParam as TriggerSource)
      ? (triggerSourceParam as TriggerSource)
      : 'manual';

    const result = await ClassHubService.fetchClasses(uid, forceSync, catchUpDays, { triggerSource });

    return NextResponse.json(result);
  } catch (error: any) {
    console.error("Sync Classes Error:", error);
    return NextResponse.json(
      { success: false, message: error.message || "Lỗi hệ thống khi lấy danh sách lớp" },
      { status: 500 }
    );
  }
}
