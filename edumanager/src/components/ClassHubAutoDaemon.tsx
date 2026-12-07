"use client";

import { useEffect, useRef } from "react";
import { useAuth } from "@/contexts/AuthContext";
import toast from "react-hot-toast";

export const DAEMON_LOCK_TTL_MS = 90_000;
export const DAEMON_COOLDOWN_SUCCESS_MS = 3 * 60 * 1000;
export const DAEMON_COOLDOWN_BUSY_MS = 2 * 60 * 1000;
export const DAEMON_COOLDOWN_ERROR_MS = 5 * 60 * 1000;
export const DAEMON_COOLDOWN_SESSION_EXPIRED_MS = 6 * 60 * 60 * 1000;

export interface DaemonLockRecord {
  tabId: string;
  expiresAt: number;
}

export interface DaemonCooldownRecord {
  nextAllowedAt: number;
  reason: string;
}

export interface DaemonDailyMeta {
  ymd: string;
  notified1615: boolean;
  notifiedSession: boolean;
  notifiedInClass: string[];
}

export interface VietnamNowInfo {
  ymd: string;
  hour: number;
  minute: number;
  ts: number;
}

export interface ToastSink {
  success: (msg: string, opts?: { id?: string; duration?: number }) => any;
  error: (msg: string, opts?: { id?: string; duration?: number }) => any;
}

export function getVietnamNow(nowDate: Date = new Date()): VietnamNowInfo {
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
  return { ymd, hour, minute, ts: nowDate.getTime() };
}

function defaultStorage(): Storage | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export function daemonLockKey(uid: string): string {
  return `classhub_daemon_lock:${uid}`;
}

export function daemonCooldownKey(uid: string): string {
  return `classhub_daemon_cooldown:${uid}`;
}

export function daemonMetaKey(uid: string): string {
  return `classhub_daemon_meta:${uid}`;
}

export function acquireDaemonLock(
  uid: string,
  tabId: string,
  now = Date.now(),
  storage: Storage | undefined = defaultStorage()
): boolean {
  if (!storage || !uid) return true;
  const key = daemonLockKey(uid);
  try {
    const raw = storage.getItem(key);
    if (raw) {
      const existing = JSON.parse(raw) as Partial<DaemonLockRecord>;
      if (existing?.tabId && existing.tabId !== tabId && Number(existing.expiresAt) > now) {
        return false;
      }
    }
    const next: DaemonLockRecord = { tabId, expiresAt: now + DAEMON_LOCK_TTL_MS };
    storage.setItem(key, JSON.stringify(next));
    const verifyRaw = storage.getItem(key);
    if (verifyRaw) {
      const verified = JSON.parse(verifyRaw) as Partial<DaemonLockRecord>;
      if (verified?.tabId && verified.tabId !== tabId) {
        return false;
      }
    }
    return true;
  } catch {
    return true;
  }
}

export function releaseDaemonLock(
  uid: string,
  tabId: string,
  storage: Storage | undefined = defaultStorage()
): void {
  if (!storage || !uid) return;
  const key = daemonLockKey(uid);
  try {
    const raw = storage.getItem(key);
    if (!raw) return;
    const existing = JSON.parse(raw) as Partial<DaemonLockRecord>;
    if (existing?.tabId === tabId) {
      storage.removeItem(key);
    }
  } catch {
    // ignore storage errors
  }
}

