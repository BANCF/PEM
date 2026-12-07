import type { CronTaskDueItem } from "./multiTeacher";

export type CronHeartbeatResult =
  | "work"
  | "idle_skip"
  | "busy"
  | "up_to_date"
  | "frozen"
  | "error";

export interface CronStatusSnapshot {
  ymd: string;
  lastHeartbeatAt: number;
  lastHeartbeatSource: string;
  lastHeartbeatResult: CronHeartbeatResult;
  lastWorkRunAt?: number;
  lastWorkSource?: string;
  lastWorkVnTime?: string;
  lastWorkDurationMs?: number;
  eligibleTeachers?: number;
  upToDateTeachers?: number;
  sessionBlockedTeachers?: number;
  processedCount?: number;
  remainingTasks?: number;
  needsScoutCount?: number;
  daily1615Settled?: boolean;
  upstreamUnavailable?: boolean;
  nextDueAt?: number | null;
  nextDueTimeStr?: string | null;
  lastError?: string | null;
}

export interface CronTeacherTask {
  uid: string;
  fullName: string;
  priority: number;
  action: "attend_1615" | "attend_in_class" | "scout_only";
  dueCount: number;
  hasMainDue: boolean;
  hasPastUncompleted: boolean;
  dueItems: CronTaskDueItem[];
}

export const DEFAULT_MAX_CRON_SLEEP_MS = 30 * 60 * 1000;

function formatTimeHmVN(ts: number): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ts));
  const rawHour = Number(parts.find((p) => p.type === "hour")?.value || 0);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(parts.find((p) => p.type === "minute")?.value || 0);
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function getVietnamDayOfWeek(d: Date = new Date()): number {
  const short = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Ho_Chi_Minh",
    weekday: "short",
  }).format(d);
  const map: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return map[short] ?? d.getDay();
}

function getQueueTier(t: CronTeacherTask): number {
  if (t.dueCount > 0 && t.dueCount <= 6) {
    return t.hasMainDue ? 0 : 1;
  }
  if (t.dueCount === 0) return 2;
  return 3;
}

/**
 * Sắp xếp hàng đợi Cron theo 4 tầng ưu tiên:
 * - Tầng 0: GV đang có 1-6 tiết đến giờ điểm danh với vai trò GV chính (`main`) -> Chạy ĐẦU TIÊN
 * - Tầng 1: GV đang có 1-6 tiết đến giờ với vai trò Trợ giảng (`assistant`) -> Chạy ngay sau GV chính
 * - Tầng 2: GV chưa quét lịch đầu ngày / quét cuối ngày (dueCount = 0)
 * - Tầng 3: GV tồn đọng nhiều tiết bù ngày cũ (> 6 tiết), vẫn ưu tiên `hasMainDue` trước
 */
export function sortCronTeacherTasks<T extends CronTeacherTask>(tasks: T[]): T[] {
  return [...tasks].sort((a, b) => {
    const tierA = getQueueTier(a);
    const tierB = getQueueTier(b);
    if (tierA !== tierB) return tierA - tierB;
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.hasMainDue !== b.hasMainDue) return a.hasMainDue ? -1 : 1;
    return a.dueCount - b.dueCount;
  });
}

/**
 * Cổng ngủ đông 1-read: nếu không còn tiết tồn, không có GV cần scout, không lỗi upstream
 * và chưa tới mốc `nextDueAt` (thời điểm mở khoá tiết kế tiếp / 16:15) -> bỏ qua ngay,
 * chỉ tốn 1 lần đọc document trạng thái thay vì đọc toàn bộ collection `users`.
 */
export function shouldFastSkipCron(
  status: Partial<CronStatusSnapshot> | null | undefined,
  nowInfo: { ymd: string; hour: number; minute: number; ts: number },
  force = false
): { skip: boolean; reason?: string; nextDueAt?: number | null } {
  if (force || !status || status.ymd !== nowInfo.ymd) {
    return { skip: false };
  }

  const isPast1615 =
    nowInfo.hour > 16 || (nowInfo.hour === 16 && nowInfo.minute >= 15);

  const canSkip =
    Number(status.remainingTasks || 0) === 0 &&
    Number(status.needsScoutCount || 0) === 0 &&
    !status.upstreamUnavailable &&
    (!isPast1615 || Boolean(status.daily1615Settled)) &&
    typeof status.nextDueAt === "number" &&
    Number.isFinite(status.nextDueAt) &&
    status.nextDueAt > nowInfo.ts;

  if (!canSkip) {
    return { skip: false };
  }

  return {
    skip: true,
    reason: "before_next_due",
    nextDueAt: status.nextDueAt ?? null,
  };
}

