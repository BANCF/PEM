import type { TeacherRole } from "./identity";
import { formatDisplayFullNameByEmail } from "../../utils/nameNormalizer";
import {
  type CronHeartbeatResult,
  type CronStatusSnapshot,
  getVietnamDayOfWeek,
  isWithinVietnamSchoolHours,
} from "./cronScheduler";
import {
  type ClasshubUserState,
  DEFAULT_CATCH_UP_DAYS,
  isSessionBlockedInState,
  pruneState,
} from "./state";

export interface VietnamNowParts {
  ymd: string;
  hour: number;
  minute: number;
  ts: number;
  timeStr: string;
}

export type TeacherHealthStatus =
  | "session_error"
  | "needs_attention"
  | "not_scouted"
  | "waiting"
  | "done";

export interface AdminTeacherPendingItem {
  key: string;
  label: string;
  className: string;
  date: string;
  triggerTs: number;
  unlockTime: string;
  role: TeacherRole;
  isCatchUp: boolean;
  failCount: number;
  status: "blocked" | "catch_up" | "due" | "waiting";
}

export interface AdminTeacherOverviewRecord {
  uid: string;
  fullName: string;
  email: string;
  department: string;
  role: string;
  canUseAutoAttendance: boolean;
  classhubStatus: "CONNECTED" | "ERROR" | "NONE";
  classhubLastVerified: string;
  dailyCronEnabled: boolean;
  inClassAutoEnabled: boolean;
  catchUpDays: number;
  lastRunDate: string;
  lastScoutDate: string;
  hasScoutedToday: boolean;
  isDailyDoneToday: boolean;
  isSessionBlocked: boolean;
  sessionBlockedUntil: number;
  sessionErrorMessage: string;
  isRunning: boolean;
  lastBatchRun: ClasshubUserState["lastBatchRun"];
  todayTotal: number;
  todayDone: number;
  todayDue: number;
  todayWaiting: number;
  catchUpPending: number;
  blockedFailsCount: number;
  futureCount: number;
  nextTriggerTs: number | null;
  pendingItems: AdminTeacherPendingItem[];
  recentLogs: string[];
  healthStatus: TeacherHealthStatus;
}

export interface AdminOverviewSummary {
  totalLinked: number;
  connectedCount: number;
  sessionErrorCount: number;
  withDueCount: number;
  withCatchUpCount: number;
  withPendingCount: number;
  needsAttentionCount: number;
  withBlockedFailsCount: number;
  completedTodayCount: number;
  notScoutedTodayCount: number;
  waitingTodayCount: number;
}

export interface AdminCronStatusInfo {
  ymd: string;
  lastHeartbeatAt: number;
  lastHeartbeatSource: string;
  lastHeartbeatResult: CronHeartbeatResult;
  lastWorkRunAt: number | null;
  lastWorkSource: string | null;
  lastWorkVnTime: string | null;
  lastWorkDurationMs: number | null;
  eligibleTeachers: number;
  upToDateTeachers: number;
  sessionBlockedTeachers: number;
  processedCount: number;
  remainingTasks: number;
  needsScoutCount: number;
  daily1615Settled: boolean;
  upstreamUnavailable: boolean;
  nextDueAt: number | null;
  nextDueTimeStr: string | null;
  lastError: string | null;
  staleMinutes: number | null;
  inSchoolHours: boolean;
  isStale: boolean;
}

export function normalizeAdminCronStatus(
  raw: Partial<CronStatusSnapshot> | Record<string, any> | null | undefined,
  nowInfo: VietnamNowParts
): AdminCronStatusInfo | null {
  if (!raw || typeof raw !== "object") return null;

  const lastHeartbeatAt = Number(raw.lastHeartbeatAt || 0);
  const ymd = String(raw.ymd || "");
  const staleMinutes =
    lastHeartbeatAt > 0
      ? Math.max(0, Math.floor((nowInfo.ts - lastHeartbeatAt) / 60000))
      : null;

  const dayOfWeek = getVietnamDayOfWeek(new Date(nowInfo.ts));
  const inSchoolHours = isWithinVietnamSchoolHours({
    hour: nowInfo.hour,
    minute: nowInfo.minute,
    dayOfWeek,
  });

  const isToday = ymd === nowInfo.ymd;
  const isStale =
    inSchoolHours &&
    (!isToday ||
      lastHeartbeatAt <= 0 ||
      (staleMinutes !== null && staleMinutes > 15));

  const validResults = new Set<CronHeartbeatResult>([
    "work",
    "idle_skip",
    "busy",
    "up_to_date",
    "frozen",
    "error",
  ]);
  const rawResult = String(raw.lastHeartbeatResult || "idle_skip") as CronHeartbeatResult;
  const lastHeartbeatResult: CronHeartbeatResult = validResults.has(rawResult)
    ? rawResult
    : "idle_skip";

  return {
    ymd,
    lastHeartbeatAt,
    lastHeartbeatSource: String(raw.lastHeartbeatSource || "unknown"),
    lastHeartbeatResult,
    lastWorkRunAt: raw.lastWorkRunAt ? Number(raw.lastWorkRunAt) : null,
    lastWorkSource: raw.lastWorkSource ? String(raw.lastWorkSource) : null,
    lastWorkVnTime: raw.lastWorkVnTime ? String(raw.lastWorkVnTime) : null,
    lastWorkDurationMs:
      typeof raw.lastWorkDurationMs === "number" ? raw.lastWorkDurationMs : null,
    eligibleTeachers: Number(raw.eligibleTeachers || 0),
    upToDateTeachers: Number(raw.upToDateTeachers || 0),
    sessionBlockedTeachers: Number(raw.sessionBlockedTeachers || 0),
    processedCount: Number(raw.processedCount || 0),
    remainingTasks: Number(raw.remainingTasks || 0),
    needsScoutCount: Number(raw.needsScoutCount || 0),
    daily1615Settled: Boolean(raw.daily1615Settled),
    upstreamUnavailable: Boolean(raw.upstreamUnavailable),
    nextDueAt: typeof raw.nextDueAt === "number" ? raw.nextDueAt : null,
    nextDueTimeStr: raw.nextDueTimeStr ? String(raw.nextDueTimeStr) : null,
    lastError: raw.lastError ? String(raw.lastError) : null,
    staleMinutes,
    inSchoolHours,
    isStale,
  };
}

