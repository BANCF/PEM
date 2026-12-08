// =====================================================================
// Tổng số tiết của giáo viên — tiện ích phía server (chỉ dùng trong API routes)
// =====================================================================
import { adminAuth, adminDb } from "@/lib/firebase/admin";
import type { FullScheduleData } from "@/lib/services/schedule.service";
import {
  academicYearForMonth,
  computeWeekLoad,
  isHomeroomSubject,
  isValidYmd,
  mondayOf,
  normalizeClassName,
  weekDates,
} from "./calc";
import {
  MONTH_RE,
  ResolvedTeacherUser,
  SCHEDULE_DAY_KEYS,
  WeekDoc,
} from "./types";

export interface TeachingLoadCaller {
  uid: string;
  fullName: string;
  email: string;
  role: string;
  department: string;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
  }
}

interface FirestoreDocLike {
  id: string;
  data: () => Record<string, unknown> | undefined;
}

interface UserRecord extends ResolvedTeacherUser {
  scheduleName?: string;
}

export function assertMonth(month: string | null | undefined): string {
  if (!month || !MONTH_RE.test(month)) {
    throw new HttpError(400, "Tháng không hợp lệ (định dạng YYYY-MM)");
  }
  return month;
}

export function errorResponse(e: unknown): Response {
  const status = e instanceof HttpError ? e.status : 500;
  const message = e instanceof Error ? e.message : "Lỗi không xác định";
  if (status === 500) console.error("[teaching-load]", e);
  return Response.json({ success: false, message }, { status });
}

/**
 * Xác thực người gọi bằng Firebase ID token (Bearer).
 * Không kiểm tra quyền fanpage (độc lập hoàn toàn với module fanpage).
 */
export async function authenticateTeachingLoad(
  req: Request
): Promise<TeachingLoadCaller> {
  if (!adminDb || !adminAuth) {
    throw new HttpError(500, "Firebase Admin chưa được cấu hình");
  }

  const auth = req.headers.get("authorization");
  if (!auth?.startsWith("Bearer ")) {
    throw new HttpError(401, "Chưa đăng nhập");
  }

  let uid: string;
  try {
    const decoded = await adminAuth.verifyIdToken(auth.slice(7));
    uid = String(decoded.uid || "");
  } catch {
    throw new HttpError(401, "Phiên đăng nhập hết hạn, vui lòng tải lại trang");
  }
  if (!uid) {
    throw new HttpError(401, "Phiên đăng nhập không hợp lệ");
  }

  const snap = await adminDb.collection("users").doc(uid).get();
  if (!snap.exists) {
    throw new HttpError(403, "Tài khoản chưa có hồ sơ trong PEM");
  }
  const d = (snap.data() || {}) as Record<string, unknown>;
  const email = typeof d.email === "string" ? d.email : "";
  const fullName =
    typeof d.fullName === "string" && d.fullName.trim()
      ? d.fullName.trim()
      : email || "Không tên";
  const role =
    typeof d.role === "string" && d.role.trim() ? d.role.trim() : "TEACHER";
  const department =
    typeof d.department === "string" && d.department.trim()
      ? d.department.trim()
      : "Chưa phân tổ";

  if (role !== "ADMIN" && role !== "SUPER_ADMIN") {
    const settingsSnap = await adminDb
      .collection("system_settings")
      .doc("general")
      .get();
    const settingsData = (
      settingsSnap.exists ? settingsSnap.data() : undefined
    ) as { features?: Record<string, unknown> } | undefined;
    const enabled = settingsData?.features?.teachingLoad === true;
    if (!enabled) {
      throw new HttpError(403, "Tính năng Tổng số tiết chưa được bật");
    }
  }

  return { uid, fullName, email, role, department };
}

async function loadAllUsers(): Promise<UserRecord[]> {
  if (!adminDb) {
    throw new HttpError(500, "Firebase Admin chưa được cấu hình");
  }
  const snap = await adminDb.collection("users").get();
  const users: UserRecord[] = [];
  snap.forEach((docSnap: FirestoreDocLike) => {
    const d = docSnap.data() || {};
    const email = typeof d.email === "string" ? d.email.trim() : "";
    const fullName =
      typeof d.fullName === "string" && d.fullName.trim()
        ? d.fullName.trim()
        : email || "Không tên";
    const department =
      typeof d.department === "string" && d.department.trim()
        ? d.department.trim()
        : "Chưa phân tổ";
    const scheduleName =
      typeof d.scheduleName === "string" && d.scheduleName.trim()
        ? d.scheduleName.trim()
        : undefined;
    users.push({
      uid: docSnap.id,
      fullName,
      department,
      ...(scheduleName ? { scheduleName } : {}),
    });
  });
  return users;
}

function toResolved(u: UserRecord): ResolvedTeacherUser {
  return { uid: u.uid, fullName: u.fullName, department: u.department };
}