export function getDaemonCooldown(
  uid: string,
  now = Date.now(),
  storage: Storage | undefined = defaultStorage()
): DaemonCooldownRecord | null {
  if (!storage || !uid) return null;
  try {
    const raw = storage.getItem(daemonCooldownKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DaemonCooldownRecord>;
    const nextAllowedAt = Number(parsed?.nextAllowedAt || 0);
    if (Number.isFinite(nextAllowedAt) && nextAllowedAt > now) {
      return {
        nextAllowedAt,
        reason: String(parsed?.reason || ""),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function setDaemonCooldown(
  uid: string,
  durationMs: number,
  reason: string,
  now = Date.now(),
  storage: Storage | undefined = defaultStorage()
): void {
  if (!storage || !uid || durationMs <= 0) return;
  try {
    const record: DaemonCooldownRecord = {
      nextAllowedAt: now + durationMs,
      reason,
    };
    storage.setItem(daemonCooldownKey(uid), JSON.stringify(record));
  } catch {
    // ignore storage errors
  }
}

export function clearDaemonCooldown(
  uid: string,
  storage: Storage | undefined = defaultStorage()
): void {
  if (!storage || !uid) return;
  try {
    storage.removeItem(daemonCooldownKey(uid));
  } catch {
    // ignore storage errors
  }
}

export function readDaemonMeta(
  uid: string,
  ymd: string,
  storage: Storage | undefined = defaultStorage()
): DaemonDailyMeta {
  const empty: DaemonDailyMeta = {
    ymd,
    notified1615: false,
    notifiedSession: false,
    notifiedInClass: [],
  };
  if (!storage || !uid) return empty;
  try {
    const raw = storage.getItem(daemonMetaKey(uid));
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<DaemonDailyMeta>;
    if (!parsed || parsed.ymd !== ymd) return empty;
    return {
      ymd,
      notified1615: Boolean(parsed.notified1615),
      notifiedSession: Boolean(parsed.notifiedSession),
      notifiedInClass: Array.isArray(parsed.notifiedInClass)
        ? parsed.notifiedInClass.map(String).slice(-30)
        : [],
    };
  } catch {
    return empty;
  }
}

export function writeDaemonMeta(
  uid: string,
  meta: DaemonDailyMeta,
  storage: Storage | undefined = defaultStorage()
): void {
  if (!storage || !uid) return;
  try {
    const sanitized: DaemonDailyMeta = {
      ymd: String(meta.ymd || ""),
      notified1615: Boolean(meta.notified1615),
      notifiedSession: Boolean(meta.notifiedSession),
      notifiedInClass: Array.isArray(meta.notifiedInClass)
        ? meta.notifiedInClass.map(String).slice(-30)
        : [],
    };
    storage.setItem(daemonMetaKey(uid), JSON.stringify(sanitized));
  } catch {
    // ignore storage errors
  }
}

export function isSessionExpiredPayload(data: any): boolean {
  if (!data || typeof data !== "object") return false;
  return (
    data.code === "SESSION_EXPIRED" ||
    /SESSION_EXPIRED/i.test(String(data.message || ""))
  );
}

export function evaluateDaemonSchedule(
  state: any,
  nowInfo: VietnamNowInfo,
  reason: string
) {
  const dailyCronEnabled =
    state?.dailyCronEnabled !== undefined ? Boolean(state.dailyCronEnabled) : true;
  const inClassAutoEnabled =
    state?.inClassAutoEnabled !== undefined ? Boolean(state.inClassAutoEnabled) : true;

  if (!dailyCronEnabled && !inClassAutoEnabled) {
    return {
      shouldRun: false,
      serverBusy: false,
      sessionBlocked: false,
      needsDailyScout: false,
      shouldRunDaily1615: false,
      dueItems: [] as any[],
      uncompletedTodayOrPast: [] as any[],
      hasScoutedToday: false,
    };
  }

  const { ymd, hour, minute, ts } = nowInfo;
  const sessionBlocked =
    reason !== "manual_toggle" &&
    Number(state?.sessionBlockedUntil || 0) > ts;
  if (sessionBlocked) {
    return {
      shouldRun: false,
      serverBusy: false,
      sessionBlocked: true,
      needsDailyScout: false,
      shouldRunDaily1615: false,
      dueItems: [] as any[],
      uncompletedTodayOrPast: [] as any[],
      hasScoutedToday: false,
    };
  }

  const serverBusy =
    reason !== "manual_toggle" &&
    Boolean(state?.runLockUntil) &&
    ts < Number(state.runLockUntil);

  const hasScoutedToday =
    state?.lastScoutDate === ymd && Array.isArray(state?.upcomingClasses?.items);

  const uncompletedTodayOrPast = hasScoutedToday
    ? state.upcomingClasses.items.filter((it: any) => {
        const isDone = Boolean(state?.completed?.[it.key]);
        const failCount = state?.failures?.[it.key]?.count || 0;
        const isBlocked = failCount >= 3;
        const isTodayOrPast = !it.date || String(it.date).slice(0, 10) <= ymd;
        return !isDone && !isBlocked && isTodayOrPast;
      })
    : [];

  const dueItems = inClassAutoEnabled
    ? uncompletedTodayOrPast.filter((it: any) => ts >= Number(it.triggerTs || 0))
    : [];

  const needsDailyScout = inClassAutoEnabled && !hasScoutedToday;
  const isPast1615 = hour > 16 || (hour === 16 && minute >= 15);
  const shouldRunDaily1615 =
    reason === "manual_toggle"
      ? dailyCronEnabled && isPast1615 && state?.lastRunDate !== ymd
      : dailyCronEnabled &&
        isPast1615 &&
        state?.lastRunDate !== ymd &&
        (!hasScoutedToday || uncompletedTodayOrPast.length > 0);

  const shouldRun =
    !serverBusy && (needsDailyScout || shouldRunDaily1615 || dueItems.length > 0);

  return {
    shouldRun,
    serverBusy,
    sessionBlocked: false,
    needsDailyScout,
    shouldRunDaily1615,
    dueItems,
    uncompletedTodayOrPast,
    hasScoutedToday,
  };
}

export function buildBatchSignature(dueItems: any[], scoutReadyClasses: any[]): string {
  const rawKeys =
    Array.isArray(dueItems) && dueItems.length > 0
      ? dueItems.map((it) => String(it?.key || "")).filter(Boolean)
      : (Array.isArray(scoutReadyClasses) ? scoutReadyClasses : [])
          .map((c) => String(c?.id || c?.raw_classItem?.id || ""))
          .filter(Boolean);
  const uniqueSorted = Array.from(new Set(rawKeys)).sort();
  return uniqueSorted.join(",") || "auto";
}

export function handleDaemonAttendanceNotification(params: {
  uid: string;
  ymd: string;
  triggerSource: "daily_1615" | "in_class";
  runData: any;
  batchSig: string;
  storage?: Storage;
  toastSink?: ToastSink;
}): {
  cooldownMs: number;
  cooldownReason: string;
  meta: DaemonDailyMeta;
} {
  const {
    uid,
    ymd,
    triggerSource,
    runData,
    batchSig,
    storage = defaultStorage(),
    toastSink = toast,
  } = params;
  const meta = readDaemonMeta(uid, ymd, storage);

  if (runData?.busy) {
    return {
      cooldownMs: DAEMON_COOLDOWN_BUSY_MS,
      cooldownReason: "busy",
      meta,
    };
  }

  if (isSessionExpiredPayload(runData)) {
    if (!meta.notifiedSession) {
      meta.notifiedSession = true;
      writeDaemonMeta(uid, meta, storage);
      toastSink.error(
        "Phiên đăng nhập ClassHub đã hết hạn. Vui lòng cập nhật lại phiên đăng nhập.",
        { id: "classhub-auto-session", duration: 6000 }
      );
    }
    return {
      cooldownMs: DAEMON_COOLDOWN_SESSION_EXPIRED_MS,
      cooldownReason: "session_expired",
      meta,
    };
  }

  const isBudgetStop = Boolean(
    runData?.stoppedByBudget ||
      runData?.summary?.stoppedByBudget ||
      runData?.code === "TIME_BUDGET_EXCEEDED"
  );

  if (
    !isBudgetStop &&
    (runData?.upstreamUnavailable || runData?.code === "UPSTREAM_UNAVAILABLE")
  ) {
    return {
      cooldownMs: DAEMON_COOLDOWN_ERROR_MS,
      cooldownReason: "upstream_unavailable",
      meta,
    };
  }

  const successCount = Number(runData?.summary?.successCount ?? 0);
  const errorCount = Number(
    runData?.summary?.errorCount ?? (runData?.success === false && !isBudgetStop ? 1 : 0)
  );
  if (isBudgetStop && errorCount === 0) {
    if (
      successCount > 0 &&
      triggerSource === "in_class" &&
      !meta.notifiedInClass.includes(batchSig)
    ) {
      meta.notifiedInClass = [...meta.notifiedInClass, batchSig].slice(-30);
      writeDaemonMeta(uid, meta, storage);
      toastSink.success(
        `🏫 Đã tự động điểm danh đến tiết (${successCount} tiết)`,
        { id: "classhub-auto-inclass", duration: 5000 }
      );
    }
    return {
      cooldownMs: DAEMON_COOLDOWN_BUSY_MS,
      cooldownReason: "time_budget",
      meta,
    };
  }

  const hasError = !runData?.success || errorCount > 0;
  const cooldownMs = hasError ? DAEMON_COOLDOWN_ERROR_MS : DAEMON_COOLDOWN_SUCCESS_MS;
  const cooldownReason = hasError ? "attendance_error" : "attendance_success";

  if (triggerSource === "daily_1615") {
    if (!meta.notified1615) {
      meta.notified1615 = true;
      writeDaemonMeta(uid, meta, storage);
      if (!hasError) {
        toastSink.success(
          successCount > 0
            ? `⏰ Điểm danh 16:15: Đã chốt thành công ${successCount} tiết`
            : "⏰ Điểm danh 16:15: Tất cả các tiết hôm nay đã đầy đủ",
          { id: "classhub-auto-1615", duration: 5000 }
        );
      } else {
        toastSink.error(
          runData?.message || "⏰ Điểm danh 16:15: Có tiết chưa chốt được",
          { id: "classhub-auto-1615", duration: 5000 }
        );
      }
    }
    return { cooldownMs, cooldownReason, meta };
  }

  // triggerSource === "in_class"
  if (!meta.notifiedInClass.includes(batchSig)) {
    if (errorCount > 0 || !runData?.success) {
      meta.notifiedInClass = [...meta.notifiedInClass, batchSig].slice(-30);
      writeDaemonMeta(uid, meta, storage);
      toastSink.error(
        runData?.message || "🏫 Tự động điểm danh đến tiết có tiết chưa chốt được",
        { id: "classhub-auto-inclass", duration: 5000 }
      );
    } else if (successCount > 0) {
      meta.notifiedInClass = [...meta.notifiedInClass, batchSig].slice(-30);
      writeDaemonMeta(uid, meta, storage);
      toastSink.success(
        `🏫 Đã tự động điểm danh đến tiết (${successCount} tiết)`,
        { id: "classhub-auto-inclass", duration: 5000 }
      );
    }
    // successCount === 0 && errorCount === 0 -> stay 100% silent
  }

  return { cooldownMs, cooldownReason, meta };
}

export default function ClassHubAutoDaemon({
  globalEnabled = false,
}: {
  globalEnabled?: boolean;
}) {
  const { user, profile, actualProfile } = useAuth();
  const busyRef = useRef(false);
  const profileRef = useRef<any>(profile);
  const tabIdRef = useRef<string>(
    `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  );

  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  useEffect(() => {
    if (!user || !profile) return;
    if (actualProfile && profile && actualProfile.id !== profile.id) return;

    const canUse =
      globalEnabled === true ||
      profile.canUseAutoAttendance === true ||
      profile.role === "SUPER_ADMIN" ||
      actualProfile?.role === "SUPER_ADMIN";
    if (!canUse) return;

    const uid = user.uid;
    const tabId = tabIdRef.current;
    let cancelled = false;
    let manualTimeout: ReturnType<typeof setTimeout> | null = null;

    const tick = async (reason = "interval", stateOverride?: any) => {
      if (cancelled || busyRef.current) return;
      if (
        reason !== "manual_toggle" &&
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }

      const currentProfile = profileRef.current as any;
      if (!currentProfile?.classhubUsername || !currentProfile?.classhubPassword) {
        return;
      }

      if (reason !== "manual_toggle" && getDaemonCooldown(uid)) {
        return;
      }

      const state = stateOverride || currentProfile?.classhubAttendanceState || {};
      const nowInfo = getVietnamNow();
      const schedule = evaluateDaemonSchedule(state, nowInfo, reason);
      if (!schedule.shouldRun) {
        return;
      }

      if (!acquireDaemonLock(uid, tabId)) {
        return;
      }

      busyRef.current = true;
      let cooldownMs = DAEMON_COOLDOWN_SUCCESS_MS;
      let cooldownReason = "completed";

      try {
        const idToken = await user.getIdToken();
        let scoutReadyClasses: any[] = [];

        if (schedule.needsDailyScout) {
          const scoutRes = await fetch("/api/classhub/sync/classes?triggerSource=in_class", {
            headers: { Authorization: `Bearer ${idToken}` },
          });
          if (!scoutRes.ok) {
            cooldownMs = DAEMON_COOLDOWN_ERROR_MS;
            cooldownReason = "scout_http_error";
            return;
          }
          const scoutData = await scoutRes.json();

          if (isSessionExpiredPayload(scoutData)) {
            cooldownMs = DAEMON_COOLDOWN_SESSION_EXPIRED_MS;
            cooldownReason = "session_expired";
            const meta = readDaemonMeta(uid, nowInfo.ymd);
            if (!meta.notifiedSession) {
              meta.notifiedSession = true;
              writeDaemonMeta(uid, meta);
              toast.error(
                "Phiên đăng nhập ClassHub đã hết hạn. Vui lòng cập nhật lại phiên đăng nhập.",
                { id: "classhub-auto-session", duration: 6000 }
              );
            }
            return;
          }

          if (!scoutData?.success) {
            cooldownMs = DAEMON_COOLDOWN_ERROR_MS;
            cooldownReason = "scout_failed";
            return;
          }

          window.dispatchEvent(new CustomEvent("classhub-state-synced", { detail: scoutData }));
          scoutReadyClasses = Array.isArray(scoutData.data) ? scoutData.data : [];

          if (!schedule.shouldRunDaily1615 && scoutReadyClasses.length === 0) {
            return;
          }
        }

        const triggerSource: "daily_1615" | "in_class" = schedule.shouldRunDaily1615
          ? "daily_1615"
          : "in_class";

        const requestBody: Record<string, any> = { triggerSource };
        if (!schedule.shouldRunDaily1615 && scoutReadyClasses.length > 0) {
          requestBody.targetClasses = scoutReadyClasses
            .map((c: any) => c.raw_classItem)
            .filter(Boolean);
        } else if (triggerSource === "in_class") {
          const hasPastUncompleted = schedule.uncompletedTodayOrPast.some(
            (it: any) => it?.date && String(it.date).slice(0, 10) < nowInfo.ymd
          );
          if (!hasPastUncompleted) {
            requestBody.catchUpDays = 1;
          }
        }

        const runRes = await fetch("/api/classhub/sync/attendance", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${idToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(requestBody),
        });

        if (!runRes.ok) {
          cooldownMs = DAEMON_COOLDOWN_ERROR_MS;
          cooldownReason = "attendance_http_error";
          return;
        }

        const runData = await runRes.json();
        window.dispatchEvent(new CustomEvent("classhub-state-synced", { detail: runData }));

        const batchSig = buildBatchSignature(schedule.dueItems, scoutReadyClasses);
        const outcome = handleDaemonAttendanceNotification({
          uid,
          ymd: nowInfo.ymd,
          triggerSource,
          runData,
          batchSig,
        });
        cooldownMs = outcome.cooldownMs;
        cooldownReason = outcome.cooldownReason;
      } catch (e) {
        cooldownMs = DAEMON_COOLDOWN_ERROR_MS;
        cooldownReason = "exception";
        console.warn("[ClassHubAutoDaemon] tick error:", e);
      } finally {
        busyRef.current = false;
        releaseDaemonLock(uid, tabId);
        setDaemonCooldown(uid, cooldownMs, cooldownReason);
      }
    };

    const initTimer = setTimeout(() => tick("init"), 3000);
    const interval = setInterval(() => tick("interval"), 60000);

    const onConfigUpdated = (ev: Event) => {
      if (cancelled) return;
      const detail = (ev as CustomEvent)?.detail;
      clearDaemonCooldown(uid);
      if (detail?.lastRunDate === "") {
        const { ymd } = getVietnamNow();
        const meta = readDaemonMeta(uid, ymd);
        if (meta.notified1615) {
          writeDaemonMeta(uid, { ...meta, notified1615: false });
        }
      }
      if (manualTimeout) clearTimeout(manualTimeout);
      manualTimeout = setTimeout(() => tick("manual_toggle", detail), 500);
    };
    window.addEventListener("classhub-config-updated", onConfigUpdated);

    return () => {
      cancelled = true;
      clearTimeout(initTimer);
      clearInterval(interval);
      if (manualTimeout) clearTimeout(manualTimeout);
      window.removeEventListener("classhub-config-updated", onConfigUpdated);
    };
  }, [
    user,
    globalEnabled,
    profile?.id,
    actualProfile?.id,
    profile?.canUseAutoAttendance,
    profile?.role,
    actualProfile?.role,
  ]);

  return null;
}
