// GET /api/teaching-load?month=YYYY-MM
//  - TEACHER: chỉ thấy dữ liệu của mình
//  - TTCM/TPCM: thấy giáo viên trong tổ (và bản thân)
//  - BGH/ADMIN/SUPER_ADMIN: thấy toàn trường + danh sách tên TKB chưa nối được tài khoản
import {
  academicYearForMonth,
  computeMonthLoad,
  currentVnMonth,
  formatVnYmd,
  lastDayOfMonth,
  monthWeekStarts,
  normalizeClassName,
} from "@/lib/teaching-load/calc";
import {
  assertMonth,
  authenticateTeachingLoad,
  errorResponse,
  loadGvcnMap,
  loadMonthWeekDocs,
  loadUsersDirectory,
} from "@/lib/teaching-load/server";
import {
  MonthWeekMeta,
  TEACHING_LOAD_DEPT_ROLES,
  TEACHING_LOAD_MANAGER_ROLES,
  TeacherMonthLoad,
  TeachingLoadResponse,
} from "@/lib/teaching-load/types";

export async function GET(req: Request) {
  try {
    const me = await authenticateTeachingLoad(req);
    const month = assertMonth(
      new URL(req.url).searchParams.get("month") || currentVnMonth()
    );

    const expectedWeeks = monthWeekStarts(month);
    const rangeStart = expectedWeeks[0];
    const rangeEnd = lastDayOfMonth(month);
    const academicYear = academicYearForMonth(month);

    const [weekDocs, gvcnMap, userDirectory] = await Promise.all([
      loadMonthWeekDocs(rangeStart, rangeEnd),
      loadGvcnMap(academicYear),
      loadUsersDirectory(),
    ]);

    const todayVn = formatVnYmd(new Date());
    const snappedSet = new Set(weekDocs.map((w) => w.weekStart));
    const missingWeeks = expectedWeeks.filter(
      (ws) => ws <= todayVn && !snappedSet.has(ws)
    );

    const allTeachers = computeMonthLoad(month, weekDocs, gvcnMap, userDirectory);

    const isManager = TEACHING_LOAD_MANAGER_ROLES.includes(me.role);
    const isDeptLead = TEACHING_LOAD_DEPT_ROLES.includes(me.role);

    let scope: TeachingLoadResponse["scope"];
    let teachers: TeacherMonthLoad[];
    let unmatchedTkbNames: string[];
    let homeroomClassesWithoutGvcn: string[];

    if (isManager) {
      scope = "school";
      teachers = allTeachers;
      unmatchedTkbNames = allTeachers
        .filter((t) => t.uid === null)
        .map((t) => t.tkbName);

      const missingClassByNorm = new Map<string, string>();
      for (const w of weekDocs) {
        const list = Array.isArray(w.homeroomClassesWithoutGvcn)
          ? w.homeroomClassesWithoutGvcn
          : [];
        for (const rawName of list) {
          if (typeof rawName !== "string") continue;
          const trimmed = rawName.trim();
          const norm = normalizeClassName(trimmed);
          if (norm && !missingClassByNorm.has(norm)) {
            missingClassByNorm.set(norm, trimmed);
          }
        }
      }
      homeroomClassesWithoutGvcn = Array.from(
        missingClassByNorm.values()
      ).sort((a, b) => a.localeCompare(b, "vi"));
    } else if (isDeptLead) {
      scope = "department";
      teachers = allTeachers.filter(
        (t) =>
          t.uid === me.uid ||
          (t.uid !== null && t.department === me.department)
      );
      unmatchedTkbNames = [];
      homeroomClassesWithoutGvcn = [];
    } else {
      scope = "self";
      teachers = allTeachers.filter((t) => t.uid === me.uid);
      unmatchedTkbNames = [];
      homeroomClassesWithoutGvcn = [];
    }

    const weeks: MonthWeekMeta[] = weekDocs.map((w) => ({
      weekStart: w.weekStart,
      weekEnd: w.weekEnd,
      tkbName: w.tkbName,
      createdAt: w.createdAt,
      createdBy: w.createdBy,
    }));

    const payload: TeachingLoadResponse = {
      success: true,
      month,
      academicYear,
      scope,
      weeks,
      missingWeeks,
      teachers,
      unmatchedTkbNames,
      homeroomClassesWithoutGvcn,
      me: {
        uid: me.uid,
        fullName: me.fullName,
        role: me.role,
        department: me.department,
      },
    };

    return Response.json(payload);
  } catch (e) {
    return errorResponse(e);
  }
}
