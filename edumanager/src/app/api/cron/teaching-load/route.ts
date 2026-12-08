// GET /api/cron/teaching-load — chụp số tiết tuần hiện tại (Thứ Hai theo giờ VN) từ schedules/current
import { NextResponse } from "next/server";
import { formatVnYmd, mondayOf } from "@/lib/teaching-load/calc";
import { HttpError, snapshotWeek } from "@/lib/teaching-load/server";

export const maxDuration = 60;

export async function GET(request: Request) {
  try {
    const authHeader = request.headers.get("authorization");
    const cronSecret = process.env.CRON_SECRET || "my-super-secret-cron-key";
    const { searchParams } = new URL(request.url);
    const querySecret = searchParams.get("secret") || searchParams.get("key");

    const isVercelCron = request.headers.get("x-vercel-cron") === "1";
    const isAuthorized =
      isVercelCron ||
      authHeader === `Bearer ${cronSecret}` ||
      querySecret === cronSecret;

    if (!isAuthorized) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 }
      );
    }

    const todayVn = formatVnYmd(new Date());
    const weekStart = mondayOf(todayVn);
    const weekDoc = await snapshotWeek(weekStart, "cron");

    const teacherEntries = Object.entries(weekDoc.teachers);
    const unmatchedTkbNames = teacherEntries
      .filter(([, load]) => load.uid === null)
      .map(([name]) => name);

    return NextResponse.json({
      success: true,
      weekStart: weekDoc.weekStart,
      weekEnd: weekDoc.weekEnd,
      tkbName: weekDoc.tkbName,
      teacherCount: teacherEntries.length,
      unmatchedCount: unmatchedTkbNames.length,
      unmatchedTkbNames,
      createdAt: weekDoc.createdAt,
    });
  } catch (error: unknown) {
    if (error instanceof HttpError) {
      return NextResponse.json(
        { success: false, error: error.message },
        { status: error.status }
      );
    }
    console.error("[Teaching Load Cron Route Error]:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Internal Server Error",
      },
      { status: 500 }
    );
  }
}
