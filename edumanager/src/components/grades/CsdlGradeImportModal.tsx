"use client";

import React, { useEffect, useMemo, useState } from "react";
import { ClassData } from "@/lib/services/class.service";
import {
  StudentBatchSyncCreate,
  StudentBatchSyncUpdate,
  StudentData,
  studentService,
} from "@/lib/services/student.service";
import { GradeData, gradeService } from "@/lib/services/grade.service";
import { midtermEvaluationService } from "@/lib/services/midterm-evaluation.service";
import {
  buildCsdlStudentSyncPlan,
  matchSheetToClassTarget,
  normalizeDisplayName,
  normalizeDobToVi,
  normalizeGender,
  normalizeMoetCode,
  parseCsdlExcelWorkbook,
  type ClassTargetOption,
  type ParsedCsdlSheet,
  type ParsedCsdlStudentRow,
} from "@/lib/services/csdlGradeExcel";
import {
  inspectCsdlExcelFile,
  type CsdlWorkbookInspection,
} from "@/lib/services/csdlExcelInspector";
import {
  buildTemplateStorageKey,
  saveCsdlTemplate,
} from "@/lib/services/csdlTemplateStore";
import {
  computeSemesterResult,
  detectSubjectGradeMode,
  formatGradeCellDisplay,
  getRecommendedTxCount,
  type GradeMode,
} from "@/lib/services/tt22GradeRules";
import type { UserProfile } from "@/contexts/AuthContext";
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  Layers,
  Loader2,
  ShieldCheck,
  Upload,
  X,
} from "lucide-react";
import toast from "react-hot-toast";

interface SingleModeProps {
  mode: "single";
  isOpen: boolean;
  onClose: () => void;
  classData: ClassData;
  students: StudentData[];
  subject: string;
  academicYear: string;
  semester: 1 | 2;
  gradeMode: GradeMode;
  profile: UserProfile | null;
  initialFile?: File | null;
  onTemplateSaved?: () => void;
  onOpenDetailedSync?: (file: File) => void;
  onApplyGrades: (params: {
    parsedByStudentId: Record<string, Partial<GradeData>>;
    freshStudents?: StudentData[];
    autoSave: boolean;
  }) => Promise<void> | void;
}

interface BatchModeProps {
  mode: "batch";
  isOpen: boolean;
  onClose: () => void;
  assignments: ClassTargetOption[];
  profile: UserProfile | null;
  defaultSemester?: 1 | 2;
  onBatchComplete?: () => void;
}

type CsdlGradeImportModalProps = SingleModeProps | BatchModeProps;

interface BatchQueueItem {
  id: string;
  sheet: ParsedCsdlSheet;
  formatLabel: string;
  canRoundtrip: boolean;
  enabled: boolean;
  targetAssignmentId: string;
  semester: 1 | 2;
  status: "pending" | "running" | "done" | "error";
  statusMessage?: string;
}

function buildRowPatch(
  parsed: ParsedCsdlStudentRow,
  mode: GradeMode
): Partial<GradeData> {
  return {
    gradeMode: mode,
    tx1: parsed.tx1 ?? null,
    tx2: parsed.tx2 ?? null,
    tx3: parsed.tx3 ?? null,
    tx4: parsed.tx4 ?? null,
    tx5: parsed.tx5 ?? null,
    gk: parsed.gk ?? null,
    ck: parsed.ck ?? null,
    ...(parsed.comment ? { comment: parsed.comment } : {}),
  };
}

