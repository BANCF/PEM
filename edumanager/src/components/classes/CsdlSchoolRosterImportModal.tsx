"use client";

import React, { useMemo, useState } from "react";
import { ClassData, classService } from "@/lib/services/class.service";
import {
  StudentBatchSyncCreate,
  StudentBatchSyncUpdate,
  StudentData,
  studentService,
} from "@/lib/services/student.service";
import {
  buildCsdlStudentSyncPlan,
  normalizeDisplayName,
  normalizeDobToVi,
  normalizeGender,
  normalizeMoetCode,
  parseCsdlExcelWorkbook,
  type CsdlStudentSyncPlan,
  type ParsedCsdlStudentRow,
} from "@/lib/services/csdlGradeExcel";
import {
  inspectCsdlExcelFile,
  type CsdlWorkbookInspection,
} from "@/lib/services/csdlExcelInspector";
import { logAuditAction } from "@/lib/firebase/audit";
import type { UserProfile } from "@/contexts/AuthContext";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
  Loader2,
  ShieldCheck,
  Upload,
  X,
} from "lucide-react";
import toast from "react-hot-toast";

interface CsdlSchoolRosterImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  existingClasses: ClassData[];
  profile: UserProfile | null;
  onSuccess: () => void;
}

interface SchoolClassGroup {
  id: string;
  className: string;
  grade: string;
  existingClass: ClassData | null;
  rows: ParsedCsdlStudentRow[];
  plan: CsdlStudentSyncPlan;
  selected: boolean;
  expanded: boolean;
  status: "pending" | "running" | "done" | "error";
  statusMessage?: string;
}

function getDefaultAcademicYear(existingClasses: ClassData[]): string {
  const counts = new Map<string, number>();
  existingClasses.forEach((c) => {
    const y = String(c.academicYear || "").trim();
    if (y) counts.set(y, (counts.get(y) || 0) + 1);
  });
  let topYear = "";
  let topCount = 0;
  counts.forEach((cnt, y) => {
    if (cnt > topCount) {
      topCount = cnt;
      topYear = y;
    }
  });
  if (topYear) return topYear;

  const today = new Date();
  const y = today.getFullYear();
  return today.getMonth() > 5 ? `${y}-${y + 1}` : `${y - 1}-${y}`;
}

function deriveGradeFromClassName(className: string): string {
  const m = className.trim().match(/^(\d{1,2})/);
  if (m && m[1]) {
    const num = Number(m[1]);
    if (num >= 1 && num <= 12) return String(num);
  }
  return "6";
}

function findMatchingExistingClass(
  className: string,
  targetYear: string,
  existingClasses: ClassData[]
): ClassData | null {
  const normName = className.trim().toUpperCase();
  const normYear = targetYear.trim();

  const exactYearMatch = existingClasses.find(
    (c) =>
      c.name.trim().toUpperCase() === normName &&
      (!normYear || c.academicYear.trim() === normYear)
  );
  if (exactYearMatch) return exactYearMatch;

  const sameNameAnyYear = existingClasses.filter(
    (c) => c.name.trim().toUpperCase() === normName
  );
  if (sameNameAnyYear.length === 1 && !normYear) {
    return sameNameAnyYear[0];
  }
  return null;
}