/**
 * Tính mốc thức dậy tiếp theo (`nextDueAt`) khi toàn bộ hàng đợi đã sạch:
 * - Nếu vừa xử lý xong việc trong nhịp này (`hadWorkThisTick`) hoặc vẫn còn task/lỗi upstream ->
 *   trả null để nhịp 5 phút sau kiểm tra xác nhận 1 lần trước khi vào chế độ ngủ đông.
 * - Khi xác nhận 0 task -> ngủ tới thời điểm sớm nhất giữa: tiết tiếp theo, 16:15, hoặc trần 30 phút.
 */
export function computeNextDueAt(params: {
  ymd: string;
  ts: number;
  isPast1615: boolean;
  remainingTasks: number;
  needsScoutCount: number;
  upstreamUnavailable: boolean;
  hadWorkThisTick: boolean;
  earliestFutureTriggerTs: number | null;
  hasPending1615Potential: boolean;
  maxSleepMs?: number;
}): { nextDueAt: number | null; nextDueTimeStr: string | null } {
  const {
    ymd,
    ts,
    isPast1615,
    remainingTasks,
    needsScoutCount,
    upstreamUnavailable,
    hadWorkThisTick,
    earliestFutureTriggerTs,
    hasPending1615Potential,
    maxSleepMs = DEFAULT_MAX_CRON_SLEEP_MS,
  } = params;

  if (
    remainingTasks > 0 ||
    needsScoutCount > 0 ||
    upstreamUnavailable ||
    hadWorkThisTick
  ) {
    return { nextDueAt: null, nextDueTimeStr: null };
  }

  const candidates: number[] = [ts + maxSleepMs];

  if (
    typeof earliestFutureTriggerTs === "number" &&
    Number.isFinite(earliestFutureTriggerTs) &&
    earliestFutureTriggerTs > ts
  ) {
    candidates.push(earliestFutureTriggerTs);
  }

  if (!isPast1615 && hasPending1615Potential) {
    const today1615Ts = new Date(`${ymd}T16:15:00+07:00`).getTime();
    if (Number.isFinite(today1615Ts) && today1615Ts > ts) {
      candidates.push(today1615Ts);
    }
  }

  const nextDueAt = Math.min(...candidates);
  return {
    nextDueAt,
    nextDueTimeStr: formatTimeHmVN(nextDueAt),
  };
}

/**
 * Chỉ rút gọn quét lùi về 1 ngày cho lượt điểm danh trong tiết của GV không còn tiết tồn ngày cũ.
 */
export function shouldUseFastInClassScan(
  task: Pick<CronTeacherTask, "action" | "hasPastUncompleted">
): boolean {
  return task.action === "attend_in_class" && !task.hasPastUncompleted;
}

/**
 * Kiểm tra thời điểm hiện tại có nằm trong khung giờ dạy & điểm danh tự động hay không
 * (Thứ 2 - Thứ 7: Sáng 07:15-11:50, Chiều 13:15-16:50 giờ Việt Nam; không cảnh báo vào giờ nghỉ trưa / ngoài giờ).
 */
export function isWithinVietnamSchoolHours(nowInfo: {
  hour: number;
  minute: number;
  dayOfWeek?: number;
}): boolean {
  const dayOfWeek =
    typeof nowInfo.dayOfWeek === "number"
      ? nowInfo.dayOfWeek
      : getVietnamDayOfWeek();
  if (dayOfWeek < 1 || dayOfWeek > 6) {
    return false;
  }
  const totalMin = nowInfo.hour * 60 + nowInfo.minute;
  const inMorning = totalMin >= 7 * 60 + 15 && totalMin <= 11 * 60 + 50;
  const inAfternoon = totalMin >= 13 * 60 + 15 && totalMin <= 16 * 60 + 50;
  return inMorning || inAfternoon;
}