export default function CsdlGradeImportModal(props: CsdlGradeImportModalProps) {
  const [parsing, setParsing] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Single mode states
  const [singleFile, setSingleFile] = useState<File | null>(null);
  const [singleBuffer, setSingleBuffer] = useState<ArrayBuffer | null>(null);
  const [singleInspection, setSingleInspection] =
    useState<CsdlWorkbookInspection | null>(null);
  const [singleSheets, setSingleSheets] = useState<ParsedCsdlSheet[]>([]);
  const [singleSheetIdx, setSingleSheetIdx] = useState(0);
  const [syncStudentsBeforeImport, setSyncStudentsBeforeImport] = useState(true);
  const [autoSaveAfterImport, setAutoSaveAfterImport] = useState(true);
  const [rememberTemplateOnImport, setRememberTemplateOnImport] = useState(true);

  // Batch mode states
  const [batchQueue, setBatchQueue] = useState<BatchQueueItem[]>([]);
  const [batchSyncStudents, setBatchSyncStudents] = useState(true);

  const singleInitialFile = props.mode === "single" ? props.initialFile : undefined;
  const singleClassName = props.mode === "single" ? props.classData.name : "";
  const singleSubject = props.mode === "single" ? props.subject : "";
  const singleGradeMode = props.mode === "single" ? props.gradeMode : "score";

  useEffect(() => {
    if (props.mode !== "single" || !props.isOpen || !singleInitialFile) return;
    let cancelled = false;
    singleInitialFile
      .arrayBuffer()
      .then(async (buf) => {
        if (cancelled) return;
        const parsed = parseCsdlExcelWorkbook(buf, singleInitialFile.name);
        if (parsed.length === 0) {
          toast.error("Không tìm thấy bảng điểm hoặc danh sách học sinh hợp lệ.");
          return;
        }
        const inspected = await inspectCsdlExcelFile(buf, singleInitialFile.name, {
          expectedSubject: singleSubject,
          expectedGradeMode: singleGradeMode,
          minTxRequired: getRecommendedTxCount(singleSubject),
        });
        if (cancelled) return;
        setSingleFile(singleInitialFile);
        setSingleBuffer(buf);
        setSingleInspection(inspected);
        setSingleSheets(parsed);

        const targetClassUpper = singleClassName.trim().toUpperCase();
        const matchIdx = parsed.findIndex(
          (s) => s.className && s.className.trim().toUpperCase() === targetClassUpper
        );
        setSingleSheetIdx(matchIdx >= 0 ? matchIdx : 0);
        setSyncStudentsBeforeImport(true);
      })
      .catch((err) => {
        console.error("Load initial grade Excel error:", err);
        toast.error("Lỗi đọc file Excel.");
      });
    return () => {
      cancelled = true;
    };
  }, [
    props.mode,
    props.isOpen,
    singleInitialFile,
    singleClassName,
    singleSubject,
    singleGradeMode,
  ]);

  const handleClose = () => {
    setSingleFile(null);
    setSingleBuffer(null);
    setSingleInspection(null);
    setSingleSheets([]);
    setSingleSheetIdx(0);
    setBatchQueue([]);
    setParsing(false);
    setSubmitting(false);
    props.onClose();
  };

  const handleSingleFileSelect = async (file: File) => {
    if (props.mode !== "single") return;
    setParsing(true);
    try {
      const buf = await file.arrayBuffer();
      const parsed = parseCsdlExcelWorkbook(buf, file.name);
      if (parsed.length === 0) {
        toast.error("Không tìm thấy bảng điểm hoặc danh sách học sinh hợp lệ.");
        return;
      }
      const inspected = await inspectCsdlExcelFile(buf, file.name, {
        expectedSubject: props.subject,
        expectedGradeMode: props.gradeMode,
        minTxRequired: getRecommendedTxCount(props.subject),
      });
      setSingleFile(file);
      setSingleBuffer(buf);
      setSingleInspection(inspected);
      setSingleSheets(parsed);

      const targetClassUpper = props.classData.name.trim().toUpperCase();
      const matchIdx = parsed.findIndex(
        (s) => s.className && s.className.trim().toUpperCase() === targetClassUpper
      );
      setSingleSheetIdx(matchIdx >= 0 ? matchIdx : 0);
      setSyncStudentsBeforeImport(true);
    } catch (err) {
      console.error(err);
      toast.error("Lỗi đọc file Excel.");
    } finally {
      setParsing(false);
    }
  };

  const handleBatchFilesSelect = async (files: FileList) => {
    if (props.mode !== "batch") return;
    setParsing(true);
    try {
      const nextQueue: BatchQueueItem[] = [];
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const buf = await f.arrayBuffer();
        const inspected = await inspectCsdlExcelFile(buf, f.name);
        const sheets =
          inspected.sheets.length > 0
            ? inspected.sheets.map((ins) => ({
                sheet: ins.sheet,
                formatLabel: ins.formatLabel,
                canRoundtrip: ins.canInjectForCsdlRoundtrip,
              }))
            : parseCsdlExcelWorkbook(buf, f.name).map((sh) => ({
                sheet: sh,
                formatLabel: "Bảng Excel lớp",
                canRoundtrip: false,
              }));

        sheets.forEach(({ sheet: sh, formatLabel, canRoundtrip }, sIdx) => {
          const matchedTarget = matchSheetToClassTarget(sh, props.assignments);
          nextQueue.push({
            id: `${f.name}-${sIdx}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            sheet: sh,
            formatLabel,
            canRoundtrip,
            enabled: Boolean(matchedTarget) && sh.scoreCount > 0,
            targetAssignmentId: matchedTarget?.id || "",
            semester: sh.semester || props.defaultSemester || 1,
            status: "pending",
          });
        });
      }
      if (nextQueue.length === 0) {
        toast.error("Không tìm thấy sheet bảng điểm nào trong các file đã chọn.");
      } else {
        setBatchQueue(nextQueue);
        toast.success(`Đã phân tích ${nextQueue.length} sheet bảng điểm.`);
      }
    } catch (err) {
      console.error(err);
      toast.error("Lỗi khi đọc danh sách file Excel.");
    } finally {
      setParsing(false);
    }
  };

  const activeSingleSheet =
    props.mode === "single" ? singleSheets[singleSheetIdx] || null : null;

  const singlePlan = useMemo(() => {
    if (props.mode !== "single" || !activeSingleSheet) return null;
    return buildCsdlStudentSyncPlan(activeSingleSheet.students, props.students);
  }, [props, activeSingleSheet]);

  const handleExecuteSingle = async () => {
    if (props.mode !== "single" || !activeSingleSheet || !singlePlan) return;
    setSubmitting(true);
    try {
      let currentStudents = props.students;
      let activePlan = singlePlan;

      const needStudentSync =
        syncStudentsBeforeImport &&
        (singlePlan.counts.update > 0 || singlePlan.counts.create > 0);

      if (needStudentSync && props.classData.id) {
        const updates: StudentBatchSyncUpdate[] = [];
        const creates: StudentBatchSyncCreate[] = [];

        singlePlan.items.forEach((item) => {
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
              } else if (d.field === "fullName") {
                patch.fullName = d.after;
              } else if (d.field === "dob") {
                patch.dob = d.after;
              } else if (d.field === "gender") {
                patch.gender = d.after as "Nam" | "Nữ" | "";
              }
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

        if (updates.length > 0 || creates.length > 0) {
          await studentService.batchSyncStudentsFromCsdl(props.classData.id, {
            updates,
            creates,
            deletes: [],
            syncedBy: props.profile?.email || props.profile?.id,
          });
          currentStudents = await studentService.getStudentsByClassId(
            props.classData.id
          );
          activePlan = buildCsdlStudentSyncPlan(
            activeSingleSheet.students,
            currentStudents
          );
        }
      }

      const parsedByStudentId: Record<string, Partial<GradeData>> = {};
      activePlan.items.forEach((item) => {
        if (item.existing?.id && item.action !== "ambiguous") {
          parsedByStudentId[item.existing.id] = buildRowPatch(
            item.parsed,
            props.gradeMode
          );
        }
      });

      const matchedCount = Object.keys(parsedByStudentId).length;
      if (matchedCount === 0) {
        toast.error("Không có học sinh nào khớp với danh sách lớp để nạp điểm.");
        setSubmitting(false);
        return;
      }

      const activeInspection =
        singleInspection?.sheets[singleSheetIdx] ||
        singleInspection?.sheets[0] ||
        null;

      if (
        rememberTemplateOnImport &&
        singleFile &&
        singleBuffer &&
        activeInspection?.canInjectForCsdlRoundtrip &&
        props.classData.id
      ) {
        await saveCsdlTemplate({
          key: buildTemplateStorageKey(
            props.classData.id,
            props.subject,
            props.academicYear,
            props.semester
          ),
          fileName: singleFile.name,
          savedAt: new Date().toISOString(),
          formatKind: activeInspection.formatKind,
          formatLabel: activeInspection.formatLabel,
          sheetName: activeInspection.sheet.sheetName,
          studentCount: activeInspection.sheet.students.length,
          buffer: singleBuffer,
        });
        props.onTemplateSaved?.();
      }

      await props.onApplyGrades({
        parsedByStudentId,
        freshStudents: needStudentSync ? currentStudents : undefined,
        autoSave: autoSaveAfterImport,
      });

      handleClose();
    } catch (err) {
      console.error("Import CSDL grades error:", err);
      toast.error("Lỗi khi nạp điểm từ Excel CSDL.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleExecuteBatch = async () => {
    if (props.mode !== "batch") return;
    const enabledItems = batchQueue.filter(
      (q) => q.enabled && Boolean(q.targetAssignmentId)
    );
    if (enabledItems.length === 0) {
      toast.error("Hãy chọn ít nhất 1 sheet đã ghép lớp/môn hợp lệ.");
      return;
    }

    setSubmitting(true);
    let okCount = 0;

    for (const item of enabledItems) {
      const target = props.assignments.find((a) => a.id === item.targetAssignmentId);
      if (!target) continue;

      setBatchQueue((prev) =>
        prev.map((q) =>
          q.id === item.id ? { ...q, status: "running", statusMessage: "Đang xử lý..." } : q
        )
      );

      try {
        let classStudents = await studentService.getStudentsByClassId(target.classId);
        let plan = buildCsdlStudentSyncPlan(item.sheet.students, classStudents);

        if (
          batchSyncStudents &&
          (plan.counts.update > 0 || plan.counts.create > 0)
        ) {
          const updates: StudentBatchSyncUpdate[] = [];
          const creates: StudentBatchSyncCreate[] = [];

          plan.items.forEach((pItem) => {
            if (pItem.action === "update" && pItem.existing?.id) {
              const patch: StudentBatchSyncUpdate["data"] = {};
              pItem.fieldDiffs.forEach((d) => {
                if (d.field === "studentCode") {
                  patch.studentCode = d.after;
                  if (
                    pItem.existing!.studentCode &&
                    pItem.existing!.studentCode !== d.after &&
                    !pItem.existing!.legacyStudentCode
                  ) {
                    patch.legacyStudentCode = pItem.existing!.studentCode;
                  }
                } else if (d.field === "fullName") patch.fullName = d.after;
                else if (d.field === "dob") patch.dob = d.after;
                else if (d.field === "gender") patch.gender = d.after as "Nam" | "Nữ" | "";
              });
              if (Object.keys(patch).length > 0) {
                updates.push({ id: pItem.existing.id, data: patch });
              }
            } else if (pItem.action === "create") {
              creates.push({
                studentCode:
                  normalizeMoetCode(pItem.parsed.studentCode) ||
                  `HS_${Date.now()}_${pItem.parsed.rowIndex}`,
                fullName: normalizeDisplayName(pItem.parsed.fullName),
                dob: normalizeDobToVi(pItem.parsed.dob),
                gender: normalizeGender(pItem.parsed.gender),
              });
            }
          });

          if (updates.length > 0 || creates.length > 0) {
            await studentService.batchSyncStudentsFromCsdl(target.classId, {
              updates,
              creates,
              deletes: [],
              syncedBy: props.profile?.email || props.profile?.id,
            });
            classStudents = await studentService.getStudentsByClassId(target.classId);
            plan = buildCsdlStudentSyncPlan(item.sheet.students, classStudents);
          }
        }

        const existingGrades = await gradeService.getGrades(
          target.classId,
          target.subject,
          target.academicYear,
          item.semester
        );
        const existingByStudentId = new Map<string, GradeData>();
        existingGrades.forEach((g) => existingByStudentId.set(g.studentId, g));

        const gradeMode = detectSubjectGradeMode(target.subject);
        const minTx = getRecommendedTxCount(target.subject);
        const toSave: GradeData[] = [];

        plan.items.forEach((pItem) => {
          if (!pItem.existing?.id || pItem.action === "ambiguous") return;
          const sid = pItem.existing.id;
          const prev = existingByStudentId.get(sid);
          const merged: GradeData = {
            id: prev?.id,
            studentId: sid,
            classId: target.classId,
            subject: target.subject,
            academicYear: target.academicYear,
            semester: item.semester,
            gradeMode,
            tx1: pItem.parsed.tx1 ?? null,
            tx2: pItem.parsed.tx2 ?? null,
            tx3: pItem.parsed.tx3 ?? null,
            tx4: pItem.parsed.tx4 ?? null,
            tx5: pItem.parsed.tx5 ?? null,
            gk: pItem.parsed.gk ?? null,
            ck: pItem.parsed.ck ?? null,
            comment: pItem.parsed.comment || prev?.comment || "",
          };
          const semRes = computeSemesterResult(merged, gradeMode, minTx);
          merged.average = semRes.value;
          merged.officialAverage = semRes.officialValue;
          merged.isComplete = semRes.isComplete;
          toSave.push(merged);
        });

        await gradeService.saveGradesBatch(toSave);
        try {
          await midtermEvaluationService.syncSubjectGradesToMidterm(
            target.classId,
            target.academicYear,
            item.semester,
            target.subject,
            toSave
          );
        } catch (syncErr) {
          console.warn("Midterm sync warning during batch import:", syncErr);
        }

        okCount++;
        setBatchQueue((prev) =>
          prev.map((q) =>
            q.id === item.id
              ? {
                  ...q,
                  status: "done",
                  statusMessage: `Đã lưu ${toSave.length} HS (${item.sheet.scoreCount} điểm)`,
                }
              : q
          )
        );
      } catch (err: unknown) {
        console.error("Batch import error:", err);
        const msg = err instanceof Error ? err.message : "Lỗi lưu dữ liệu";
        setBatchQueue((prev) =>
          prev.map((q) =>
            q.id === item.id
              ? { ...q, status: "error", statusMessage: msg }
              : q
          )
        );
      }
    }

    setSubmitting(false);
    if (okCount > 0) {
      toast.success(`Hoàn tất nhập điểm hàng loạt ${okCount}/${enabledItems.length} bảng điểm!`);
      props.onBatchComplete?.();
    }
  };

  if (!props.isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden text-slate-900">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-100 text-blue-700 rounded-xl">
              {props.mode === "batch" ? <Layers size={22} /> : <FileSpreadsheet size={22} />}
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-800">
                {props.mode === "batch"
                  ? "Nhập điểm & Chuẩn hóa Hàng loạt (Excel CSDL)"
                  : `Nhập điểm chuẩn CSDL — Lớp ${props.classData.name} (${props.subject})`}
              </h2>
              <p className="text-xs text-slate-500">
                Hỗ trợ file xuất từ CSDL (15 cột, 5 cột ĐĐGtx, giữ nguyên số 0 đầu) và file mẫu PEM cũ.
              </p>
            </div>
          </div>
          <button
            onClick={handleClose}
            className="p-2 hover:bg-slate-200 rounded-full text-slate-500 transition-colors"
          >
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {props.mode === "single" && (
            <>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50 p-4 rounded-xl border border-slate-200">
                <div className="flex items-center gap-3">
                  <label className="cursor-pointer inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-xl font-semibold text-sm transition-colors">
                    <Upload size={16} />
                    <span>{singleFile ? "Chọn file Excel khác" : "Chọn file Excel CSDL"}</span>
                    <input
                      type="file"
                      accept=".xlsx,.xls,.xlsm"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleSingleFileSelect(f);
                        e.target.value = "";
                      }}
                    />
                  </label>
                  {singleFile && (
                    <span className="text-sm font-semibold text-slate-700">{singleFile.name}</span>
                  )}
                </div>

                {singleSheets.length > 1 && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-slate-600">Sheet:</span>
                    <select
                      value={singleSheetIdx}
                      onChange={(e) => setSingleSheetIdx(Number(e.target.value))}
                      className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-900"
                    >
                      {singleSheets.map((sh, i) => (
                        <option key={`${sh.sheetName}-${i}`} value={i}>
                          {sh.sheetName} ({sh.students.length} HS • {sh.scoreCount} điểm)
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {parsing && (
                <div className="flex justify-center py-12 text-slate-500">
                  <Loader2 className="animate-spin mr-2 text-blue-600" />
                  <span>Đang phân tích cấu trúc Excel...</span>
                </div>
              )}

              {!parsing && !activeSingleSheet && (
                <div className="text-center py-12 border-2 border-dashed border-slate-200 rounded-2xl text-slate-500">
                  <FileSpreadsheet className="w-12 h-12 mx-auto text-slate-300 mb-2" />
                  <p className="font-semibold text-slate-700">
                    Chọn file Excel bảng điểm để xem trước &amp; nạp vào sổ điểm
                  </p>
                </div>
              )}

              {!parsing && activeSingleSheet && singlePlan && (
                <>
                  {/* Nhận diện định dạng & Khả năng nạp ngược CSDL */}
                  {(() => {
                    const sheetIns =
                      singleInspection?.sheets[singleSheetIdx] ||
                      singleInspection?.sheets[0];
                    if (!sheetIns) return null;
                    return (
                      <div
                        className={`p-3 rounded-xl border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                          sheetIns.canInjectForCsdlRoundtrip
                            ? "bg-emerald-50 border-emerald-200 text-emerald-950"
                            : "bg-slate-50 border-slate-200 text-slate-800"
                        }`}
                      >
                        <div>
                          <span className="font-bold">Định dạng nhận diện: </span>
                          <span className="px-2 py-0.5 rounded bg-white border border-slate-300 font-bold mr-2">
                            {sheetIns.formatLabel}
                          </span>
                          <span>
                            {sheetIns.canInjectForCsdlRoundtrip
                              ? "— Hỗ trợ bơm điểm từ PEM nạp ngược lại đúng file này lên CSDL."
                              : `— ${sheetIns.roundtripReason}`}
                          </span>
                        </div>
                      </div>
                    );
                  })()}

                  {/* Metadata + Warnings */}
                  <div className="flex flex-wrap gap-2 text-xs">
                    <span className="px-2.5 py-1 bg-slate-100 rounded-full font-semibold">
                      Lớp trong file: {activeSingleSheet.className || "(không rõ)"}
                    </span>
                    <span className="px-2.5 py-1 bg-slate-100 rounded-full font-semibold">
                      Môn: {activeSingleSheet.subjectName || "(không rõ)"}
                    </span>
                    <span className="px-2.5 py-1 bg-slate-100 rounded-full font-semibold">
                      Kỳ: {activeSingleSheet.semester ? `HK${activeSingleSheet.semester}` : "(không rõ)"}
                    </span>
                    <span className="px-2.5 py-1 bg-blue-50 text-blue-800 rounded-full font-bold">
                      {activeSingleSheet.students.length} HS • {activeSingleSheet.scoreCount} điểm
                    </span>
                  </div>

                  {activeSingleSheet.semester &&
                    activeSingleSheet.semester !== props.semester && (
                      <div className="bg-amber-50 border border-amber-300 text-amber-900 p-3 rounded-xl text-xs sm:text-sm flex items-start gap-2">
                        <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
                        <div>
                          File ghi nhận <strong>Học kỳ {activeSingleSheet.semester}</strong> nhưng bạn
                          đang mở <strong>Học kỳ {props.semester}</strong> trên PEM. Điểm vẫn sẽ được
                          nạp vào Học kỳ {props.semester} nếu bạn tiếp tục.
                        </div>
                      </div>
                    )}

                  {(singlePlan.counts.update > 0 ||
                    singlePlan.counts.create > 0 ||
                    singlePlan.counts.ambiguous > 0) && (
                    <div className="bg-indigo-50 border border-indigo-200 p-4 rounded-xl space-y-2">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="flex items-start gap-2 text-indigo-950 text-sm">
                          <ShieldCheck size={18} className="text-indigo-600 shrink-0 mt-0.5" />
                          <div>
                            <strong>Chuẩn hóa danh sách học sinh từ file này:</strong> phát hiện{" "}
                            <span className="font-bold">{singlePlan.counts.update}</span> HS cần chuẩn
                            hóa (Mã Bộ GD&amp;ĐT / Ngày sinh / Giới tính) và{" "}
                            <span className="font-bold">{singlePlan.counts.create}</span> HS mới.
                            {singlePlan.counts.ambiguous > 0 && (
                              <span className="text-amber-700 font-semibold">
                                {" "}
                                ({singlePlan.counts.ambiguous} HS trùng tên cần xác nhận tay).
                              </span>
                            )}
                          </div>
                        </div>
                        {singleFile && props.onOpenDetailedSync && (
                          <button
                            type="button"
                            onClick={() => props.onOpenDetailedSync!(singleFile)}
                            className="text-xs font-bold px-3 py-1.5 rounded-lg bg-white border border-indigo-300 text-indigo-700 hover:bg-indigo-100 shrink-0"
                          >
                            Xem chi tiết chuẩn hóa
                          </button>
                        )}
                      </div>
                      <label className="flex items-center gap-2 text-xs sm:text-sm font-medium text-indigo-900 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={syncStudentsBeforeImport}
                          onChange={(e) => setSyncStudentsBeforeImport(e.target.checked)}
                          className="w-4 h-4 accent-indigo-600"
                        />
                        <span>
                          Đồng thời chuẩn hóa hồ sơ &amp; thêm HS mới theo file CSDL trước khi nạp điểm
                          (bảo toàn điểm cũ, không xóa HS thừa)
                        </span>
                      </label>
                    </div>
                  )}

                  {activeSingleSheet.invalidCells.length > 0 && (
                    <div className="bg-rose-50 border border-rose-200 text-rose-800 p-3 rounded-xl text-xs">
                      <strong>Phát hiện {activeSingleSheet.invalidCells.length} ô điểm không hợp lệ</strong>{" "}
                      (đã bỏ qua):{" "}
                      {activeSingleSheet.invalidCells
                        .slice(0, 5)
                        .map((c) => `${c.fullName} [${c.field}]`)
                        .join(", ")}
                      {activeSingleSheet.invalidCells.length > 5 && "..."}
                    </div>
                  )}

                  {activeSingleSheet.duplicateNames.length > 0 && (
                    <div className="bg-amber-50 border border-amber-200 text-amber-800 p-3 rounded-xl text-xs">
                      <strong>Trùng tên trong file:</strong>{" "}
                      {activeSingleSheet.duplicateNames.join(", ")}
                    </div>
                  )}

                  {/* Preview table */}
                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <div className="overflow-x-auto max-h-[300px]">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead className="bg-slate-800 text-white sticky top-0">
                          <tr>
                            <th className="p-2 text-center w-10">STT</th>
                            <th className="p-2">Mã Bộ GD&amp;ĐT</th>
                            <th className="p-2">Họ và tên</th>
                            <th className="p-2 text-center">Trạng thái</th>
                            <th className="p-2 text-center">TX1</th>
                            <th className="p-2 text-center">TX2</th>
                            <th className="p-2 text-center">TX3</th>
                            <th className="p-2 text-center">TX4</th>
                            <th className="p-2 text-center">TX5</th>
                            <th className="p-2 text-center">GK</th>
                            <th className="p-2 text-center">CK</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {singlePlan.items.map((item, idx) => (
                            <tr key={item.key} className="hover:bg-slate-50">
                              <td className="p-2 text-center text-slate-400">{idx + 1}</td>
                              <td className="p-2 font-mono text-slate-600">
                                {item.parsed.studentCode || "-"}
                              </td>
                              <td className="p-2 font-semibold text-slate-800">
                                {item.parsed.fullName}
                              </td>
                              <td className="p-2 text-center">
                                {item.action === "ambiguous" ? (
                                  <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-bold">
                                    Trùng tên
                                  </span>
                                ) : item.action === "create" ? (
                                  <span className="px-2 py-0.5 rounded bg-purple-100 text-purple-800 font-bold">
                                    {syncStudentsBeforeImport ? "Thêm & Nạp" : "Chưa có trên PEM"}
                                  </span>
                                ) : item.action === "update" && syncStudentsBeforeImport ? (
                                  <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-800 font-bold">
                                    Chuẩn hóa &amp; Nạp
                                  </span>
                                ) : (
                                  <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-700 font-bold">
                                    Khớp
                                  </span>
                                )}
                              </td>
                              <td className="p-2 text-center font-bold">
                                {formatGradeCellDisplay(item.parsed.tx1) || "-"}
                              </td>
                              <td className="p-2 text-center font-bold">
                                {formatGradeCellDisplay(item.parsed.tx2) || "-"}
                              </td>
                              <td className="p-2 text-center font-bold">
                                {formatGradeCellDisplay(item.parsed.tx3) || "-"}
                              </td>
                              <td className="p-2 text-center font-bold">
                                {formatGradeCellDisplay(item.parsed.tx4) || "-"}
                              </td>
                              <td className="p-2 text-center font-bold">
                                {formatGradeCellDisplay(item.parsed.tx5) || "-"}
                              </td>
                              <td className="p-2 text-center font-bold text-amber-700">
                                {formatGradeCellDisplay(item.parsed.gk) || "-"}
                              </td>
                              <td className="p-2 text-center font-bold text-emerald-700">
                                {formatGradeCellDisplay(item.parsed.ck) || "-"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="flex items-center gap-2 text-sm font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoSaveAfterImport}
                        onChange={(e) => setAutoSaveAfterImport(e.target.checked)}
                        className="w-4 h-4 accent-blue-600"
                      />
                      <span>Tự động lưu ngay lên hệ thống (và đồng bộ sang Phiếu GHK) sau khi nạp</span>
                    </label>

                    {(singleInspection?.sheets[singleSheetIdx] || singleInspection?.sheets[0])
                      ?.canInjectForCsdlRoundtrip && (
                      <label className="flex items-center gap-2 text-xs sm:text-sm font-medium text-indigo-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={rememberTemplateOnImport}
                          onChange={(e) => setRememberTemplateOnImport(e.target.checked)}
                          className="w-4 h-4 accent-indigo-600"
                        />
                        <span>
                          Lưu nhớ file mẫu CSDL này trong trình duyệt để sau này bơm điểm nạp ngược
                          lên CSDL
                        </span>
                      </label>
                    )}
                  </div>
                </>
              )}
            </>
          )}

          {props.mode === "batch" && (
            <>
              <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <label className="cursor-pointer inline-flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2.5 rounded-xl font-semibold text-sm transition-colors shadow-sm">
                  <Upload size={16} />
                  <span>Chọn nhiều file Excel CSDL (hoặc file nhiều sheet)</span>
                  <input
                    type="file"
                    multiple
                    accept=".xlsx,.xls,.xlsm"
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files && e.target.files.length > 0) {
                        handleBatchFilesSelect(e.target.files);
                      }
                      e.target.value = "";
                    }}
                  />
                </label>

                <label className="flex items-center gap-2 text-xs sm:text-sm font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={batchSyncStudents}
                    onChange={(e) => setBatchSyncStudents(e.target.checked)}
                    className="w-4 h-4 accent-indigo-600"
                  />
                  <span>Tự chuẩn hóa HS CSDL từng lớp (không xóa HS thừa)</span>
                </label>
              </div>

              {parsing && (
                <div className="flex justify-center py-10 text-slate-500">
                  <Loader2 className="animate-spin mr-2 text-blue-600" />
                  <span>Đang đọc các file Excel...</span>
                </div>
              )}

              {!parsing && batchQueue.length === 0 && (
                <div className="text-center py-12 border-2 border-dashed border-slate-200 rounded-2xl text-slate-500">
                  <Layers className="w-12 h-12 mx-auto text-slate-300 mb-2" />
                  <p className="font-semibold text-slate-700">
                    Chọn 1 hoặc nhiều file Excel CSDL để ghép tự động vào các lớp bạn dạy
                  </p>
                </div>
              )}

              {!parsing && batchQueue.length > 0 && (
                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <div className="overflow-x-auto max-h-[380px]">
                    <table className="w-full text-left border-collapse text-xs sm:text-sm">
                      <thead className="bg-slate-800 text-white sticky top-0">
                        <tr>
                          <th className="p-2.5 w-10 text-center">Nhập</th>
                          <th className="p-2.5">File / Sheet nguồn</th>
                          <th className="p-2.5">Lớp &amp; Môn đích trên PEM</th>
                          <th className="p-2.5 w-24 text-center">Học kỳ</th>
                          <th className="p-2.5">Trạng thái</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {batchQueue.map((item) => (
                          <tr key={item.id} className="hover:bg-slate-50">
                            <td className="p-2.5 text-center">
                              <input
                                type="checkbox"
                                checked={item.enabled}
                                disabled={submitting}
                                onChange={(e) =>
                                  setBatchQueue((prev) =>
                                    prev.map((q) =>
                                      q.id === item.id ? { ...q, enabled: e.target.checked } : q
                                    )
                                  )
                                }
                                className="w-4 h-4 accent-blue-600"
                              />
                            </td>
                            <td className="p-2.5">
                              <div className="font-bold text-slate-800">
                                {item.sheet.fileName} — [{item.sheet.sheetName}]
                              </div>
                              <div className="text-xs text-slate-500">
                                Nhận diện: Lớp {item.sheet.className || "?"} • Môn{" "}
                                {item.sheet.subjectName || "?"} • {item.sheet.students.length} HS •{" "}
                                {item.sheet.scoreCount} điểm
                              </div>
                              <div className="mt-1 flex flex-wrap gap-1.5 text-[11px]">
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold">
                                  {item.formatLabel}
                                </span>
                                {item.canRoundtrip && (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-semibold">
                                    Nạp ngược CSDL OK
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="p-2.5">
                              <select
                                value={item.targetAssignmentId}
                                disabled={submitting}
                                onChange={(e) =>
                                  setBatchQueue((prev) =>
                                    prev.map((q) =>
                                      q.id === item.id
                                        ? {
                                            ...q,
                                            targetAssignmentId: e.target.value,
                                            enabled: Boolean(e.target.value),
                                          }
                                        : q
                                    )
                                  )
                                }
                                className="w-full p-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-900"
                              >
                                <option value="">-- Chọn lớp &amp; môn trên PEM --</option>
                                {props.assignments.map((a) => (
                                  <option key={a.id} value={a.id}>
                                    Lớp {a.className} — {a.subject} ({a.academicYear})
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="p-2.5 text-center">
                              <select
                                value={item.semester}
                                disabled={submitting}
                                onChange={(e) =>
                                  setBatchQueue((prev) =>
                                    prev.map((q) =>
                                      q.id === item.id
                                        ? { ...q, semester: Number(e.target.value) as 1 | 2 }
                                        : q
                                    )
                                  )
                                }
                                className="p-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-900 font-semibold"
                              >
                                <option value={1}>HK 1</option>
                                <option value={2}>HK 2</option>
                              </select>
                            </td>
                            <td className="p-2.5 text-xs">
                              {item.status === "pending" && (
                                <span className="text-slate-500">Chờ chạy</span>
                              )}
                              {item.status === "running" && (
                                <span className="text-blue-600 font-bold flex items-center gap-1">
                                  <Loader2 size={13} className="animate-spin" /> Đang lưu...
                                </span>
                              )}
                              {item.status === "done" && (
                                <span className="text-emerald-700 font-bold flex items-center gap-1">
                                  <CheckCircle2 size={13} /> {item.statusMessage}
                                </span>
                              )}
                              {item.status === "error" && (
                                <span className="text-red-600 font-bold">{item.statusMessage}</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex justify-end gap-3">
          <button
            onClick={handleClose}
            disabled={submitting}
            className="px-4 py-2 rounded-xl text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100"
          >
            Đóng
          </button>

          {props.mode === "single" ? (
            <button
              onClick={handleExecuteSingle}
              disabled={submitting || !activeSingleSheet}
              className="px-5 py-2 rounded-xl text-sm font-bold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 flex items-center gap-2"
            >
              {submitting && <Loader2 size={16} className="animate-spin" />}
              <span>{autoSaveAfterImport ? "Nạp & Lưu điểm" : "Nạp vào bảng"}</span>
            </button>
          ) : (
            <button
              onClick={handleExecuteBatch}
              disabled={
                submitting ||
                batchQueue.filter((q) => q.enabled && q.targetAssignmentId).length === 0
              }
              className="px-5 py-2 rounded-xl text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-2"
            >
              {submitting && <Loader2 size={16} className="animate-spin" />}
              <span>
                Nhập &amp; Lưu hàng loạt (
                {batchQueue.filter((q) => q.enabled && q.targetAssignmentId).length} lớp)
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