export function getVietnamNowParts(nowDate: Date = new Date()): VietnamNowParts {
  const vnParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(nowDate);
  const map: Record<string, string> = {};
  for (const p of vnParts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  const ymd = `${map.year}-${map.month}-${map.day}`;
  const rawHour = Number(map.hour || 0);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(map.minute || 0);
  const timeStr = `${ymd} ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  return { ymd, hour, minute, ts: nowDate.getTime(), timeStr };
}

/**
 * Tạo bản ghi giám sát tổng quan cho 1 giáo viên đã liên kết ClassHub.
 * TUYỆT ĐỐI KHÔNG bao gồm classhubUsername, classhubPassword hay classhubCookie.
 */
export function buildTeacherOverviewRecord(
  uid: string,
  userData: Record<string, any>,
  nowInfo: { ymd: string; hour: number; minute: number; ts: number }
): AdminTeacherOverviewRecord | null {
  if (!userData?.classhubUsername || !userData?.classhubPassword) {
    return null;
  }

  const { ymd, ts } = nowInfo;
  const state = pruneState(userData.classhubAttendanceState);
  const isSessionBlocked = isSessionBlockedInState(state, ts);

  const rawStatus = String(userData.classhubStatus || "NONE").toUpperCase();
  const classhubStatus: "CONNECTED" | "ERROR" | "NONE" =
    rawStatus === "CONNECTED" || rawStatus === "ERROR" ? rawStatus : "NONE";

  const upcomingItems = Array.isArray(state.upcomingClasses?.items)
    ? state.upcomingClasses!.items
    : [];

  let todayTotal = 0;
  let todayDone = 0;
  let todayDue = 0;
  let todayWaiting = 0;
  let catchUpPending = 0;
  let blockedFailsCount = 0;
  let futureCount = 0;
  let nextTriggerTs: number | null = null;

  const pendingItems: AdminTeacherPendingItem[] = [];

  for (const it of upcomingItems) {
    const key = String(it?.key || "");
    if (!key) continue;

    const itemDate = it?.date ? String(it.date).slice(0, 10) : ymd;
    const isDone = Boolean(state.completed?.[key]);
    const failCount = Number(state.failures?.[key]?.count || 0);
    const isBlocked = failCount >= 3;
    const triggerTs = Number(it?.triggerTs || 0);

    if (itemDate === ymd) {
      todayTotal++;
      if (isDone) {
        todayDone++;
      } else if (isBlocked) {
        blockedFailsCount++;
      } else if (triggerTs <= ts) {
        todayDue++;
      } else {
        todayWaiting++;
        if (nextTriggerTs === null || triggerTs < nextTriggerTs) {
          nextTriggerTs = triggerTs;
        }
      }
    } else if (itemDate < ymd) {
      if (!isDone) {
        if (isBlocked) {
          blockedFailsCount++;
        } else {
          catchUpPending++;
        }
      }
    } else {
      if (!isDone) {
        futureCount++;
      }
    }

    if (!isDone && itemDate <= ymd) {
      const status: AdminTeacherPendingItem["status"] = isBlocked
        ? "blocked"
        : itemDate < ymd
        ? "catch_up"
        : triggerTs <= ts
        ? "due"
        : "waiting";

      pendingItems.push({
        key,
        label: String(it?.label || key),
        className: String(it?.className || "Lớp học"),
        date: itemDate,
        triggerTs,
        unlockTime: String(it?.autoUnlockTime || it?.unlockTime || ""),
        role: (it?.role as TeacherRole) || "unknown",
        isCatchUp: itemDate < ymd || Boolean(it?.isCatchUp),
        failCount,
        status,
      });
    }
  }

  pendingItems.sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return a.triggerTs - b.triggerTs;
  });

  const hasScoutedToday = state.lastScoutDate === ymd;
  const isDailyDoneToday = state.lastRunDate === ymd;
  const isRunning = Number(state.runLockUntil || 0) > ts;

  const healthStatus: TeacherHealthStatus =
    isSessionBlocked || classhubStatus === "ERROR"
      ? "session_error"
      : blockedFailsCount > 0 || todayDue > 0 || catchUpPending > 0
      ? "needs_attention"
      : !hasScoutedToday
      ? "not_scouted"
      : todayWaiting > 0
      ? "waiting"
      : "done";

  const email = String(userData.email || "");
  const rawFullName = String(userData.fullName || email || uid);
  const fullName = email
    ? formatDisplayFullNameByEmail(rawFullName, email)
    : rawFullName;

  return {
    uid,
    fullName,
    email,
    department: String(userData.department || ""),
    role: String(userData.role || "TEACHER"),
    canUseAutoAttendance: Boolean(userData.canUseAutoAttendance),
    classhubStatus,
    classhubLastVerified: String(userData.classhubLastVerified || ""),
    dailyCronEnabled: state.dailyCronEnabled !== undefined ? Boolean(state.dailyCronEnabled) : true,
    inClassAutoEnabled: state.inClassAutoEnabled !== undefined ? Boolean(state.inClassAutoEnabled) : true,
    catchUpDays: Number(state.catchUpDays || DEFAULT_CATCH_UP_DAYS),
    lastRunDate: String(state.lastRunDate || ""),
    lastScoutDate: String(state.lastScoutDate || ""),
    hasScoutedToday,
    isDailyDoneToday,
    isSessionBlocked,
    sessionBlockedUntil: Number(state.sessionBlockedUntil || 0),
    sessionErrorMessage: String(state.sessionErrorMessage || ""),
    isRunning,
    lastBatchRun: state.lastBatchRun || null,
    todayTotal,
    todayDone,
    todayDue,
    todayWaiting,
    catchUpPending,
    blockedFailsCount,
    futureCount,
    nextTriggerTs,
    pendingItems: pendingItems.slice(0, 30),
    recentLogs: Array.isArray(state.recentLogs) ? state.recentLogs.slice(-10) : [],
    healthStatus,
  };
}

export function summarizeTeacherOverview(
  records: AdminTeacherOverviewRecord[]
): AdminOverviewSummary {
  let connectedCount = 0;
  let sessionErrorCount = 0;
  let withDueCount = 0;
  let withCatchUpCount = 0;
  let withPendingCount = 0;
  let needsAttentionCount = 0;
  let withBlockedFailsCount = 0;
  let completedTodayCount = 0;
  let notScoutedTodayCount = 0;
  let waitingTodayCount = 0;

  for (const r of records) {
    if (r.isSessionBlocked || r.classhubStatus === "ERROR") {
      sessionErrorCount++;
    } else if (r.classhubStatus === "CONNECTED") {
      connectedCount++;
    }
    if (r.todayDue > 0) withDueCount++;
    if (r.catchUpPending > 0) withCatchUpCount++;
    if (r.todayDue > 0 || r.catchUpPending > 0) withPendingCount++;
    if (r.healthStatus === "needs_attention") needsAttentionCount++;
    if (r.blockedFailsCount > 0) withBlockedFailsCount++;
    if (r.healthStatus === "done") completedTodayCount++;
    else if (r.healthStatus === "not_scouted") notScoutedTodayCount++;
    else if (r.healthStatus === "waiting") waitingTodayCount++;
  }

  return {
    totalLinked: records.length,
    connectedCount,
    sessionErrorCount,
    withDueCount,
    withCatchUpCount,
    withPendingCount,
    needsAttentionCount,
    withBlockedFailsCount,
    completedTodayCount,
    notScoutedTodayCount,
    waitingTodayCount,
  };
}

const HEALTH_PRIORITY: Record<TeacherHealthStatus, number> = {
  session_error: 0,
  needs_attention: 1,
  not_scouted: 2,
  waiting: 3,
  done: 4,
};

export function sortOverviewRecords(
  records: AdminTeacherOverviewRecord[]
): AdminTeacherOverviewRecord[] {
  return [...records].sort((a, b) => {
    const rankA = HEALTH_PRIORITY[a.healthStatus] ?? 9;
    const rankB = HEALTH_PRIORITY[b.healthStatus] ?? 9;
    if (rankA !== rankB) return rankA - rankB;

    const pendingA = a.todayDue + a.catchUpPending + a.blockedFailsCount;
    const pendingB = b.todayDue + b.catchUpPending + b.blockedFailsCount;
    if (pendingA !== pendingB) return pendingB - pendingA;

    return a.fullName.localeCompare(b.fullName, "vi");
  });
}
