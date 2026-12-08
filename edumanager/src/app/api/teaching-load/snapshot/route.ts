// POST /api/teaching-load/snapshot — chỉ BGH/ADMIN/SUPER_ADMIN
// Body: { weekStart: "YYYY-MM-DD" } (Thứ Hai của tuần cần chụp từ TKB hiện hành)
import { isValidYmd, mondayOf } from "@/lib/teaching-load/calc";
import {
  authenticateTeachingLoad,
  errorResponse,
  HttpError,
  snapshotWeek,
} from "@/lib/teaching-load/server";
import { TEACHING_LOAD_MANAGER_ROLES } from "@/lib/teaching-load/types";

export async function POST(req: Request) {
  try {
    const me = await authenticateTeachingLoad(req);
    if (!TEACHING_LOAD_MANAGER_ROLES.includes(me.role)) {
      throw new HttpError(403, "Chỉ BGH/Admin được chụp số tiết tuần");
    }

    const rawBody: unknown = await req.json().catch(() => null);
    const body: Record<string, unknown> =
      rawBody && typeof rawBody === "object"
        ? (rawBody as Record<string, unknown>)
        : {};
    const weekStart =
      typeof body.weekStart === "string" ? body.weekStart.trim() : "";

    if (!isValidYmd(weekStart)) {
      throw new HttpError(
        400,
        "Ngày bắt đầu tuần không hợp lệ (định dạng YYYY-MM-DD)"
      );
    }
    if (mondayOf(weekStart) !== weekStart) {
      throw new HttpError(
        400,
        "weekStart phải là ngày Thứ Hai của tuần cần chụp"
      );
    }

    const weekDoc = await snapshotWeek(weekStart, me.fullName);
    const teacherEntries = Object.entries(weekDoc.teachers);
    const unmatchedTkbNames = teacherEntries
      .filter(([, load]) => load.uid === null)
      .map(([name]) => name);

    return Response.json({
      success: true,
      week: {
        weekStart: weekDoc.weekStart,
        weekEnd: weekDoc.weekEnd,
        tkbName: weekDoc.tkbName,
        createdAt: weekDoc.createdAt,
        createdBy: weekDoc.createdBy,
      },
      teacherCount: teacherEntries.length,
      unmatchedTkbNames,
    });
  } catch (e) {
    return errorResponse(e);
  }
}
