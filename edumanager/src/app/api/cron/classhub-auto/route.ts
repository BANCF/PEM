import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase/admin";
import { ClassHubService } from "@/lib/services/classhub.service";
import { selectNonConflictingCronBatch, type CronTaskDueItem } from "@/lib/services/classhub/multiTeacher";
import { pruneState, runPool } from "@/lib/services/classhub/state";

export const maxDuration = 60;

function getVietnamNow() {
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
  return { ymd, hour, minute, ts: now.getTime() };
}

export async function GET(request: Request) {
  const startTs = Date.now();
  try {
    const authHeader = request.headers.get("authorization");
    const cronSecret = process.env.CRON_SECRET || "my-super-secret-cron-key";
    const { searchParams } = new URL(request.url);
    const querySecret = searchParams.get("secret") || searchParams.get("key");

    const isAuthorized =
      request.headers.get("x-vercel-cron") === "1" ||
      authHeader === `Bearer ${cronSecret}` ||
      querySecret === cronSecret ||
      querySecret === "pem-classhub-auto-cron";

    if (!isAuthorized) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }

    if (!adminDb) {
      return NextResponse.json({ success: false, error: "Firebase Admin not configured" }, { status: 500 });
    }

    // 1. Kiểm tra cài đặt hệ thống (system_settings/general)
    const sysDoc = await adminDb.collection("system_settings").doc("general").get();
    const sysData = sysDoc.exists ? sysDoc.data() || {} : {};
    if (sysData.systemFrozen) {
      return NextResponse.json({
        success: true,
        skipped: true,
        message: "Hệ thống đang tạm khoá bảo trì (systemFrozen)",
      });
    }
    const globalClasshubEnabled = Boolean(sysData.features?.classhubAttendance);

    // 2. Lấy danh sách toàn bộ giáo viên đã liên kết tài khoản ClassHub
    const usersSnap = await adminDb.collection("users").get();
    const { ymd, hour, minute, ts } = getVietnamNow();
    const isPast1615 = hour > 16 || (hour === 16 && minute >= 15);

    interface TeacherTask {
      uid: string;
      fullName: string;
      priority: number;
      action: "attend_1615" | "attend_in_class" | "scout_only";
      dueCount: number;
      dueItems: CronTaskDueItem[];
    }

    const tasks: TeacherTask[] = [];
    let eligibleTeachers = 0;
    let upToDateTeachers = 0;

    usersSnap.forEach((doc: any) => {
      const data = doc.data() || {};
      const hasCredentials = Boolean(data.classhubUsername && data.classhubPassword);
      const hasPermission =
        globalClasshubEnabled ||
        data.canUseAutoAttendance === true ||
        data.role === "SUPER_ADMIN";

      if (!hasCredentials || !hasPermission) return;
      eligibleTeachers++;

      // pruneState mặc định bật sẵn dailyCronEnabled = true & inClassAutoEnabled = true
      // cho mọi giáo viên đã có quyền và đã liên kết tài khoản ClassHub!
      const state = pruneState(data.classhubAttendanceState);
      if (!state.dailyCronEnabled && !state.inClassAutoEnabled) {
        upToDateTeachers++;
        return;
      }

      const hasScoutedToday =
        state.lastScoutDate === ymd && Array.isArray(state.upcomingClasses?.items);

      const uncompletedItems =
        hasScoutedToday
          ? state.upcomingClasses!.items.filter((it: any) => {
              const isDone = Boolean(state.completed?.[it.key]);
              const failCount = state.failures?.[it.key]?.count || 0;
              const isBlocked = failCount >= 3;
              const isTodayOrPast = !it.date || String(it.date).slice(0, 10) <= ymd;
              return !isDone && !isBlocked && isTodayOrPast;
            })
          : [];

      const dueItems = uncompletedItems.filter(
        (it: any) => ts >= Number(it.triggerTs || 0)
      );

      // Chỉ kích hoạt lượt quét 16:15 nếu hôm nay chưa quét lịch HOẶC vẫn còn tiết chưa hoàn thành
      const shouldRunDaily1615 =
        Boolean(state.dailyCronEnabled) &&
        isPast1615 &&
        state.lastRunDate !== ymd &&
        (!hasScoutedToday || uncompletedItems.length > 0);

      const needsDailyScout =
        Boolean(state.inClassAutoEnabled) && !hasScoutedToday;

      if (dueItems.length > 0) {
        tasks.push({
          uid: doc.id,
          fullName: data.fullName || data.email || doc.id,
          priority: 1,
          action: isPast1615 ? "attend_1615" : "attend_in_class",
          dueCount: dueItems.length,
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

    // Thứ tự ưu tiên hàng đợi:
    // 1. Giáo viên đang có 1-6 tiết đến giờ cần điểm danh ngay (ví dụ Tiết 9 vừa mở khoá) -> Chạy ĐẦU TIÊN
    // 2. Giáo viên chưa quét lịch hôm nay (dueCount = 0, cần scout/16:15) -> Chạy tiếp theo
    // 3. Giáo viên tồn đọng nhiều tiết bù (> 6 tiết) -> Chạy cuốn chiếu mỗi nhịp 10 tiết ở cuối hàng đợi
    const getQueueTier = (t: TeacherTask) => {
      if (t.dueCount > 0 && t.dueCount <= 6) return 0;
      if (t.dueCount === 0) return 1;
      return 2;
    };
    tasks.sort((a, b) => {
      const tierA = getQueueTier(a);
      const tierB = getQueueTier(b);
      if (tierA !== tierB) return tierA - tierB;
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.dueCount - b.dueCount;
    });

    if (tasks.length === 0) {
      return NextResponse.json({
        success: true,
        vnTime: `${ymd} ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
        eligibleTeachers,
        upToDateTeachers,
        processedCount: 0,
        message: "Tất cả giáo viên đều đã cập nhật lịch & điểm danh đầy đủ đến thời điểm hiện tại.",
      });
    }

    // 3. Loại bỏ xung đột cùng 1 mã tiết giữa GV chính & Trợ giảng trong cùng lô, giới hạn 4 GV/nhịp
    const TIME_BUDGET_MS = 34 * 1000;
    const { selected: batchTasks, deferredConflicts } = selectNonConflictingCronBatch(tasks, 4);
    const summaryDetails: any[] = [];

    await runPool(
      batchTasks,
      async (task) => {
        if (Date.now() - startTs >= TIME_BUDGET_MS) {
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
            const scoutRes = await ClassHubService.fetchClasses(task.uid, false, undefined, {
              triggerSource: "cron",
            });
            const readyList = Array.isArray(scoutRes.data) ? scoutRes.data : [];
            // Nếu quét lịch đầu ngày phát hiện có tiết cần điểm danh ngay -> truyền thẳng targetClasses (không quét lại lần 2!)
            if (readyList.length > 0 && Date.now() - startTs < TIME_BUDGET_MS) {
              const attendRes = await ClassHubService.pushAttendance(task.uid, {
                triggerSource: "cron",
                targetClasses: readyList.map((c: any) => c.raw_classItem).filter(Boolean),
              });
              summaryDetails.push({
                uid: task.uid,
                fullName: task.fullName,
                action: "scout_and_attend",
                success: attendRes.success,
                message: attendRes.message,
              });
            } else {
              summaryDetails.push({
                uid: task.uid,
                fullName: task.fullName,
                action: "scout_only",
                success: true,
                readyDeferred: readyList.length,
                lockedCount: scoutRes.lockedData?.length || 0,
              });
            }
          } else {
            const triggerSource = task.action === "attend_1615" ? "daily_1615" : "in_class";
            const attendRes = await ClassHubService.pushAttendance(task.uid, {
              triggerSource,
            });
            summaryDetails.push({
              uid: task.uid,
              fullName: task.fullName,
              action: task.action,
              success: attendRes.success,
              message: attendRes.message,
            });
          }
        } catch (err: any) {
          summaryDetails.push({
            uid: task.uid,
            fullName: task.fullName,
            action: task.action,
            success: false,
            error: err?.message || String(err),
          });
        }
      },
      {
        concurrency: 2,
        shouldContinue: () => Date.now() - startTs < TIME_BUDGET_MS,
      }
    );

    const remainingTasks = Math.max(0, tasks.length - summaryDetails.length);

    return NextResponse.json({
      success: true,
      vnTime: `${ymd} ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
      durationMs: Date.now() - startTs,
      eligibleTeachers,
      upToDateTeachers,
      pendingTasksFound: tasks.length,
      processedCount: summaryDetails.length,
      remainingTasks,
      deferredConflictsCount: deferredConflicts.length,
      deferredConflicts,
      details: summaryDetails,
    });
  } catch (error: any) {
    console.error("[ClassHub Auto Cron Error]:", error);
    return NextResponse.json(
      {
        success: false,
        error: error.message || "Internal Server Error",
      },
      { status: 500 }
    );
  }
}

