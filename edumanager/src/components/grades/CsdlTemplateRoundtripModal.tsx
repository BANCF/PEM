"use client";

import React, { useEffect, useMemo, useState } from "react";
import type { User } from "firebase/auth";
import { ClassData } from "@/lib/services/class.service";
import { StudentData } from "@/lib/services/student.service";
import { GradeData } from "@/lib/services/grade.service";
import { buildCsdlStudentSyncPlan } from "@/lib/services/csdlGradeExcel";
import {
  inspectCsdlExcelFile,
  validatePemGradebookForCsdl,
  type CsdlCheckItem,
  type CsdlRoundtripStatus,
  type CsdlWorkbookInspection,
} from "@/lib/services/csdlExcelInspector";
import {
  buildTemplateStorageKey,
  deleteCsdlTemplate,
  getCsdlTemplate,
  saveCsdlTemplate,
} from "@/lib/services/csdlTemplateStore";
import type { CsdlTemplateInjectPayload } from "@/lib/services/csdlTemplateInject.server";
import type { GradeMode } from "@/lib/services/tt22GradeRules";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  FileCheck2,
  FileSpreadsheet,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import toast from "react-hot-toast";

interface CsdlTemplateRoundtripModalProps {
  isOpen: boolean;
  onClose: () => void;
  classData: ClassData;
  students: StudentData[];
  gradesBySemester: Record<string, Record<number, GradeData>>;
  subject: string;
  academicYear: string;
  semester: 1 | 2;
  gradeMode: GradeMode;
  minTxRequired: number;
  user: User | null;
  onTemplateCacheChange?: (hasCached: boolean) => void;
  onOpenImportWithFile?: (file: File) => void;
  onOpenSyncWithFile?: (file: File) => void;
}

const ROUNDTRIP_BADGE: Record<
  CsdlRoundtripStatus,
  { label: string; cls: string; boxCls: string }
> = {
  READY: {
    label: "Sẵn sàng nạp ngược CSDL",
    cls: "bg-emerald-100 text-emerald-800 border-emerald-300",
    boxCls: "bg-emerald-50 border-emerald-200 text-emerald-950",
  },
  NEEDS_FIX: {
    label: "Bơm điểm được (cần lưu ý cảnh báo)",
    cls: "bg-amber-100 text-amber-800 border-amber-300",
    boxCls: "bg-amber-50 border-amber-200 text-amber-950",
  },
  NOT_COMPATIBLE: {
    label: "Chưa tương thích nạp ngược CSDL",
    cls: "bg-rose-100 text-rose-800 border-rose-300",
    boxCls: "bg-rose-50 border-rose-200 text-rose-950",
  },
};

function CheckIcon({ status }: { status: CsdlCheckItem["status"] }) {
  if (status === "pass") {
    return <CheckCircle2 size={15} className="text-emerald-600 shrink-0 mt-0.5" />;
  }
  if (status === "warn") {
    return <AlertTriangle size={15} className="text-amber-600 shrink-0 mt-0.5" />;
  }
  return <XCircle size={15} className="text-rose-600 shrink-0 mt-0.5" />;
}

