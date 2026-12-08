"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import toast from "react-hot-toast";
import {
  AlertTriangle,
  Calendar,
  Camera,
  Clock,
  Download,
  Info,
  Loader2,
  RefreshCw,
  Search,
  Users,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { addDaysYmd, currentVnMonth } from "@/lib/teaching-load/calc";
import {
  GVCN_MONTHLY_BONUS,
  MonthWeekMeta,
  TEACHING_LOAD_MANAGER_ROLES,
  TeacherMonthLoad,
  TeacherMonthWeekBreakdown,
  TeachingLoadResponse,
} from "@/lib/teaching-load/types";

interface SnapshotResponse {
  success: true;
  week: MonthWeekMeta;
  teacherCount: number;
  unmatchedTkbNames: string[];
}

function buildMonthOptions(): string[] {
  const cur = currentVnMonth();
  const [y, m] = cur.split("-").map(Number);
  const out: string[] = [];
  for (let i = 0; i < 12; i++) {
    const dt = new Date(Date.UTC(y, m - 1 - i, 1));
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
    out.push(`${yy}-${mm}`);
  }
  return out;
}

function monthLabel(m: string): string {
  return `Tháng ${Number(m.slice(5))}/${m.slice(0, 4)}`;
}

function fmtDdMm(ymd: string): string {
  const parts = ymd.split("-");
  if (parts.length !== 3) return ymd;
  return `${parts[2]}/${parts[1]}`;
}

function fmtWeekRange(weekStart: string, weekEnd?: string): string {
  const end = weekEnd || addDaysYmd(weekStart, 6);
  return `${fmtDdMm(weekStart)}–${fmtDdMm(end)}`;
}

/** Hiển thị số tiết theo quy ước dấu phẩy cho số lẻ (vd 12,5) */
function fmtPeriods(n: number): string {
  const rounded = Math.round(n * 100) / 100;
  if (Number.isInteger(rounded)) return String(rounded);
  return String(rounded).replace(".", ",");
}

function normalizeSearch(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .trim();
}

function weekMapOf(row: TeacherMonthLoad): Map<string, TeacherMonthWeekBreakdown> {
  const map = new Map<string, TeacherMonthWeekBreakdown>();
  for (const w of row.weeks) {
    map.set(w.weekStart, w);
  }
  return map;
}

function teacherRowKey(row: TeacherMonthLoad): string {
  return row.uid ? `uid:${row.uid}` : `tkb:${row.tkbName}`;
}

function weekCellTooltip(
  normal: number,
  kt: number,
  skippedHomeroom = 0
): string {
  const base = `${normal} tiết thường + ${kt} tiết KT`;
  if (skippedHomeroom > 0) {
    return `${base}; ${skippedHomeroom} tiết SHL/Chào cờ không tính (không phải GVCN lớp đó)`;
  }
  return base;
}

export default function TeachingLoadPage() {
  const { user, profile } = useAuth();
  const months = useMemo(() => buildMonthOptions(), []);
  const [month, setMonth] = useState<string>(() => currentVnMonth());
  const [data, setData] = useState<TeachingLoadResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [snappingWeek, setSnappingWeek] = useState<string | null>(null);
  const [deptFilter, setDeptFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  const load = useCallback(() => {
    setReloadKey((k) => k + 1);
  }, []);

  const api = useCallback(
    async <T,>(path: string, init: RequestInit = {}): Promise<T> => {
      const token = await user?.getIdToken();
      if (!token) throw new Error("Chưa đăng nhập");
      const res = await fetch(path, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          ...(init.headers || {}),
        },
      });
      const json = (await res.json().catch(() => ({
        success: false,
        message: "Phản hồi không hợp lệ",
      }))) as { success?: boolean; message?: string };
      if (!res.ok || !json.success) {
        throw new Error(json.message || `Lỗi ${res.status}`);
      }
      return json as T;
    },
    [user]
  );

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    api<TeachingLoadResponse>(
      `/api/teaching-load?month=${encodeURIComponent(month)}`
    )
      .then((json) => {
        if (cancelled) return;
        setData(json);
        setErrorMsg(null);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        const msg =
          e instanceof Error ? e.message : "Không tải được dữ liệu tổng số tiết";
        setErrorMsg(msg);
        toast.error(msg);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, month, user, reloadKey]);

  const isManager = TEACHING_LOAD_MANAGER_ROLES.includes(
    data?.me.role || profile?.role || ""
  );

  const handleSnapshotWeek = async (weekStart: string, isOverwrite = false) => {
    const range = fmtWeekRange(weekStart);
    const confirmMsg = isOverwrite
      ? `Chụp lại số tiết tuần ${range}?\n\nLưu ý: Hệ thống sẽ dùng TKB đang áp dụng hiện tại và ghi đè ảnh chụp cũ của tuần này.`
      : `Chụp số tiết tuần ${range}?\n\nLưu ý: Hệ thống sẽ dùng TKB đang áp dụng hiện tại để tính số tiết cho tuần này.`;
    if (!confirm(confirmMsg)) return;

    setSnappingWeek(weekStart);
    try {
      const res = await api<SnapshotResponse>("/api/teaching-load/snapshot", {
        method: "POST",
        body: JSON.stringify({ weekStart }),
      });
      toast.success(
        `Đã chụp tuần ${range} (${res.teacherCount} giáo viên · ${res.week.tkbName})`
      );
      setLoading(true);
      load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Không chụp được tuần này");
    } finally {
      setSnappingWeek(null);
    }
  };

  const departments = useMemo(() => {
    const rows = data?.teachers || [];
    return [...new Set(rows.map((t) => t.department))].sort((a, b) =>
      a.localeCompare(b, "vi")
    );
  }, [data]);

  const effectiveDeptFilter =
    deptFilter !== "all" && !departments.includes(deptFilter)
      ? "all"
      : deptFilter;

  const filteredRows = useMemo(() => {
    const rows = data?.teachers || [];
    const q = normalizeSearch(searchQuery);
    return rows.filter((t) => {
      if (effectiveDeptFilter !== "all" && t.department !== effectiveDeptFilter) {
        return false;
      }
      if (!q) return true;
      return (
        normalizeSearch(t.fullName).includes(q) ||
        normalizeSearch(t.tkbName).includes(q) ||
        normalizeSearch(t.department).includes(q)
      );
    });
  }, [data, effectiveDeptFilter, searchQuery]);

  const myRow = useMemo(() => {
    if (!data) return null;
    return (
      data.teachers.find((t) => t.uid !== null && t.uid === data.me.uid) ||
      (data.scope === "self" ? data.teachers[0] || null : null)
    );
  }, [data]);

  const tableTotals = useMemo(() => {
    const weeks = data?.weeks || [];
    const byWeek = new Map<
      string,
      { normal: number; kt: number; skippedHomeroom: number; total: number }
    >();
    for (const w of weeks) {
      byWeek.set(w.weekStart, {
        normal: 0,
        kt: 0,
        skippedHomeroom: 0,
        total: 0,
      });
    }
    let teachingTotal = 0;
    let gvcnBonus = 0;
    let gvcnCount = 0;
    let grandTotal = 0;
    for (const t of filteredRows) {
      teachingTotal += t.teachingTotal;
      gvcnBonus += t.gvcnBonus;
      if (t.gvcnBonus > 0) gvcnCount += 1;
      grandTotal += t.grandTotal;
      for (const wb of t.weeks) {
        const cur = byWeek.get(wb.weekStart);
        if (cur) {
          cur.normal += wb.normal;
          cur.kt += wb.kt;
          cur.skippedHomeroom += wb.skippedHomeroom ?? 0;
          cur.total += wb.total;
        }
      }
    }
    return { byWeek, teachingTotal, gvcnBonus, gvcnCount, grandTotal };
  }, [data, filteredRows]);

  const exportCsv = () => {
    if (!data) return;
    const weeks = data.weeks;
    const header = [
      "Tổ",
      "Giáo viên",
      ...weeks.map((w) => `Tuần ${fmtWeekRange(w.weekStart, w.weekEnd)}`),
      "Cộng tiết dạy",
      "GVCN",
      "Số lớp CN",
      "Tổng tháng",
    ];
    const body = filteredRows.map((t) => {
      const wMap = weekMapOf(t);
      return [
        t.department,
        t.fullName,
        ...weeks.map((w) => fmtPeriods(wMap.get(w.weekStart)?.total ?? 0)),
        fmtPeriods(t.teachingTotal),
        fmtPeriods(t.gvcnBonus),
        t.gvcnClasses > 0 ? t.gvcnClasses : "",
        fmtPeriods(t.grandTotal),
      ];
    });
    const lines = [header, ...body].map((r) =>
      r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")
    );
    const blob = new Blob(["\uFEFF" + lines.join("\n")], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `tong-so-tiet-${month}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const myWeekMap = useMemo(() => {
    return myRow ? weekMapOf(myRow) : new Map<string, TeacherMonthWeekBreakdown>();
  }, [myRow]);

  return (
    <div className="space-y-6">
      {/* Tiêu đề & chọn tháng */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-800 flex items-center gap-2">
            <Clock className="text-blue-600" /> Tổng số tiết
          </h1>
          <p className="text-slate-500 text-sm mt-1">
            Thống kê số tiết giảng dạy theo tuần và tổng kết theo tháng từ thời khóa biểu
            {data?.academicYear ? ` · Năm học ${data.academicYear}` : ""}.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={month}
            onChange={(e) => {
              setLoading(true);
              setErrorMsg(null);
              setMonth(e.target.value);
            }}
            className="border border-slate-200 rounded-xl px-3 py-2 bg-white text-slate-700 font-medium"
          >
            {months.map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </select>
          <button
            onClick={() => {
              setLoading(true);
              setErrorMsg(null);
              load();
            }}
            className="p-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600"
            title="Tải lại"
          >
            <RefreshCw size={18} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
      </div>

      {/* Quy tắc tính */}
      <div className="flex items-start gap-2.5 text-xs sm:text-sm text-slate-600 bg-blue-50/60 border border-blue-100 rounded-xl px-4 py-3">
        <Info size={16} className="text-blue-600 shrink-0 mt-0.5" />
        <p>
          Quy tắc tính: mỗi tiết trên TKB = <b>1 tiết</b>; riêng tiết <b>SHL/Chào cờ</b> chỉ
          tính <b>1 tiết</b> cho đúng GVCN của lớp đó (GV khác không tính); tiết kiểm tra (bắt
          đầu bằng <b>KT</b>) = <b>0,5 tiết</b>; GVCN được cộng{" "}
          <b>+{GVCN_MONTHLY_BONUS} tiết/tháng</b> (cộng 1 lần dù chủ nhiệm nhiều lớp). Tuần vắt
          qua 2 tháng chỉ cộng các ngày thuộc {monthLabel(month)}.
        </p>
      </div>

      {loading && !data ? (
        <div className="flex justify-center p-16">
          <Loader2 className="animate-spin text-blue-600" size={32} />
        </div>
      ) : errorMsg && (!data || data.month !== month) ? (
        <div className="bg-white rounded-2xl border border-red-200 shadow-sm p-8 text-center space-y-3">
          <AlertTriangle className="text-red-500 mx-auto" size={32} />
          <p className="font-semibold text-slate-800">{errorMsg}</p>
          <button
            onClick={() => {
              setLoading(true);
              setErrorMsg(null);
              load();
            }}
            className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-medium"
          >
            <RefreshCw size={15} /> Thử lại
          </button>
        </div>
      ) : data ? (
        <>
          {/* Cảnh báo các tuần còn thiếu ảnh chụp */}
          {data.missingWeeks.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
                <div className="text-sm text-amber-900">
                  <p className="font-semibold">
                    Còn {data.missingWeeks.length} tuần trong {monthLabel(month)} chưa có ảnh chụp số tiết
                  </p>
                  <p className="text-xs text-amber-800 mt-0.5">
                    {isManager
                      ? "Bấm \"Chụp tuần này\" để bổ sung dữ liệu — lưu ý thao tác chụp sẽ dùng TKB đang áp dụng hiện tại."
                      : "BGH cần chụp bổ sung các tuần còn thiếu để tổng số tiết tháng được đầy đủ."}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {data.missingWeeks.map((ws) => (
                  <div
                    key={ws}
                    className="inline-flex items-center gap-2 bg-white border border-amber-200 rounded-xl px-3 py-1.5 text-xs sm:text-sm text-amber-900"
                  >
                    <Calendar size={14} className="text-amber-600 shrink-0" />
                    <span className="font-medium whitespace-nowrap">
                      Tuần {fmtWeekRange(ws)}
                    </span>
                    {isManager && (
                      <button
                        onClick={() => handleSnapshotWeek(ws, false)}
                        disabled={snappingWeek !== null}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium disabled:opacity-60"
                      >
                        {snappingWeek === ws ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : (
                          <Camera size={12} />
                        )}
                        Chụp tuần này
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Cảnh báo tên TKB không nối được với tài khoản (BGH) */}
          {data.unmatchedTkbNames.length > 0 && (
            <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4 sm:p-5 space-y-2.5">
              <div className="flex items-start gap-2.5">
                <AlertTriangle size={18} className="text-rose-600 shrink-0 mt-0.5" />
                <div className="text-sm text-rose-900">
                  <p className="font-semibold">
                    {data.unmatchedTkbNames.length} tên giáo viên trên TKB chưa nối được với tài khoản PEM
                  </p>
                  <p className="text-xs text-rose-800 mt-0.5">
                    Các tên dưới đây chưa cộng được GVCN và giáo viên chưa tự xem được số tiết của mình. Hãy cập nhật trường Tên TKB trong Quản lý Nhân sự rồi chụp lại tuần tương ứng.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {data.unmatchedTkbNames.map((name) => (
                  <span
                    key={name}
                    className="text-xs font-medium bg-white border border-rose-200 text-rose-800 px-2.5 py-1 rounded-lg"
                  >
                    {name}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Cảnh báo các lớp có SHL/Chào cờ nhưng chưa có GVCN trong PEM (BGH) */}
          {data.homeroomClassesWithoutGvcn.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 sm:p-5 space-y-1.5">
              <div className="flex items-start gap-2.5">
                <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
                <div className="text-sm text-amber-900">
                  <p className="font-semibold">
                    Các lớp chưa có GVCN trong PEM nên tiết SHL/Chào cờ không được tính:{" "}
                    {data.homeroomClassesWithoutGvcn.join(", ")}
                  </p>
                  <p className="text-xs text-amber-800 mt-0.5">
                    Hãy kiểm tra hoặc đồng bộ phân công GVCN ở trang{" "}
                    <Link
                      href="/dashboard/classes"
                      className="font-semibold underline hover:text-amber-950"
                    >
                      Quản lý Lớp học
                    </Link>{" "}
                    (năm học {data.academicYear}) rồi chụp lại tuần tương ứng.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Giao diện cho GV thường (scope === "self") */}
          {data.scope === "self" ? (
            <>
              {/* Thẻ tóm tắt tổng tháng của mình */}
              <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                  <div>
                    <p className="text-sm text-slate-500">
                      Tổng số tiết {monthLabel(month)} của bạn
                    </p>
                    <p className="text-4xl font-black text-blue-600 mt-1">
                      {fmtPeriods(myRow?.grandTotal ?? 0)}{" "}
                      <span className="text-lg font-semibold text-slate-500">tiết</span>
                    </p>
                    <p className="text-xs text-slate-400 mt-1">
                      {data.me.fullName} · {data.me.department} · Năm học {data.academicYear}
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:min-w-[280px]">
                    <div className="rounded-xl bg-slate-50 border border-slate-200 px-4 py-3">
                      <p className="text-xs text-slate-500">Cộng tiết dạy</p>
                      <p className="text-xl font-bold text-slate-800 mt-0.5">
                        {fmtPeriods(myRow?.teachingTotal ?? 0)}
                      </p>
                    </div>
                    <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 px-4 py-3">
                      <p className="text-xs text-emerald-700">Phụ cấp GVCN</p>
                      <p className="text-xl font-bold text-emerald-700 mt-0.5">
                        {myRow && myRow.gvcnBonus > 0
                          ? `+${fmtPeriods(myRow.gvcnBonus)}`
                          : "0"}
                      </p>
                      {myRow && myRow.gvcnClasses > 0 && (
                        <p className="text-[11px] text-emerald-700 mt-0.5">
                          Chủ nhiệm {myRow.gvcnClasses} lớp
                        </p>
                      )}
                    </div>
                  </div>
                </div>
                {!myRow && data.weeks.length > 0 && (
                  <p className="mt-4 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                    Chưa tìm thấy tiết dạy của bạn trong các tuần đã chụp. Nếu bạn có lịch trên TKB nhưng không hiện số tiết, hãy báo Admin kiểm tra Tên TKB trong hồ sơ nhân sự.
                  </p>
                )}
              </div>

              {/* Bảng tuần của mình */}
              <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                <div className="p-5 border-b border-slate-100 flex items-center justify-between">
                  <div>
                    <h2 className="font-bold text-slate-800">
                      Chi tiết theo tuần · {monthLabel(month)}
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {data.weeks.length} tuần đã chụp số liệu
                    </p>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
                      <tr>
                        <th className="text-left px-5 py-3 whitespace-nowrap">Tuần</th>
                        <th className="text-left px-3 py-3 whitespace-nowrap">TKB áp dụng</th>
                        <th className="px-3 py-3 text-center whitespace-nowrap">Tiết thường</th>
                        <th className="px-3 py-3 text-center whitespace-nowrap">Tiết KT (×0,5)</th>
                        <th className="px-5 py-3 text-right whitespace-nowrap">Cộng tuần</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.weeks.map((w) => {
                        const cell = myWeekMap.get(w.weekStart) || {
                          weekStart: w.weekStart,
                          normal: 0,
                          kt: 0,
                          skippedHomeroom: 0,
                          total: 0,
                        };
                        return (
                          <tr key={w.weekStart} className="hover:bg-slate-50/60">
                            <td className="px-5 py-3 font-medium text-slate-800 whitespace-nowrap">
                              {fmtWeekRange(w.weekStart, w.weekEnd)}
                            </td>
                            <td className="px-3 py-3 text-slate-500 whitespace-nowrap">
                              {w.tkbName}
                            </td>
                            <td className="px-3 py-3 text-center text-slate-700">
                              {cell.normal}
                            </td>
                            <td className="px-3 py-3 text-center text-slate-700">
                              {cell.kt}
                            </td>
                            <td
                              className="px-5 py-3 text-right font-semibold text-slate-800 whitespace-nowrap"
                              title={weekCellTooltip(
                                cell.normal,
                                cell.kt,
                                cell.skippedHomeroom
                              )}
                            >
                              <span
                                className={
                                  cell.skippedHomeroom > 0
                                    ? "underline decoration-dotted decoration-slate-400 underline-offset-4 cursor-help"
                                    : undefined
                                }
                              >
                                {fmtPeriods(cell.total)}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                      {data.weeks.length === 0 && (
                        <tr>
                          <td
                            colSpan={5}
                            className="px-5 py-10 text-center text-slate-400"
                          >
                            Chưa có ảnh chụp tuần nào cho {monthLabel(month)}.
                          </td>
                        </tr>
                      )}
                    </tbody>
                    {myRow && (
                      <tfoot className="bg-slate-50/80 border-t border-slate-200 text-sm">
                        <tr>
                          <td colSpan={4} className="px-5 py-2.5 text-right text-slate-600">
                            Cộng tiết dạy
                          </td>
                          <td className="px-5 py-2.5 text-right font-semibold text-slate-800">
                            {fmtPeriods(myRow.teachingTotal)}
                          </td>
                        </tr>
                        <tr>
                          <td colSpan={4} className="px-5 py-2.5 text-right text-slate-600">
                            Phụ cấp GVCN
                            {myRow.gvcnClasses > 0
                              ? ` (${myRow.gvcnClasses} lớp)`
                              : ""}
                          </td>
                          <td className="px-5 py-2.5 text-right font-semibold text-emerald-700">
                            {myRow.gvcnBonus > 0
                              ? `+${fmtPeriods(myRow.gvcnBonus)}`
                              : "0"}
                          </td>
                        </tr>
                        <tr className="border-t border-slate-200">
                          <td colSpan={4} className="px-5 py-3 text-right font-bold text-slate-800">
                            Tổng tháng
                          </td>
                          <td className="px-5 py-3 text-right font-black text-blue-600 text-base">
                            {fmtPeriods(myRow.grandTotal)}
                          </td>
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              </div>
            </>
          ) : (
            <>
              {/* Thống kê tổng quan cho TTCM / BGH */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4">
                  <p className="text-xs text-slate-500 flex items-center gap-1.5">
                    <Users size={14} className="text-blue-600" />
                    Giáo viên ({effectiveDeptFilter === "all" ? (data.scope === "school" ? "toàn trường" : `tổ ${data.me.department}`) : effectiveDeptFilter})
                  </p>
                  <p className="text-2xl font-black text-slate-800 mt-1">
                    {filteredRows.length}
                  </p>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {tableTotals.gvcnCount} GVCN
                  </p>
                </div>
                <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4">
                  <p className="text-xs text-slate-500 flex items-center gap-1.5">
                    <Calendar size={14} className="text-emerald-600" />
                    Tuần đã chụp
                  </p>
                  <p className="text-2xl font-black text-slate-800 mt-1">
                    {data.weeks.length}
                  </p>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {data.missingWeeks.length > 0
                      ? `Thiếu ${data.missingWeeks.length} tuần`
                      : "Đầy đủ tới hôm nay"}
                  </p>
                </div>
                <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4">
                  <p className="text-xs text-slate-500">Tổng tiết dạy</p>
                  <p className="text-2xl font-black text-slate-800 mt-1">
                    {fmtPeriods(tableTotals.teachingTotal)}
                  </p>
                  <p className="text-xs text-slate-400 mt-0.5">
                    +{fmtPeriods(tableTotals.gvcnBonus)} tiết GVCN
                  </p>
                </div>
                <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4">
                  <p className="text-xs text-slate-500">Tổng tiết tháng</p>
                  <p className="text-2xl font-black text-blue-600 mt-1">
                    {fmtPeriods(tableTotals.grandTotal)}
                  </p>
                  {myRow && (
                    <p className="text-xs text-slate-500 mt-0.5">
                      Của bạn: <b className="text-slate-700">{fmtPeriods(myRow.grandTotal)}</b> tiết
                    </p>
                  )}
                </div>
              </div>

              {/* Quản lý các tuần đã chụp (BGH có thể chụp lại bằng TKB hiện tại) */}
              {isManager && data.weeks.length > 0 && (
                <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-bold text-slate-800">
                      Các tuần đã chụp trong {monthLabel(month)}
                    </h2>
                    <span className="text-xs text-slate-400">
                      Chụp lại sẽ dùng TKB đang áp dụng hiện tại và ghi đè ảnh chụp cũ
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {data.weeks.map((w) => (
                      <div
                        key={w.weekStart}
                        className="inline-flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs text-slate-700"
                      >
                        <span className="font-semibold whitespace-nowrap">
                          {fmtWeekRange(w.weekStart, w.weekEnd)}
                        </span>
                        <span className="text-slate-400">·</span>
                        <span className="text-slate-500">{w.tkbName}</span>
                        <button
                          onClick={() => handleSnapshotWeek(w.weekStart, true)}
                          disabled={snappingWeek !== null}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 font-medium disabled:opacity-50"
                          title={`Chụp lại tuần ${fmtWeekRange(w.weekStart, w.weekEnd)} bằng TKB hiện tại`}
                        >
                          {snappingWeek === w.weekStart ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <Camera size={12} />
                          )}
                          Chụp lại
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Bảng tổng số tiết giáo viên */}
              <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                <div className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-100">
                  <div>
                    <h2 className="font-bold text-slate-800">
                      {data.scope === "school"
                        ? "Bảng tổng số tiết toàn trường"
                        : `Bảng tổng số tiết Tổ ${data.me.department}`}
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {filteredRows.length} giáo viên · Di chuột vào ô từng tuần để xem chi tiết tiết thường, tiết KT &amp; SHL/Chào cờ không tính
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative flex-1 sm:flex-initial">
                      <Search
                        size={15}
                        className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                      />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Tìm tên giáo viên..."
                        className="w-full sm:w-52 pl-9 pr-3 py-2 border border-slate-200 rounded-xl text-sm bg-white focus:outline-none focus:border-blue-400"
                      />
                    </div>
                    {data.scope === "school" && (
                      <select
                        value={effectiveDeptFilter}
                        onChange={(e) => setDeptFilter(e.target.value)}
                        className="border border-slate-200 rounded-xl px-3 py-2 text-sm bg-white text-slate-700"
                      >
                        <option value="all">Tất cả tổ</option>
                        {departments.map((d) => (
                          <option key={d} value={d}>
                            {d}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      onClick={exportCsv}
                      disabled={filteredRows.length === 0}
                      className="inline-flex items-center gap-2 px-3 py-2 border border-slate-200 rounded-xl text-sm bg-white hover:bg-slate-50 text-slate-700 disabled:opacity-50"
                    >
                      <Download size={16} /> CSV
                    </button>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
                      <tr>
                        <th className="text-left px-4 py-3 whitespace-nowrap">Tổ</th>
                        <th className="text-left px-4 py-3 whitespace-nowrap">Giáo viên</th>
                        {data.weeks.map((w) => (
                          <th
                            key={w.weekStart}
                            className="px-3 py-3 text-center whitespace-nowrap"
                            title={`${w.tkbName} · Chụp bởi ${w.createdBy}`}
                          >
                            <div>{fmtWeekRange(w.weekStart, w.weekEnd)}</div>
                            <div className="text-[10px] font-normal normal-case text-slate-400 truncate max-w-[110px] mx-auto">
                              {w.tkbName}
                            </div>
                          </th>
                        ))}
                        <th className="px-3 py-3 text-center whitespace-nowrap">
                          Cộng tiết dạy
                        </th>
                        <th className="px-3 py-3 text-center whitespace-nowrap">GVCN</th>
                        <th className="px-4 py-3 text-right whitespace-nowrap font-bold text-slate-700">
                          Tổng tháng
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredRows.map((t) => {
                        const wMap = weekMapOf(t);
                        return (
                          <tr
                            key={teacherRowKey(t)}
                            className="hover:bg-slate-50/60"
                          >
                            <td className="px-4 py-3 text-slate-500 whitespace-nowrap">
                              {t.department}
                            </td>
                            <td className="px-4 py-3 font-medium text-slate-800 whitespace-nowrap">
                              <div className="inline-flex items-center gap-2">
                                <span>{t.fullName}</span>
                                {t.uid === null && (
                                  <span
                                    className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200"
                                    title={`Tên trên TKB: ${t.tkbName} (chưa nối tài khoản PEM)`}
                                  >
                                    Chưa nối TK
                                  </span>
                                )}
                              </div>
                            </td>
                            {data.weeks.map((w) => {
                              const cell = wMap.get(w.weekStart) || {
                                weekStart: w.weekStart,
                                normal: 0,
                                kt: 0,
                                skippedHomeroom: 0,
                                total: 0,
                              };
                              const hasNote =
                                cell.kt > 0 || cell.skippedHomeroom > 0;
                              return (
                                <td
                                  key={w.weekStart}
                                  className="px-3 py-3 text-center whitespace-nowrap"
                                  title={weekCellTooltip(
                                    cell.normal,
                                    cell.kt,
                                    cell.skippedHomeroom
                                  )}
                                >
                                  <span
                                    className={
                                      cell.total === 0
                                        ? hasNote
                                          ? "text-slate-400 underline decoration-dotted decoration-slate-400 underline-offset-4 cursor-help"
                                          : "text-slate-300"
                                        : hasNote
                                        ? "text-slate-800 underline decoration-dotted decoration-slate-400 underline-offset-4 cursor-help"
                                        : "text-slate-700"
                                    }
                                  >
                                    {fmtPeriods(cell.total)}
                                  </span>
                                </td>
                              );
                            })}
                            <td className="px-3 py-3 text-center font-semibold text-slate-700 whitespace-nowrap">
                              {fmtPeriods(t.teachingTotal)}
                            </td>
                            <td className="px-3 py-3 text-center whitespace-nowrap">
                              {t.gvcnBonus > 0 ? (
                                <div className="inline-flex flex-col items-center leading-tight">
                                  <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md">
                                    +{fmtPeriods(t.gvcnBonus)}
                                  </span>
                                  <span className="text-[11px] text-slate-500 mt-0.5">
                                    {t.gvcnClasses} lớp
                                  </span>
                                </div>
                              ) : (
                                <span className="text-slate-300">—</span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-right font-bold text-blue-600 whitespace-nowrap">
                              {fmtPeriods(t.grandTotal)}
                            </td>
                          </tr>
                        );
                      })}
                      {filteredRows.length === 0 && (
                        <tr>
                          <td
                            colSpan={5 + data.weeks.length}
                            className="px-5 py-10 text-center text-slate-400"
                          >
                            {data.teachers.length === 0
                              ? `Chưa có dữ liệu số tiết cho ${monthLabel(month)}.`
                              : "Không tìm thấy giáo viên phù hợp với bộ lọc."}
                          </td>
                        </tr>
                      )}
                    </tbody>
                    {filteredRows.length > 0 && (
                      <tfoot className="bg-slate-50 border-t border-slate-200 font-semibold text-slate-700">
                        <tr>
                          <td colSpan={2} className="px-4 py-3 text-right whitespace-nowrap">
                            Tổng cộng ({filteredRows.length} GV)
                          </td>
                          {data.weeks.map((w) => {
                            const sum = tableTotals.byWeek.get(w.weekStart) || {
                              normal: 0,
                              kt: 0,
                              skippedHomeroom: 0,
                              total: 0,
                            };
                            return (
                              <td
                                key={w.weekStart}
                                className="px-3 py-3 text-center whitespace-nowrap"
                                title={weekCellTooltip(
                                  sum.normal,
                                  sum.kt,
                                  sum.skippedHomeroom
                                )}
                              >
                                {fmtPeriods(sum.total)}
                              </td>
                            );
                          })}
                          <td className="px-3 py-3 text-center whitespace-nowrap">
                            {fmtPeriods(tableTotals.teachingTotal)}
                          </td>
                          <td className="px-3 py-3 text-center text-emerald-700 whitespace-nowrap">
                            {tableTotals.gvcnBonus > 0
                              ? `+${fmtPeriods(tableTotals.gvcnBonus)}`
                              : "0"}
                          </td>
                          <td className="px-4 py-3 text-right font-black text-blue-700 whitespace-nowrap">
                            {fmtPeriods(tableTotals.grandTotal)}
                          </td>
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              </div>
            </>
          )}
        </>
      ) : null}
    </div>
  );
}
