"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ClassData } from "@/lib/services/class.service";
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
  type ParsedCsdlSheet,
  type StudentFieldDiff,
} from "@/lib/services/csdlGradeExcel";
import {
  inspectCsdlExcelFile,
  type CsdlWorkbookInspection,
} from "@/lib/services/csdlExcelInspector";
import { logAuditAction } from "@/lib/firebase/audit";
import type { UserProfile } from "@/contexts/AuthContext";
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  Loader2,
  ShieldCheck,
  Trash2,
  Upload,
  UserPlus,
  X,
} from "lucide-react";
import toast from "react-hot-toast";

interface CsdlStudentSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
  classData: ClassData;
  students: StudentData[];
  canDeleteMissing: boolean;
  profile: UserProfile | null;
  initialFile?: File | null;
  onSuccess: (updatedStudents: StudentData[]) => void;
}

const TIER_LABEL: Record<string, { text: string; cls: string }> = {
  code: { text: "Khớp Mã Bộ GD&ĐT", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  name_dob: { text: "Khớp Tên + Ngày sinh", cls: "bg-blue-50 text-blue-700 border-blue-200" },
  name_unique: { text: "Khớp Họ tên", cls: "bg-indigo-50 text-indigo-700 border-indigo-200" },
  ambiguous: { text: "Cần xác nhận tay", cls: "bg-amber-50 text-amber-800 border-amber-200" },
  new: { text: "Học sinh mới", cls: "bg-purple-50 text-purple-700 border-purple-200" },
};

export default function CsdlStudentSyncModal({
  isOpen,
  onClose,
  classData,
  students,
  canDeleteMissing,
  profile,
  initialFile,
  onSuccess,
}: CsdlStudentSyncModalProps) {
  const [fileName, setFileName] = useState("");
  const [inspection, setInspection] = useState<CsdlWorkbookInspection | null>(null);
  const [sheets, setSheets] = useState<ParsedCsdlSheet[]>([]);
  const [selectedSheetIdx, setSelectedSheetIdx] = useState(0);
  const [parsing, setParsing] = useState(false);
  const [applying, setApplying] = useState(false);

  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [manualBindings, setManualBindings] = useState<Record<string, string>>({});
  const [deleteExtraIds, setDeleteExtraIds] = useState<Set<string>>(new Set());

  const initSelectionForSheet = useCallback(
    (sheet: ParsedCsdlSheet | null) => {
      if (!sheet) {
        setSelectedKeys(new Set());
        setManualBindings({});
        setDeleteExtraIds(new Set());
        return;
      }
      const plan = buildCsdlStudentSyncPlan(sheet.students, students);
      const defaults = new Set<string>();
      plan.items.forEach((item) => {
        if (item.selected) defaults.add(item.key);
      });
      setSelectedKeys(defaults);
      setManualBindings({});
      setDeleteExtraIds(new Set());
    },
    [students]
  );

  const parseFile = useCallback(
    async (file: File) => {
      setParsing(true);
      try {
        const buf = await file.arrayBuffer();
        const parsed = parseCsdlExcelWorkbook(buf, file.name);
        if (parsed.length === 0) {
          toast.error("Không tìm thấy danh sách học sinh hợp lệ trong file Excel.");
          setInspection(null);
          setSheets([]);
          initSelectionForSheet(null);
          return;
        }
        const inspected = await inspectCsdlExcelFile(buf, file.name);
        setFileName(file.name);
        setInspection(inspected);
        setSheets(parsed);

        const targetUpper = classData.name.trim().toUpperCase();
        const matchedIdx = parsed.findIndex(
          (s) => s.className && s.className.trim().toUpperCase() === targetUpper
        );
        const idx = matchedIdx >= 0 ? matchedIdx : 0;
        setSelectedSheetIdx(idx);
        initSelectionForSheet(parsed[idx]);
      } catch (err) {
        console.error("Parse CSDL file error:", err);
        toast.error("Không đọc được file Excel. Vui lòng kiểm tra định dạng .xlsx/.xls.");
      } finally {
        setParsing(false);
      }
    },
    [classData.name, initSelectionForSheet]
  );

  useEffect(() => {
    if (!isOpen || !initialFile) return;
    let active = true;
    initialFile
      .arrayBuffer()
      .then(async (buf) => {
        if (!active) return;
        const parsed = parseCsdlExcelWorkbook(buf, initialFile.name);
        if (parsed.length === 0) {
          toast.error("Không tìm thấy danh sách học sinh hợp lệ trong file Excel.");
          setInspection(null);
          setSheets([]);
          initSelectionForSheet(null);
          return;
        }
        const inspected = await inspectCsdlExcelFile(buf, initialFile.name);
        if (!active) return;
        setFileName(initialFile.name);
        setInspection(inspected);
        setSheets(parsed);
        const targetUpper = classData.name.trim().toUpperCase();
        const matchedIdx = parsed.findIndex(
          (s) => s.className && s.className.trim().toUpperCase() === targetUpper
        );
        const idx = matchedIdx >= 0 ? matchedIdx : 0;
        setSelectedSheetIdx(idx);
        initSelectionForSheet(parsed[idx]);
      })
      .catch((err) => {
        console.error("Parse initial CSDL file error:", err);
        toast.error("Không đọc được file Excel.");
      });
    return () => {
      active = false;
    };
  }, [isOpen, initialFile, classData.name, initSelectionForSheet]);

  const handleCloseModal = () => {
    setSheets([]);
    setInspection(null);
    setFileName("");
    setSelectedKeys(new Set());
    setManualBindings({});
    setDeleteExtraIds(new Set());
    onClose();
  };

  const activeSheet = sheets[selectedSheetIdx] || null;
  const activeSheetInspection =
    inspection?.sheets[selectedSheetIdx] || inspection?.sheets[0] || null;

  const { activeSheetStudents, filteredByClassLabel } = useMemo(() => {
    if (!activeSheet) {
      return { activeSheetStudents: [], filteredByClassLabel: false };
    }
    if (activeSheet.hasClassColumn && activeSheet.detectedClassNames.length > 1) {
      const targetClassUpper = classData.name.trim().toUpperCase();
      const filtered = activeSheet.students.filter(
        (st) => (st.className || "").trim().toUpperCase() === targetClassUpper
      );
      if (filtered.length > 0) {
        return { activeSheetStudents: filtered, filteredByClassLabel: true };
      }
    }
    return { activeSheetStudents: activeSheet.students, filteredByClassLabel: false };
  }, [activeSheet, classData.name]);

  const basePlan = useMemo(() => {
    if (!activeSheet) return null;
    return buildCsdlStudentSyncPlan(activeSheetStudents, students);
  }, [activeSheet, activeSheetStudents, students]);

  const studentById = useMemo(() => {
    const map = new Map<string, StudentData>();
    students.forEach((s) => {
      if (s.id) map.set(s.id, s);
    });
    return map;
  }, [students]);

  const alreadyMatchedIds = useMemo(() => {
    const set = new Set<string>();
    if (!basePlan) return set;
    basePlan.items.forEach((it) => {
      if (it.existing?.id) set.add(it.existing.id);
    });
    Object.values(manualBindings).forEach((id) => {
      if (id) set.add(id);
    });
    return set;
  }, [basePlan, manualBindings]);

  const resolvedRows = useMemo(() => {
    if (!basePlan) return [];
    return basePlan.items.map((item) => {
      const boundId = manualBindings[item.key];
      const targetExisting = boundId ? studentById.get(boundId) || null : item.existing;

      let effectiveAction = item.action;
      let diffs: StudentFieldDiff[] = item.fieldDiffs;

      if (boundId && targetExisting) {
        diffs = [];
        const pCode = normalizeMoetCode(item.parsed.studentCode);
        const eCode = normalizeMoetCode(targetExisting.studentCode);
        if (pCode && pCode !== eCode) {
          diffs.push({
            field: "studentCode",
            label: "Mã định danh",
            before: eCode || "(trống)",
            after: pCode,
          });
        }
        const pName = normalizeDisplayName(item.parsed.fullName);
        const eName = normalizeDisplayName(targetExisting.fullName);
        if (pName && pName !== eName) {
          diffs.push({
            field: "fullName",
            label: "Họ và tên",
            before: eName || "(trống)",
            after: pName,
          });
        }
        const pDob = normalizeDobToVi(item.parsed.dob);
        const eDob = normalizeDobToVi(targetExisting.dob);
        if (pDob && pDob !== eDob) {
          diffs.push({
            field: "dob",
            label: "Ngày sinh",
            before: eDob || "(trống)",
            after: pDob,
          });
        }
        const pGender = normalizeGender(item.parsed.gender);
        const eGender = normalizeGender(targetExisting.gender);
        if (pGender && pGender !== eGender) {
          diffs.push({
            field: "gender",
            label: "Giới tính",
            before: eGender || "(trống)",
            after: pGender,
          });
        }
        effectiveAction = diffs.length > 0 ? "update" : "unchanged";
      }

      return {
        ...item,
        targetExisting,
        effectiveAction,
        diffs,
      };
    });
  }, [basePlan, manualBindings, studentById]);

  const toggleSelect = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleManualBind = (key: string, existingId: string) => {
    setManualBindings((prev) => {
      const next = { ...prev };
      if (!existingId) delete next[key];
      else next[key] = existingId;
      return next;
    });
    if (existingId) {
      setSelectedKeys((prev) => {
        const next = new Set(prev);
        next.add(key);
        return next;
      });
      setDeleteExtraIds((prev) => {
        if (!prev.has(existingId)) return prev;
        const next = new Set(prev);
        next.delete(existingId);
        return next;
      });
    }
  };

  const handleApply = async () => {
    if (!classData.id || !basePlan) return;
    setApplying(true);

    try {
      const updates: StudentBatchSyncUpdate[] = [];
      const creates: StudentBatchSyncCreate[] = [];
      const deletes: string[] = canDeleteMissing
        ? Array.from(deleteExtraIds).filter((id) => !alreadyMatchedIds.has(id))
        : [];

      for (const row of resolvedRows) {
        if (!selectedKeys.has(row.key)) continue;

        if (row.effectiveAction === "update" && row.targetExisting?.id) {
          const patch: StudentBatchSyncUpdate["data"] = {};
          const existing = row.targetExisting;

          row.diffs.forEach((d) => {
            if (d.field === "studentCode") {
              patch.studentCode = d.after;
              if (
                existing.studentCode &&
                existing.studentCode !== d.after &&
                !existing.legacyStudentCode
              ) {
                patch.legacyStudentCode = existing.studentCode;
              }
            } else if (d.field === "fullName") {
              patch.fullName = d.after;
            } else if (d.field === "dob") {
              patch.dob = d.after;
            } else if (d.field === "gender") {
              patch.gender = d.after as "Nam" | "Nữ" | "";
            }
          });

          if (Object.keys(patch).length > 0) {
            updates.push({ id: existing.id!, data: patch });
          }
        } else if (row.effectiveAction === "create") {
          creates.push({
            studentCode:
              normalizeMoetCode(row.parsed.studentCode) ||
              `HS_${Date.now()}_${row.parsed.rowIndex}`,
            fullName: normalizeDisplayName(row.parsed.fullName),
            dob: normalizeDobToVi(row.parsed.dob),
            gender: normalizeGender(row.parsed.gender),
          });
        }
      }

      if (updates.length === 0 && creates.length === 0 && deletes.length === 0) {
        toast("Không có thay đổi nào được chọn để áp dụng.");
        setApplying(false);
        return;
      }

      const result = await studentService.batchSyncStudentsFromCsdl(classData.id, {
        updates,
        creates,
        deletes,
        syncedBy: profile?.email || profile?.id,
      });

      if (profile?.id) {
        await logAuditAction(
          profile.id,
          profile.email || "",
          "CSDL_STUDENT_SYNC",
          `Lớp ${classData.name}: chuẩn hóa ${result.updated} HS, thêm ${result.created} HS, xóa ${result.deleted} HS từ ${fileName}`
        );
      }

      const freshStudents = await studentService.getStudentsByClassId(classData.id);
      toast.success(
        `Đã chuẩn hóa ${result.updated} HS, thêm mới ${result.created} HS${
          result.deleted > 0 ? `, xóa ${result.deleted} HS` : ""
        } (bảo toàn 100% điểm cũ)!`,
        { duration: 4500 }
      );
      onSuccess(freshStudents);
      handleCloseModal();
    } catch (err) {
      console.error("Apply CSDL student sync error:", err);
      toast.error("Lỗi khi cập nhật danh sách học sinh lên hệ thống.");
    } finally {
      setApplying(false);
    }
  };

  if (!isOpen) return null;

  const classMismatch =
    Boolean(activeSheet?.className) &&
    activeSheet!.className.trim().toUpperCase() !== classData.name.trim().toUpperCase();

  const visibleExtraOnPem = basePlan
    ? basePlan.extraOnPem.filter((s) => s.id && !alreadyMatchedIds.has(s.id))
    : [];

  const selectedUpdateCount = resolvedRows.filter(
    (r) => selectedKeys.has(r.key) && r.effectiveAction === "update" && r.diffs.length > 0
  ).length;
  const selectedCreateCount = resolvedRows.filter(
    (r) => selectedKeys.has(r.key) && r.effectiveAction === "create"
  ).length;
  const selectedDeleteCount = canDeleteMissing
    ? Array.from(deleteExtraIds).filter((id) => !alreadyMatchedIds.has(id)).length
    : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden text-slate-900">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-emerald-100 text-emerald-700 rounded-xl">
              <ShieldCheck size={22} />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-800">
                Đồng bộ &amp; Chuẩn hóa Học sinh từ file CSDL Ngành
              </h2>
              <p className="text-xs text-slate-500">
                Lớp {classData.name} ({students.length} HS hiện có trên PEM) • Năm học{" "}
                {classData.academicYear}
              </p>
            </div>
          </div>
          <button
            onClick={handleCloseModal}
            className="p-2 hover:bg-slate-200 rounded-full text-slate-500 transition-colors"
          >
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* File upload & sheet selector */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-slate-50 p-4 rounded-xl border border-slate-200">
            <div className="flex items-center gap-3">
              <label className="cursor-pointer inline-flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl font-semibold text-sm transition-colors shadow-sm">
                <Upload size={16} />
                <span>{fileName ? "Chọn file CSDL khác" : "Chọn file Excel từ CSDL"}</span>
                <input
                  type="file"
                  accept=".xlsx,.xls,.xlsm"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) parseFile(f);
                    e.target.value = "";
                  }}
                />
              </label>
              {fileName && (
                <div className="text-sm flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-slate-800 flex items-center gap-1.5">
                    <FileSpreadsheet size={15} className="text-emerald-600" />
                    {fileName}
                  </span>
                  {activeSheetInspection && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 font-bold">
                      {activeSheetInspection.formatLabel}
                    </span>
                  )}
                </div>
              )}
            </div>

            {sheets.length > 1 && (
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-slate-600">Sheet:</span>
                <select
                  value={selectedSheetIdx}
                  onChange={(e) => {
                    const idx = Number(e.target.value);
                    setSelectedSheetIdx(idx);
                    initSelectionForSheet(sheets[idx] || null);
                  }}
                  className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 font-medium"
                >
                  {sheets.map((sh, idx) => (
                    <option key={`${sh.sheetName}-${idx}`} value={idx}>
                      {sh.sheetName} ({sh.students.length} HS)
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Safety guarantee */}
          <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-4 py-3 rounded-xl text-xs sm:text-sm flex items-start gap-2.5">
            <CheckCircle2 size={18} className="text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <strong>Bảo toàn 100% điểm số &amp; phiếu đánh giá cũ:</strong> Hệ thống đối chiếu 3 tầng
              (Mã Bộ GD&amp;ĐT → Họ tên + Ngày sinh → Họ tên duy nhất) và cập nhật trực tiếp trên hồ sơ
              học sinh hiện tại (giữ nguyên ID), tuyệt đối không làm mất điểm đã nhập.
            </div>
          </div>

          {parsing && (
            <div className="flex items-center justify-center py-12 text-slate-500">
              <Loader2 className="animate-spin mr-2 text-blue-600" size={22} />
              <span>Đang đọc &amp; đối chiếu dữ liệu CSDL...</span>
            </div>
          )}

          {!parsing && !activeSheet && (
            <div className="text-center py-12 border-2 border-dashed border-slate-200 rounded-2xl text-slate-500">
              <FileSpreadsheet className="w-12 h-12 mx-auto text-slate-300 mb-3" />
              <p className="font-semibold text-slate-700">
                Chọn file mẫu nhập điểm hoặc danh sách học sinh xuất từ CSDL ngành (.xlsx)
              </p>
              <p className="text-xs mt-1">
                Hỗ trợ đầy đủ Mã định danh Bộ GD&amp;ĐT (giữ số 0 đầu), Họ và tên, Ngày sinh, Giới tính.
              </p>
            </div>
          )}

          {!parsing && activeSheet && basePlan && (
            <>
              {filteredByClassLabel && (
                <div className="bg-blue-50 border border-blue-200 text-blue-900 px-4 py-3 rounded-xl text-xs sm:text-sm">
                  <strong>Đã tự lọc từ danh sách nhiều lớp:</strong> chỉ lấy{" "}
                  <strong>{activeSheetStudents.length}</strong>/{activeSheet.students.length} học
                  sinh thuộc lớp <strong>{classData.name}</strong> theo cột Lớp trong file.
                </div>
              )}

              {!filteredByClassLabel && classMismatch && (
                <div className="bg-amber-50 border border-amber-300 text-amber-900 px-4 py-3 rounded-xl text-sm flex items-start gap-2.5">
                  <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <strong>Cảnh báo lệch tên lớp:</strong> File Excel ghi nhận lớp{" "}
                    <span className="font-bold">{activeSheet.className}</span> nhưng bạn đang mở lớp{" "}
                    <span className="font-bold">{classData.name}</span>. Hãy kiểm tra kỹ danh sách bên
                    dưới trước khi bấm áp dụng.
                  </div>
                </div>
              )}

              {/* Summary cards */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-blue-50 border border-blue-200 rounded-xl p-3">
                  <div className="text-xs text-blue-700 font-semibold">Cần chuẩn hóa</div>
                  <div className="text-2xl font-black text-blue-900 mt-0.5">
                    {basePlan.counts.update}
                  </div>
                </div>
                <div className="bg-purple-50 border border-purple-200 rounded-xl p-3">
                  <div className="text-xs text-purple-700 font-semibold">Học sinh mới</div>
                  <div className="text-2xl font-black text-purple-900 mt-0.5">
                    {basePlan.counts.create}
                  </div>
                </div>
                <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3">
                  <div className="text-xs text-emerald-700 font-semibold">Đã chuẩn khớp</div>
                  <div className="text-2xl font-black text-emerald-900 mt-0.5">
                    {basePlan.counts.unchanged}
                  </div>
                </div>
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3">
                  <div className="text-xs text-amber-700 font-semibold">
                    Cần xác nhận / Thừa PEM
                  </div>
                  <div className="text-2xl font-black text-amber-900 mt-0.5">
                    {basePlan.counts.ambiguous} / {visibleExtraOnPem.length}
                  </div>
                </div>
              </div>

              {/* Diff table */}
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="overflow-x-auto max-h-[340px]">
                  <table className="w-full text-left border-collapse text-xs sm:text-sm">
                    <thead className="bg-slate-800 text-white sticky top-0 z-10">
                      <tr>
                        <th className="p-2.5 w-10 text-center">Chọn</th>
                        <th className="p-2.5 w-12 text-center">STT</th>
                        <th className="p-2.5">Học sinh trong file CSDL</th>
                        <th className="p-2.5">Đối chiếu trên PEM</th>
                        <th className="p-2.5">Thay đổi sẽ áp dụng</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {resolvedRows.map((row, idx) => {
                        const badge =
                          TIER_LABEL[
                            row.targetExisting && manualBindings[row.key]
                              ? "name_unique"
                              : row.matchTier
                          ];
                        const canCheck =
                          row.effectiveAction === "update" || row.effectiveAction === "create";

                        const availableManualTargets = students.filter(
                          (s) =>
                            s.id &&
                            (!alreadyMatchedIds.has(s.id) || manualBindings[row.key] === s.id)
                        );

                        return (
                          <tr
                            key={row.key}
                            className={`hover:bg-slate-50 ${
                              row.effectiveAction === "ambiguous" ? "bg-amber-50/40" : ""
                            }`}
                          >
                            <td className="p-2.5 text-center">
                              <input
                                type="checkbox"
                                disabled={!canCheck}
                                checked={canCheck && selectedKeys.has(row.key)}
                                onChange={() => toggleSelect(row.key)}
                                className="w-4 h-4 accent-blue-600 cursor-pointer disabled:opacity-30"
                              />
                            </td>
                            <td className="p-2.5 text-center text-slate-500">{idx + 1}</td>
                            <td className="p-2.5">
                              <div className="font-bold text-slate-800">{row.parsed.fullName}</div>
                              <div className="text-xs text-slate-500 font-mono">
                                Mã: {row.parsed.studentCode || "(trống)"} • NS:{" "}
                                {row.parsed.dob || "-"} • GT: {row.parsed.gender || "-"}
                              </div>
                            </td>
                            <td className="p-2.5">
                              <span
                                className={`inline-block text-[11px] font-bold px-2 py-0.5 rounded-full border mb-1 ${badge.cls}`}
                              >
                                {badge.text}
                              </span>
                              {row.targetExisting ? (
                                <div className="text-xs text-slate-700">
                                  <span className="font-semibold">{row.targetExisting.fullName}</span>{" "}
                                  <span className="font-mono text-slate-500">
                                    ({row.targetExisting.studentCode || "chưa có mã"})
                                  </span>
                                </div>
                              ) : null}

                              {(row.action === "ambiguous" || row.action === "create") &&
                                availableManualTargets.length > 0 && (
                                  <select
                                    value={manualBindings[row.key] || ""}
                                    onChange={(e) => handleManualBind(row.key, e.target.value)}
                                    className="mt-1 w-full max-w-[230px] text-xs p-1 border border-amber-300 rounded bg-white text-slate-900"
                                  >
                                    <option value="">
                                      {row.action === "ambiguous"
                                        ? "-- Chọn HS PEM để gộp --"
                                        : "-- Gộp vào HS cũ (nếu có) --"}
                                    </option>
                                    {availableManualTargets.map((cand) => (
                                      <option key={cand.id} value={cand.id}>
                                        {cand.fullName} ({cand.studentCode || "chưa mã"} •{" "}
                                        {cand.dob || "chưa NS"})
                                      </option>
                                    ))}
                                  </select>
                                )}
                            </td>
                            <td className="p-2.5">
                              {row.effectiveAction === "unchanged" && (
                                <span className="text-xs text-emerald-700 font-semibold">
                                  Đã chuẩn khớp
                                </span>
                              )}
                              {row.effectiveAction === "create" && (
                                <span className="inline-flex items-center gap-1 text-xs text-purple-700 font-semibold">
                                  <UserPlus size={13} /> Tạo hồ sơ HS mới trên PEM
                                </span>
                              )}
                              {row.effectiveAction === "ambiguous" && (
                                <span className="text-xs text-amber-800 font-semibold">
                                  Trùng tên — hãy chọn HS tương ứng ở cột bên trái
                                </span>
                              )}
                              {row.effectiveAction === "update" && (
                                <div className="space-y-1">
                                  {row.diffs.map((d) => (
                                    <div key={d.field} className="text-xs">
                                      <span className="font-semibold text-slate-600">{d.label}: </span>
                                      <span className="line-through text-slate-400">{d.before}</span>
                                      <span className="mx-1 text-slate-400">→</span>
                                      <span className="font-bold text-blue-700">{d.after}</span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Extra students on PEM */}
              {visibleExtraOnPem.length > 0 && (
                <div className="border border-slate-200 rounded-xl p-4 bg-slate-50">
                  <div className="flex items-center justify-between mb-2">
                    <h4 className="font-bold text-sm text-slate-800 flex items-center gap-2">
                      <Trash2 size={15} className="text-slate-500" />
                      Học sinh chỉ có trên PEM (không có trong file CSDL):{" "}
                      {visibleExtraOnPem.length}
                    </h4>
                    {!canDeleteMissing && (
                      <span className="text-xs text-slate-500 italic">
                        GVBM không có quyền xóa HS thừa (chỉ GVCN/BGH/Admin xóa tại Quản lý lớp).
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {visibleExtraOnPem.map((extra) => {
                      const checked = deleteExtraIds.has(extra.id!);
                      return (
                        <label
                          key={extra.id}
                          className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs ${
                            checked
                              ? "bg-red-50 border-red-300 text-red-800"
                              : "bg-white border-slate-200 text-slate-700"
                          }`}
                        >
                          {canDeleteMissing && (
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                setDeleteExtraIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(extra.id!)) next.delete(extra.id!);
                                  else next.add(extra.id!);
                                  return next;
                                });
                              }}
                              className="accent-red-600"
                            />
                          )}
                          <span>
                            {extra.fullName} ({extra.studentCode || "chưa mã"})
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-slate-600">
            Sẽ áp dụng:{" "}
            <strong className="text-blue-700">{selectedUpdateCount} chuẩn hóa</strong>,{" "}
            <strong className="text-purple-700">{selectedCreateCount} thêm mới</strong>
            {selectedDeleteCount > 0 && (
              <>
                , <strong className="text-red-600">{selectedDeleteCount} xóa</strong>
              </>
            )}
          </div>
          <div className="flex justify-end gap-3">
            <button
              onClick={handleCloseModal}
              disabled={applying}
              className="px-4 py-2 rounded-xl text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100"
            >
              Đóng
            </button>
            <button
              onClick={handleApply}
              disabled={
                applying ||
                !activeSheet ||
                (selectedUpdateCount === 0 &&
                  selectedCreateCount === 0 &&
                  selectedDeleteCount === 0)
              }
              className="px-5 py-2 rounded-xl text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-2 shadow-sm"
            >
              {applying ? <Loader2 size={16} className="animate-spin" /> : <ShieldCheck size={16} />}
              <span>Áp dụng chuẩn hóa CSDL</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
