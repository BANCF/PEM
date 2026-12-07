"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import {
  Activity,
  AlertTriangle,
  CheckCircle,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  Filter,
  FlaskConical,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Users,
  Zap,
} from "lucide-react";
import type {
  AdminCronStatusInfo,
  AdminOverviewSummary,
  AdminTeacherOverviewRecord,
} from "@/lib/services/classhub/adminOverview";

interface SuperAdminClasshubMonitorProps {
  user: any;
  onInspectTeacher: (teacher: {
    uid: string;
    fullName: string;
    department?: string;
  }) => void;
}

type FilterMode = "all" | "needs_action" | "not_scouted" | "error" | "done";

interface RowActionOutcome {
  success: boolean;
  status?: "success" | "partial" | "error";
  message: string;
  logs?: string[];
  at: number;
}

function formatHmVN(ts?: number | null): string {
  if (!ts) return "--:--";
  return new Date(ts).toLocaleTimeString("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export default function SuperAdminClasshubMonitor({
  user,
  onInspectTeacher,
}: SuperAdminClasshubMonitorProps) {
  const [loading, setLoading] = useState<boolean>(true);
  const [teachers, setTeachers] = useState<AdminTeacherOverviewRecord[]>([]);
  const [summary, setSummary] = useState<AdminOverviewSummary | null>(null);
  const [vnTime, setVnTime] = useState<string>("");
  const [todayYmd, setTodayYmd] = useState<string>("");
  const [globalEnabled, setGlobalEnabled] = useState<boolean>(false);
  const [cronStatus, setCronStatus] = useState<AdminCronStatusInfo | null>(null);
  const [triggeringCron, setTriggeringCron] = useState<boolean>(false);
  const [cronProgress, setCronProgress] = useState<{
    batch: number;
    totalProcessed: number;
    remaining: number | null;
    lastMessage?: string;
  } | null>(null);
  const abortCronRef = useRef<boolean>(false);

  const [searchQuery, setSearchQuery] = useState<string>("");
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [catchUpDays, setCatchUpDays] = useState<number>(7);

  const [expandedUid, setExpandedUid] = useState<string | null>(null);
  const [rowBusyUid, setRowBusyUid] = useState<string | null>(null);
  const [rowOutcomes, setRowOutcomes] = useState<Record<string, RowActionOutcome>>({});

  const [bulkRunning, setBulkRunning] = useState<"attend" | "scout" | null>(null);
  const [bulkProgress, setBulkProgress] = useState<{
    current: number;
    total: number;
    currentName: string;
    succeeded: number;
    partial?: number;
    failed: number;
  } | null>(null);
  const abortBulkRef = useRef<boolean>(false);

  const loadOverview = useCallback(
    async (silent = false) => {
      if (!user) return;
      if (!silent) setLoading(true);
      try {
        const idToken = await user.getIdToken();
        const res = await fetch("/api/classhub/admin/overview", {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        const json = await res.json();
        if (json.success) {
          setTeachers(Array.isArray(json.teachers) ? json.teachers : []);
          setSummary(json.summary || null);
          setVnTime(json.vnTime || "");
          setTodayYmd(json.todayYmd || "");
          setGlobalEnabled(Boolean(json.globalClasshubEnabled));
          setCronStatus(json.cronStatus || null);
        } else {
          toast.error(json.message || "Không thể tải bảng giám sát toàn trường");
        }
      } catch (e) {
        console.error("Load admin overview error:", e);
        toast.error("Lỗi kết nối khi tải bảng giám sát");
      } finally {
        setLoading(false);
      }
    },
    [user]
  );

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const filterCounts = useMemo(() => {
    let needs_action = 0;
    let not_scouted = 0;
    let error = 0;
    let done = 0;
    for (const t of teachers) {
      if (
        t.healthStatus === "needs_attention" ||
        t.todayDue > 0 ||
        t.catchUpPending > 0
      ) {
        needs_action++;
      }
      if (!t.hasScoutedToday) not_scouted++;
      if (
        t.isSessionBlocked ||
        t.classhubStatus === "ERROR" ||
        t.blockedFailsCount > 0
      ) {
        error++;
      }
      if (t.healthStatus === "done" || t.healthStatus === "waiting") {
        done++;
      }
    }
    return {
      all: teachers.length,
      needs_action,
      not_scouted,
      error,
      done,
    };
  }, [teachers]);

  const filteredTeachers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return teachers.filter((t) => {
      if (q) {
        const haystack = `${t.fullName} ${t.email} ${t.department}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      if (filterMode === "needs_action") {
        return (
          t.healthStatus === "needs_attention" ||
          t.todayDue > 0 ||
          t.catchUpPending > 0
        );
      }
      if (filterMode === "not_scouted") {
        return !t.hasScoutedToday;
      }
      if (filterMode === "error") {
        return (
          t.isSessionBlocked ||
          t.classhubStatus === "ERROR" ||
          t.blockedFailsCount > 0
        );
      }
      if (filterMode === "done") {
        return t.healthStatus === "done" || t.healthStatus === "waiting";
      }
      return true;
    });
  }, [teachers, searchQuery, filterMode]);

  const bulkAttendCandidates = useMemo(() => {
    if (filterMode === "all" && searchQuery.trim() === "") {
      return filteredTeachers.filter(
        (t) =>
          !t.isSessionBlocked &&
          (t.todayDue > 0 ||
            t.catchUpPending > 0 ||
            t.blockedFailsCount > 0 ||
            !t.hasScoutedToday)
      );
    }
    return filteredTeachers.filter((t) => !t.isSessionBlocked);
  }, [filteredTeachers, filterMode, searchQuery]);

  const triggerCronNow = async () => {
    if (!user || loading || triggeringCron || bulkRunning || rowBusyUid) return;
    const MAX_MANUAL_CRON_BATCHES = 12;
    const INTER_BATCH_DELAY_MS = 2500;

    abortCronRef.current = false;
    setTriggeringCron(true);
    setCronProgress({
      batch: 1,
      totalProcessed: 0,
      remaining: cronStatus?.remainingTasks ?? null,
    });
    const toastId = toast.loading("⚡ Đang xả hàng đợi Cron (đợt 1)...");

    let totalProcessed = 0;
    let batchesDone = 0;
    let lastRemaining: number | null = null;
    let stopReason:
      | "drained"
      | "aborted"
      | "busy"
      | "upstream"
      | "error"
      | "no_progress"
      | "max_batches" = "drained";
    let errorMsg = "";
    let holderSource = "";

    try {
      for (let batch = 1; batch <= MAX_MANUAL_CRON_BATCHES; batch++) {
        if (abortCronRef.current) {
          stopReason = "aborted";
          break;
        }

        setCronProgress({
          batch,
          totalProcessed,
          remaining: lastRemaining,
        });
        toast.loading(
          `⚡ Đang xả hàng đợi Cron (đợt ${batch}, đã chạy ${totalProcessed} GV${
            lastRemaining !== null ? `, còn ~${lastRemaining}` : ""
          })...`,
          { id: toastId }
        );

        const idToken = await user.getIdToken();
        const res = await fetch("/api/classhub/admin/trigger-cron", {
          method: "POST",
          headers: { Authorization: `Bearer ${idToken}` },
        });
        const data = await res.json().catch(() => null);

        if (!res.ok || !data?.success) {
          stopReason = "error";
          errorMsg = data?.error || data?.message || `HTTP ${res.status}`;
          break;
        }

        batchesDone++;

        if (data?.busy) {
          stopReason = "busy";
          holderSource = String(data.holderSource || "cron");
          break;
        }

        const processed = Number(data?.processedCount || 0);
        const remaining = Number(data?.remainingTasks || 0);
        totalProcessed += processed;
        lastRemaining = remaining;

        setCronProgress({
          batch,
          totalProcessed,
          remaining,
          lastMessage: data?.message,
        });

        await loadOverview(true);

        if (data?.upstreamUnavailable) {
          stopReason = "upstream";
          break;
        }
        if (remaining <= 0) {
          stopReason = "drained";
          break;
        }
        if (processed <= 0) {
          stopReason = "no_progress";
          break;
        }
        if (abortCronRef.current) {
          stopReason = "aborted";
          break;
        }
        if (batch >= MAX_MANUAL_CRON_BATCHES) {
          stopReason = "max_batches";
          break;
        }

        // Nghỉ ngắn giữa các đợt để giảm tải cho ClassHub và kiểm tra nút Dừng tức thời
        for (let elapsed = 0; elapsed < INTER_BATCH_DELAY_MS; elapsed += 250) {
          if (abortCronRef.current) break;
          await new Promise((r) => setTimeout(r, 250));
        }
        if (abortCronRef.current) {
          stopReason = "aborted";
          break;
        }
      }

      if (stopReason === "error") {
        toast.error(
          `Lỗi khi xả Cron (${batchesDone} đợt, ${totalProcessed} GV): ${errorMsg}`,
          { id: toastId, duration: 6000 }
        );
      } else if (stopReason === "upstream") {
        toast.error(
          `⚠️ ClassHub quá tải 502/timeout — đã dừng an toàn sau ${batchesDone} đợt (${totalProcessed} GV${
            lastRemaining !== null ? `, còn ${lastRemaining} GV` : ""
          }).`,
          { id: toastId, duration: 6000 }
        );
      } else if (stopReason === "busy") {
        toast.success(
          `⏳ Đang có lượt Cron khác (${holderSource}) chạy — đã dừng nối đợt.`,
          { id: toastId, duration: 5000 }
        );
      } else if (stopReason === "aborted") {
        toast.success(
          `⏹️ Đã dừng xả Cron sau ${batchesDone} đợt: xử lý ${totalProcessed} lượt GV${
            lastRemaining && lastRemaining > 0 ? `, còn ${lastRemaining} GV` : ""
          }.`,
          { id: toastId, duration: 5000 }
        );
      } else if (stopReason === "max_batches" && lastRemaining && lastRemaining > 0) {
        toast.success(
          `⚡ Đã chạy ${batchesDone} đợt (${totalProcessed} lượt GV), vẫn còn ${lastRemaining} GV — bấm lại nếu muốn xả tiếp.`,
          { id: toastId, duration: 6000 }
        );
      } else {
        toast.success(
          totalProcessed > 0
            ? `✅ Đã xả sạch hàng đợi Cron qua ${batchesDone} đợt (${totalProcessed} lượt GV)!`
            : "✅ Hàng đợi sạch (không có GV nào cần xử lý ngay).",
          { id: toastId, duration: 5000 }
        );
      }
    } catch (e: any) {
      toast.error(e?.message || "Lỗi kết nối khi kích Cron", { id: toastId });
    } finally {
      abortCronRef.current = false;
      setTriggeringCron(false);
      setCronProgress(null);
    }
  };

  const runRowScout = async (t: AdminTeacherOverviewRecord) => {
    if (!user || rowBusyUid || bulkRunning) return;
    setRowBusyUid(t.uid);
    const toastId = toast.loading(`🔍 Đang quét lịch cho ${t.fullName}...`);
    try {
      const idToken = await user.getIdToken();
      const res = await fetch(
        `/api/classhub/sync/classes?targetUid=${encodeURIComponent(
          t.uid
        )}&catchUpDays=${catchUpDays}&triggerSource=manual`,
        {
          headers: { Authorization: `Bearer ${idToken}` },
        }
      );
      const data = await res.json();
      const ok = Boolean(data?.success);
      const msg = ok
        ? `Quét xong: ${data.data?.length || 0} tiết cần xử lý${
            data.lockedData?.length ? `, ${data.lockedData.length} tiết chờ giờ` : ""
          }`
        : data?.message || "Quét lịch thất bại";
      setRowOutcomes((prev) => ({
        ...prev,
        [t.uid]: {
          success: ok,
          status: ok ? "success" : "error",
          message: msg,
          logs: data?.logs,
          at: Date.now(),
        },
      }));
      if (ok) toast.success(msg, { id: toastId });
      else toast.error(msg, { id: toastId });
      await loadOverview(true);
    } catch (e: any) {
      toast.error(e?.message || "Lỗi kết nối khi quét lịch", { id: toastId });
    } finally {
      setRowBusyUid(null);
    }
  };

  const runRowAttend = async (t: AdminTeacherOverviewRecord, dryRun: boolean) => {
    if (!user || rowBusyUid || bulkRunning) return;
    setRowBusyUid(t.uid);
    const toastId = toast.loading(
      dryRun
        ? `🧪 Đang chạy thử (Dry-Run) cho ${t.fullName}...`
        : `⚡ Đang điểm danh bù cho ${t.fullName} (${catchUpDays} ngày)...`
    );
    try {
      const idToken = await user.getIdToken();
      const res = await fetch("/api/classhub/sync/attendance", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${idToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          targetUid: t.uid,
          dryRun,
          ignoreBlock: !dryRun && t.blockedFailsCount > 0,
          catchUpDays,
          triggerSource: "manual",
        }),
      });
      const data = await res.json();
      const ok = Boolean(data?.success);
      const isPartial = Boolean(
        (data?.stoppedByBudget || data?.summary?.stoppedByBudget) && !data?.upstreamUnavailable
      );
      const msg =
        data?.message || (ok ? "Hoàn tất xử lý" : "Có tiết chưa chốt được");
      setRowOutcomes((prev) => ({
        ...prev,
        [t.uid]: {
          success: ok,
          status: isPartial ? "partial" : ok ? "success" : "error",
          message: msg,
          logs: data?.logs,
          at: Date.now(),
        },
      }));
      if (ok) toast.success(`${t.fullName}: ${msg}`, { id: toastId, duration: 5000 });
      else toast.error(`${t.fullName}: ${msg}`, { id: toastId, duration: 6000 });
      await loadOverview(true);
    } catch (e: any) {
      toast.error(e?.message || "Lỗi kết nối khi điểm danh hộ", { id: toastId });
    } finally {
      setRowBusyUid(null);
    }
  };

  const runBulkAction = async (mode: "attend" | "scout") => {
    if (!user || bulkRunning || rowBusyUid) return;
    const candidates =
      mode === "attend"
        ? bulkAttendCandidates
        : filteredTeachers.filter((t) => !t.isSessionBlocked);
    if (candidates.length === 0) {
      toast.error(
        mode === "attend"
          ? "Không có giáo viên nào cần điểm danh bù (hoặc tất cả đang hết phiên)."
          : "Không có giáo viên hợp lệ (không bị hết phiên) trong danh sách đang lọc."
      );
      return;
    }

    const actionLabel =
      mode === "attend"
        ? `ĐIỂM DANH BÙ THẬT (${catchUpDays} ngày gần nhất)`
        : `QUÉT LẠI LỊCH (${catchUpDays} ngày)`;
    if (
      !window.confirm(
        `Bạn có chắc muốn chạy ${actionLabel} tuần tự cho ${candidates.length} giáo viên?`
      )
    ) {
      return;
    }

    abortBulkRef.current = false;
    setBulkRunning(mode);
    let succeeded = 0;
    let partial = 0;
    let failed = 0;
    let consecutiveUpstreamErrors = 0;

    try {
      const idToken = await user.getIdToken();
      for (let i = 0; i < candidates.length; i++) {
        if (abortBulkRef.current) {
          toast("Đã dừng thao tác hàng loạt theo yêu cầu.", { icon: "⛔" });
          break;
        }
        const t = candidates[i];
        setBulkProgress({
          current: i + 1,
          total: candidates.length,
          currentName: t.fullName,
          succeeded,
          partial,
          failed,
        });

        try {
          const callAttend = async () => {
            const res = await fetch("/api/classhub/sync/attendance", {
              method: "POST",
              headers: {
                Authorization: `Bearer ${idToken}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                targetUid: t.uid,
                ignoreBlock: t.blockedFailsCount > 0,
                catchUpDays,
                triggerSource: "manual",
              }),
            });
            return res.json();
          };

          const callScout = async () => {
            const res = await fetch(
              `/api/classhub/sync/classes?targetUid=${encodeURIComponent(
                t.uid
              )}&catchUpDays=${catchUpDays}&triggerSource=manual`,
              {
                headers: { Authorization: `Bearer ${idToken}` },
              }
            );
            return res.json();
          };

          let data = mode === "attend" ? await callAttend() : await callScout();
          let isRealUpstream = Boolean(
            (data?.upstreamUnavailable || data?.code === "UPSTREAM_UNAVAILABLE") &&
              data?.code !== "TIME_BUDGET_EXCEEDED"
          );
          let isPartial = Boolean(
            mode === "attend" &&
              (data?.stoppedByBudget || data?.summary?.stoppedByBudget) &&
              !isRealUpstream
          );
          let combinedLogs: string[] = Array.isArray(data?.logs) ? [...data.logs] : [];
          const pass1Success = Number(data?.summary?.successCount || 0);

          if (
            mode === "attend" &&
            isPartial &&
            pass1Success > 0 &&
            !abortBulkRef.current
          ) {
            const data2 = await callAttend();
            const isRealUpstream2 = Boolean(
              (data2?.upstreamUnavailable || data2?.code === "UPSTREAM_UNAVAILABLE") &&
                data2?.code !== "TIME_BUDGET_EXCEEDED"
            );
            isRealUpstream = isRealUpstream2;
            isPartial = Boolean(
              (data2?.stoppedByBudget || data2?.summary?.stoppedByBudget) &&
                !isRealUpstream2
            );
            if (Array.isArray(data2?.logs)) {
              combinedLogs = [...combinedLogs, "--- Lượt tiếp theo ---", ...data2.logs];
            }
            const pass2Success = Number(data2?.summary?.successCount || 0);
            data = {
              ...data2,
              message: `Lượt 1 chốt ${pass1Success} tiết · Lượt 2${
                pass2Success > 0 ? ` chốt thêm ${pass2Success} tiết` : ""
              }: ${data2?.message || "Hoàn tất"}`,
            };
          }

          const ok = Boolean(data?.success);
          if (isRealUpstream) {
            consecutiveUpstreamErrors++;
          } else {
            consecutiveUpstreamErrors = 0;
          }

          if (ok && isPartial) {
            partial++;
          } else if (ok) {
            succeeded++;
          } else {
            failed++;
          }

          const msg = ok
            ? mode === "scout"
              ? `Quét xong: ${data.data?.length || 0} tiết sẵn sàng`
              : data.message || "Hoàn tất"
            : data?.message || "Thất bại";

          setRowOutcomes((prev) => ({
            ...prev,
            [t.uid]: {
              success: ok,
              status: ok ? (isPartial ? "partial" : "success") : "error",
              message: msg,
              logs: combinedLogs,
              at: Date.now(),
            },
          }));

          if (consecutiveUpstreamErrors >= 2) {
            toast.error(
              "ClassHub (idcloud.vn) đang quá tải 502/timeout liên tiếp 2 giáo viên — tự động dừng hàng loạt để tránh nghẽn!",
              { duration: 6000 }
            );
            break;
          }
        } catch (err: any) {
          failed++;
          consecutiveUpstreamErrors = 0;
          setRowOutcomes((prev) => ({
            ...prev,
            [t.uid]: {
              success: false,
              status: "error",
              message: err?.message || "Lỗi kết nối",
              at: Date.now(),
            },
          }));
        }
      }

      toast.success(
        `Hoàn tất ${mode === "attend" ? "điểm danh bù" : "quét lịch"}: Thành công ${succeeded}/${candidates.length}${
          partial > 0 ? `, Xong một phần ${partial}` : ""
        }, Lỗi ${failed}`
      );
      await loadOverview(true);
    } finally {
      setBulkRunning(null);
      setBulkProgress(null);
      abortBulkRef.current = false;
    }
  };

  const renderHealthBadge = (t: AdminTeacherOverviewRecord) => {
    if (t.isRunning) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200">
          <Loader2 size={12} className="animate-spin" /> Đang chạy
        </span>
      );
    }
    if (t.isSessionBlocked || t.classhubStatus === "ERROR") {
      return (
        <span
          className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-50 text-rose-700 border border-rose-200"
          title={t.sessionErrorMessage || "Phiên đăng nhập ClassHub hết hạn"}
        >
          <AlertTriangle size={12} /> Hết phiên
        </span>
      );
    }
    if (t.blockedFailsCount > 0 || t.todayDue > 0 || t.catchUpPending > 0) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200">
          <Clock size={12} /> Cần bù / xử lý
        </span>
      );
    }
    if (!t.hasScoutedToday) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-100 text-slate-700 border border-slate-200">
          Chưa quét hôm nay
        </span>
      );
    }
    if (t.todayWaiting > 0) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-sky-50 text-sky-700 border border-sky-200">
          ⏳ Chờ tới giờ ({t.todayWaiting})
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
        <CheckCircle size={12} /> Ổn định
      </span>
    );
  };

  return (
    <div className="space-y-6">
      {/* THANH BẢO MẬT & TRẠNG THÁI */}
      <div className="bg-indigo-50/90 border border-indigo-200 rounded-2xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
            <Lock size={18} />
          </div>
          <div className="text-xs sm:text-sm text-indigo-950">
            <div className="font-bold flex items-center gap-2 flex-wrap">
              <span>🛡️ Bảng Giám Sát & Điểm Danh Bù Toàn Trường (Super Admin)</span>
              {vnTime && (
                <span className="font-mono text-xs bg-white text-indigo-700 px-2 py-0.5 rounded border border-indigo-200">
                  Giờ VN: {vnTime}
                </span>
              )}
              <span
                className={`text-[11px] px-2 py-0.5 rounded-full font-bold border ${
                  globalEnabled
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                    : "bg-amber-50 text-amber-800 border-amber-200"
                }`}
              >
                {globalEnabled ? "Toàn trường: Đang mở" : "Toàn trường: Theo cấp quyền lẻ"}
              </span>
            </div>
            <p className="text-indigo-800/90 mt-1 text-xs">
              🔒 Bảo mật: Hệ thống thực thi trực tiếp trên server bằng phiên đã liên kết, không bao giờ hiển thị mật khẩu hay cookie của giáo viên.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={triggerCronNow}
            disabled={loading || triggeringCron || Boolean(bulkRunning) || Boolean(rowBusyUid)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold shadow-sm transition-colors disabled:opacity-50"
          >
            {triggeringCron ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Zap size={14} />
            )}
            {triggeringCron && cronProgress
              ? `Đang xả đợt ${cronProgress.batch}...`
              : "⚡ Chạy Cron xả hàng đợi"}
          </button>

          <button
            type="button"
            onClick={() => loadOverview()}
            disabled={loading || triggeringCron || Boolean(bulkRunning)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-xs font-bold transition-colors disabled:opacity-50"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            🔄 Tải lại tổng quan
          </button>
        </div>
      </div>

      {/* THANH SỨC KHOẺ CRON TỰ ĐỘNG */}
      <div
        className={`rounded-2xl px-4 py-3 border text-xs flex flex-col lg:flex-row lg:items-center justify-between gap-2 ${
          cronStatus?.isStale || cronStatus?.upstreamUnavailable
            ? "bg-amber-50 border-amber-300 text-amber-950"
            : "bg-slate-50 border-slate-200 text-slate-700"
        }`}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-bold inline-flex items-center gap-1.5 text-slate-900">
            <Activity
              size={14}
              className={
                cronStatus?.isStale || cronStatus?.upstreamUnavailable
                  ? "text-amber-600"
                  : "text-emerald-600"
              }
            />
            Trạng thái Cron tự động:
          </span>
          {cronStatus ? (
            <>
              <span>
                Nhịp kiểm tra gần nhất:{" "}
                <strong className="font-mono">{formatHmVN(cronStatus.lastHeartbeatAt)}</strong>{" "}
                <span className="text-slate-500">
                  ({cronStatus.lastHeartbeatSource} ·{" "}
                  {cronStatus.lastHeartbeatResult === "work"
                    ? "vừa xử lý"
                    : cronStatus.lastHeartbeatResult === "up_to_date"
                    ? "đã sạch hàng đợi"
                    : cronStatus.lastHeartbeatResult === "idle_skip"
                    ? "đang ngủ đông"
                    : cronStatus.lastHeartbeatResult === "busy"
                    ? "đang bận"
                    : cronStatus.lastHeartbeatResult === "frozen"
                    ? "tạm khoá"
                    : "lỗi"}
                  )
                </span>
              </span>
              {cronStatus.lastWorkRunAt && (
                <span>
                  · Lượt xử lý gần nhất:{" "}
                  <strong className="font-mono">{formatHmVN(cronStatus.lastWorkRunAt)}</strong>{" "}
                  <span>
                    ({cronStatus.processedCount} GV
                    {cronStatus.remainingTasks > 0
                      ? `, còn ${cronStatus.remainingTasks} GV`
                      : ""}
                    )
                  </span>
                </span>
              )}
              {cronStatus.nextDueTimeStr && (
                <span className="px-2 py-0.5 rounded-full bg-white border border-slate-200 font-medium text-slate-700">
                  💤 Hẹn thức dậy lúc <strong className="font-mono">{cronStatus.nextDueTimeStr}</strong>
                </span>
              )}
            </>
          ) : (
            <span className="text-slate-600">
              Chưa có nhật ký nhịp Cron nào — hệ thống sẽ tự ghi nhận khi nhịp Cron đầu tiên chạy hoặc nhấn{" "}
              <strong>⚡ Chạy Cron xả hàng đợi</strong>.
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {cronStatus?.isStale && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-200/70 text-amber-950 font-bold">
              <AlertTriangle size={12} />
              {cronStatus.staleMinutes !== null
                ? `Đã quá ${cronStatus.staleMinutes}p chưa thấy nhịp Cron trong giờ học`
                : "Chưa có nhịp Cron trong giờ học hôm nay"}
            </span>
          )}
          {cronStatus?.upstreamUnavailable && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-100 text-rose-800 border border-rose-200 font-bold">
              <AlertTriangle size={12} /> ClassHub 502/Timeout — đợi nhịp sau
            </span>
          )}
        </div>
      </div>

      {/* THANH TIẾN TRÌNH XẢ HÀNG ĐỢI CRON */}
      {triggeringCron && cronProgress && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-amber-950 font-medium">
            <Loader2 size={16} className="animate-spin text-amber-600 shrink-0" />
            <span>
              Đang xả hàng đợi Cron{" "}
              <strong>đợt {cronProgress.batch}</strong> · Đã chạy:{" "}
              <strong className="text-emerald-700">{cronProgress.totalProcessed} lượt GV</strong>
              {cronProgress.remaining !== null && (
                <>
                  {" "}· Còn chờ:{" "}
                  <strong className="text-amber-800">{cronProgress.remaining} GV</strong>
                </>
              )}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              abortCronRef.current = true;
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shrink-0"
          >
            <Square size={12} /> ⛔ Dừng
          </button>
        </div>
      )}

      {/* 5 THẺ THỐNG KÊ KPI */}
      {summary && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <div className="bg-white p-4 rounded-xl border border-slate-200">
            <div className="text-xs text-slate-500 font-medium flex items-center gap-1.5">
              <Users size={14} className="text-indigo-600" /> Đã liên kết ClassHub
            </div>
            <div className="text-2xl font-bold text-slate-800 mt-1">{summary.totalLinked}</div>
            <div className="text-[11px] text-emerald-700 font-medium mt-0.5">
              {summary.connectedCount} đang kết nối tốt
            </div>
          </div>

          <div className="bg-white p-4 rounded-xl border border-slate-200">
            <div className="text-xs text-slate-500 font-medium">Cần điểm danh / Tiết bù</div>
            <div className="text-2xl font-bold text-amber-600 mt-1">
              {summary.withPendingCount ??
                summary.needsAttentionCount ??
                summary.withDueCount + summary.withCatchUpCount}
            </div>
            <div className="text-[11px] text-amber-700 font-medium mt-0.5">
              {summary.withDueCount} đến lượt · {summary.withCatchUpCount} có tiết bù
            </div>
          </div>

          <div className="bg-white p-4 rounded-xl border border-slate-200">
            <div className="text-xs text-slate-500 font-medium">Chưa quét hôm nay</div>
            <div className="text-2xl font-bold text-slate-700 mt-1">
              {summary.notScoutedTodayCount}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              {summary.waitingTodayCount} đang chờ tới tiết
            </div>
          </div>

          <div className="bg-white p-4 rounded-xl border border-slate-200">
            <div className="text-xs text-slate-500 font-medium">Lỗi phiên / Lỗi ≥3</div>
            <div className="text-2xl font-bold text-rose-600 mt-1">
              {summary.sessionErrorCount} / {summary.withBlockedFailsCount}
            </div>
            <div className="text-[11px] text-rose-700 mt-0.5">
              Hết phiên / tiết kẹt
            </div>
          </div>

          <div className="bg-white p-4 rounded-xl border border-slate-200">
            <div className="text-xs text-slate-500 font-medium">Hoàn tất đến hiện tại</div>
            <div className="text-2xl font-bold text-emerald-600 mt-1">
              {summary.completedTodayCount}
            </div>
            <div className="text-[11px] text-emerald-700 mt-0.5">
              Không còn tiết tồn đọng
            </div>
          </div>
        </div>
      )}

      {/* BỘ LỌC & THAO TÁC HÀNG LOẠT */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search
                size={15}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm tên, email, tổ BM..."
                className="pl-9 pr-3 py-2 rounded-xl border border-slate-300 bg-white text-slate-800 text-xs font-medium w-60 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <Filter size={14} className="text-slate-400 mr-0.5" />
              {(
                [
                  { id: "all", label: "Tất cả" },
                  { id: "needs_action", label: "Cần điểm danh / Bù" },
                  { id: "not_scouted", label: "Chưa quét hôm nay" },
                  { id: "error", label: "Lỗi phiên / Lỗi ≥3" },
                  { id: "done", label: "Ổn định / Chờ giờ" },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setFilterMode(pill.id)}
                  className={`px-3 py-1.5 rounded-xl font-bold transition-colors border ${
                    filterMode === pill.id
                      ? "bg-indigo-600 text-white border-indigo-600"
                      : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  {`${pill.label} (${filterCounts[pill.id]})`}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
              <span>Độ sâu bù:</span>
              <select
                value={catchUpDays}
                disabled={Boolean(bulkRunning)}
                onChange={(e) => setCatchUpDays(Number(e.target.value) || 7)}
                className="px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white text-slate-800 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
              >
                <option value={7}>7 ngày</option>
                <option value={14}>14 ngày</option>
                <option value={30}>30 ngày</option>
              </select>
            </label>

            <button
              type="button"
              onClick={() => runBulkAction("scout")}
              disabled={loading || triggeringCron || Boolean(bulkRunning) || Boolean(rowBusyUid)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold transition-colors disabled:opacity-50"
            >
              <Search size={14} />
              🔍 Quét lịch danh sách ({filteredTeachers.filter((t) => !t.isSessionBlocked).length})
            </button>

            <button
              type="button"
              onClick={() => runBulkAction("attend")}
              disabled={loading || triggeringCron || Boolean(bulkRunning) || Boolean(rowBusyUid)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition-colors disabled:opacity-50"
            >
              <Sparkles size={14} />
              🚀 Điểm danh bù danh sách ({bulkAttendCandidates.length})
            </button>
          </div>
        </div>

        {/* THANH TIẾN TRÌNH HÀNG LOẠT */}
        {bulkRunning && bulkProgress && (
          <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-xs text-indigo-950 font-medium">
              <Loader2 size={16} className="animate-spin text-indigo-600 shrink-0" />
              <span>
                Đang {bulkRunning === "attend" ? "điểm danh bù" : "quét lịch"}{" "}
                <strong>
                  {bulkProgress.current}/{bulkProgress.total}
                </strong>
                : <strong>{bulkProgress.currentName}</strong> (Xong:{" "}
                <span className="text-emerald-700 font-bold">{bulkProgress.succeeded}</span>
                {Number(bulkProgress.partial || 0) > 0 && (
                  <>
                    , Một phần:{" "}
                    <span className="text-amber-700 font-bold">{bulkProgress.partial}</span>
                  </>
                )}
                , Lỗi:{" "}
                <span className="text-rose-700 font-bold">{bulkProgress.failed}</span>)
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                abortBulkRef.current = true;
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shrink-0"
            >
              <Square size={12} /> ⛔ Dừng
            </button>
          </div>
        )}
      </div>

      {/* BẢNG DANH SÁCH GIÁO VIÊN ĐÃ LIÊN KẾT */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        {loading ? (
          <div className="p-12 flex justify-center">
            <Loader2 className="w-8 h-8 animate-spin text-indigo-600" />
          </div>
        ) : filteredTeachers.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-500">
            Không tìm thấy giáo viên nào khớp bộ lọc.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold text-xs">
                  <th className="py-3.5 px-4">Giáo viên / Trạng thái</th>
                  <th className="py-3.5 px-4">Cấu hình & Quét lịch</th>
                  <th className="py-3.5 px-4">Hôm nay & Tiết bù</th>
                  <th className="py-3.5 px-4 text-right">Thao tác nhanh</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredTeachers.map((t) => {
                  const isExpanded = expandedUid === t.uid;
                  const isBusy = rowBusyUid === t.uid;
                  const outcome = rowOutcomes[t.uid];
                  return (
                    <React.Fragment key={t.uid}>
                      <tr className="hover:bg-slate-50/80 transition-colors align-top">
                        <td className="py-3.5 px-4">
                          <div className="font-bold text-slate-800 text-sm">{t.fullName}</div>
                          <div className="text-slate-500 mt-0.5">
                            {t.department || "Chưa phân tổ"} · {t.email}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-2">
                            {renderHealthBadge(t)}
                            <span
                              className={`px-2 py-0.5 rounded text-[11px] font-semibold border ${
                                t.classhubStatus === "CONNECTED" && !t.isSessionBlocked
                                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                  : "bg-rose-50 text-rose-700 border-rose-200"
                              }`}
                            >
                              {t.classhubStatus === "CONNECTED" && !t.isSessionBlocked
                                ? "Đã liên kết"
                                : "Lỗi phiên"}
                            </span>
                          </div>
                        </td>

                        <td className="py-3.5 px-4 space-y-1">
                          <div className="flex flex-wrap gap-1.5">
                            <span
                              className={`px-2 py-0.5 rounded text-[11px] font-semibold border ${
                                t.dailyCronEnabled
                                  ? "bg-amber-50 text-amber-800 border-amber-200"
                                  : "bg-slate-100 text-slate-500 border-slate-200"
                              }`}
                            >
                              16:15: {t.dailyCronEnabled ? "Bật" : "Tắt"}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded text-[11px] font-semibold border ${
                                t.inClassAutoEnabled
                                  ? "bg-blue-50 text-blue-700 border-blue-200"
                                  : "bg-slate-100 text-slate-500 border-slate-200"
                              }`}
                            >
                              Trong tiết: {t.inClassAutoEnabled ? "Bật" : "Tắt"}
                            </span>
                          </div>
                          <div className="text-slate-600 pt-1">
                            Quét: <strong>{t.lastScoutDate || "Chưa"}</strong> · Chốt 16:15:{" "}
                            <strong>{t.lastRunDate || "Chưa"}</strong>
                          </div>
                          {t.lastBatchRun && (
                            <div className="text-[11px] text-slate-500">
                              Lượt {formatHmVN(t.lastBatchRun.at)}:{" "}
                              {t.lastBatchRun.message || t.lastBatchRun.result}
                            </div>
                          )}
                        </td>

                        <td className="py-3.5 px-4 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 font-bold border border-emerald-200">
                              Xong: {t.todayDone}/{t.todayTotal}
                            </span>
                            {t.todayDue > 0 && (
                              <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-bold border border-amber-300">
                                Đến lượt: {t.todayDue}
                              </span>
                            )}
                            {t.todayWaiting > 0 && (
                              <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-700 font-bold border border-blue-200">
                                Chờ giờ: {t.todayWaiting}
                                {t.nextTriggerTs ? ` (${formatHmVN(t.nextTriggerTs)})` : ""}
                              </span>
                            )}
                            {t.catchUpPending > 0 && (
                              <span className="px-2 py-0.5 rounded bg-orange-100 text-orange-900 font-bold border border-orange-300">
                                Tiết bù: {t.catchUpPending}
                              </span>
                            )}
                            {t.blockedFailsCount > 0 && (
                              <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 font-bold border border-rose-300">
                                Lỗi ≥3: {t.blockedFailsCount}
                              </span>
                            )}
                          </div>

                          {(t.pendingItems.length > 0 || t.recentLogs.length > 0 || outcome) && (
                            <button
                              type="button"
                              onClick={() => setExpandedUid(isExpanded ? null : t.uid)}
                              className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600 hover:text-indigo-800"
                            >
                              {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                              {isExpanded
                                ? "Ẩn chi tiết tiết học & log"
                                : `Xem ${t.pendingItems.length} tiết chưa xong / log gần nhất`}
                            </button>
                          )}

                          {outcome && (
                            <div
                              className={`text-[11px] px-2.5 py-1 rounded-lg border ${
                                outcome.status === "partial"
                                  ? "bg-amber-50 text-amber-800 border-amber-200"
                                  : outcome.success
                                  ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                                  : "bg-rose-50 text-rose-800 border-rose-200"
                              }`}
                            >
                              {outcome.message}
                            </div>
                          )}
                        </td>

                        <td className="py-3.5 px-4 text-right">
                          <div className="flex flex-wrap justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => runRowScout(t)}
                              disabled={isBusy || Boolean(bulkRunning) || Boolean(rowBusyUid)}
                              className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold transition-colors disabled:opacity-50"
                              title="Quét lại lịch trên server ClassHub"
                            >
                              {isBusy ? "..." : "🔍 Quét"}
                            </button>

                            <button
                              type="button"
                              onClick={() => runRowAttend(t, true)}
                              disabled={
                                t.isSessionBlocked ||
                                isBusy ||
                                Boolean(bulkRunning) ||
                                Boolean(rowBusyUid)
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 font-bold transition-colors disabled:opacity-50"
                              title="Chạy thử Dry-Run không ghi dữ liệu"
                            >
                              <FlaskConical size={12} /> Thử
                            </button>

                            <button
                              type="button"
                              onClick={() => runRowAttend(t, false)}
                              disabled={
                                t.isSessionBlocked ||
                                isBusy ||
                                Boolean(bulkRunning) ||
                                Boolean(rowBusyUid)
                              }
                              className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold transition-colors disabled:opacity-50"
                              title={`Điểm danh bù thật (${catchUpDays} ngày gần nhất)`}
                            >
                              ⚡ Bù ngay
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                onInspectTeacher({
                                  uid: t.uid,
                                  fullName: t.fullName,
                                  department: t.department,
                                })
                              }
                              disabled={Boolean(bulkRunning)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold transition-colors disabled:opacity-50"
                              title="Mở bảng điều khiển chi tiết của giáo viên này"
                            >
                              <Eye size={12} /> Chi tiết
                            </button>
                          </div>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-slate-50/70">
                          <td colSpan={4} className="px-4 py-3 space-y-3">
                            {t.pendingItems.length > 0 && (
                              <div className="space-y-1.5">
                                <div className="text-[11px] font-bold text-slate-700">
                                  Danh sách tiết chưa xong (hôm nay & tiết bù):
                                </div>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
                                  {t.pendingItems.map((it) => (
                                    <div
                                      key={it.key}
                                      className="bg-white border border-slate-200 rounded-lg px-3 py-1.5 flex items-center justify-between gap-2 text-[11px]"
                                    >
                                      <div className="truncate">
                                        <span className="font-mono font-bold text-slate-600 mr-1.5">
                                          [{it.date === todayYmd ? "Hôm nay" : it.date}]{" "}
                                          {formatHmVN(it.triggerTs)}
                                        </span>
                                        <span className="font-medium text-slate-800">
                                          {it.label}
                                        </span>
                                      </div>
                                      <span
                                        className={`px-2 py-0.5 rounded-full font-bold shrink-0 ${
                                          it.status === "blocked"
                                            ? "bg-rose-50 text-rose-700 border border-rose-200"
                                            : it.status === "catch_up"
                                            ? "bg-orange-50 text-orange-800 border border-orange-200"
                                            : it.status === "due"
                                            ? "bg-amber-50 text-amber-800 border border-amber-200"
                                            : "bg-blue-50 text-blue-700 border border-blue-200"
                                        }`}
                                      >
                                        {it.status === "blocked"
                                          ? `Lỗi ${it.failCount}/3`
                                          : it.status === "catch_up"
                                          ? "Bù"
                                          : it.status === "due"
                                          ? "Đến lượt"
                                          : "Chờ giờ"}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            {(outcome?.logs?.length || t.recentLogs.length > 0) && (
                              <div className="bg-slate-900 text-slate-200 rounded-xl p-3 font-mono text-[11px] max-h-40 overflow-y-auto space-y-0.5">
                                <div className="text-emerald-400 font-bold flex items-center gap-1.5 mb-1">
                                  <Terminal size={12} /> Log gần nhất
                                </div>
                                {(outcome?.logs && outcome.logs.length > 0
                                  ? outcome.logs
                                  : t.recentLogs
                                ).map((line, i) => (
                                  <div key={i} className="break-words">
                                    {line}
                                  </div>
                                ))}
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="text-[11px] text-slate-500 flex items-center gap-1.5 px-1">
        <ShieldCheck size={14} className="text-emerald-600 shrink-0" />
        <span>
          Mọi thao tác điểm danh hộ của Super Admin đều được tự động ghi nhận vào Nhật ký hệ thống (audit_logs).
        </span>
      </div>
    </div>
  );
}
