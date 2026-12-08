// =====================================================================
// Tổng số tiết của giáo viên — hàm tính toán thuần (không gọi Firestore)
// =====================================================================
import type { FullScheduleData } from "@/lib/services/schedule.service";
import {
  DATE_RE,
  DayPeriodCount,
  GVCN_MONTHLY_BONUS,
  KT_PERIOD_WEIGHT,
  MONTH_RE,
  ResolvedTeacherUser,
  SCHEDULE_DAY_KEYS,
  ScheduleDayKey,
  SkippedHomeroomCell,
  TeacherMonthLoad,
  TeacherMonthWeekBreakdown,
  WeekDoc,
  WeekTeacherLoad,
} from "./types";

const KT_SUBJECT_RE = /^\s*KT\b/i;
const HOMEROOM_SUBJECT_RE =
  /(^|[^a-z])shl([^a-z]|$)|chào\s*cờ|sinh\s*hoạt\s*lớp/i;

/** Kiểm tra ô TKB có phải tiết kiểm tra (tính 0,5 tiết) hay không */
export function isKtSubject(subject: string): boolean {
  if (!subject) return false;
  return KT_SUBJECT_RE.test(subject);
}

/** Kiểm tra ô TKB có phải tiết SHL / Chào cờ (chỉ tính cho GVCN của lớp đó) hay không */
export function isHomeroomSubject(subject: string): boolean {
  if (!subject) return false;
  return HOMEROOM_SUBJECT_RE.test(subject.normalize("NFC"));
}

/** Chuẩn hoá tên lớp để so khớp giữa TKB và PEM: NFC, bỏ tiền tố "lớp", bỏ khoảng trắng, chữ HOA */
export function normalizeClassName(className: string): string {
  if (!className) return "";
  return className
    .normalize("NFC")
    .trim()
    .toUpperCase()
    .replace(/^LỚP\s*/, "")
    .replace(/\s+/g, "");
}

