"use client";

import React, { useState, useEffect, use, useMemo, useRef, useCallback } from "react";
import ProtectedRoute from "@/components/ProtectedRoute";
import { studentService, StudentData } from "@/lib/services/student.service";
import { classService, ClassData } from "@/lib/services/class.service";
import { gradeService, GradeData } from "@/lib/services/grade.service";
import { assignmentService, ClassAssignmentData } from "@/lib/services/assignment.service";
import MonthlyEvaluationsTab from "@/components/classes/MonthlyEvaluationsTab";
import EarlyEvaluationsTab from "@/components/classes/EarlyEvaluationsTab";
import MidtermEvaluationsTab from "@/components/classes/MidtermEvaluationsTab";
import CsdlStudentSyncModal from "@/components/grades/CsdlStudentSyncModal";
import CsdlGradeImportModal from "@/components/grades/CsdlGradeImportModal";
import CsdlTemplateRoundtripModal from "@/components/grades/CsdlTemplateRoundtripModal";
import ClasshubGradeSyncScaffoldModal from "@/components/grades/ClasshubGradeSyncScaffoldModal";
import { midtermEvaluationService } from "@/lib/services/midterm-evaluation.service";
import {
  normalizeDobToVi,
  normalizeGender,
  summarizeRosterHealth,
  isOfficialMoetCode,
} from "@/lib/services/csdlGradeExcel";
import { validatePemGradebookForCsdl } from "@/lib/services/csdlExcelInspector";
import { getCsdlTemplate } from "@/lib/services/csdlTemplateStore";
import {
  computeSemesterResult,
  computeSubjectStats,
  computeYearResultDetailed,
  detectSubjectGradeMode,
  formatGradeCellDisplay,
  getRecommendedTxCount,
  isNumericGrade,
  parseGradeCellInput,
  type GradeCellValue,
  type GradeMode,
} from "@/lib/services/tt22GradeRules";
import type { CsdlGradebookExportRequest } from "@/lib/services/csdlGradeExport.server";
import { useAuth } from "@/contexts/AuthContext";
import { useSearchParams, useRouter } from "next/navigation";
import {
  Loader2,
  ArrowLeft,
  Save,
  Upload,
  Download,
  Calculator,
  Printer,
  ShieldCheck,
  CloudUpload,
  Search,
  ChevronDown,
  AlertTriangle,
  Eye,
  EyeOff,
  FileCheck2,
} from "lucide-react";
import toast from "react-hot-toast";
import Link from "next/link";

type TxField = "tx1" | "tx2" | "tx3" | "tx4" | "tx5";
const TX_FIELDS: TxField[] = ["tx1", "tx2", "tx3", "tx4", "tx5"];

function createEmptyGradeRecord(
  studentId: string,
  classId: string,
  subject: string,
  academicYear: string,
  semester: number,
  gradeMode: GradeMode
): GradeData {
  return {
    studentId,
    classId,
    subject,
    academicYear,
    semester,
    gradeMode,
    tx1: null,
    tx2: null,
    tx3: null,
    tx4: null,
    tx5: null,
    gk: null,
    ck: null,
    average: null,
    comment: "",
  };
}

function getResultBadgeClass(val: GradeCellValue, mode: GradeMode): string {
  if (val === null || val === undefined) return "text-slate-300";
  if (mode === "comment") {
    if (val === "Đ" || val === "M") return "text-emerald-700 bg-emerald-100";
    if (val === "CĐ") return "text-red-700 bg-red-100";
    return "text-slate-600";
  }
  if (!isNumericGrade(val)) return "text-slate-600";
  if (val >= 8.0) return "text-blue-700 bg-blue-100";
  if (val >= 6.5) return "text-emerald-700 bg-emerald-100";
  if (val >= 5.0) return "text-amber-700 bg-amber-100";
  return "text-red-700 bg-red-100";
}

