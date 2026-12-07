import crypto from "node:crypto";
import { adminDb } from "@/lib/firebase/admin";
import { ClassHubService } from "@/lib/services/classhub.service";
import { isUpstreamError } from "@/lib/services/classhub/http";
import { selectNonConflictingCronBatch } from "@/lib/services/classhub/multiTeacher";
import { isSessionBlockedInState, pruneState, runPool } from "@/lib/services/classhub/state";
import {
  computeNextDueAt,
  type CronStatusSnapshot,
  type CronTeacherTask,
  shouldFastSkipCron,
  shouldUseFastInClassScan,
  sortCronTeacherTasks,
} from "@/lib/services/classhub/cronScheduler";

const HARD_DEADLINE_MS = 50 * 1000;
const START_TASK_BUDGET_MS = 28 * 1000;
const CRON_LOCK_TTL_MS = 55 * 1000;
const CRON_STATUS_DOC = "classhub_cron_status";
const CRON_LOCK_DOC = "classhub_cron_lock";

export function getVietnamNowCron() {
  const now = new Date();
  const vnParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const map: Record<string, string> = {};
  for (const p of vnParts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  const ymd = `${map.year}-${map.month}-${map.day}`;
  const rawHour = Number(map.hour || 0);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(map.minute || 0);
  const vnTimeStr = `${ymd} ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  return { ymd, hour, minute, ts: now.getTime(), vnTimeStr };
}

async function writeCronStatusMerge(payload: Partial<CronStatusSnapshot>): Promise<void> {
  if (!adminDb) return;
  try {
    await adminDb
      .collection("system_settings")
      .doc(CRON_STATUS_DOC)
      .set(payload, { merge: true });
  } catch (err) {
    console.warn("[ClassHub Cron] Không thể ghi classhub_cron_status:", err);
  }
}

async function acquireGlobalCronLock(
  runId: string,
  source: string
): Promise<{ acquired: boolean; holderSource?: string; expiresInSec?: number }> {
  if (!adminDb || typeof adminDb.runTransaction !== "function") {
    return { acquired: true };
  }
  const lockRef = adminDb.collection("system_settings").doc(CRON_LOCK_DOC);
  const now = Date.now();
  try {
    return await adminDb.runTransaction(async (tx: any) => {
      const snap = await tx.get(lockRef);
      const data = snap.exists ? snap.data() || {} : null;
      const expiresAt = Number(data?.expiresAt || 0);

      if (snap.exists && expiresAt > now && data?.runId && data.runId !== runId) {
        return {
          acquired: false,
          holderSource: String(data?.source || "unknown"),
          expiresInSec: Math.max(1, Math.ceil((expiresAt - now) / 1000)),
        };
      }

      tx.set(lockRef, {
        runId,
        source,
        startedAt: now,
        expiresAt: now + CRON_LOCK_TTL_MS,
      });
      return { acquired: true };
    });
  } catch (err) {
    console.warn("[ClassHub Cron] acquireGlobalCronLock warning:", err);
    return { acquired: true };
  }
}

async function releaseGlobalCronLock(runId: string): Promise<void> {
  if (!adminDb) return;
  try {
    const lockRef = adminDb.collection("system_settings").doc(CRON_LOCK_DOC);
    const snap = await lockRef.get();
    if (snap.exists && snap.data()?.runId === runId) {
      await lockRef.delete();
    }
  } catch (err) {
    console.warn("[ClassHub Cron] releaseGlobalCronLock warning:", err);
  }
}

export interface ExecuteClasshubAutoCronOptions {
  source: string;
  force?: boolean;
}

export async function executeClasshubAutoCron(
  opts: ExecuteClasshubAutoCronOptions
): Promise<Record<string, any>> {
  const startTs = Date.now();
  const source = String(opts.source || "http-cron").slice(0, 64);
  const force = Boolean(opts.force);

  if (!adminDb) {
    return {
      success: false,
      httpStatus: 500,
      source,
      error: "Firebase Admin not configured",
    };
  }

  const nowInfo = getVietnamNowCron();
  const { ymd, hour, minute, ts, vnTimeStr } = nowInfo;
  const isPast1615 = hour > 16 || (hour === 16 && minute >= 15);
  const runId = crypto.randomUUID();

  try {
    // 1. Đọc song song cấu hình hệ thống & trạng thái ngủ đông Cron (tối đa 2 reads)
    const [sysDoc, statusDoc] = await Promise.all([
      adminDb.collection("system_settings").doc("general").get(),
      adminDb.collection("system_settings").doc(CRON_STATUS_DOC).get(),
    ]);

    const sysData = sysDoc.exists ? sysDoc.data() || {} : {};
    if (sysData.systemFrozen) {
      await writeCronStatusMerge({
        ymd,
        lastHeartbeatAt: ts,
        lastHeartbeatSource: source,
        lastHeartbeatResult: "frozen",
      });
      return {
        success: true,
        skipped: true,
        reason: "system_frozen",
        source,
        vnTime: vnTimeStr,
        durationMs: Date.now() - startTs,
        message: "Hệ thống đang tạm khoá bảo trì (systemFrozen)",
      };
    }

    const prevStatus = statusDoc.exists
      ? (statusDoc.data() as Partial<CronStatusSnapshot>)
      : null;

    // 2. Cổng ngủ đông 1-read: nếu chưa đến nextDueAt và mọi GV đã xong -> thoát ngay
    const skipCheck = shouldFastSkipCron(prevStatus, nowInfo, force);
    if (skipCheck.skip) {
      await writeCronStatusMerge({
        ymd,
        lastHeartbeatAt: ts,
        lastHeartbeatSource: source,
        lastHeartbeatResult: "idle_skip",
      });
      return {
        success: true,
        skipped: true,
        reason: skipCheck.reason || "before_next_due",
        source,
        vnTime: vnTimeStr,
        durationMs: Date.now() - startTs,
        processedCount: 0,
        remainingTasks: 0,
        nextDueAt: skipCheck.nextDueAt ?? null,
        nextDueTimeStr: prevStatus?.nextDueTimeStr || null,
        message: `Chưa đến mốc tiếp theo (${prevStatus?.nextDueTimeStr || "--:--"}), tạm ngủ đông.`,
      };
    }

    // 3. Khoá phân tán toàn cục chống chạy chồng giữa nhiều nguồn Cron
    const lock = await acquireGlobalCronLock(runId, source);
    if (!lock.acquired) {
      await writeCronStatusMerge({
        ymd,
        lastHeartbeatAt: ts,
        lastHeartbeatSource: source,
        lastHeartbeatResult: "busy",
      });
      return {
        success: true,
        skipped: true,
        busy: true,
        reason: "another_cron_running",
        holderSource: lock.holderSource || "unknown",
        expiresInSec: lock.expiresInSec || 1,
        source,
        vnTime: vnTimeStr,
        durationMs: Date.now() - startTs,
        processedCount: 0,
        message: `Đang có lượt Cron khác (${lock.holderSource || "unknown"}) chạy, bỏ qua để tránh nghẽn.`,
      };
    }

    try {
      const globalClasshubEnabled = Boolean(sysData.features?.classhubAttendance);

      // 4. Chỉ truy vấn danh sách GV đã liên kết ClassHub (giảm đọc các user khác)
      let usersSnap: any;
      try {
        usersSnap = await adminDb
          .collection("users")
          .where("classhubUsername", ">", "")
          .get();
      } catch {
        usersSnap = await adminDb.collection("users").get();
      }

      const tasks: CronTeacherTask[] = [];
      let eligibleTeachers = 0;
      let upToDateTeachers = 0;
      let sessionBlockedTeachers = 0;
      let needsScoutCount = 0;
      let unsettled1615Count = 0;
      let hasPending1615Potential = false;
      let earliestFutureTriggerTs: number | null = null;

      usersSnap.forEach((doc: any) => {
        const data = doc.data() || {};
        const hasCredentials = Boolean(data.classhubUsername && data.classhubPassword);
        const hasPermission =
          globalClasshubEnabled ||
          data.canUseAutoAttendance === true ||
          data.role === "SUPER_ADMIN";

        if (!hasCredentials || !hasPermission) return;
        eligibleTeachers++;

        const state = pruneState(data.classhubAttendanceState);
        if (isSessionBlockedInState(state, ts)) {
          sessionBlockedTeachers++;
          return;
        }
        if (!state.dailyCronEnabled && !state.inClassAutoEnabled) {
          upToDateTeachers++;
          return;
        }

        const hasScoutedToday =
          state.lastScoutDate === ymd && Array.isArray(state.upcomingClasses?.items);
        const hasCachedUpcoming =
          Array.isArray(state.upcomingClasses?.items) &&
          state.upcomingClasses!.items.length > 0;

        const uncompletedItems = hasCachedUpcoming
          ? state.upcomingClasses!.items.filter((it: any) => {
              const isDone = Boolean(state.completed?.[it.key]);
              const failCount = state.failures?.[it.key]?.count || 0;
              const isBlocked = failCount >= 3;
              const isTodayOrPast = !it.date || String(it.date).slice(0, 10) <= ymd;
              return !isDone && !isBlocked && isTodayOrPast;
            })
          : [];

        // Tìm mốc mở khoá sớm nhất trong hôm nay để hẹn giờ thức dậy chính xác
        for (const it of uncompletedItems) {
          const itemDate = it?.date ? String(it.date).slice(0, 10) : ymd;
          const trig = Number(it?.triggerTs || 0);
          if (itemDate === ymd && Number.isFinite(trig) && trig > ts) {
            if (earliestFutureTriggerTs === null || trig < earliestFutureTriggerTs) {
              earliestFutureTriggerTs = trig;
            }
          }
        }

        const dueItems = uncompletedItems.filter(
          (it: any) => ts >= Number(it.triggerTs || 0)
        );
        const hasMainDue = dueItems.some(
          (it: any) => (it?.role || "unknown") !== "assistant"
        );
        const hasPastUncompleted = uncompletedItems.some(
          (it: any) => it?.date && String(it.date).slice(0, 10) < ymd
        );

        const can1615Apply =
          Boolean(state.dailyCronEnabled) &&
          state.lastRunDate !== ymd &&
          (!hasScoutedToday || uncompletedItems.length > 0);

        if (can1615Apply) {
          if (isPast1615) unsettled1615Count++;
          else hasPending1615Potential = true;
        }

        const shouldRunDaily1615 = isPast1615 && can1615Apply;
        const needsDailyScout = Boolean(state.inClassAutoEnabled) && !hasScoutedToday;
        if (needsDailyScout) {
          needsScoutCount++;
        }

        if (!hasScoutedToday && dueItems.length > 0 && state.inClassAutoEnabled) {
          tasks.push({
            uid: doc.id,
            fullName: data.fullName || data.email || doc.id,
            priority: 1,
            action: "scout_only",
            dueCount: dueItems.length,
            hasMainDue,
            hasPastUncompleted,
            dueItems: dueItems.map((it: any) => ({
              key: String(it.key),
              role: it.role,
              isMultiTeacher: Boolean(it.isMultiTeacher),
            })),
          });
        } else if (
          hasScoutedToday &&
          dueItems.length > 0 &&
          (isPast1615
            ? Boolean(state.dailyCronEnabled)
            : Boolean(state.inClassAutoEnabled))
        ) {
          tasks.push({
            uid: doc.id,
            fullName: data.fullName || data.email || doc.id,
            priority: 1,
            action: isPast1615 ? "attend_1615" : "attend_in_class",
            dueCount: dueItems.length,
            hasMainDue,
            hasPastUncompleted,
            dueItems: dueItems.map((it: any) => ({
              key: String(it.key),
              role: it.role,
              isMultiTeacher: Boolean(it.isMultiTeacher),
            })),
          });
        } else if (shouldRunDaily1615) {
          tasks.push({
            uid: doc.id,
            fullName: data.fullName || data.email || doc.id,
            priority: 2,
            action: "attend_1615",
            dueCount: 0,
            hasMainDue: uncompletedItems.some(
              (it: any) => (it?.role || "unknown") !== "assistant"
            ),
            hasPastUncompleted,
            dueItems: uncompletedItems.map((it: any) => ({
              key: String(it.key),
              role: it.role,
              isMultiTeacher: Boolean(it.isMultiTeacher),
            })),
          });
        } else if (needsDailyScout) {
          tasks.push({
            uid: doc.id,
            fullName: data.fullName || data.email || doc.id,
            priority: 3,
            action: "scout_only",
            dueCount: 0,
            hasMainDue: false,
            hasPastUncompleted,
            dueItems: uncompletedItems.map((it: any) => ({
              key: String(it.key),
              role: it.role,
              isMultiTeacher: Boolean(it.isMultiTeacher),
            })),
          });
        } else {
          upToDateTeachers++;
        }
      });

      const queueBreakdown = {
        mainDue: tasks.filter((t) => t.dueCount > 0 && t.dueCount <= 6 && t.hasMainDue).length,
        assistantDue: tasks.filter((t) => t.dueCount > 0 && t.dueCount <= 6 && !t.hasMainDue).length,
        scoutOr1615: tasks.filter((t) => t.dueCount === 0).length,
        heavyCatchUp: tasks.filter((t) => t.dueCount > 6).length,
      };

      const sortedTasks = sortCronTeacherTasks(tasks);

      // 5. Nếu toàn bộ đã xong -> tính nextDueAt & lưu trạng thái up_to_date
      if (sortedTasks.length === 0) {
        const daily1615Settled = isPast1615 && unsettled1615Count === 0;
        const { nextDueAt, nextDueTimeStr } = computeNextDueAt({
          ymd,
          ts,
          isPast1615,
          remainingTasks: 0,
          needsScoutCount: 0,
          upstreamUnavailable: false,
          hadWorkThisTick: false,
          earliestFutureTriggerTs,
          hasPending1615Potential,
        });
        const durationMs = Date.now() - startTs;
        await writeCronStatusMerge({
          ymd,
          lastHeartbeatAt: ts,
          lastHeartbeatSource: source,
          lastHeartbeatResult: "up_to_date",
          eligibleTeachers,
          upToDateTeachers,
          sessionBlockedTeachers,
          remainingTasks: 0,
          needsScoutCount: 0,
          daily1615Settled,
          upstreamUnavailable: false,
          nextDueAt,
          nextDueTimeStr,
          lastError: null,
        });

        return {
          success: true,
          source,
          vnTime: vnTimeStr,
          durationMs,
          eligibleTeachers,
          upToDateTeachers,
          sessionBlockedTeachers,
          processedCount: 0,
          remainingTasks: 0,
          upstreamUnavailable: false,
          nextDueAt,
          nextDueTimeStr,
          queueBreakdown,
          message:
            "Tất cả giáo viên đều đã cập nhật lịch & điểm danh đầy đủ đến thời điểm hiện tại.",
        };
      }

      // 6. Chia lô tối đa 4 GV không xung đột cùng mã tiết, ưu tiên GV chính chạy trước
      const hardDeadlineTs = startTs + HARD_DEADLINE_MS;
      const { selected: batchTasks, deferredConflicts } = selectNonConflictingCronBatch(
        sortedTasks,
        4
      );
      const summaryDetails: any[] = [];
      let consecutiveUpstreamErrors = 0;
      let circuitOpen = false;
      let attemptedScoutCount = 0;

      const recordUpstreamResult = (isUpstream: boolean) => {
        if (isUpstream) {
          consecutiveUpstreamErrors++;
          if (consecutiveUpstreamErrors >= 2) {
            circuitOpen = true;
          }
        } else {
          consecutiveUpstreamErrors = 0;
        }
      };

      await runPool(
        batchTasks,
        async (task) => {
          if (circuitOpen || Date.now() - startTs >= START_TASK_BUDGET_MS) {
            summaryDetails.push({
              uid: task.uid,
              fullName: task.fullName,
              action: task.action,
              status: "deferred_next_tick",
            });
            return;
          }

          try {
            if (task.action === "scout_only") {
              attemptedScoutCount++;
              const scoutRes = await ClassHubService.fetchClasses(task.uid, false, undefined, {
                triggerSource: "cron",
                deadlineTs: hardDeadlineTs,
              });
              const readyList = Array.isArray(scoutRes.data) ? scoutRes.data : [];
              if (
                readyList.length > 0 &&
                !circuitOpen &&
                hardDeadlineTs - Date.now() > 10_000
              ) {
                const attendRes = await ClassHubService.pushAttendance(task.uid, {
                  triggerSource: "cron",
                  targetClasses: readyList.map((c: any) => c.raw_classItem).filter(Boolean),
                  deadlineTs: hardDeadlineTs,
                  sessionCookie: (scoutRes as any).sessionCookie,
                });
                const up = Boolean(
                  ((attendRes as any)?.upstreamUnavailable ||
                    (attendRes as any)?.code === "UPSTREAM_UNAVAILABLE") &&
                    (attendRes as any)?.code !== "TIME_BUDGET_EXCEEDED"
                );
                recordUpstreamResult(up);
                summaryDetails.push({
                  uid: task.uid,
                  fullName: task.fullName,
                  action: "scout_and_attend",
                  hasMainDue: task.hasMainDue,
                  success: attendRes.success,
                  upstreamUnavailable: up || undefined,
                  message: attendRes.message,
                });
              } else {
                recordUpstreamResult(false);
                summaryDetails.push({
                  uid: task.uid,
                  fullName: task.fullName,
                  action: "scout_only",
                  hasMainDue: task.hasMainDue,
                  success: true,
                  readyDeferred: readyList.length,
                  lockedCount: scoutRes.lockedData?.length || 0,
                });
              }
            } else {
              const triggerSource = task.action === "attend_1615" ? "daily_1615" : "in_class";
              const useFastScan = shouldUseFastInClassScan(task);
              const attendRes = await ClassHubService.pushAttendance(task.uid, {
                triggerSource,
                catchUpDays: useFastScan ? 1 : undefined,
                deadlineTs: hardDeadlineTs,
              });
              const up = Boolean(
                ((attendRes as any)?.upstreamUnavailable ||
                  (attendRes as any)?.code === "UPSTREAM_UNAVAILABLE") &&
                  (attendRes as any)?.code !== "TIME_BUDGET_EXCEEDED"
              );
              recordUpstreamResult(up);
              summaryDetails.push({
                uid: task.uid,
                fullName: task.fullName,
                action: task.action,
                hasMainDue: task.hasMainDue,
                fastInClassScan: useFastScan || undefined,
                success: attendRes.success,
                upstreamUnavailable: up || undefined,
                message: attendRes.message,
              });
            }
          } catch (err: any) {
            const up = isUpstreamError(err);
            recordUpstreamResult(up);
            summaryDetails.push({
              uid: task.uid,
              fullName: task.fullName,
              action: task.action,
              hasMainDue: task.hasMainDue,
              success: false,
              upstreamUnavailable: up || undefined,
              error: err?.message || String(err),
            });
          }
        },
        {
          concurrency: 2,
          shouldContinue: () => !circuitOpen && Date.now() - startTs < START_TASK_BUDGET_MS,
        }
      );

      const attemptedCount = summaryDetails.filter(
        (d) => d.status !== "deferred_next_tick"
      ).length;
      const deferredCount = summaryDetails.length - attemptedCount;
      const remainingTasks = Math.max(0, sortedTasks.length - attemptedCount);
      const durationMs = Date.now() - startTs;

      // Luôn giữ nextDueAt = null ngay sau lượt có xử lý để nhịp kế tiếp xác nhận lại 1 lần
      await writeCronStatusMerge({
        ymd,
        lastHeartbeatAt: ts,
        lastHeartbeatSource: source,
        lastHeartbeatResult: "work",
        lastWorkRunAt: ts,
        lastWorkSource: source,
        lastWorkVnTime: vnTimeStr,
        lastWorkDurationMs: durationMs,
        eligibleTeachers,
        upToDateTeachers,
        sessionBlockedTeachers,
        processedCount: attemptedCount,
        remainingTasks,
        needsScoutCount: Math.max(0, needsScoutCount - attemptedScoutCount),
        daily1615Settled: false,
        upstreamUnavailable: circuitOpen,
        nextDueAt: null,
        nextDueTimeStr: null,
        lastError: null,
      });

      return {
        success: true,
        source,
        vnTime: vnTimeStr,
        durationMs,
        eligibleTeachers,
        upToDateTeachers,
        sessionBlockedTeachers,
        pendingTasksFound: sortedTasks.length,
        processedCount: attemptedCount,
        deferredCount,
        remainingTasks,
        upstreamUnavailable: circuitOpen,
        nextDueAt: null,
        nextDueTimeStr: null,
        queueBreakdown,
        deferredConflictsCount: deferredConflicts.length,
        deferredConflicts,
        details: summaryDetails,
      };
    } finally {
      await releaseGlobalCronLock(runId);
    }
  } catch (error: any) {
    console.error("[ClassHub Auto Cron Error]:", error);
    await writeCronStatusMerge({
      ymd,
      lastHeartbeatAt: ts,
      lastHeartbeatSource: source,
      lastHeartbeatResult: "error",
      nextDueAt: null,
      nextDueTimeStr: null,
      lastError: error?.message || String(error),
    });
    return {
      success: false,
      httpStatus: 500,
      source,
      vnTime: vnTimeStr,
      durationMs: Date.now() - startTs,
      error: error?.message || "Internal Server Error",
    };
  }
}