/**
 * Tạo hàm so khớp tên TKB -> tài khoản PEM theo đúng thứ tự trang schedule:
 *  1) users.scheduleName khớp chính xác (ưu tiên phân biệt hoa/thường trước, rồi không phân biệt)
 *  2) users.fullName khớp chính xác không phân biệt hoa/thường
 *  3) users.fullName chứa tên TKB (không phân biệt hoa/thường); nếu trùng nhiều người thì thu hẹp theo hậu tố " <tên>", vẫn trùng thì trả null để cảnh báo
 */
export function buildUserResolver(
  users: UserRecord[]
): (tkbName: string) => ResolvedTeacherUser | null {
  return (tkbName: string): ResolvedTeacherUser | null => {
    const raw = tkbName.trim();
    if (!raw) return null;
    const key = raw.toLowerCase();

    const byScheduleExact = users.find((u) => u.scheduleName === raw);
    if (byScheduleExact) return toResolved(byScheduleExact);

    const byScheduleCi = users.find(
      (u) => u.scheduleName && u.scheduleName.toLowerCase() === key
    );
    if (byScheduleCi) return toResolved(byScheduleCi);

    const byFullExact = users.find((u) => u.fullName.toLowerCase() === key);
    if (byFullExact) return toResolved(byFullExact);

    const includesMatches = users.filter((u) =>
      u.fullName.toLowerCase().includes(key)
    );
    if (includesMatches.length === 1) {
      return toResolved(includesMatches[0]);
    }
    if (includesMatches.length > 1) {
      const suffix = ` ${key}`;
      const suffixMatches = includesMatches.filter((u) =>
        u.fullName.toLowerCase().endsWith(suffix)
      );
      if (suffixMatches.length === 1) {
        return toResolved(suffixMatches[0]);
      }
    }

    return null;
  };
}

/** Đọc collection `users` và trả về hàm nối tên TKB với tài khoản người dùng */
export async function loadUserResolver(): Promise<
  (tkbName: string) => ResolvedTeacherUser | null
> {
  const users = await loadAllUsers();
  return buildUserResolver(users);
}

/** Đọc danh bạ user theo uid để bổ sung tên/tổ cho GVCN chưa có tiết trên TKB */
export async function loadUsersDirectory(): Promise<
  Map<string, ResolvedTeacherUser>
> {
  const users = await loadAllUsers();
  const dir = new Map<string, ResolvedTeacherUser>();
  for (const u of users) {
    dir.set(u.uid, toResolved(u));
  }
  return dir;
}

/**
 * Dựng tập GVCN theo tên lớp chuẩn hoá (`normalizeClassName`) từ `class_assignments`
 * (role === "GVCN", đúng `academicYear`) kết hợp tên lớp tại `classes/{classId}.name`.
 * Trả về Map<normalizedClassName, Set<teacherUid>>.
 */
export async function loadGvcnByClassName(
  academicYear: string
): Promise<Map<string, Set<string>>> {
  if (!adminDb) {
    throw new HttpError(500, "Firebase Admin chưa được cấu hình");
  }

  const [assignSnap, classesSnap] = await Promise.all([
    adminDb
      .collection("class_assignments")
      .where("role", "==", "GVCN")
      .get(),
    adminDb.collection("classes").get(),
  ]);

  const classNameById = new Map<string, string>();
  classesSnap.forEach((docSnap: FirestoreDocLike) => {
    const d = docSnap.data() || {};
    const name = typeof d.name === "string" ? d.name.trim() : "";
    if (name) classNameById.set(docSnap.id, name);
  });

  const gvcnByClass = new Map<string, Set<string>>();
  assignSnap.forEach((docSnap: FirestoreDocLike) => {
    const d = docSnap.data() || {};
    if (d.academicYear !== academicYear) return;
    const teacherId =
      typeof d.teacherId === "string" ? d.teacherId.trim() : "";
    const classId = typeof d.classId === "string" ? d.classId.trim() : "";
    if (!teacherId || !classId) return;

    const rawClassName = classNameById.get(classId);
    if (!rawClassName) return;
    const normClass = normalizeClassName(rawClassName);
    if (!normClass) return;

    let uids = gvcnByClass.get(normClass);
    if (!uids) {
      uids = new Set<string>();
      gvcnByClass.set(normClass, uids);
    }
    uids.add(teacherId);
  });

  return gvcnByClass;
}

/**
 * Chụp số tiết của tuần `weekStart` (Thứ Hai, YYYY-MM-DD) từ `schedules/current`,
 * tính bằng `computeWeekLoad` và GHI ĐÈ vào `teaching_load_weeks/{weekStart}`.
 */