/** Định dạng Date UTC thành YYYY-MM-DD */
function formatUtcYmd(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Lấy ngày YYYY-MM-DD theo múi giờ Việt Nam (Asia/Ho_Chi_Minh, UTC+7) */
export function formatVnYmd(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  let y = "";
  let m = "";
  let d = "";
  for (const p of parts) {
    if (p.type === "year") y = p.value;
    else if (p.type === "month") m = p.value;
    else if (p.type === "day") d = p.value;
  }
  return `${y}-${m}-${d}`;
}

/** Tháng hiện tại (YYYY-MM) theo giờ Việt Nam */
export function currentVnMonth(date: Date = new Date()): string {
  return formatVnYmd(date).slice(0, 7);
}

/** Kiểm tra chuỗi YYYY-MM-DD có phải ngày lịch hợp lệ không */
export function isValidYmd(ymd: string): boolean {
  if (!DATE_RE.test(ymd)) return false;
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/** Phân tích YYYY-MM-DD hợp lệ thành Date UTC 00:00:00 */
function parseYmdUtc(ymd: string): Date {
  const trimmed = ymd.trim();
  if (!isValidYmd(trimmed)) {
    throw new Error(`Ngày không hợp lệ: "${ymd}" (yêu cầu YYYY-MM-DD)`);
  }
  const [y, m, d] = trimmed.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/** Cộng/trừ số ngày vào chuỗi YYYY-MM-DD */
export function addDaysYmd(ymd: string, days: number): string {
  const dt = parseYmdUtc(ymd);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatUtcYmd(dt);
}

/** Trả về ngày Thứ Hai (YYYY-MM-DD) của tuần chứa `date` (nếu là Date thì lấy theo giờ VN UTC+7) */
export function mondayOf(date: Date | string): string {
  const ymd = typeof date === "string" ? date.trim() : formatVnYmd(date);
  const dt = parseYmdUtc(ymd);
  const dow = dt.getUTCDay(); // 0 = CN, 1 = T2, ..., 6 = T7
  const diffToMonday = dow === 0 ? -6 : 1 - dow;
  dt.setUTCDate(dt.getUTCDate() + diffToMonday);
  return formatUtcYmd(dt);
}

/** Map thứ "2".."8" sang ngày YYYY-MM-DD tương ứng của tuần bắt đầu từ `weekStart` (Thứ Hai) */
export function weekDates(weekStart: string): Record<ScheduleDayKey, string> {
  const mon = mondayOf(weekStart);
  return {
    "2": mon,
    "3": addDaysYmd(mon, 1),
    "4": addDaysYmd(mon, 2),
    "5": addDaysYmd(mon, 3),
    "6": addDaysYmd(mon, 4),
    "7": addDaysYmd(mon, 5),
    "8": addDaysYmd(mon, 6),
  };
}

/** Ngày cuối cùng của tháng YYYY-MM (dạng YYYY-MM-DD) */
export function lastDayOfMonth(month: string): string {
  if (!MONTH_RE.test(month)) {
    throw new Error(`Tháng không hợp lệ: "${month}" (yêu cầu YYYY-MM)`);
  }
  const [y, m] = month.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m, 0));
  return formatUtcYmd(dt);
}

/** Danh sách các Thứ Hai (weekStart) của mọi tuần có ít nhất 1 ngày nằm trong tháng YYYY-MM */
export function monthWeekStarts(month: string): string[] {
  const end = lastDayOfMonth(month);
  let cur = mondayOf(`${month}-01`);
  const list: string[] = [];
  while (cur <= end) {
    list.push(cur);
    cur = addDaysYmd(cur, 7);
  }
  return list;
}

/**
 * Tính năm học (vd "2026-2027") theo đúng quy ước của ClassModal & SyncScheduleAssignmentModal:
 * tháng 7..12 (getMonth() > 5) là năm học year-(year+1), tháng 1..6 là (year-1)-year.
 */
export function academicYearForMonth(month: string): string {
  if (!MONTH_RE.test(month)) {
    throw new Error(`Tháng không hợp lệ: "${month}" (yêu cầu YYYY-MM)`);
  }
  const [y, m] = month.split("-").map(Number);
  return m > 6 ? `${y}-${y + 1}` : `${y - 1}-${y}`;
}

export function currentAcademicYear(date: Date = new Date()): string {
  return academicYearForMonth(currentVnMonth(date));
}

function emptyDays(): Record<ScheduleDayKey, DayPeriodCount> {
  return {
    "2": { normal: 0, kt: 0, skippedHomeroom: 0 },
    "3": { normal: 0, kt: 0, skippedHomeroom: 0 },
    "4": { normal: 0, kt: 0, skippedHomeroom: 0 },
    "5": { normal: 0, kt: 0, skippedHomeroom: 0 },
    "6": { normal: 0, kt: 0, skippedHomeroom: 0 },
    "7": { normal: 0, kt: 0, skippedHomeroom: 0 },
    "8": { normal: 0, kt: 0, skippedHomeroom: 0 },
  };
}

/**
 * Tính số tiết 1 tuần cho từng giáo viên trong TKB hiện hành.
 * - Trong 1 ngày, khử trùng theo khoá `period|time`.
 * - Nếu cùng tiết có cả ô KT và ô thường -> tính là ô thường.
 * - Tiết SHL/Chào cờ: chỉ tính như ô thường nếu `isGvcnOf(uid, className)` đúng;
 *   ngược lại không tính (ghi vào `skippedHomeroom` và `skippedHomeroomCells`;
 *   nếu cùng tiết có ô được tính thì ô bị loại không ảnh hưởng).
 * - Tiết thường = 1, tiết KT = 0,5.
 */
export function computeWeekLoad(
  schedule: FullScheduleData,
  resolveUser: (tkbName: string) => ResolvedTeacherUser | null,
  isGvcnOf: (uid: string | null, className: string) => boolean
): Record<string, WeekTeacherLoad> {
  const result: Record<string, WeekTeacherLoad> = {};
  const teachersMap = schedule?.teachers || {};

  for (const [tkbName, teacherDays] of Object.entries(teachersMap)) {
    const resolved = resolveUser(tkbName);
    const uid = resolved ? resolved.uid : null;
    const days = emptyDays();
    let totalNormal = 0;
    let totalKt = 0;
    let totalSkippedHomeroom = 0;
    const skippedHomeroomCells: SkippedHomeroomCell[] = [];

    for (const dayKey of SCHEDULE_DAY_KEYS) {
      const items = teacherDays?.[dayKey];
      if (!Array.isArray(items) || items.length === 0) continue;

      // true = tiết thường, false = tiết KT
      const slotIsNormal = new Map<string, boolean>();
      // Các ô SHL/Chào cờ bị loại (không phải GVCN lớp đó), khử trùng theo period|time
      const skippedSlots = new Map<string, SkippedHomeroomCell>();

      for (const item of items) {
        if (!item) continue;
        const periodStr = String(item.period ?? "").trim();
        const timeStr = String(item.time ?? "").trim();
        if (!periodStr && !timeStr) continue;

        const slotKey = `${periodStr}|${timeStr}`;
        const subjectStr = String(item.subject ?? "");
        const classNameStr = String(item.className ?? "").trim();

        if (isHomeroomSubject(subjectStr)) {
          if (isGvcnOf(uid, classNameStr)) {
            slotIsNormal.set(slotKey, true);
          } else if (!skippedSlots.has(slotKey)) {
            skippedSlots.set(slotKey, {
              className: classNameStr,
              day: dayKey,
              period: periodStr,
            });
          }
          continue;
        }

        const kt = isKtSubject(subjectStr);
        const existing = slotIsNormal.get(slotKey);
        if (existing === undefined) {
          slotIsNormal.set(slotKey, !kt);
        } else if (!kt) {
          // Cùng tiết có cả ô thường và ô KT -> ưu tiên ô thường
          slotIsNormal.set(slotKey, true);
        }
      }

      let dayNormal = 0;
      let dayKt = 0;
      for (const isNormal of slotIsNormal.values()) {
        if (isNormal) dayNormal++;
        else dayKt++;
      }

      let daySkippedHomeroom = 0;
      for (const [slotKey, cell] of skippedSlots.entries()) {
        if (slotIsNormal.has(slotKey)) continue;
        daySkippedHomeroom++;
        skippedHomeroomCells.push(cell);
      }

      days[dayKey] = {
        normal: dayNormal,
        kt: dayKt,
        skippedHomeroom: daySkippedHomeroom,
      };
      totalNormal += dayNormal;
      totalKt += dayKt;
      totalSkippedHomeroom += daySkippedHomeroom;
    }

    result[tkbName] = {
      uid,
      fullName: resolved ? resolved.fullName : tkbName,
      department: resolved ? resolved.department : "Chưa phân tổ",
      days,
      normal: totalNormal,
      kt: totalKt,
      skippedHomeroom: totalSkippedHomeroom,
      total: totalNormal + totalKt * KT_PERIOD_WEIGHT,
      ...(skippedHomeroomCells.length > 0 ? { skippedHomeroomCells } : {}),
    };
  }

  return result;
}

interface MonthTeacherAccumulator {
  uid: string | null;
  tkbName: string;
  fullName: string;
  department: string;
  byWeek: Map<string, { normal: number; kt: number; skippedHomeroom: number }>;
}

/**
 * Tổng hợp số tiết theo tháng cho tất cả giáo viên.
 * - Tuần vắt qua 2 tháng: chỉ cộng những ngày (theo weekDates) thuộc `month`.
 * - GVCN (+12 tiết/tháng): cộng 1 lần bất kể chủ nhiệm bao nhiêu lớp (ghi lại `gvcnClasses`).
 * - GV có GVCN nhưng không có tiết nào trong tháng vẫn xuất hiện với +12.
 */
export function computeMonthLoad(
  month: string,
  weeks: WeekDoc[],
  gvcn: Map<string, number>,
  userDirectory?: Map<string, ResolvedTeacherUser>
): TeacherMonthLoad[] {
  if (!MONTH_RE.test(month)) {
    throw new Error(`Tháng không hợp lệ: "${month}" (yêu cầu YYYY-MM)`);
  }

  // Khử trùng weekStart (giữ bản sau cùng) và sắp xếp tăng dần
  const dedupWeeks = new Map<string, WeekDoc>();
  for (const w of weeks) {
    if (w && w.weekStart) dedupWeeks.set(w.weekStart, w);
  }
  const sortedWeeks = Array.from(dedupWeeks.values()).sort((a, b) =>
    a.weekStart.localeCompare(b.weekStart)
  );

  // Lọc các tuần thực sự có ít nhất 1 ngày thuộc `month`
  const monthPrefix = `${month}-`;
  const overlappingWeeks: Array<{ week: WeekDoc; activeDays: ScheduleDayKey[] }> = [];
  for (const week of sortedWeeks) {
    const dates = weekDates(week.weekStart);
    const activeDays = SCHEDULE_DAY_KEYS.filter((d) =>
      dates[d].startsWith(monthPrefix)
    );
    if (activeDays.length > 0) {
      overlappingWeeks.push({ week, activeDays });
    }
  }

  const accMap = new Map<string, MonthTeacherAccumulator>();

  for (const { week, activeDays } of overlappingWeeks) {
    const teachers = week.teachers || {};
    for (const [tkbName, load] of Object.entries(teachers)) {
      if (!load) continue;
      const uid = load.uid ?? null;
      const key = uid ? `uid:${uid}` : `tkb:${tkbName}`;

      let weekNormal = 0;
      let weekKt = 0;
      let weekSkippedHomeroom = 0;
      for (const dayKey of activeDays) {
        const dc = load.days?.[dayKey];
        if (!dc) continue;
        weekNormal += Number(dc.normal) || 0;
        weekKt += Number(dc.kt) || 0;
        weekSkippedHomeroom += Number(dc.skippedHomeroom) || 0;
      }

      const dirUser = uid ? userDirectory?.get(uid) : undefined;
      const existing = accMap.get(key);
      if (existing) {
        existing.tkbName = tkbName;
        existing.fullName = dirUser?.fullName || load.fullName || existing.fullName;
        existing.department = dirUser?.department || load.department || existing.department;
        const prevW = existing.byWeek.get(week.weekStart);
        if (prevW) {
          prevW.normal += weekNormal;
          prevW.kt += weekKt;
          prevW.skippedHomeroom += weekSkippedHomeroom;
        } else {
          existing.byWeek.set(week.weekStart, {
            normal: weekNormal,
            kt: weekKt,
            skippedHomeroom: weekSkippedHomeroom,
          });
        }
      } else {
        const byWeek = new Map<
          string,
          { normal: number; kt: number; skippedHomeroom: number }
        >();
        byWeek.set(week.weekStart, {
          normal: weekNormal,
          kt: weekKt,
          skippedHomeroom: weekSkippedHomeroom,
        });
        accMap.set(key, {
          uid,
          tkbName,
          fullName: dirUser?.fullName || load.fullName || tkbName,
          department: dirUser?.department || load.department || "Chưa phân tổ",
          byWeek,
        });
      }
    }
  }

  // Bổ sung GV có phân công GVCN nhưng không xuất hiện trong bất kỳ tuần nào của tháng
  for (const [uid, classCount] of gvcn.entries()) {
    if (classCount <= 0) continue;
    const key = `uid:${uid}`;
    if (!accMap.has(key)) {
      const dirUser = userDirectory?.get(uid);
      accMap.set(key, {
        uid,
        tkbName: "",
        fullName: dirUser?.fullName || uid,
        department: dirUser?.department || "Chưa phân tổ",
        byWeek: new Map(),
      });
    }
  }

  const rows: TeacherMonthLoad[] = [];
  for (const acc of accMap.values()) {
    let teachingTotal = 0;
    let totalSkippedHomeroom = 0;
    const weekBreakdowns: TeacherMonthWeekBreakdown[] = overlappingWeeks.map(
      ({ week }) => {
        const cell = acc.byWeek.get(week.weekStart);
        const normal = cell ? cell.normal : 0;
        const kt = cell ? cell.kt : 0;
        const skippedHomeroom = cell ? cell.skippedHomeroom : 0;
        const total = normal + kt * KT_PERIOD_WEIGHT;
        teachingTotal += total;
        totalSkippedHomeroom += skippedHomeroom;
        return {
          weekStart: week.weekStart,
          normal,
          kt,
          skippedHomeroom,
          total,
        };
      }
    );

    const gvcnClasses = acc.uid ? gvcn.get(acc.uid) ?? 0 : 0;
    const gvcnBonus = gvcnClasses > 0 ? GVCN_MONTHLY_BONUS : 0;

    rows.push({
      uid: acc.uid,
      tkbName: acc.tkbName,
      fullName: acc.fullName,
      department: acc.department,
      weeks: weekBreakdowns,
      skippedHomeroom: totalSkippedHomeroom,
      teachingTotal,
      gvcnBonus,
      gvcnClasses,
      grandTotal: teachingTotal + gvcnBonus,
    });
  }

  return rows.sort(
    (a, b) =>
      a.department.localeCompare(b.department, "vi") ||
      a.fullName.localeCompare(b.fullName, "vi") ||
      a.tkbName.localeCompare(b.tkbName, "vi")
  );
}