export default function CsdlSchoolRosterImportModal({
  isOpen,
  onClose,
  existingClasses,
  profile,
  onSuccess,
}: CsdlSchoolRosterImportModalProps) {
  const [fileName, setFileName] = useState("");
  const [rawBuffer, setRawBuffer] = useState<ArrayBuffer | null>(null);
  const [inspection, setInspection] = useState<CsdlWorkbookInspection | null>(null);
  const [academicYear, setAcademicYear] = useState(() =>
    getDefaultAcademicYear(existingClasses)
  );
  const [groups, setGroups] = useState<SchoolClassGroup[]>([]);
  const [parsing, setParsing] = useState(false);
  const [executing, setExecuting] = useState(false);

  const buildGroupsFromBuffer = async (
    buf: ArrayBuffer,
    name: string,
    yearOverride?: string
  ) => {
    setParsing(true);
    try {
      const inspected = await inspectCsdlExcelFile(buf, name);
      const parsedSheets = parseCsdlExcelWorkbook(buf, name);

      if (parsedSheets.length === 0) {
        toast.error("Không tìm thấy danh sách học sinh hợp lệ trong file Excel.");
        setInspection(null);
        setGroups([]);
        return;
      }

      const detectedYear =
        yearOverride ??
        (parsedSheets.find((s) => s.academicYear)?.academicYear ||
          getDefaultAcademicYear(existingClasses));
      setAcademicYear(detectedYear);
      setInspection(inspected);

      // Gom học sinh theo Lớp (hỗ trợ cả 1 sheet có cột Lớp lẫn file nhiều sheet mỗi sheet 1 lớp)
      const byClass = new Map<string, ParsedCsdlStudentRow[]>();
      parsedSheets.forEach((sh) => {
        if (sh.hasClassColumn) {
          sh.students.forEach((st) => {
            const clsKey = (st.className || sh.className || sh.sheetName || "CHUA_RO_LOP")
              .trim()
              .toUpperCase();
            const list = byClass.get(clsKey) || [];
            list.push(st);
            byClass.set(clsKey, list);
          });
        } else {
          const clsKey = (sh.className || sh.sheetName || "CHUA_RO_LOP")
            .trim()
            .toUpperCase();
          const list = byClass.get(clsKey) || [];
          list.push(...sh.students);
          byClass.set(clsKey, list);
        }
      });

      const classEntries = Array.from(byClass.entries()).sort((a, b) =>
        a[0].localeCompare(b[0], "vi")
      );

      // Fetch danh sách học sinh hiện tại cho các lớp đã tồn tại
      const matchedClasses = classEntries.map(([clsName]) =>
        findMatchingExistingClass(clsName, detectedYear, existingClasses)
      );

      const studentsByClassId = new Map<string, StudentData[]>();
      await Promise.all(
        matchedClasses.map(async (cls) => {
          if (!cls?.id || studentsByClassId.has(cls.id)) return;
          const list = await studentService.getStudentsByClassId(cls.id);
          studentsByClassId.set(cls.id, list);
        })
      );

      const builtGroups: SchoolClassGroup[] = classEntries.map(([clsName, rows], idx) => {
        const existingCls = matchedClasses[idx];
        const existingStds = existingCls?.id
          ? studentsByClassId.get(existingCls.id) || []
          : [];
        const plan = buildCsdlStudentSyncPlan(rows, existingStds);

        return {
          id: `${clsName}-${idx}`,
          className: clsName,
          grade: existingCls?.grade || deriveGradeFromClassName(clsName),
          existingClass: existingCls,
          rows,
          plan,
          selected: true,
          expanded: false,
          status: "pending",
        };
      });

      setGroups(builtGroups);
      toast.success(
        `Đã đọc ${rowsCount(builtGroups)} học sinh thuộc ${builtGroups.length} lớp từ ${name}.`
      );
    } catch (err) {
      console.error("Parse school roster error:", err);
      toast.error("Lỗi khi phân tích file danh sách học sinh CSDL.");
    } finally {
      setParsing(false);
    }
  };

  function rowsCount(items: SchoolClassGroup[]): number {
    return items.reduce((s, g) => s + g.rows.length, 0);
  }

  const handleFileSelect = async (file: File) => {
    const buf = await file.arrayBuffer();
    setFileName(file.name);
    setRawBuffer(buf);
    await buildGroupsFromBuffer(buf, file.name);
  };

  const handleRecomputeWithYear = async () => {
    if (!rawBuffer || !fileName) return;
    await buildGroupsFromBuffer(rawBuffer, fileName, academicYear);
  };

  const handleClose = () => {
    setFileName("");
    setRawBuffer(null);
    setInspection(null);
    setGroups([]);
    setParsing(false);
    setExecuting(false);
    onClose();
  };

  const totals = useMemo(() => {
    const selected = groups.filter((g) => g.selected);
    let newClasses = 0;
    let existingUpdated = 0;
    let totalUpdates = 0;
    let totalCreates = 0;
    let totalUnchanged = 0;
    let totalAmbiguous = 0;

    selected.forEach((g) => {
      if (!g.existingClass) newClasses++;
      else if (g.plan.counts.update > 0 || g.plan.counts.create > 0) existingUpdated++;
      totalUpdates += g.plan.counts.update;
      totalCreates += g.plan.counts.create;
      totalUnchanged += g.plan.counts.unchanged;
      totalAmbiguous += g.plan.counts.ambiguous;
    });

    return {
      selectedCount: selected.length,
      newClasses,
      existingUpdated,
      totalUpdates,
      totalCreates,
      totalUnchanged,
      totalAmbiguous,
    };
  }, [groups]);

  const handleExecute = async () => {
    const selectedGroups = groups.filter((g) => g.selected);
    if (selectedGroups.length === 0) {
      toast.error("Hãy chọn ít nhất 1 lớp để đồng bộ.");
      return;
    }
    if (!academicYear.trim()) {
      toast.error("Vui lòng nhập Năm học (VD: 2025-2026).");
      return;
    }

    setExecuting(true);
    let createdClassCount = 0;
    let totalStudentUpdated = 0;
    let totalStudentCreated = 0;
    let errorCount = 0;

    for (const grp of selectedGroups) {
      setGroups((prev) =>
        prev.map((g) =>
          g.id === grp.id ? { ...g, status: "running", statusMessage: "Đang xử lý..." } : g
        )
      );

      try {
        let targetClassId = grp.existingClass?.id || "";
        if (!targetClassId) {
          targetClassId = await classService.createClass({
            name: grp.className,
            grade: grp.grade || deriveGradeFromClassName(grp.className),
            academicYear: academicYear.trim(),
          });
          createdClassCount++;
        }

        const updates: StudentBatchSyncUpdate[] = [];
        const creates: StudentBatchSyncCreate[] = [];

        grp.plan.items.forEach((item) => {
          if (item.action === "update" && item.existing?.id) {
            const patch: StudentBatchSyncUpdate["data"] = {};
            item.fieldDiffs.forEach((d) => {
              if (d.field === "studentCode") {
                patch.studentCode = d.after;
                if (
                  item.existing!.studentCode &&
                  item.existing!.studentCode !== d.after &&
                  !item.existing!.legacyStudentCode
                ) {
                  patch.legacyStudentCode = item.existing!.studentCode;
                }
              } else if (d.field === "fullName") patch.fullName = d.after;
              else if (d.field === "dob") patch.dob = d.after;
              else if (d.field === "gender") patch.gender = d.after as "Nam" | "Nữ" | "";
            });
            if (Object.keys(patch).length > 0) {
              updates.push({ id: item.existing.id, data: patch });
            }
          } else if (item.action === "create") {
            creates.push({
              studentCode:
                normalizeMoetCode(item.parsed.studentCode) ||
                `HS_${Date.now()}_${item.parsed.rowIndex}`,
              fullName: normalizeDisplayName(item.parsed.fullName),
              dob: normalizeDobToVi(item.parsed.dob),
              gender: normalizeGender(item.parsed.gender),
            });
          }
        });

        let updatedN = 0;
        let createdN = 0;
        if (updates.length > 0 || creates.length > 0) {
          const res = await studentService.batchSyncStudentsFromCsdl(targetClassId, {
            updates,
            creates,
            deletes: [],
            syncedBy: profile?.email || profile?.id,
          });
          updatedN = res.updated;
          createdN = res.created;
          totalStudentUpdated += updatedN;
          totalStudentCreated += createdN;
        }

        const msg = grp.existingClass
          ? `Chuẩn hóa ${updatedN} HS, thêm ${createdN} HS`
          : `Tạo lớp mới & thêm ${createdN} HS`;

        setGroups((prev) =>
          prev.map((g) =>
            g.id === grp.id ? { ...g, status: "done", statusMessage: msg } : g
          )
        );
      } catch (err: unknown) {
        errorCount++;
        const msg = err instanceof Error ? err.message : "Lỗi đồng bộ lớp";
        setGroups((prev) =>
          prev.map((g) =>
            g.id === grp.id ? { ...g, status: "error", statusMessage: msg } : g
          )
        );
      }
    }

    if (profile?.id) {
      await logAuditAction(
        profile.id,
        profile.email || "",
        "CSDL_SCHOOL_ROSTER_SYNC",
        `Đồng bộ toàn trường từ ${fileName} (${academicYear}): tạo ${createdClassCount} lớp, chuẩn hóa ${totalStudentUpdated} HS, thêm ${totalStudentCreated} HS`
      );
    }

    setExecuting(false);
    if (errorCount === 0) {
      toast.success(
        `Hoàn tất: tạo ${createdClassCount} lớp mới, chuẩn hóa ${totalStudentUpdated} HS, thêm ${totalStudentCreated} HS!`,
        { duration: 5000 }
      );
      onSuccess();
    } else {
      toast.error(`Hoàn tất nhưng có ${errorCount} lớp gặp lỗi. Kiểm tra bảng bên dưới.`);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden text-slate-900">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-teal-100 text-teal-700 rounded-xl">
              <Building2 size={22} />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-800">
                Nhập &amp; Chuẩn hóa Học sinh Toàn trường từ Excel CSDL
              </h2>
              <p className="text-xs text-slate-500">
                Hỗ trợ file xuất 1 sheet có cột Lớp hoặc file nhiều sheet từ CSDL Ngành — tự tách
                lớp, tạo lớp mới và chuẩn hóa Mã Bộ GD&amp;ĐT hàng loạt.
              </p>
            </div>
          </div>
          <button
            onClick={handleClose}
            disabled={executing}
            className="p-2 hover:bg-slate-200 rounded-full text-slate-500 transition-colors"
          >
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <label className="cursor-pointer inline-flex items-center gap-2 bg-teal-600 hover:bg-teal-700 text-white px-4 py-2 rounded-xl font-bold text-sm shadow-sm transition-colors">
                <Upload size={16} />
                <span>{fileName ? "Chọn file Excel CSDL khác" : "Chọn file DS học sinh CSDL"}</span>
                <input
                  type="file"
                  accept=".xlsx,.xls,.xlsm"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleFileSelect(f);
                    e.target.value = "";
                  }}
                />
              </label>

              {fileName && (
                <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm">
                  <span className="font-semibold text-slate-800 flex items-center gap-1.5">
                    <FileSpreadsheet size={15} className="text-teal-600" />
                    {fileName}
                  </span>
                  {inspection && (
                    <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 font-bold text-xs">
                      {inspection.primaryFormatLabel}
                    </span>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-slate-600">Năm học đích:</span>
              <input
                type="text"
                value={academicYear}
                disabled={executing}
                onChange={(e) => setAcademicYear(e.target.value)}
                placeholder="VD: 2025-2026"
                className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 w-32 font-semibold"
              />
              {rawBuffer && (
                <button
                  type="button"
                  onClick={handleRecomputeWithYear}
                  disabled={executing || parsing}
                  className="px-3 py-1.5 text-xs font-bold rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-slate-700"
                >
                  Đối chiếu lại
                </button>
              )}
            </div>
          </div>

          <div className="bg-emerald-50 border border-emerald-200 text-emerald-950 px-4 py-3 rounded-xl text-xs sm:text-sm flex items-start gap-2">
            <ShieldCheck size={18} className="text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <strong>An toàn tuyệt đối cho điểm đã nhập:</strong> Các lớp đã có trên PEM sẽ được
              đối chiếu 3 tầng theo Mã Bộ GD&amp;ĐT / Tên + Ngày sinh để cập nhật giữ nguyên ID học
              sinh, tuyệt đối không xóa học sinh thừa. Trường hợp trùng tên mơ hồ sẽ được bỏ qua
              để xử lý tay ở chi tiết lớp.
            </div>
          </div>

          {parsing && (
            <div className="flex items-center justify-center py-12 text-slate-500">
              <Loader2 className="animate-spin mr-2 text-teal-600" size={22} />
              <span>Đang đọc danh sách học sinh toàn trường &amp; đối chiếu các lớp...</span>
            </div>
          )}

          {!parsing && groups.length === 0 && (
            <div className="text-center py-12 border-2 border-dashed border-slate-200 rounded-2xl text-slate-500">
              <Building2 className="w-12 h-12 mx-auto text-slate-300 mb-2" />
              <p className="font-semibold text-slate-700">
                Chọn file Excel Danh sách học sinh xuất từ CSDL Ngành
              </p>
              <p className="text-xs mt-1">
                Hỗ trợ tối đa 3.000 học sinh / sheet, tự nhận diện cột <code>Lớp</code> hoặc mỗi
                sheet một lớp.
              </p>
            </div>
          )}

          {!parsing && groups.length > 0 && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <div className="text-xs text-slate-600 font-semibold">Lớp chọn đồng bộ</div>
                  <div className="text-2xl font-black text-slate-900 mt-0.5">
                    {totals.selectedCount}/{groups.length}
                  </div>
                </div>
                <div className="bg-purple-50 border border-purple-200 rounded-xl p-3">
                  <div className="text-xs text-purple-700 font-semibold">Lớp sẽ tạo mới</div>
                  <div className="text-2xl font-black text-purple-900 mt-0.5">
                    {totals.newClasses}
                  </div>
                </div>
                <div className="bg-blue-50 border border-blue-200 rounded-xl p-3">
                  <div className="text-xs text-blue-700 font-semibold">HS chuẩn hóa</div>
                  <div className="text-2xl font-black text-blue-900 mt-0.5">
                    {totals.totalUpdates}
                  </div>
                </div>
                <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3">
                  <div className="text-xs text-emerald-700 font-semibold">HS thêm mới</div>
                  <div className="text-2xl font-black text-emerald-900 mt-0.5">
                    {totals.totalCreates}
                  </div>
                </div>
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3">
                  <div className="text-xs text-amber-700 font-semibold">Trùng tên (bỏ qua)</div>
                  <div className="text-2xl font-black text-amber-900 mt-0.5">
                    {totals.totalAmbiguous}
                  </div>
                </div>
              </div>

              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="overflow-x-auto max-h-[380px]">
                  <table className="w-full text-left border-collapse text-xs sm:text-sm">
                    <thead className="bg-slate-800 text-white sticky top-0 z-10">
                      <tr>
                        <th className="p-2.5 w-10 text-center">Chọn</th>
                        <th className="p-2.5">Lớp</th>
                        <th className="p-2.5 w-24">Khối</th>
                        <th className="p-2.5 text-center">Sĩ số file</th>
                        <th className="p-2.5">Trạng thái lớp trên PEM</th>
                        <th className="p-2.5">Chi tiết HS (Mới / Sửa / Khớp / Mơ hồ)</th>
                        <th className="p-2.5">Kết quả</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {groups.map((grp) => (
                        <React.Fragment key={grp.id}>
                          <tr className="hover:bg-slate-50">
                            <td className="p-2.5 text-center">
                              <input
                                type="checkbox"
                                checked={grp.selected}
                                disabled={executing}
                                onChange={(e) =>
                                  setGroups((prev) =>
                                    prev.map((g) =>
                                      g.id === grp.id
                                        ? { ...g, selected: e.target.checked }
                                        : g
                                    )
                                  )
                                }
                                className="w-4 h-4 accent-teal-600"
                              />
                            </td>
                            <td className="p-2.5 font-bold text-slate-900">
                              <button
                                type="button"
                                onClick={() =>
                                  setGroups((prev) =>
                                    prev.map((g) =>
                                      g.id === grp.id ? { ...g, expanded: !g.expanded } : g
                                    )
                                  )
                                }
                                className="inline-flex items-center gap-1 hover:text-teal-700"
                              >
                                {grp.expanded ? (
                                  <ChevronUp size={14} />
                                ) : (
                                  <ChevronDown size={14} />
                                )}
                                <span>{grp.className}</span>
                              </button>
                            </td>
                            <td className="p-2.5">
                              {grp.existingClass ? (
                                <span className="text-slate-700 font-medium">
                                  Khối {grp.existingClass.grade}
                                </span>
                              ) : (
                                <select
                                  value={grp.grade}
                                  disabled={executing}
                                  onChange={(e) =>
                                    setGroups((prev) =>
                                      prev.map((g) =>
                                        g.id === grp.id ? { ...g, grade: e.target.value } : g
                                      )
                                    )
                                  }
                                  className="px-2 py-1 text-xs border border-slate-300 rounded bg-white text-slate-900"
                                >
                                  {["TTH", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"].map(
                                    (gr) => (
                                      <option key={gr} value={gr}>
                                        Khối {gr}
                                      </option>
                                    )
                                  )}
                                </select>
                              )}
                            </td>
                            <td className="p-2.5 text-center font-bold text-slate-800">
                              {grp.rows.length}
                            </td>
                            <td className="p-2.5">
                              {grp.existingClass ? (
                                <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 text-xs font-bold">
                                  Đã có ({grp.existingClass.academicYear})
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 border border-purple-200 text-xs font-bold">
                                  Tạo lớp mới ({academicYear})
                                </span>
                              )}
                            </td>
                            <td className="p-2.5 text-xs">
                              <span className="text-emerald-700 font-bold">
                                +{grp.plan.counts.create} mới
                              </span>{" "}
                              •{" "}
                              <span className="text-blue-700 font-bold">
                                {grp.plan.counts.update} sửa
                              </span>{" "}
                              •{" "}
                              <span className="text-slate-600">
                                {grp.plan.counts.unchanged} khớp
                              </span>
                              {grp.plan.counts.ambiguous > 0 && (
                                <span className="text-amber-700 font-bold">
                                  {" "}
                                  • {grp.plan.counts.ambiguous} trùng tên
                                </span>
                              )}
                            </td>
                            <td className="p-2.5 text-xs">
                              {grp.status === "pending" && (
                                <span className="text-slate-400">Chờ chạy</span>
                              )}
                              {grp.status === "running" && (
                                <span className="text-blue-600 font-bold flex items-center gap-1">
                                  <Loader2 size={13} className="animate-spin" /> Đang xử lý...
                                </span>
                              )}
                              {grp.status === "done" && (
                                <span className="text-emerald-700 font-bold flex items-center gap-1">
                                  <CheckCircle2 size={13} /> {grp.statusMessage}
                                </span>
                              )}
                              {grp.status === "error" && (
                                <span className="text-rose-600 font-bold flex items-center gap-1">
                                  <AlertTriangle size={13} /> {grp.statusMessage}
                                </span>
                              )}
                            </td>
                          </tr>
                          {grp.expanded && (
                            <tr className="bg-slate-50/70">
                              <td colSpan={7} className="p-3">
                                <div className="max-h-40 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-1.5 text-xs">
                                  {grp.plan.items.slice(0, 60).map((it) => (
                                    <div
                                      key={it.key}
                                      className="bg-white border border-slate-200 rounded px-2 py-1 flex items-center justify-between gap-2"
                                    >
                                      <span className="truncate font-medium text-slate-800">
                                        {it.parsed.fullName} ({it.parsed.studentCode || "-"})
                                      </span>
                                      <span
                                        className={`shrink-0 font-bold text-[10px] px-1.5 py-0.5 rounded ${
                                          it.action === "create"
                                            ? "bg-purple-100 text-purple-800"
                                            : it.action === "update"
                                            ? "bg-blue-100 text-blue-800"
                                            : it.action === "ambiguous"
                                            ? "bg-amber-100 text-amber-800"
                                            : "bg-emerald-100 text-emerald-800"
                                        }`}
                                      >
                                        {it.action === "create"
                                          ? "Mới"
                                          : it.action === "update"
                                          ? "Sửa"
                                          : it.action === "ambiguous"
                                          ? "Trùng"
                                          : "Khớp"}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex justify-end gap-3">
          <button
            onClick={handleClose}
            disabled={executing}
            className="px-4 py-2 rounded-xl text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100"
          >
            Đóng
          </button>
          <button
            onClick={handleExecute}
            disabled={executing || parsing || totals.selectedCount === 0}
            className="px-5 py-2 rounded-xl text-sm font-bold text-white bg-teal-600 hover:bg-teal-700 disabled:opacity-50 flex items-center gap-2 shadow-sm"
          >
            {executing ? (
              <Loader2 size={16} className="animate-spin" />
            ) : (
              <Building2 size={16} />
            )}
            <span>Đồng bộ {totals.selectedCount} lớp đã chọn</span>
          </button>
        </div>
      </div>
    </div>
  );
}