export default function GradeInputPage({
  params,
}: {
  params: Promise<{ classId: string }>;
}) {
  const resolvedParams = use(params);
  const classId = resolvedParams.classId;
  const searchParams = useSearchParams();
  const router = useRouter();
  const { profile, user } = useAuth();

  const subject = searchParams.get("subject") || "";
  const academicYear = searchParams.get("academicYear") || "";

  const [classData, setClassData] = useState<ClassData | null>(null);
  const [students, setStudents] = useState<StudentData[]>([]);
  const [grades, setGrades] = useState<Record<string, Record<number, GradeData>>>({});
  const [semester, setSemester] = useState<1 | 2>(1);
  const [gradeMode, setGradeMode] = useState<GradeMode>(() =>
    detectSubjectGradeMode(subject)
  );
  const [visibleTxCount, setVisibleTxCount] = useState<number>(() =>
    getRecommendedTxCount(subject)
  );
  const [showBioCols, setShowBioCols] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [dirtyStudentIds, setDirtyStudentIds] = useState<Set<string>>(new Set());
  const [editingCell, setEditingCell] = useState<{ key: string; text: string } | null>(
    null
  );

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);

  const [activeTab, setActiveTab] = useState<
    "grades" | "evaluations" | "early-evaluations" | "midterm-evaluations"
  >("grades");
  const [assignments, setAssignments] = useState<ClassAssignmentData[]>([]);

  // Modals
  const [isSyncStudentsOpen, setIsSyncStudentsOpen] = useState(false);
  const [syncInitialFile, setSyncInitialFile] = useState<File | null>(null);
  const [isImportGradesOpen, setIsImportGradesOpen] = useState(false);
  const [importInitialFile, setImportInitialFile] = useState<File | null>(null);
  const [isRoundtripModalOpen, setIsRoundtripModalOpen] = useState(false);
  const [hasCachedCsdlTemplate, setHasCachedCsdlTemplate] = useState(false);
  const [isClasshubModalOpen, setIsClasshubModalOpen] = useState(false);

  const tableRef = useRef<HTMLTableElement>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  const isAdminOrBGH =
    profile?.role === "ADMIN" ||
    profile?.role === "SUPER_ADMIN" ||
    profile?.role === "BGH";
  const isGVCN = assignments.some(
    (a) => a.teacherId === profile?.id && (a.role === "GVCN" || a.role === "PCN")
  );
  const canDeleteMissingStudents = isAdminOrBGH || isGVCN;
  const minTxRequired = useMemo(() => getRecommendedTxCount(subject), [subject]);

  const buildGradeMapFromRecords = useCallback(
    (
      stds: StudentData[],
      records: GradeData[],
      defaultMode: GradeMode
    ): {
      map: Record<string, Record<number, GradeData>>;
      maxTxUsed: number;
      detectedModeFromData: GradeMode | null;
    } => {
      const gradeMap: Record<string, Record<number, GradeData>> = {};
      let maxTxUsed = 0;
      let hasCommentToken = false;

      stds.forEach((std) => {
        if (!std.id) return;
        gradeMap[std.id] = {
          1: createEmptyGradeRecord(
            std.id,
            classId,
            subject,
            academicYear,
            1,
            defaultMode
          ),
          2: createEmptyGradeRecord(
            std.id,
            classId,
            subject,
            academicYear,
            2,
            defaultMode
          ),
        };
      });

      records.forEach((g) => {
        if (!g.studentId || !gradeMap[g.studentId]) return;
        const normalized: GradeData = {
          ...createEmptyGradeRecord(
            g.studentId,
            classId,
            subject,
            academicYear,
            g.semester,
            g.gradeMode || defaultMode
          ),
          ...g,
        };
        gradeMap[g.studentId][g.semester] = normalized;

        TX_FIELDS.forEach((f, idx) => {
          const val = normalized[f];
          if (val !== null && val !== undefined && String(val).trim() !== "") {
            maxTxUsed = Math.max(maxTxUsed, idx + 1);
          }
          if (val === "Đ" || val === "CĐ" || val === "M") hasCommentToken = true;
        });
        if (
          normalized.gk === "Đ" ||
          normalized.gk === "CĐ" ||
          normalized.gk === "M" ||
          normalized.ck === "Đ" ||
          normalized.ck === "CĐ" ||
          normalized.ck === "M"
        ) {
          hasCommentToken = true;
        }
      });

      return {
        map: gradeMap,
        maxTxUsed,
        detectedModeFromData: hasCommentToken ? "comment" : null,
      };
    },
    [classId, subject, academicYear]
  );

  const loadGrades = useCallback(
    async (stds: StudentData[]) => {
      const allGrades = await gradeService.getAllSemesterGrades(
        classId,
        subject,
        academicYear
      );
      const baseMode = detectSubjectGradeMode(subject);
      const built = buildGradeMapFromRecords(stds, allGrades, baseMode);
      const effectiveMode = built.detectedModeFromData || baseMode;
      setGradeMode(effectiveMode);
      setVisibleTxCount((prev) =>
        Math.min(5, Math.max(2, prev, getRecommendedTxCount(subject), built.maxTxUsed))
      );
      setGrades(built.map);
      setDirtyStudentIds(new Set());
    },
    [classId, subject, academicYear, buildGradeMapFromRecords]
  );

  useEffect(() => {
    if (!subject || !academicYear) {
      toast.error("Thiếu thông tin môn học hoặc năm học.");
      router.push("/dashboard/grades");
      return;
    }

    const fetchData = async () => {
      try {
        setLoading(true);
        const cls = await classService.getClassById(classId);
        if (!cls) throw new Error("Không tìm thấy lớp.");
        setClassData(cls);

        const [stds, assigns] = await Promise.all([
          studentService.getStudentsByClassId(classId),
          assignmentService.getAssignmentsByClassId(classId),
        ]);
        setStudents(stds);
        setAssignments(assigns);

        await loadGrades(stds);
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : "Lỗi tải dữ liệu";
        toast.error(msg);
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, [classId, subject, academicYear, router, loadGrades]);

  // Kiểm tra file mẫu CSDL đã nhớ trong trình duyệt (IndexedDB)
  useEffect(() => {
    if (!classId || !subject || !academicYear) return;
    let cancelled = false;
    getCsdlTemplate(classId, subject, academicYear, semester)
      .then((rec) => {
        if (!cancelled) setHasCachedCsdlTemplate(Boolean(rec));
      })
      .catch(() => {
        if (!cancelled) setHasCachedCsdlTemplate(false);
      });
    return () => {
      cancelled = true;
    };
  }, [classId, subject, academicYear, semester]);

  // Warn before leaving if unsaved changes exist
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (dirtyStudentIds.size > 0) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirtyStudentIds.size]);

  // Close export dropdown on outside click
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (
        exportMenuRef.current &&
        !exportMenuRef.current.contains(e.target as Node)
      ) {
        setShowExportMenu(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const markDirty = (studentId: string) => {
    setDirtyStudentIds((prev) => {
      if (prev.has(studentId)) return prev;
      const next = new Set(prev);
      next.add(studentId);
      return next;
    });
  };

  const applyParsedCellValue = (
    studentId: string,
    field: TxField | "gk" | "ck",
    value: GradeCellValue
  ) => {
    setGrades((prev) => {
      const currentSem =
        prev[studentId]?.[semester] ||
        createEmptyGradeRecord(
          studentId,
          classId,
          subject,
          academicYear,
          semester,
          gradeMode
        );
      const updated: GradeData = {
        ...currentSem,
        gradeMode,
        [field]: value,
      };
      const semRes = computeSemesterResult(updated, gradeMode, minTxRequired);
      updated.average = semRes.value;
      updated.officialAverage = semRes.officialValue;
      updated.isComplete = semRes.isComplete;

      return {
        ...prev,
        [studentId]: {
          ...prev[studentId],
          [semester]: updated,
        },
      };
    });
    markDirty(studentId);
  };

  const handleCommentChange = (studentId: string, value: string) => {
    setGrades((prev) => {
      const currentSem =
        prev[studentId]?.[semester] ||
        createEmptyGradeRecord(
          studentId,
          classId,
          subject,
          academicYear,
          semester,
          gradeMode
        );
      const updated: GradeData = { ...currentSem, comment: value };
      return {
        ...prev,
        [studentId]: {
          ...prev[studentId],
          [semester]: updated,
        },
      };
    });
    markDirty(studentId);
  };

  const persistGrades = async (
    targetMap: Record<string, Record<number, GradeData>>,
    targetStudents: StudentData[],
    semToSave: 1 | 2
  ) => {
    setSaving(true);
    try {
      const gradesToSave = targetStudents
        .map((s) => targetMap[s.id!]?.[semToSave])
        .filter(Boolean) as GradeData[];

      await gradeService.saveGradesBatch(gradesToSave);

      let syncedMidtermCount = 0;
      try {
        syncedMidtermCount =
          await midtermEvaluationService.syncSubjectGradesToMidterm(
            classId,
            academicYear,
            semToSave,
            subject,
            gradesToSave
          );
      } catch (syncErr) {
        console.warn("Lỗi tự động đồng bộ sang phiếu báo điểm GHK:", syncErr);
      }

      if (syncedMidtermCount > 0) {
        toast.success(
          "Đã lưu bảng điểm chuẩn CSDL & đồng bộ sang Phiếu báo điểm giữa kỳ!"
        );
      } else {
        toast.success("Đã lưu bảng điểm thành công!");
      }

      await loadGrades(targetStudents);
    } catch (error) {
      toast.error("Lỗi khi lưu bảng điểm");
      console.error(error);
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    await persistGrades(grades, students, semester);
  };

  const filteredStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return students;
    return students.filter(
      (s) =>
        s.fullName.toLowerCase().includes(q) ||
        (s.studentCode || "").toLowerCase().includes(q)
    );
  }, [students, searchQuery]);

  const activeTxFields = useMemo(
    () => TX_FIELDS.slice(0, visibleTxCount),
    [visibleTxCount]
  );

  const editableFields = useMemo<Array<TxField | "gk" | "ck" | "comment">>(
    () => [...activeTxFields, "gk", "ck", "comment"],
    [activeTxFields]
  );

  const focusCellAt = (rowIdx: number, colIdx: number) => {
    if (
      rowIdx < 0 ||
      rowIdx >= filteredStudents.length ||
      colIdx < 0 ||
      colIdx >= editableFields.length
    ) {
      return;
    }
    const el = tableRef.current?.querySelector(
      `[data-grid-row="${rowIdx}"][data-grid-col="${colIdx}"]`
    ) as HTMLInputElement | null;
    if (el) {
      el.focus();
      el.select();
    }
  };

  const handleGridKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    rowIdx: number,
    colIdx: number,
    studentId: string,
    field: TxField | "gk" | "ck" | "comment"
  ) => {
    // Phím tắt nhanh cho chế độ Nhận xét Đ / CĐ / M
    if (
      gradeMode === "comment" &&
      field !== "comment" &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey
    ) {
      const k = e.key.toLowerCase();
      if (k === "d" || k === "đ") {
        e.preventDefault();
        const key = `${studentId}_${semester}_${field}`;
        applyParsedCellValue(studentId, field, "Đ");
        setEditingCell({ key, text: "Đ" });
        return;
      }
      if (k === "c") {
        e.preventDefault();
        const key = `${studentId}_${semester}_${field}`;
        applyParsedCellValue(studentId, field, "CĐ");
        setEditingCell({ key, text: "CĐ" });
        return;
      }
      if (k === "m") {
        e.preventDefault();
        const key = `${studentId}_${semester}_${field}`;
        applyParsedCellValue(studentId, field, "M");
        setEditingCell({ key, text: "M" });
        return;
      }
    }

    if (e.key === "Enter") {
      e.preventDefault();
      focusCellAt(rowIdx + (e.shiftKey ? -1 : 1), colIdx);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      focusCellAt(rowIdx + 1, colIdx);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusCellAt(rowIdx - 1, colIdx);
    } else if (e.key === "ArrowRight") {
      const inp = e.currentTarget;
      const allSelected =
        inp.selectionStart === 0 && inp.selectionEnd === inp.value.length;
      if (allSelected || inp.selectionStart === inp.value.length) {
        e.preventDefault();
        focusCellAt(rowIdx, colIdx + 1);
      }
    } else if (e.key === "ArrowLeft") {
      const inp = e.currentTarget;
      const allSelected =
        inp.selectionStart === 0 && inp.selectionEnd === inp.value.length;
      if (allSelected || inp.selectionStart === 0) {
        e.preventDefault();
        focusCellAt(rowIdx, colIdx - 1);
      }
    }
  };

  const handleGridPaste = (
    e: React.ClipboardEvent<HTMLInputElement>,
    startRowIdx: number,
    startColIdx: number
  ) => {
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    const hasGridDelimiter = text.includes("\t") || text.includes("\n");
    if (!hasGridDelimiter) return;

    e.preventDefault();
    const rawLines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    if (rawLines.length > 1 && rawLines[rawLines.length - 1] === "") {
      rawLines.pop();
    }

    let appliedCount = 0;
    let invalidCount = 0;
    const touchedIds = new Set<string>();

    setGrades((prev) => {
      const next = { ...prev };

      rawLines.forEach((line, rOffset) => {
        const targetRowIdx = startRowIdx + rOffset;
        if (targetRowIdx >= filteredStudents.length) return;
        const std = filteredStudents[targetRowIdx];
        if (!std?.id) return;

        const cols = line.split("\t");
        const baseRecord =
          next[std.id]?.[semester] ||
          createEmptyGradeRecord(
            std.id,
            classId,
            subject,
            academicYear,
            semester,
            gradeMode
          );
        const updated: GradeData = { ...baseRecord, gradeMode };

        cols.forEach((rawCell, cOffset) => {
          const targetColIdx = startColIdx + cOffset;
          if (targetColIdx >= editableFields.length) return;
          const field = editableFields[targetColIdx];

          if (field === "comment") {
            updated.comment = rawCell.trim();
            appliedCount++;
          } else {
            const parsed = parseGradeCellInput(rawCell, gradeMode);
            if (parsed.ok) {
              updated[field] = parsed.value;
              appliedCount++;
            } else {
              invalidCount++;
            }
          }
        });

        const semRes = computeSemesterResult(updated, gradeMode, minTxRequired);
        updated.average = semRes.value;
        updated.officialAverage = semRes.officialValue;
        updated.isComplete = semRes.isComplete;
        next[std.id] = {
          ...next[std.id],
          [semester]: updated,
        };
        touchedIds.add(std.id);
      });

      return next;
    });

    setEditingCell(null);
    if (touchedIds.size > 0) {
      setDirtyStudentIds((prev) => {
        const next = new Set(prev);
        touchedIds.forEach((id) => next.add(id));
        return next;
      });
    }

    if (invalidCount > 0) {
      toast.error(
        `Đã dán ${appliedCount} ô; bỏ qua ${invalidCount} ô không đúng định dạng.`
      );
    } else if (appliedCount > 0) {
      toast.success(`Đã dán nhanh ${appliedCount} ô từ Excel!`);
    }
  };

  const resolveSemesterDisplay = useCallback(
    (g: GradeData | undefined) => {
      if (!g) {
        return {
          res: computeSemesterResult({}, gradeMode, minTxRequired),
          official: null as GradeCellValue,
          provisional: null as GradeCellValue,
          isProvisional: false,
        };
      }
      const hasComponents = [
        g.tx1,
        g.tx2,
        g.tx3,
        g.tx4,
        g.tx5,
        g.gk,
        g.ck,
      ].some((v) => v != null && String(v) !== "");

      if (!hasComponents && g.average != null) {
        return {
          res: computeSemesterResult(g, gradeMode, minTxRequired),
          official: g.officialAverage ?? g.average,
          provisional: g.average,
          isProvisional: false,
        };
      }

      const res = computeSemesterResult(g, gradeMode, minTxRequired);
      return {
        res,
        official: res.officialValue,
        provisional: res.provisionalValue,
        isProvisional: res.isProvisional,
      };
    },
    [gradeMode, minTxRequired]
  );

  const handleExportCsdl = async (options: {
    isTemplate: boolean;
    includeCommentCol: boolean;
    hideUnusedTxCols: boolean;
  }) => {
    setShowExportMenu(false);
    if (!user) {
      toast.error("Vui lòng đăng nhập lại để xuất Excel.");
      return;
    }

    if (!options.isTemplate && dirtyStudentIds.size > 0) {
      await persistGrades(grades, students, semester);
    }

    setExporting(true);
    const toastId = toast.loading("Đang tạo file Excel chuẩn CSDL...");
    try {
      const token = await user.getIdToken();
      const payload: CsdlGradebookExportRequest = {
        type: "gradebook",
        sheets: [
          {
            sheetName: `${classData?.name || "Lop"} ${subject}`,
            className: classData?.name || "",
            subject,
            teacherName: profile?.fullName || "",
            academicYear,
            semester,
            gradeMode,
            minTxRequired,
            onlyOfficialAverage: !options.isTemplate,
            includeFormulas: !options.isTemplate,
            includeCommentCol: options.includeCommentCol,
            hideUnusedTxCols: options.hideUnusedTxCols,
            visibleTxCount,
            isTemplate: options.isTemplate,
            rows: students.map((std) => {
              const hk1 = grades[std.id!]?.[1];
              const hk2 = grades[std.id!]?.[2];
              const cur = grades[std.id!]?.[semester];
              const hk1Disp = resolveSemesterDisplay(hk1);
              const hk2Disp = resolveSemesterDisplay(hk2);
              const cnDetailed = computeYearResultDetailed(
                hk1Disp.official,
                hk2Disp.official,
                gradeMode
              );

              return {
                studentCode: std.studentCode || "",
                fullName: std.fullName,
                dob: normalizeDobToVi(std.dob) || std.dob || "",
                gender: normalizeGender(std.gender) || "",
                tx1: cur?.tx1 ?? null,
                tx2: cur?.tx2 ?? null,
                tx3: cur?.tx3 ?? null,
                tx4: cur?.tx4 ?? null,
                tx5: cur?.tx5 ?? null,
                gk: cur?.gk ?? null,
                ck: cur?.ck ?? null,
                hk1Avg: hk1Disp.official,
                hk2Avg: hk2Disp.official,
                cnAvg: cnDetailed.officialValue,
                comment: cur?.comment || "",
              };
            }),
          },
        ],
      };

      const res = await fetch("/api/grades/export-csdl", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        throw new Error(errJson?.message || "Lỗi xuất Excel CSDL");
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = options.isTemplate
        ? `Mau_Nhap_Diem_CSDL_${classData?.name}_${subject}_HK${semester}.xlsx`
        : `Bang_Diem_CSDL_${classData?.name}_${subject}_HK${semester}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success("Đã tải xuống file Excel chuẩn CSDL!", { id: toastId });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Không thể xuất file Excel CSDL";
      toast.error(msg, {
        id: toastId,
      });
    } finally {
      setExporting(false);
    }
  };

  const handlePrintGradebook = async () => {
    if (dirtyStudentIds.size > 0) {
      await persistGrades(grades, students, semester);
    }
    const url = `/dashboard/print/gradebook?classId=${classId}&subject=${encodeURIComponent(
      subject
    )}&academicYear=${encodeURIComponent(
      academicYear
    )}&semester=${semester}&txCols=${visibleTxCount}`;
    window.open(url, "_blank");
  };

  const rosterHealth = useMemo(() => summarizeRosterHealth(students), [students]);

  const subjectStats = useMemo(() => {
    const entries = students.map((std) => {
      const g = grades[std.id!]?.[semester];
      if (!g) return { value: null, isComplete: false };
      return computeSemesterResult(g, gradeMode, minTxRequired);
    });
    return computeSubjectStats(entries, gradeMode);
  }, [students, grades, semester, gradeMode, minTxRequired]);

  const currentSemesterFlatGrades = useMemo(() => {
    const out: Record<string, GradeData> = {};
    students.forEach((s) => {
      if (s.id && grades[s.id]?.[semester]) {
        out[s.id] = grades[s.id][semester];
      }
    });
    return out;
  }, [students, grades, semester]);

  const pemPreflight = useMemo(
    () =>
      validatePemGradebookForCsdl({
        students,
        gradesByStudentId: currentSemesterFlatGrades,
        semester,
        gradeMode,
        minTxRequired,
      }),
    [students, currentSemesterFlatGrades, semester, gradeMode, minTxRequired]
  );

  if (loading) {
    return (
      <div className="flex justify-center items-center h-screen">
        <Loader2 className="animate-spin text-blue-500 w-10 h-10" />
      </div>
    );
  }

  return (
    <ProtectedRoute
      allowedRoles={["ADMIN", "SUPER_ADMIN", "BGH", "TEACHER", "TTCM", "TPCM"]}
    >
      <div className="p-4 lg:p-6 max-w-7xl mx-auto animate-in fade-in slide-in-from-bottom-4 duration-500">
        {/* Header */}
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 mb-6">
          <div>
            <div className="flex items-center gap-3 mb-1.5">
              <Link
                href="/dashboard/grades"
                className="p-2 bg-slate-200 hover:bg-slate-300 rounded-full transition-colors text-slate-600"
              >
                <ArrowLeft size={18} />
              </Link>
              <h1 className="text-2xl lg:text-3xl font-bold text-slate-800">
                Sổ điểm môn {subject}
              </h1>
              <span
                className={`text-xs font-bold px-2.5 py-1 rounded-full ${
                  gradeMode === "comment"
                    ? "bg-purple-100 text-purple-700"
                    : "bg-blue-100 text-blue-700"
                }`}
              >
                {gradeMode === "comment" ? "Nhận xét (Đ/CĐ)" : "Tính điểm (TT22)"}
              </span>
            </div>
            <p className="text-slate-500 ml-12 text-sm">
              Lớp {classData?.name} • Năm học: {academicYear} • Sĩ số:{" "}
              {students.length} HS
              {dirtyStudentIds.size > 0 && (
                <span className="ml-2 text-amber-600 font-bold">
                  • Có {dirtyStudentIds.size} học sinh chưa lưu
                </span>
              )}
            </p>
          </div>

          {activeTab === "grades" && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="bg-slate-100 p-1 rounded-xl flex">
                <button
                  onClick={() => setSemester(1)}
                  className={`px-3.5 py-1.5 text-sm font-semibold rounded-lg transition-all ${
                    semester === 1
                      ? "bg-white shadow-sm text-blue-600"
                      : "text-slate-500 hover:text-slate-700"
                  }`}
                >
                  Học kỳ 1
                </button>
                <button
                  onClick={() => setSemester(2)}
                  className={`px-3.5 py-1.5 text-sm font-semibold rounded-lg transition-all ${
                    semester === 2
                      ? "bg-white shadow-sm text-blue-600"
                      : "text-slate-500 hover:text-slate-700"
                  }`}
                >
                  Học kỳ 2
                </button>
              </div>

              <button
                onClick={() => {
                  setSyncInitialFile(null);
                  setIsSyncStudentsOpen(true);
                }}
                className="flex items-center gap-1.5 bg-teal-50 text-teal-700 hover:bg-teal-100 border border-teal-200 px-3.5 py-2 rounded-xl text-sm font-bold transition-colors"
                title="Đối chiếu & chuẩn hóa Mã Bộ GD&ĐT, Ngày sinh, Giới tính từ file CSDL"
              >
                <ShieldCheck size={17} />
                <span>Chuẩn hóa HS (CSDL)</span>
              </button>

              <button
                onClick={() => {
                  setImportInitialFile(null);
                  setIsImportGradesOpen(true);
                }}
                className="flex items-center gap-1.5 bg-emerald-100 text-emerald-800 hover:bg-emerald-200 px-3.5 py-2 rounded-xl text-sm font-bold transition-colors"
              >
                <Upload size={17} />
                <span>Nhập Excel (CSDL)</span>
              </button>

              <button
                onClick={() => setIsRoundtripModalOpen(true)}
                className={`relative flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-bold border transition-colors ${
                  hasCachedCsdlTemplate
                    ? "bg-indigo-600 text-white border-indigo-600 hover:bg-indigo-700"
                    : "bg-indigo-50 text-indigo-800 border-indigo-200 hover:bg-indigo-100"
                }`}
                title="Kiểm tra file Excel lớp (xem đọc được dạng nào) và bơm điểm nạp ngược file mẫu CSDL"
              >
                <FileCheck2 size={17} />
                <span>Chuẩn CSDL &amp; Nạp ngược</span>
                {hasCachedCsdlTemplate ? (
                  <span className="w-2 h-2 rounded-full bg-emerald-300" title="Đã nhớ file mẫu CSDL" />
                ) : pemPreflight.stats.validMoetCodes < students.length ? (
                  <span className="px-1.5 py-0.5 text-[10px] rounded-full bg-amber-200 text-amber-900">
                    {students.length - pemPreflight.stats.validMoetCodes}
                  </span>
                ) : null}
              </button>

              <div className="relative" ref={exportMenuRef}>
                <button
                  onClick={() => setShowExportMenu((v) => !v)}
                  disabled={exporting}
                  className="flex items-center gap-1.5 bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200 px-3.5 py-2 rounded-xl text-sm font-bold transition-colors disabled:opacity-50"
                >
                  {exporting ? (
                    <Loader2 size={17} className="animate-spin" />
                  ) : (
                    <Download size={17} />
                  )}
                  <span>Xuất Excel CSDL</span>
                  <ChevronDown size={15} />
                </button>
                {showExportMenu && (
                  <div className="absolute right-0 mt-1.5 w-72 bg-white rounded-xl shadow-xl border border-slate-200 py-1.5 z-40 text-sm">
                    <button
                      onClick={() => {
                        setShowExportMenu(false);
                        setIsRoundtripModalOpen(true);
                      }}
                      className="w-full text-left px-4 py-2 hover:bg-indigo-50 font-bold text-indigo-700"
                    >
                      Bơm điểm vào file mẫu CSDL gốc (Nạp ngược)
                    </button>
                    <div className="my-1 border-t border-slate-100" />
                    <button
                      onClick={() =>
                        handleExportCsdl({
                          isTemplate: false,
                          includeCommentCol: false,
                          hideUnusedTxCols: true,
                        })
                      }
                      className="w-full text-left px-4 py-2 hover:bg-slate-50 font-semibold text-slate-800"
                    >
                      Xuất Bảng điểm chuẩn CSDL (15 cột + công thức)
                    </button>
                    <button
                      onClick={() =>
                        handleExportCsdl({
                          isTemplate: false,
                          includeCommentCol: true,
                          hideUnusedTxCols: false,
                        })
                      }
                      className="w-full text-left px-4 py-2 hover:bg-slate-50 font-semibold text-slate-800"
                    >
                      Xuất Bảng điểm CSDL (Kèm Nhận xét)
                    </button>
                    <div className="my-1 border-t border-slate-100" />
                    <button
                      onClick={() =>
                        handleExportCsdl({
                          isTemplate: true,
                          includeCommentCol: false,
                          hideUnusedTxCols: false,
                        })
                      }
                      className="w-full text-left px-4 py-2 hover:bg-slate-50 font-semibold text-slate-600"
                    >
                      Tải Mẫu Nhập điểm CSDL (Trống)
                    </button>
                  </div>
                )}
              </div>

              <button
                onClick={handlePrintGradebook}
                disabled={saving}
                className="flex items-center gap-1.5 bg-purple-50 text-purple-700 hover:bg-purple-100 border border-purple-200 px-3.5 py-2 rounded-xl text-sm font-bold transition-colors"
              >
                <Printer size={17} />
                <span className="hidden sm:inline">In Sổ điểm</span>
              </button>

              <button
                onClick={() => setIsClasshubModalOpen(true)}
                className="flex items-center gap-1.5 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200 px-3.5 py-2 rounded-xl text-sm font-bold transition-colors"
                title="Chuẩn bị đồng bộ điểm lên ClassHub (Pha 2)"
              >
                <CloudUpload size={17} />
                <span className="hidden sm:inline">ClassHub</span>
              </button>

              <button
                onClick={handleSave}
                disabled={saving}
                className={`flex items-center gap-2 px-5 py-2 rounded-xl font-bold text-sm transition-colors text-white shadow-sm ${
                  dirtyStudentIds.size > 0
                    ? "bg-amber-600 hover:bg-amber-700"
                    : "bg-blue-600 hover:bg-blue-700"
                } disabled:opacity-60`}
              >
                {saving ? (
                  <Loader2 className="animate-spin" size={17} />
                ) : (
                  <Save size={17} />
                )}
                <span>
                  {dirtyStudentIds.size > 0
                    ? `Lưu điểm (${dirtyStudentIds.size})`
                    : "Lưu điểm"}
                </span>
              </button>
            </div>
          )}
        </div>

        {/* Tabs */}
        <div className="flex overflow-x-auto border-b border-gray-200 mb-6">
          <button
            onClick={() => setActiveTab("grades")}
            className={`px-6 py-3 font-medium text-sm whitespace-nowrap transition-colors border-b-2 ${
              activeTab === "grades"
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300"
            }`}
          >
            Nhập điểm &amp; Sổ điểm CSDL ({subject})
          </button>
          <button
            onClick={() => setActiveTab("evaluations")}
            className={`px-6 py-3 font-medium text-sm whitespace-nowrap transition-colors border-b-2 ${
              activeTab === "evaluations"
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300"
            }`}
          >
            Đánh giá hằng tháng
          </button>
          <button
            onClick={() => setActiveTab("early-evaluations")}
            className={`px-6 py-3 font-medium text-sm whitespace-nowrap transition-colors border-b-2 ${
              activeTab === "early-evaluations"
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300"
            }`}
          >
            Khảo sát đầu năm
          </button>
          <button
            onClick={() => setActiveTab("midterm-evaluations")}
            className={`px-6 py-3 font-medium text-sm whitespace-nowrap transition-colors border-b-2 ${
              activeTab === "midterm-evaluations"
                ? "border-blue-600 text-blue-600"
                : "border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300"
            }`}
          >
            Phiếu báo điểm GHKI
          </button>
        </div>

        {activeTab === "grades" && (
          <div className="space-y-4">
            {/* Cảnh báo chuẩn hóa hồ sơ học sinh CSDL */}
            {students.length > 0 && rosterHealth.needsNormalizationCount > 0 && (
              <div className="bg-amber-50 border border-amber-200 text-amber-950 p-3.5 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="text-amber-600 shrink-0 mt-0.5" size={18} />
                  <div>
                    <strong>Danh sách lớp chưa đồng bộ chuẩn CSDL:</strong>{" "}
                    {rosterHealth.needsNormalizationCount}/{rosterHealth.total} học sinh chưa đủ
                    Mã định danh Bộ GD&amp;ĐT (8–12 số), Ngày sinh hoặc Giới tính. Bạn có thể
                    tải lên file mẫu nhập điểm từ CSDL để chuẩn hóa ngay mà không mất điểm đã nhập.
                  </div>
                </div>
                <button
                  onClick={() => {
                    setSyncInitialFile(null);
                    setIsSyncStudentsOpen(true);
                  }}
                  className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shrink-0"
                >
                  Chuẩn hóa từ file CSDL ngay
                </button>
              </div>
            )}

            {/* Thanh công cụ thông minh + Thống kê TT22 */}
            <div className="bg-white p-4 rounded-2xl shadow-sm border border-slate-200 space-y-3">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  {/* Search */}
                  <div className="relative">
                    <Search
                      size={15}
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                    />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Tìm tên hoặc mã HS..."
                      className="pl-8 pr-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 w-52 focus:ring-2 focus:ring-blue-500 outline-none"
                    />
                  </div>

                  {/* Số cột TX */}
                  <div className="flex items-center gap-1.5 text-xs sm:text-sm">
                    <span className="font-semibold text-slate-600">Số cột ĐĐGtx:</span>
                    <select
                      value={visibleTxCount}
                      onChange={(e) => setVisibleTxCount(Number(e.target.value))}
                      className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-slate-900 font-bold"
                    >
                      {[2, 3, 4, 5].map((n) => (
                        <option key={n} value={n}>
                          {n} cột TX
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Chế độ môn học */}
                  <div className="flex items-center bg-slate-100 p-0.5 rounded-lg text-xs">
                    <button
                      type="button"
                      onClick={() => setGradeMode("score")}
                      className={`px-2.5 py-1 rounded-md font-bold transition ${
                        gradeMode === "score"
                          ? "bg-white text-blue-700 shadow-sm"
                          : "text-slate-600"
                      }`}
                    >
                      Điểm số (0–10)
                    </button>
                    <button
                      type="button"
                      onClick={() => setGradeMode("comment")}
                      className={`px-2.5 py-1 rounded-md font-bold transition ${
                        gradeMode === "comment"
                          ? "bg-white text-purple-700 shadow-sm"
                          : "text-slate-600"
                      }`}
                    >
                      Nhận xét (Đ/CĐ)
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowBioCols((v) => !v)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700"
                  >
                    {showBioCols ? <EyeOff size={14} /> : <Eye size={14} />}
                    <span>{showBioCols ? "Ẩn NS/GT" : "Hiện NS/GT"}</span>
                  </button>
                </div>

                {/* Quick TT22 stats */}
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 font-bold">
                    Đủ điểm: {subjectStats.completedCount}/{subjectStats.totalStudents}
                  </span>
                  {gradeMode === "score" ? (
                    <>
                      <span className="px-2.5 py-1 rounded-lg bg-blue-50 text-blue-800 font-bold">
                        ĐTB lớp: {subjectStats.average ?? "-"}
                      </span>
                      <span className="px-2 py-1 rounded-lg bg-blue-100/70 text-blue-800 font-semibold">
                        Tốt: {subjectStats.totCount}
                      </span>
                      <span className="px-2 py-1 rounded-lg bg-emerald-100/70 text-emerald-800 font-semibold">
                        Khá: {subjectStats.khaCount}
                      </span>
                      <span className="px-2 py-1 rounded-lg bg-amber-100/70 text-amber-800 font-semibold">
                        Đạt: {subjectStats.datCount}
                      </span>
                      <span className="px-2 py-1 rounded-lg bg-red-100/70 text-red-800 font-semibold">
                        CĐ: {subjectStats.chuaDatCount}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-800 font-bold">
                        Đạt (Đ): {subjectStats.datCount}
                      </span>
                      <span className="px-2.5 py-1 rounded-lg bg-red-100 text-red-800 font-bold">
                        Chưa đạt (CĐ): {subjectStats.chuaDatCount}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="bg-blue-50/70 border border-blue-100 text-blue-900 px-3.5 py-2.5 rounded-xl flex items-start gap-2 text-xs">
                <Calculator className="mt-0.5 shrink-0 text-blue-600" size={16} />
                <div>
                  <strong>Thông tư 22/2021 &amp; Nhập nhanh kiểu Excel:</strong> Hỗ trợ phím{" "}
                  <code>Enter</code> nhảy xuống ô cùng cột, mũi tên <code>↑↓←→</code>, và{" "}
                  <strong>dán trực tiếp (Ctrl+V) nguyên cột/vùng</strong> từ Excel/Google Sheets.
                  {gradeMode === "comment"
                    ? " Gõ nhanh phím D → Đ, C → CĐ, M → M."
                    : " Công thức: ĐTBmhk = (Tổng ĐĐGtx + ĐĐGgk×2 + ĐĐGck×3) / (Số ĐĐGtx + 5)."}
                </div>
              </div>
            </div>

            {/* Grade Grid */}
            <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
              {/* Desktop 2-row CSDL Header Table */}
              <div className="hidden md:block overflow-x-auto">
                <table
                  ref={tableRef}
                  className="w-full text-left border-collapse whitespace-nowrap min-w-[1050px]"
                >
                  <thead>
                    <tr className="bg-slate-800 text-white text-xs sm:text-sm font-semibold">
                      <th
                        rowSpan={2}
                        className="p-2.5 w-11 text-center border-r border-b border-slate-700"
                      >
                        STT
                      </th>
                      <th
                        rowSpan={2}
                        className="p-2.5 w-32 text-center border-r border-b border-slate-700"
                      >
                        Mã định danh
                        <br />
                        Bộ GD&amp;ĐT
                      </th>
                      <th
                        rowSpan={2}
                        className="p-2.5 min-w-[190px] border-r border-b border-slate-700"
                      >
                        Họ và tên
                      </th>
                      {showBioCols && (
                        <>
                          <th
                            rowSpan={2}
                            className="p-2.5 w-24 text-center border-r border-b border-slate-700"
                          >
                            Ngày sinh
                          </th>
                          <th
                            rowSpan={2}
                            className="p-2.5 w-16 text-center border-r border-b border-slate-700"
                          >
                            Giới
                            <br />
                            tính
                          </th>
                        </>
                      )}
                      <th
                        colSpan={visibleTxCount}
                        className="p-2 text-center border-r border-b border-slate-700"
                      >
                        ĐĐGtx
                      </th>
                      <th
                        rowSpan={2}
                        className="p-2.5 text-center border-r border-b border-slate-700 w-20 bg-amber-900/40"
                      >
                        ĐĐGgk
                        <div className="text-[10px] font-normal text-amber-200">
                          {gradeMode === "score" ? "Hệ số 2" : "Giữa kỳ"}
                        </div>
                      </th>
                      <th
                        rowSpan={2}
                        className="p-2.5 text-center border-r border-b border-slate-700 w-20 bg-emerald-900/40"
                      >
                        ĐĐGck
                        <div className="text-[10px] font-normal text-emerald-200">
                          {gradeMode === "score" ? "Hệ số 3" : "Cuối kỳ"}
                        </div>
                      </th>
                      <th
                        rowSpan={2}
                        className="p-2.5 text-center border-r border-b border-slate-700 w-20"
                      >
                        ĐTBmhk1
                      </th>
                      <th
                        rowSpan={2}
                        className="p-2.5 text-center border-r border-b border-slate-700 w-20"
                      >
                        ĐTBmhk2
                      </th>
                      <th
                        rowSpan={2}
                        className="p-2.5 text-center border-r border-b border-slate-700 w-20 bg-slate-900"
                      >
                        ĐTBmcn
                      </th>
                      <th
                        rowSpan={2}
                        className="p-2.5 text-center border-b border-slate-700 min-w-[180px] bg-slate-900"
                      >
                        Nhận xét của GVBM
                      </th>
                    </tr>
                    <tr className="bg-slate-700 text-slate-200 text-xs font-bold">
                      {activeTxFields.map((f, idx) => (
                        <th
                          key={f}
                          className="p-1.5 text-center border-r border-slate-600 w-16"
                        >
                          {idx + 1}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredStudents.length === 0 ? (
                      <tr>
                        <td
                          colSpan={13 + visibleTxCount}
                          className="p-8 text-center text-slate-500"
                        >
                          {students.length === 0
                            ? "Lớp chưa có học sinh nào."
                            : "Không tìm thấy học sinh phù hợp bộ lọc."}
                        </td>
                      </tr>
                    ) : (
                      filteredStudents.map((student, rowIdx) => {
                        const sid = student.id!;
                        const studentGrades = grades[sid];
                        if (!studentGrades) return null;

                        const g = studentGrades[semester];
                        const hk1Disp = resolveSemesterDisplay(studentGrades[1]);
                        const hk2Disp = resolveSemesterDisplay(studentGrades[2]);
                        const cnRes = computeYearResultDetailed(
                          hk1Disp.official ?? hk1Disp.provisional,
                          hk2Disp.official ?? hk2Disp.provisional,
                          gradeMode
                        );
                        const hk1Official = hk1Disp.official;
                        const hk2Official = hk2Disp.official;
                        const cnOfficial =
                          hk1Official !== null && hk2Official !== null
                            ? cnRes.officialValue
                            : null;
                        const cnProvisional = cnRes.provisionalValue;
                        const cnIsProvisional =
                          cnProvisional !== null && cnOfficial === null;
                        const isDirty = dirtyStudentIds.has(sid);
                        const hasOfficialCode = isOfficialMoetCode(student.studentCode);
                        const normDob = normalizeDobToVi(student.dob) || student.dob || "";
                        const normGender = normalizeGender(student.gender);

                        return (
                          <tr
                            key={sid}
                            className={`transition-colors ${
                              isDirty ? "bg-amber-50/40" : "hover:bg-slate-50"
                            }`}
                          >
                            <td className="p-2.5 text-center text-slate-500 border-r border-slate-100 text-sm">
                              {rowIdx + 1}
                            </td>
                            <td className="p-2.5 text-center border-r border-slate-100 font-mono text-xs">
                              <span
                                className={
                                  hasOfficialCode
                                    ? "text-slate-700 font-semibold"
                                    : "text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded font-semibold"
                                }
                                title={
                                  hasOfficialCode
                                    ? "Mã định danh Bộ GD&ĐT"
                                    : "Chưa phải mã Bộ GD&ĐT 8–12 số"
                                }
                              >
                                {student.studentCode || "-"}
                              </span>
                            </td>
                            <td className="p-2.5 border-r border-slate-100">
                              <div className="font-bold text-slate-800 text-sm flex items-center gap-1.5">
                                <span>{student.fullName}</span>
                                {isDirty && (
                                  <span
                                    className="w-2 h-2 rounded-full bg-amber-500 inline-block"
                                    title="Có thay đổi chưa lưu"
                                  />
                                )}
                              </div>
                            </td>
                            {showBioCols && (
                              <>
                                <td className="p-2.5 text-center text-xs text-slate-600 border-r border-slate-100">
                                  {normDob || "-"}
                                </td>
                                <td className="p-2.5 text-center text-xs text-slate-600 border-r border-slate-100">
                                  {normGender || "-"}
                                </td>
                              </>
                            )}

                            {/* TX1..TXn */}
                            {activeTxFields.map((field, colIdx) => {
                              const cellKey = `${sid}_${semester}_${field}`;
                              const displayVal =
                                editingCell?.key === cellKey
                                  ? editingCell.text
                                  : formatGradeCellDisplay(g[field]);

                              return (
                                <td
                                  key={field}
                                  className="p-1.5 text-center border-r border-slate-100"
                                >
                                  <input
                                    type="text"
                                    inputMode={
                                      gradeMode === "score" ? "decimal" : "text"
                                    }
                                    data-grid-row={rowIdx}
                                    data-grid-col={colIdx}
                                    value={displayVal}
                                    placeholder={gradeMode === "comment" ? "Đ/CĐ" : ""}
                                    onFocus={(e) => {
                                      setEditingCell({
                                        key: cellKey,
                                        text: formatGradeCellDisplay(g[field]),
                                      });
                                      e.currentTarget.select();
                                    }}
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      setEditingCell({ key: cellKey, text: raw });
                                      const parsed = parseGradeCellInput(raw, gradeMode);
                                      if (parsed.ok) {
                                        applyParsedCellValue(sid, field, parsed.value);
                                      }
                                    }}
                                    onBlur={() => {
                                      if (editingCell?.key === cellKey) {
                                        const cleaned = editingCell.text
                                          .trim()
                                          .replace(/[.,]$/, "");
                                        const parsed = parseGradeCellInput(
                                          cleaned,
                                          gradeMode
                                        );
                                        if (parsed.ok) {
                                          applyParsedCellValue(sid, field, parsed.value);
                                        } else {
                                          toast.error(parsed.error);
                                        }
                                        setEditingCell(null);
                                      }
                                    }}
                                    onKeyDown={(e) =>
                                      handleGridKeyDown(e, rowIdx, colIdx, sid, field)
                                    }
                                    onPaste={(e) =>
                                      handleGridPaste(e, rowIdx, colIdx)
                                    }
                                    className="w-full text-center p-1.5 border border-slate-200 rounded text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none font-bold text-slate-900 bg-white"
                                  />
                                </td>
                              );
                            })}

                            {/* GK */}
                            {(() => {
                              const colIdx = activeTxFields.length;
                              const cellKey = `${sid}_${semester}_gk`;
                              const displayVal =
                                editingCell?.key === cellKey
                                  ? editingCell.text
                                  : formatGradeCellDisplay(g.gk);
                              return (
                                <td className="p-1.5 text-center border-r border-slate-100 bg-amber-50/30">
                                  <input
                                    type="text"
                                    inputMode={
                                      gradeMode === "score" ? "decimal" : "text"
                                    }
                                    data-grid-row={rowIdx}
                                    data-grid-col={colIdx}
                                    value={displayVal}
                                    placeholder={gradeMode === "comment" ? "Đ/CĐ" : ""}
                                    onFocus={(e) => {
                                      setEditingCell({
                                        key: cellKey,
                                        text: formatGradeCellDisplay(g.gk),
                                      });
                                      e.currentTarget.select();
                                    }}
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      setEditingCell({ key: cellKey, text: raw });
                                      const parsed = parseGradeCellInput(raw, gradeMode);
                                      if (parsed.ok) {
                                        applyParsedCellValue(sid, "gk", parsed.value);
                                      }
                                    }}
                                    onBlur={() => {
                                      if (editingCell?.key === cellKey) {
                                        const cleaned = editingCell.text
                                          .trim()
                                          .replace(/[.,]$/, "");
                                        const parsed = parseGradeCellInput(
                                          cleaned,
                                          gradeMode
                                        );
                                        if (parsed.ok) {
                                          applyParsedCellValue(sid, "gk", parsed.value);
                                        } else {
                                          toast.error(parsed.error);
                                        }
                                        setEditingCell(null);
                                      }
                                    }}
                                    onKeyDown={(e) =>
                                      handleGridKeyDown(e, rowIdx, colIdx, sid, "gk")
                                    }
                                    onPaste={(e) =>
                                      handleGridPaste(e, rowIdx, colIdx)
                                    }
                                    className="w-full text-center p-1.5 border border-amber-200 rounded text-sm focus:border-amber-500 focus:ring-1 focus:ring-amber-500 outline-none font-bold text-slate-900 bg-white"
                                  />
                                </td>
                              );
                            })()}

                            {/* CK */}
                            {(() => {
                              const colIdx = activeTxFields.length + 1;
                              const cellKey = `${sid}_${semester}_ck`;
                              const displayVal =
                                editingCell?.key === cellKey
                                  ? editingCell.text
                                  : formatGradeCellDisplay(g.ck);
                              return (
                                <td className="p-1.5 text-center border-r border-slate-100 bg-emerald-50/30">
                                  <input
                                    type="text"
                                    inputMode={
                                      gradeMode === "score" ? "decimal" : "text"
                                    }
                                    data-grid-row={rowIdx}
                                    data-grid-col={colIdx}
                                    value={displayVal}
                                    placeholder={gradeMode === "comment" ? "Đ/CĐ" : ""}
                                    onFocus={(e) => {
                                      setEditingCell({
                                        key: cellKey,
                                        text: formatGradeCellDisplay(g.ck),
                                      });
                                      e.currentTarget.select();
                                    }}
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      setEditingCell({ key: cellKey, text: raw });
                                      const parsed = parseGradeCellInput(raw, gradeMode);
                                      if (parsed.ok) {
                                        applyParsedCellValue(sid, "ck", parsed.value);
                                      }
                                    }}
                                    onBlur={() => {
                                      if (editingCell?.key === cellKey) {
                                        const cleaned = editingCell.text
                                          .trim()
                                          .replace(/[.,]$/, "");
                                        const parsed = parseGradeCellInput(
                                          cleaned,
                                          gradeMode
                                        );
                                        if (parsed.ok) {
                                          applyParsedCellValue(sid, "ck", parsed.value);
                                        } else {
                                          toast.error(parsed.error);
                                        }
                                        setEditingCell(null);
                                      }
                                    }}
                                    onKeyDown={(e) =>
                                      handleGridKeyDown(e, rowIdx, colIdx, sid, "ck")
                                    }
                                    onPaste={(e) =>
                                      handleGridPaste(e, rowIdx, colIdx)
                                    }
                                    className="w-full text-center p-1.5 border border-emerald-200 rounded text-sm focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none font-bold text-slate-900 bg-white"
                                  />
                                </td>
                              );
                            })()}

                            {/* HK1 */}
                            <td className="p-2.5 text-center border-r border-slate-100">
                              {hk1Disp.official !== null ? (
                                <span className="inline-block font-bold text-sm text-slate-800">
                                  {formatGradeCellDisplay(hk1Disp.official)}
                                </span>
                              ) : hk1Disp.isProvisional ? (
                                <span
                                  className="inline-flex items-center gap-0.5 text-xs font-semibold italic text-amber-700"
                                  title={`Điểm tạm tính — chưa chốt CSDL vì thiếu: ${hk1Disp.res.missingParts.join(", ")}`}
                                >
                                  {formatGradeCellDisplay(hk1Disp.provisional)}
                                  <sup className="text-[9px] not-italic font-bold">tạm</sup>
                                </span>
                              ) : (
                                <span className="inline-block font-bold text-sm text-slate-300">
                                  -
                                </span>
                              )}
                            </td>

                            {/* HK2 */}
                            <td className="p-2.5 text-center border-r border-slate-100">
                              {hk2Disp.official !== null ? (
                                <span className="inline-block font-bold text-sm text-slate-800">
                                  {formatGradeCellDisplay(hk2Disp.official)}
                                </span>
                              ) : hk2Disp.isProvisional ? (
                                <span
                                  className="inline-flex items-center gap-0.5 text-xs font-semibold italic text-amber-700"
                                  title={`Điểm tạm tính — chưa chốt CSDL vì thiếu: ${hk2Disp.res.missingParts.join(", ")}`}
                                >
                                  {formatGradeCellDisplay(hk2Disp.provisional)}
                                  <sup className="text-[9px] not-italic font-bold">tạm</sup>
                                </span>
                              ) : (
                                <span className="inline-block font-bold text-sm text-slate-300">
                                  -
                                </span>
                              )}
                            </td>

                            {/* Cả năm */}
                            <td className="p-2.5 text-center border-r border-slate-100 bg-blue-50/40">
                              {cnOfficial !== null ? (
                                <span
                                  className={`inline-block px-2.5 py-0.5 rounded font-bold text-sm ${getResultBadgeClass(
                                    cnOfficial,
                                    gradeMode
                                  )}`}
                                >
                                  {formatGradeCellDisplay(cnOfficial)}
                                </span>
                              ) : cnIsProvisional ? (
                                <span
                                  className="inline-flex items-center gap-0.5 text-xs font-semibold italic text-amber-700"
                                  title="ĐTBmcn tạm tính — chưa đủ điểm chốt HK1 & HK2"
                                >
                                  {formatGradeCellDisplay(cnProvisional)}
                                  <sup className="text-[9px] not-italic font-bold">tạm</sup>
                                </span>
                              ) : (
                                <span className="inline-block font-bold text-sm text-slate-300">
                                  -
                                </span>
                              )}
                            </td>

                            {/* Comment */}
                            <td className="p-1.5 text-center bg-slate-50/50">
                              <input
                                type="text"
                                data-grid-row={rowIdx}
                                data-grid-col={activeTxFields.length + 2}
                                placeholder="Nhập đánh giá, nhận xét..."
                                value={g.comment ?? ""}
                                onChange={(e) => handleCommentChange(sid, e.target.value)}
                                onKeyDown={(e) =>
                                  handleGridKeyDown(
                                    e,
                                    rowIdx,
                                    activeTxFields.length + 2,
                                    sid,
                                    "comment"
                                  )
                                }
                                onPaste={(e) =>
                                  handleGridPaste(e, rowIdx, activeTxFields.length + 2)
                                }
                                className="w-full p-1.5 border border-slate-200 rounded text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none text-slate-900 bg-white placeholder-slate-400"
                              />
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Mobile Grade Input Card View (< md) */}
              <div className="block md:hidden divide-y divide-slate-100 p-4 space-y-4">
                {filteredStudents.length === 0 ? (
                  <div className="p-8 text-center text-slate-500">
                    Không có học sinh nào.
                  </div>
                ) : (
                  filteredStudents.map((student, index) => {
                    const sid = student.id!;
                    const studentGrades = grades[sid];
                    if (!studentGrades) return null;
                    const g = studentGrades[semester];
                    const curDisp = resolveSemesterDisplay(g);

                    return (
                      <div
                        key={sid}
                        className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-3"
                      >
                        <div className="flex justify-between items-center">
                          <div>
                            <span className="text-xs font-bold text-slate-400 mr-1.5">
                              #{index + 1}
                            </span>
                            <span className="font-bold text-slate-800 text-sm">
                              {student.fullName}
                            </span>
                            <div className="text-[11px] font-mono text-slate-500">
                              {student.studentCode}
                            </div>
                          </div>
                          <div className="text-right">
                            <span className="text-[10px] font-bold text-slate-400 uppercase block">
                              KQ HK{semester}
                            </span>
                            {curDisp.official !== null ? (
                              <span className="font-black text-blue-700 text-base">
                                {formatGradeCellDisplay(curDisp.official)}
                              </span>
                            ) : curDisp.isProvisional ? (
                              <span className="font-bold italic text-amber-700 text-sm">
                                {formatGradeCellDisplay(curDisp.provisional)} (tạm)
                              </span>
                            ) : (
                              <span className="font-bold text-slate-400 text-base">-</span>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-4 gap-1.5 pt-1 text-center">
                          {activeTxFields.map((field, i) => {
                            const cellKey = `m_${sid}_${semester}_${field}`;
                            const valStr =
                              editingCell?.key === cellKey
                                ? editingCell.text
                                : formatGradeCellDisplay(g[field]);
                            return (
                              <div key={field}>
                                <span className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                                  TX{i + 1}
                                </span>
                                <input
                                  type="text"
                                  inputMode={gradeMode === "score" ? "decimal" : "text"}
                                  value={valStr}
                                  placeholder={gradeMode === "comment" ? "Đ/CĐ" : ""}
                                  onFocus={(e) => {
                                    setEditingCell({
                                      key: cellKey,
                                      text: formatGradeCellDisplay(g[field]),
                                    });
                                    e.currentTarget.select();
                                  }}
                                  onChange={(e) => {
                                    const raw = e.target.value;
                                    setEditingCell({ key: cellKey, text: raw });
                                    const parsed = parseGradeCellInput(raw, gradeMode);
                                    if (parsed.ok) {
                                      applyParsedCellValue(sid, field, parsed.value);
                                    }
                                  }}
                                  onBlur={() => {
                                    if (editingCell?.key === cellKey) {
                                      const parsed = parseGradeCellInput(
                                        editingCell.text.trim().replace(/[.,]$/, ""),
                                        gradeMode
                                      );
                                      if (parsed.ok) applyParsedCellValue(sid, field, parsed.value);
                                      else toast.error(parsed.error);
                                      setEditingCell(null);
                                    }
                                  }}
                                  className="w-full text-center py-1.5 border border-slate-300 rounded-lg font-bold text-slate-900 text-xs focus:ring-2 focus:ring-blue-500 bg-white"
                                />
                              </div>
                            );
                          })}

                          {(["gk", "ck"] as const).map((field) => {
                            const cellKey = `m_${sid}_${semester}_${field}`;
                            const valStr =
                              editingCell?.key === cellKey
                                ? editingCell.text
                                : formatGradeCellDisplay(g[field]);
                            return (
                              <div key={field}>
                                <span
                                  className={`block text-[10px] font-bold mb-0.5 ${
                                    field === "gk" ? "text-amber-700" : "text-emerald-700"
                                  }`}
                                >
                                  {field.toUpperCase()}
                                </span>
                                <input
                                  type="text"
                                  inputMode={gradeMode === "score" ? "decimal" : "text"}
                                  value={valStr}
                                  placeholder={gradeMode === "comment" ? "Đ/CĐ" : ""}
                                  onFocus={(e) => {
                                    setEditingCell({
                                      key: cellKey,
                                      text: formatGradeCellDisplay(g[field]),
                                    });
                                    e.currentTarget.select();
                                  }}
                                  onChange={(e) => {
                                    const raw = e.target.value;
                                    setEditingCell({ key: cellKey, text: raw });
                                    const parsed = parseGradeCellInput(raw, gradeMode);
                                    if (parsed.ok) {
                                      applyParsedCellValue(sid, field, parsed.value);
                                    }
                                  }}
                                  onBlur={() => {
                                    if (editingCell?.key === cellKey) {
                                      const parsed = parseGradeCellInput(
                                        editingCell.text.trim().replace(/[.,]$/, ""),
                                        gradeMode
                                      );
                                      if (parsed.ok) applyParsedCellValue(sid, field, parsed.value);
                                      else toast.error(parsed.error);
                                      setEditingCell(null);
                                    }
                                  }}
                                  className={`w-full text-center py-1.5 border rounded-lg font-bold text-xs focus:ring-2 ${
                                    field === "gk"
                                      ? "border-amber-300 text-amber-900 bg-amber-50 focus:ring-amber-500"
                                      : "border-emerald-300 text-emerald-900 bg-emerald-50 focus:ring-emerald-500"
                                  }`}
                                />
                              </div>
                            );
                          })}
                        </div>

                        <input
                          type="text"
                          placeholder="Nhận xét môn..."
                          value={g.comment ?? ""}
                          onChange={(e) => handleCommentChange(sid, e.target.value)}
                          className="w-full text-xs py-1.5 px-3 border border-slate-200 rounded-lg text-slate-800 bg-white focus:ring-2 focus:ring-blue-500"
                        />
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === "evaluations" && classData && (
          <MonthlyEvaluationsTab
            classData={classData}
            students={students}
            assignments={assignments}
            profile={profile}
          />
        )}

        {activeTab === "early-evaluations" && classData && (
          <EarlyEvaluationsTab
            classData={classData}
            students={students}
            assignments={assignments}
            profile={profile}
          />
        )}

        {activeTab === "midterm-evaluations" && classData && (
          <MidtermEvaluationsTab
            classData={classData}
            students={students}
            assignments={assignments}
            profile={profile}
            defaultSubject={subject}
          />
        )}
      </div>

      {/* Modals */}
      {classData && (
        <>
          <CsdlStudentSyncModal
            isOpen={isSyncStudentsOpen}
            onClose={() => {
              setIsSyncStudentsOpen(false);
              setSyncInitialFile(null);
            }}
            classData={classData}
            students={students}
            canDeleteMissing={canDeleteMissingStudents}
            profile={profile}
            initialFile={syncInitialFile}
            onSuccess={async (freshStudents) => {
              setStudents(freshStudents);
              await loadGrades(freshStudents);
            }}
          />

          <CsdlGradeImportModal
            mode="single"
            isOpen={isImportGradesOpen}
            onClose={() => {
              setIsImportGradesOpen(false);
              setImportInitialFile(null);
            }}
            classData={classData}
            students={students}
            subject={subject}
            academicYear={academicYear}
            semester={semester}
            gradeMode={gradeMode}
            profile={profile}
            initialFile={importInitialFile}
            onTemplateSaved={() => setHasCachedCsdlTemplate(true)}
            onOpenDetailedSync={(file) => {
              setIsImportGradesOpen(false);
              setImportInitialFile(null);
              setSyncInitialFile(file);
              setIsSyncStudentsOpen(true);
            }}
            onApplyGrades={async ({ parsedByStudentId, freshStudents, autoSave }) => {
              const effectiveStudents = freshStudents || students;
              if (freshStudents) {
                setStudents(freshStudents);
              }

              // Fetch latest DB grades for freshStudents so newly created students have base slots
              const existingRecords = await gradeService.getAllSemesterGrades(
                classId,
                subject,
                academicYear
              );
              const built = buildGradeMapFromRecords(
                effectiveStudents,
                existingRecords,
                gradeMode
              );

              // Merge previous unsaved edits + freshly parsed Excel scores
              const mergedMap: Record<string, Record<number, GradeData>> = {
                ...built.map,
              };
              Object.keys(grades).forEach((sid) => {
                if (mergedMap[sid]) {
                  mergedMap[sid] = {
                    1: grades[sid][1] || mergedMap[sid][1],
                    2: grades[sid][2] || mergedMap[sid][2],
                  };
                }
              });

              let maxTxImported = visibleTxCount;
              const importedIds = new Set<string>();

              Object.entries(parsedByStudentId).forEach(([sid, patch]) => {
                if (!mergedMap[sid]) return;
                const baseSem =
                  mergedMap[sid][semester] ||
                  createEmptyGradeRecord(
                    sid,
                    classId,
                    subject,
                    academicYear,
                    semester,
                    gradeMode
                  );
                const updated: GradeData = {
                  ...baseSem,
                  ...patch,
                  gradeMode,
                };
                const semRes = computeSemesterResult(
                  updated,
                  gradeMode,
                  minTxRequired
                );
                updated.average = semRes.value;
                updated.officialAverage = semRes.officialValue;
                updated.isComplete = semRes.isComplete;
                mergedMap[sid] = {
                  ...mergedMap[sid],
                  [semester]: updated,
                };
                importedIds.add(sid);
                TX_FIELDS.forEach((f, idx) => {
                  if (updated[f] !== null && updated[f] !== undefined) {
                    maxTxImported = Math.max(maxTxImported, idx + 1);
                  }
                });
              });

              setVisibleTxCount(Math.min(5, Math.max(2, maxTxImported)));
              setGrades(mergedMap);

              if (autoSave) {
                await persistGrades(mergedMap, effectiveStudents, semester);
              } else {
                setDirtyStudentIds(importedIds);
                toast.success(
                  `Đã nạp điểm cho ${importedIds.size} học sinh! Nhấn "Lưu điểm" để hoàn tất.`
                );
              }
            }}
          />

          <CsdlTemplateRoundtripModal
            isOpen={isRoundtripModalOpen}
            onClose={() => setIsRoundtripModalOpen(false)}
            classData={classData}
            students={students}
            gradesBySemester={grades}
            subject={subject}
            academicYear={academicYear}
            semester={semester}
            gradeMode={gradeMode}
            minTxRequired={minTxRequired}
            user={user}
            onTemplateCacheChange={(hasCached) => setHasCachedCsdlTemplate(hasCached)}
            onOpenImportWithFile={(file) => {
              setIsRoundtripModalOpen(false);
              setImportInitialFile(file);
              setIsImportGradesOpen(true);
            }}
            onOpenSyncWithFile={(file) => {
              setIsRoundtripModalOpen(false);
              setSyncInitialFile(file);
              setIsSyncStudentsOpen(true);
            }}
          />

          <ClasshubGradeSyncScaffoldModal
            isOpen={isClasshubModalOpen}
            onClose={() => setIsClasshubModalOpen(false)}
            classData={classData}
            subject={subject}
            academicYear={academicYear}
            semester={semester}
            students={students}
            grades={currentSemesterFlatGrades}
            profile={profile}
            user={user}
            onExportCsdlExcel={() => {
              setIsClasshubModalOpen(false);
              handleExportCsdl({
                isTemplate: false,
                includeCommentCol: false,
                hideUnusedTxCols: true,
              });
            }}
          />
        </>
      )}
    </ProtectedRoute>
  );
}