export default function CsdlTemplateRoundtripModal({
  isOpen,
  onClose,
  classData,
  students,
  gradesBySemester,
  subject,
  academicYear,
  semester,
  gradeMode,
  minTxRequired,
  user,
  onTemplateCacheChange,
  onOpenImportWithFile,
  onOpenSyncWithFile,
}: CsdlTemplateRoundtripModalProps) {
  const [showPemIssues, setShowPemIssues] = useState(false);

  const [activeFile, setActiveFile] = useState<File | null>(null);
  const [activeBuffer, setActiveBuffer] = useState<ArrayBuffer | null>(null);
  const [savedAtLabel, setSavedAtLabel] = useState<string | null>(null);
  const [inspection, setInspection] = useState<CsdlWorkbookInspection | null>(null);
  const [selectedSheetIdx, setSelectedSheetIdx] = useState(0);
  const [inspecting, setInspecting] = useState(false);

  const [onlyOfficialAverage, setOnlyOfficialAverage] = useState(true);
  const [rememberTemplate, setRememberTemplate] = useState(true);
  const [includeFormulas, setIncludeFormulas] = useState(false);

  const [injecting, setInjecting] = useState(false);
  const [lastInjectSummary, setLastInjectSummary] = useState<{
    matchedRows: number;
    totalTemplateRows: number;
    updatedCells: number;
    unmatchedTemplate: number;
    unmatchedPem: number;
  } | null>(null);

  const storageKey = useMemo(
    () =>
      classData.id
        ? buildTemplateStorageKey(classData.id, subject, academicYear, semester)
        : "",
    [classData.id, subject, academicYear, semester]
  );

  // Tự tải file mẫu CSDL đã nhớ trong trình duyệt (IndexedDB) nếu chưa có file đang chọn
  useEffect(() => {
    if (!isOpen || !classData.id) return;
    let cancelled = false;

    getCsdlTemplate(classData.id, subject, academicYear, semester)
      .then(async (cached) => {
        if (cancelled || !cached) return;
        const inspected = await inspectCsdlExcelFile(
          cached.buffer,
          cached.fileName,
          {
            expectedSubject: subject,
            expectedGradeMode: gradeMode,
            minTxRequired,
          }
        );
        if (cancelled) return;
        const fileObj = new File([cached.buffer], cached.fileName, {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        });
        setActiveFile(fileObj);
        setActiveBuffer(cached.buffer);
        setSavedAtLabel(cached.savedAt);
        setInspection(inspected);
        setSelectedSheetIdx(0);
      })
      .catch((err) => {
        console.warn("Load cached CSDL template error:", err);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, classData.id, subject, academicYear, semester, gradeMode, minTxRequired]);

  const pemValidation = useMemo(() => {
    const flat: Record<string, GradeData | undefined> = {};
    students.forEach((s) => {
      if (s.id) flat[s.id] = gradesBySemester[s.id]?.[semester];
    });
    return validatePemGradebookForCsdl({
      students,
      gradesByStudentId: flat,
      semester,
      gradeMode,
      minTxRequired,
    });
  }, [students, gradesBySemester, semester, gradeMode, minTxRequired]);

  const activeSheetInfo =
    inspection?.sheets[selectedSheetIdx] || inspection?.sheets[0] || null;

  const studentMatchPreview = useMemo(() => {
    if (!activeSheetInfo) return null;
    return buildCsdlStudentSyncPlan(activeSheetInfo.sheet.students, students);
  }, [activeSheetInfo, students]);

  const handleFileUpload = async (file: File) => {
    setInspecting(true);
    setLastInjectSummary(null);
    try {
      const buf = await file.arrayBuffer();
      const result = await inspectCsdlExcelFile(buf, file.name, {
        expectedSubject: subject,
        expectedGradeMode: gradeMode,
        minTxRequired,
      });

      setActiveFile(file);
      setActiveBuffer(buf);
      setSavedAtLabel(null);
      setInspection(result);

      const targetUpper = classData.name.trim().toUpperCase();
      const matchIdx = result.sheets.findIndex(
        (s) =>
          s.sheet.className &&
          s.sheet.className.trim().toUpperCase() === targetUpper
      );
      setSelectedSheetIdx(matchIdx >= 0 ? matchIdx : 0);

      if (result.sheets[0]?.canInjectForCsdlRoundtrip && rememberTemplate && storageKey) {
        const primary = result.sheets[matchIdx >= 0 ? matchIdx : 0];
        const savedAt = new Date().toISOString();
        await saveCsdlTemplate({
          key: storageKey,
          fileName: file.name,
          savedAt,
          formatKind: primary.formatKind,
          formatLabel: primary.formatLabel,
          sheetName: primary.sheet.sheetName,
          studentCount: primary.sheet.students.length,
          buffer: buf,
        });
        setSavedAtLabel(savedAt);
        onTemplateCacheChange?.(true);
      }
    } catch (err) {
      console.error("Inspect uploaded Excel error:", err);
      toast.error("Không phân tích được file Excel này.");
    } finally {
      setInspecting(false);
    }
  };

  const handleClearSavedTemplate = async () => {
    if (storageKey) {
      await deleteCsdlTemplate(storageKey);
      onTemplateCacheChange?.(false);
    }
    setActiveFile(null);
    setActiveBuffer(null);
    setSavedAtLabel(null);
    setInspection(null);
    setLastInjectSummary(null);
    toast.success("Đã gỡ file mẫu đã lưu.");
  };

  const handleInjectAndDownload = async () => {
    if (!user) {
      toast.error("Vui lòng đăng nhập lại.");
      return;
    }
    if (!activeFile || !activeBuffer || !activeSheetInfo?.canInjectForCsdlRoundtrip) {
      toast.error("File hiện tại chưa hỗ trợ bơm điểm nạp ngược CSDL.");
      return;
    }

    setInjecting(true);
    const toastId = toast.loading("Đang bơm điểm PEM vào đúng cấu trúc file mẫu CSDL...");

    try {
      const token = await user.getIdToken();

      const payload: CsdlTemplateInjectPayload & {
        className: string;
        subject: string;
      } = {
        className: classData.name,
        subject,
        sheetName: activeSheetInfo.sheet.sheetName,
        semester,
        gradeMode,
        minTxRequired,
        onlyOfficialAverage,
        includeFormulas,
        writeAverageColumns: true,
        students: students.map((std) => {
          const g1 = std.id ? gradesBySemester[std.id]?.[1] : undefined;
          const g2 = std.id ? gradesBySemester[std.id]?.[2] : undefined;
          return {
            id: std.id,
            studentCode: std.studentCode || "",
            fullName: std.fullName,
            dob: std.dob,
            gender: std.gender,
            hk1: g1
              ? {
                  tx1: g1.tx1 ?? null,
                  tx2: g1.tx2 ?? null,
                  tx3: g1.tx3 ?? null,
                  tx4: g1.tx4 ?? null,
                  tx5: g1.tx5 ?? null,
                  gk: g1.gk ?? null,
                  ck: g1.ck ?? null,
                  average: g1.average ?? null,
                  comment: g1.comment || "",
                }
              : undefined,
            hk2: g2
              ? {
                  tx1: g2.tx1 ?? null,
                  tx2: g2.tx2 ?? null,
                  tx3: g2.tx3 ?? null,
                  tx4: g2.tx4 ?? null,
                  tx5: g2.tx5 ?? null,
                  gk: g2.gk ?? null,
                  ck: g2.ck ?? null,
                  average: g2.average ?? null,
                  comment: g2.comment || "",
                }
              : undefined,
          };
        }),
      };

      const formData = new FormData();
      formData.append("file", activeFile);
      formData.append("payload", JSON.stringify(payload));

      const res = await fetch("/api/grades/inject-csdl-template", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
        },
        body: formData,
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        throw new Error(errJson?.message || "Lỗi khi bơm điểm vào file mẫu CSDL");
      }

      if (rememberTemplate && storageKey) {
        const savedAt = new Date().toISOString();
        await saveCsdlTemplate({
          key: storageKey,
          fileName: activeFile.name,
          savedAt,
          formatKind: activeSheetInfo.formatKind,
          formatLabel: activeSheetInfo.formatLabel,
          sheetName: activeSheetInfo.sheet.sheetName,
          studentCount: activeSheetInfo.sheet.students.length,
          buffer: activeBuffer,
        });
        setSavedAtLabel(savedAt);
        onTemplateCacheChange?.(true);
      }

      const matchedRows = Number(res.headers.get("X-Csdl-Matched-Rows") || 0);
      const totalTemplateRows = Number(
        res.headers.get("X-Csdl-Total-Template-Rows") ||
          activeSheetInfo.sheet.students.length
      );
      const updatedCells = Number(res.headers.get("X-Csdl-Updated-Cells") || 0);
      const unmatchedTemplate = Number(
        res.headers.get("X-Csdl-Unmatched-Template") || 0
      );
      const unmatchedPem = Number(res.headers.get("X-Csdl-Unmatched-Pem") || 0);

      setLastInjectSummary({
        matchedRows,
        totalTemplateRows,
        updatedCells,
        unmatchedTemplate,
        unmatchedPem,
      });

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `CSDL_NapNguoc_${classData.name}_${subject}_HK${semester}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      toast.success(
        `Đã bơm ${updatedCells} ô điểm cho ${matchedRows}/${totalTemplateRows} HS vào file mẫu CSDL!`,
        { id: toastId, duration: 4500 }
      );
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "Không thể bơm điểm vào file mẫu.";
      toast.error(msg, { id: toastId });
    } finally {
      setInjecting(false);
    }
  };

  const handleClose = () => {
    setActiveFile(null);
    setActiveBuffer(null);
    setSavedAtLabel(null);
    setInspection(null);
    setLastInjectSummary(null);
    setShowPemIssues(false);
    onClose();
  };

  if (!isOpen) return null;

  const pemBadge = ROUNDTRIP_BADGE[pemValidation.status];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden text-slate-900">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-indigo-100 text-indigo-700 rounded-xl">
              <FileCheck2 size={22} />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-800">
                Kiểm tra chuẩn Excel &amp; Bơm điểm nạp ngược CSDL
              </h2>
              <p className="text-xs text-slate-500">
                Lớp {classData.name} • Môn {subject} • Học kỳ {semester} ({academicYear})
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
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Section 1: Kiểm định sổ điểm PEM hiện tại */}
          <div className={`border rounded-2xl p-4 space-y-3 ${pemBadge.boxCls}`}>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck size={19} className="shrink-0" />
                <h3 className="font-bold text-sm sm:text-base">
                  1. Kiểm định sổ điểm PEM trước khi xuất lên CSDL
                </h3>
              </div>
              <span
                className={`text-xs font-bold px-2.5 py-1 rounded-full border self-start ${pemBadge.cls}`}
              >
                {pemBadge.label}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              {pemValidation.checks.map((chk) => (
                <div
                  key={chk.id}
                  className="bg-white/90 border border-slate-200/80 rounded-xl p-2.5 text-xs flex items-start gap-2 text-slate-800"
                >
                  <CheckIcon status={chk.status} />
                  <div>
                    <div className="font-bold">{chk.label}</div>
                    <div className="text-slate-600 mt-0.5">{chk.detail}</div>
                  </div>
                </div>
              ))}
            </div>

            {pemValidation.issues.length > 0 && (
              <div>
                <button
                  type="button"
                  onClick={() => setShowPemIssues((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-bold underline"
                >
                  {showPemIssues ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  <span>
                    {showPemIssues ? "Ẩn" : "Xem"} {pemValidation.issues.length} lưu ý chi tiết
                    theo học sinh
                  </span>
                </button>

                {showPemIssues && (
                  <div className="mt-2 bg-white border border-slate-200 rounded-xl p-3 max-h-44 overflow-y-auto space-y-1.5 text-xs text-slate-700">
                    {pemValidation.issues.map((iss, i) => (
                      <div key={`${iss.studentName}-${i}`} className="flex items-start gap-2">
                        {iss.severity === "error" ? (
                          <XCircle size={14} className="text-rose-600 shrink-0 mt-0.5" />
                        ) : (
                          <AlertTriangle size={14} className="text-amber-600 shrink-0 mt-0.5" />
                        )}
                        <span>
                          <strong>{iss.studentName}:</strong> {iss.message}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Section 2: Tải bảng Excel lớp để nhận diện định dạng & bơm điểm nạp ngược */}
          <div className="border border-slate-200 rounded-2xl p-5 bg-white space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="font-bold text-slate-800 text-base flex items-center gap-2">
                  <FileSpreadsheet size={18} className="text-blue-600" />
                  <span>2. Tải file Excel của lớp để nhận diện &amp; nạp ngược CSDL</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Hỗ trợ đọc cả file tải từ CSDL (<code>csdl.hanoi.edu.vn</code>), file danh sách
                  toàn trường, file mẫu PEM cũ và bảng điểm Excel giáo viên tự tạo.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <label className="cursor-pointer inline-flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-xs sm:text-sm font-bold shadow-sm transition-colors">
                  <Upload size={16} />
                  <span>{activeFile ? "Chọn file Excel khác" : "Tải lên file Excel lớp"}</span>
                  <input
                    type="file"
                    accept=".xlsx,.xls,.xlsm"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleFileUpload(f);
                      e.target.value = "";
                    }}
                  />
                </label>

                {activeFile && (
                  <button
                    type="button"
                    onClick={handleClearSavedTemplate}
                    className="p-2 rounded-xl border border-slate-200 text-slate-500 hover:text-rose-600 hover:bg-rose-50"
                    title="Gỡ file mẫu đang chọn"
                  >
                    <Trash2 size={16} />
                  </button>
                )}
              </div>
            </div>

            {inspecting && (
              <div className="flex items-center justify-center py-10 text-slate-500 text-sm">
                <Loader2 className="animate-spin mr-2 text-blue-600" size={20} />
                <span>Đang giải mã cấu trúc OOXML &amp; đối chiếu cột CSDL...</span>
              </div>
            )}

            {!inspecting && !inspection && (
              <div className="text-center py-10 border-2 border-dashed border-slate-200 rounded-2xl text-slate-500 space-y-2">
                <FileSpreadsheet className="w-11 h-11 mx-auto text-slate-300" />
                <p className="font-semibold text-slate-700 text-sm">
                  Tải lên file Excel bảng điểm hoặc file mẫu tải từ CSDL Ngành
                </p>
                <p className="text-xs max-w-xl mx-auto">
                  PEM sẽ tự phân tích định dạng file, cho biết{" "}
                  <strong>PEM đọc được theo dạng nào</strong> và{" "}
                  <strong>có thể bơm điểm nạp ngược lên CSDL hay không</strong>.
                </p>
              </div>
            )}

            {!inspecting && inspection && activeSheetInfo && (
              <div className="space-y-4">
                {/* File info bar */}
                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-slate-800">{inspection.fileName}</span>
                    {savedAtLabel && (
                      <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 font-semibold">
                        Đã lưu trong trình duyệt
                      </span>
                    )}
                    {inspection.isNpoiGenerated && (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-semibold">
                        {inspection.generatorLabel}
                      </span>
                    )}
                  </div>

                  {inspection.sheets.length > 1 && (
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-slate-600">Sheet:</span>
                      <select
                        value={selectedSheetIdx}
                        onChange={(e) => setSelectedSheetIdx(Number(e.target.value))}
                        className="px-2.5 py-1 border border-slate-300 rounded-lg bg-white text-slate-900 font-medium"
                      >
                        {inspection.sheets.map((sh, i) => (
                          <option key={`${sh.sheet.sheetName}-${i}`} value={i}>
                            {sh.sheet.sheetName} ({sh.sheet.students.length} HS)
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                {/* 3 Cards: Format / PEM Import / CSDL Round-trip */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="border border-slate-200 rounded-xl p-3.5 bg-slate-50/70">
                    <div className="text-[11px] font-bold uppercase text-slate-500">
                      Định dạng nhận diện
                    </div>
                    <div className="font-bold text-slate-900 text-sm mt-1">
                      {activeSheetInfo.formatLabel}
                    </div>
                    <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                      {activeSheetInfo.formatDescription}
                    </p>
                  </div>

                  <div className="border border-slate-200 rounded-xl p-3.5 bg-slate-50/70 flex flex-col justify-between">
                    <div>
                      <div className="text-[11px] font-bold uppercase text-slate-500">
                        Đọc dữ liệu vào PEM
                      </div>
                      <div className="font-bold text-sm mt-1 text-emerald-700">
                        {activeSheetInfo.canImportToPem
                          ? `Đọc được (${activeSheetInfo.sheet.students.length} HS • ${activeSheetInfo.sheet.scoreCount} điểm)`
                          : "Không đọc được danh sách HS"}
                      </div>
                      <p className="text-xs text-slate-600 mt-1">
                        {activeSheetInfo.sheet.hasGradeColumns
                          ? `Có ${activeSheetInfo.sheet.txColumnCount} cột TX, GK, CK.`
                          : "Chỉ có danh sách học sinh (chưa có cột điểm)."}
                      </p>
                    </div>

                    {activeFile && activeSheetInfo.canImportToPem && (
                      <div className="flex flex-wrap gap-1.5 mt-3">
                        {activeSheetInfo.sheet.hasGradeColumns && onOpenImportWithFile && (
                          <button
                            type="button"
                            onClick={() => onOpenImportWithFile(activeFile)}
                            className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                          >
                            Nhập điểm từ file này
                          </button>
                        )}
                        {onOpenSyncWithFile && (
                          <button
                            type="button"
                            onClick={() => onOpenSyncWithFile(activeFile)}
                            className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-bold"
                          >
                            Chuẩn hóa HS từ file này
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <div
                    className={`border rounded-xl p-3.5 ${
                      ROUNDTRIP_BADGE[activeSheetInfo.roundtripStatus].boxCls
                    }`}
                  >
                    <div className="text-[11px] font-bold uppercase opacity-75">
                      Khả năng nạp ngược CSDL
                    </div>
                    <div className="font-bold text-sm mt-1 flex items-center gap-1.5">
                      {activeSheetInfo.canInjectForCsdlRoundtrip ? (
                        <CheckCircle2 size={16} className="shrink-0" />
                      ) : (
                        <ShieldAlert size={16} className="shrink-0" />
                      )}
                      <span>{ROUNDTRIP_BADGE[activeSheetInfo.roundtripStatus].label}</span>
                    </div>
                    <p className="text-xs mt-1 leading-relaxed">
                      {activeSheetInfo.roundtripReason}
                    </p>
                  </div>
                </div>

                {/* Detailed checklist */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {activeSheetInfo.checks.map((chk) => (
                    <div
                      key={chk.id}
                      className="flex items-start gap-2 text-xs p-2.5 rounded-xl border border-slate-200 bg-slate-50/50"
                    >
                      <CheckIcon status={chk.status} />
                      <div>
                        <span className="font-bold text-slate-800">{chk.label}: </span>
                        <span className="text-slate-600">{chk.detail}</span>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Student match summary */}
                {studentMatchPreview && (
                  <div className="bg-blue-50/80 border border-blue-200 rounded-xl p-3 text-xs text-blue-950 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <strong>Đối chiếu với {students.length} HS lớp {classData.name}:</strong>{" "}
                      khớp{" "}
                      <strong className="text-emerald-700">
                        {studentMatchPreview.counts.update +
                          studentMatchPreview.counts.unchanged}
                      </strong>{" "}
                      HS • chưa có trên PEM:{" "}
                      <strong>{studentMatchPreview.counts.create}</strong> • trùng tên:{" "}
                      <strong>{studentMatchPreview.counts.ambiguous}</strong> • chỉ có trên PEM:{" "}
                      <strong>{studentMatchPreview.counts.extraOnPem}</strong>
                    </div>
                  </div>
                )}

                {/* Injection options */}
                {activeSheetInfo.canInjectForCsdlRoundtrip && (
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2 text-xs sm:text-sm">
                    <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-800">
                      <input
                        type="checkbox"
                        checked={onlyOfficialAverage}
                        onChange={(e) => setOnlyOfficialAverage(e.target.checked)}
                        className="w-4 h-4 accent-indigo-600"
                      />
                      <span>
                        Chỉ ghi ĐTBmhk / ĐTBmcn khi học sinh đủ cột chuẩn TT22 (khuyến nghị khi nạp
                        lên CSDL)
                      </span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-800">
                      <input
                        type="checkbox"
                        checked={rememberTemplate}
                        onChange={(e) => setRememberTemplate(e.target.checked)}
                        className="w-4 h-4 accent-indigo-600"
                      />
                      <span>Lưu nhớ file mẫu CSDL này trên trình duyệt cho lần xuất sau</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-700">
                      <input
                        type="checkbox"
                        checked={includeFormulas}
                        onChange={(e) => setIncludeFormulas(e.target.checked)}
                        className="w-4 h-4 accent-indigo-600"
                      />
                      <span>
                        Chèn công thức Excel động (<code>=ROUND(...)</code>) vào cột ĐTB (tắt để giữ
                        nguyên dạng giá trị tĩnh chuẩn NPOI của CSDL)
                      </span>
                    </label>
                  </div>
                )}

                {lastInjectSummary && (
                  <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5 text-xs sm:text-sm text-emerald-900 flex items-start gap-2">
                    <CheckCircle2 size={18} className="text-emerald-600 shrink-0 mt-0.5" />
                    <div>
                      <strong>Đã tạo file nạp ngược thành công:</strong> bơm{" "}
                      <strong>{lastInjectSummary.updatedCells}</strong> ô điểm cho{" "}
                      <strong>
                        {lastInjectSummary.matchedRows}/{lastInjectSummary.totalTemplateRows}
                      </strong>{" "}
                      học sinh trong file mẫu.
                      {lastInjectSummary.unmatchedTemplate > 0 && (
                        <span>
                          {" "}
                          ({lastInjectSummary.unmatchedTemplate} HS trong mẫu chưa khớp PEM nên giữ
                          nguyên).
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex flex-wrap justify-between items-center gap-3">
          <div className="text-xs text-slate-500">
            Mẹo: Tải file mẫu từ CSDL (<code>Nhập điểm từ Excel → Tải file mẫu</code> hoặc{" "}
            <code>Xuất Excel</code>) để giữ nguyên 100% metadata của Sở/Bộ.
          </div>
          <div className="flex items-center gap-3 ml-auto">
            <button
              onClick={handleClose}
              disabled={injecting}
              className="px-4 py-2 rounded-xl text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100"
            >
              Đóng
            </button>
            <button
              onClick={handleInjectAndDownload}
              disabled={
                injecting || !activeSheetInfo?.canInjectForCsdlRoundtrip
              }
              className="px-5 py-2 rounded-xl text-sm font-bold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 flex items-center gap-2 shadow-sm"
            >
              {injecting ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <Download size={16} />
              )}
              <span>Bơm điểm PEM vào file mẫu này &amp; Tải về</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