export async function snapshotWeek(
  weekStart: string,
  createdBy: string
): Promise<WeekDoc> {
  if (!adminDb) {
    throw new HttpError(500, "Firebase Admin chưa được cấu hình");
  }
  const cleanWeekStart = weekStart.trim();
  if (!isValidYmd(cleanWeekStart) || mondayOf(cleanWeekStart) !== cleanWeekStart) {
    throw new HttpError(
      400,
      "weekStart phải là ngày Thứ Hai hợp lệ (định dạng YYYY-MM-DD)"
    );
  }

  const academicYear = academicYearForMonth(cleanWeekStart.slice(0, 7));

  const [scheduleSnap, resolveUser, gvcnByClass] = await Promise.all([
    adminDb.collection("schedules").doc("current").get(),
    loadUserResolver(),
    loadGvcnByClassName(academicYear),
  ]);

  if (!scheduleSnap.exists) {
    throw new HttpError(404, "Chưa có thời khóa biểu hiện hành (schedules/current)");
  }

  const scheduleData = scheduleSnap.data() as FullScheduleData | undefined;
  if (!scheduleData || !scheduleData.teachers) {
    throw new HttpError(
      404,
      "Thời khóa biểu hiện hành chưa có dữ liệu giáo viên"
    );
  }

  const isGvcnOf = (uid: string | null, className: string): boolean => {
    if (!uid) return false;
    const norm = normalizeClassName(className);
    if (!norm) return false;
    return gvcnByClass.get(norm)?.has(uid) ?? false;
  };

  const teachers = computeWeekLoad(scheduleData, resolveUser, isGvcnOf);

  // Ghi nhận các lớp có tiết SHL/Chào cờ trên TKB nhưng chưa tìm thấy GVCN nào trong PEM
  const missingClassByNorm = new Map<string, string>();
  for (const teacherDays of Object.values(scheduleData.teachers || {})) {
    for (const dayKey of SCHEDULE_DAY_KEYS) {
      const items = teacherDays?.[dayKey];
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        if (!item) continue;
        const periodStr = String(item.period ?? "").trim();
        const timeStr = String(item.time ?? "").trim();
        if (!periodStr && !timeStr) continue;
        if (!isHomeroomSubject(String(item.subject ?? ""))) continue;
        const rawClassName = String(item.className ?? "").trim();
        const norm = normalizeClassName(rawClassName);
        if (!norm) continue;
        const gvcnSet = gvcnByClass.get(norm);
        if (!gvcnSet || gvcnSet.size === 0) {
          if (!missingClassByNorm.has(norm)) {
            missingClassByNorm.set(norm, rawClassName);
          }
        }
      }
    }
  }
  const homeroomClassesWithoutGvcn = Array.from(
    missingClassByNorm.values()
  ).sort((a, b) => a.localeCompare(b, "vi"));

  const dates = weekDates(cleanWeekStart);
  const weekDoc: WeekDoc = {
    weekStart: cleanWeekStart,
    weekEnd: dates["8"],
    tkbName:
      typeof scheduleData.weekName === "string" && scheduleData.weekName.trim()
        ? scheduleData.weekName.trim()
        : "TKB hiện hành",
    createdAt: new Date().toISOString(),
    createdBy,
    teachers,
    homeroomClassesWithoutGvcn,
  };

  await adminDb
    .collection("teaching_load_weeks")
    .doc(cleanWeekStart)
    .set(weekDoc);

  return weekDoc;
}

/**
 * Đọc `class_assignments` có `role === "GVCN"` thuộc `academicYear`.
 * Trả về Map<uid, số lớp chủ nhiệm> (đã khử trùng theo classId).
 */
export async function loadGvcnMap(
  academicYear: string
): Promise<Map<string, number>> {
  if (!adminDb) {
    throw new HttpError(500, "Firebase Admin chưa được cấu hình");
  }

  // Query 1 trường `role` để không cần composite index trên Firestore
  const snap = await adminDb
    .collection("class_assignments")
    .where("role", "==", "GVCN")
    .get();

  const classesByTeacher = new Map<string, Set<string>>();
  snap.forEach((docSnap: FirestoreDocLike) => {
    const d = docSnap.data() || {};
    if (d.academicYear !== academicYear) return;
    const teacherId = typeof d.teacherId === "string" ? d.teacherId.trim() : "";
    const classId = typeof d.classId === "string" ? d.classId.trim() : docSnap.id;
    if (!teacherId) return;

    let set = classesByTeacher.get(teacherId);
    if (!set) {
      set = new Set<string>();
      classesByTeacher.set(teacherId, set);
    }
    set.add(classId);
  });

  const result = new Map<string, number>();
  for (const [uid, classSet] of classesByTeacher.entries()) {
    result.set(uid, classSet.size);
  }
  return result;
}

/** Đọc các ảnh chụp tuần có weekStart nằm trong [rangeStart, rangeEnd] */
export async function loadMonthWeekDocs(
  rangeStart: string,
  rangeEnd: string
): Promise<WeekDoc[]> {
  if (!adminDb) {
    throw new HttpError(500, "Firebase Admin chưa được cấu hình");
  }
  const snap = await adminDb
    .collection("teaching_load_weeks")
    .where("weekStart", ">=", rangeStart)
    .where("weekStart", "<=", rangeEnd)
    .get();

  const docs: WeekDoc[] = [];
  snap.forEach((docSnap: FirestoreDocLike) => {
    const d = docSnap.data();
    if (!d) return;
    docs.push(d as unknown as WeekDoc);
  });

  return docs.sort((a, b) => a.weekStart.localeCompare(b.weekStart));
}
