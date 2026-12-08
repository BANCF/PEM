// =====================================================================
// Tổng số tiết của giáo viên — kiểu dữ liệu dùng chung (client + server)
// Firestore:
//   teaching_load_weeks/{weekStart}  ảnh chụp số tiết theo tuần (Thứ 2, YYYY-MM-DD)
// =====================================================================

export type ScheduleDayKey = "2" | "3" | "4" | "5" | "6" | "7" | "8";

export const SCHEDULE_DAY_KEYS: readonly ScheduleDayKey[] = [
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
] as const;

export const TEACHING_LOAD_MANAGER_ROLES: readonly string[] = [
  "ADMIN",
  "BGH",
  "SUPER_ADMIN",
];

export const TEACHING_LOAD_DEPT_ROLES: readonly string[] = ["TTCM", "TPCM"];

export const GVCN_MONTHLY_BONUS = 12;
export const KT_PERIOD_WEIGHT = 0.5;

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export interface DayPeriodCount {
  normal: number;
  kt: number;
  skippedHomeroom: number;
}

export interface SkippedHomeroomCell {
  className: string;
  day: ScheduleDayKey;
  period: string;
}

export interface WeekTeacherLoad {
  uid: string | null;
  fullName: string;
  department: string;
  days: Record<ScheduleDayKey, DayPeriodCount>;
  normal: number; // số tiết thường (1 tiết/ô)
  kt: number; // số tiết kiểm tra (0,5 tiết/ô)
  skippedHomeroom: number; // số tiết SHL/Chào cờ không tính (không phải GVCN lớp đó)
  skippedHomeroomCells?: SkippedHomeroomCell[];
  total: number; // normal + 0.5 * kt
}

export interface WeekDoc {
  weekStart: string; // YYYY-MM-DD (Thứ Hai)
  weekEnd: string; // YYYY-MM-DD (Chủ nhật)
  tkbName: string; // schedules/current.weekName
  createdAt: string; // ISO string
  createdBy: string; // "cron" hoặc tên BGH
  teachers: Record<string, WeekTeacherLoad>;
  homeroomClassesWithoutGvcn?: string[]; // các lớp có SHL/Chào cờ trên TKB nhưng chưa có GVCN trong PEM
}

export interface ResolvedTeacherUser {
  uid: string;
  fullName: string;
  department: string;
}

export interface TeacherMonthWeekBreakdown {
  weekStart: string;
  normal: number;
  kt: number;
  skippedHomeroom: number;
  total: number;
}

export interface TeacherMonthLoad {
  uid: string | null;
  tkbName: string;
  fullName: string;
  department: string;
  weeks: TeacherMonthWeekBreakdown[]; // chỉ phần ngày thuộc tháng
  skippedHomeroom: number; // tổng tiết SHL/Chào cờ không tính trong tháng (chỉ để hiển thị)
  teachingTotal: number;
  gvcnBonus: number; // 12 hoặc 0
  gvcnClasses: number; // số lớp chủ nhiệm
  grandTotal: number; // teachingTotal + gvcnBonus
}

export interface MonthWeekMeta {
  weekStart: string;
  weekEnd: string;
  tkbName: string;
  createdAt: string;
  createdBy: string;
}

export interface TeachingLoadResponse {
  success: true;
  month: string;
  academicYear: string;
  scope: "self" | "department" | "school";
  weeks: MonthWeekMeta[];
  missingWeeks: string[];
  teachers: TeacherMonthLoad[];
  unmatchedTkbNames: string[];
  homeroomClassesWithoutGvcn: string[];
  me: {
    uid: string;
    fullName: string;
    role: string;
    department: string;
  };
}
