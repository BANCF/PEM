"use client";

import React, { useEffect, useMemo, useState } from "react";
import type { User as FirebaseUser } from "firebase/auth";
import { doc, getDoc, updateDoc } from "firebase/firestore";
import { db } from "@/lib/firebase/client";
import type { UserProfile } from "@/contexts/AuthContext";
import type { ClassData } from "@/lib/services/class.service";
import type { StudentData } from "@/lib/services/student.service";
import type { GradeData } from "@/lib/services/grade.service";
import {
  DEFAULT_CLASSHUB_SUBJECT_DICTIONARY,
  type ClasshubGradeColumnKey,
  type ClasshubGradeSyncPayload,
  type ClasshubGradeSyncValidationSummary,
  type ClasshubSubjectDictionary,
} from "@/lib/services/classhub/gradeSyncTypes";
import {
  isOfficialMoetCode,
  normalizeViNameForMatch,
} from "@/lib/services/csdlGradeExcel";
import {
  AlertTriangle,
  CheckCircle2,
  CloudUpload,
  Download,
  ExternalLink,
  Loader2,
  Save,
  X,
} from "lucide-react";
import Link from "next/link";
import toast from "react-hot-toast";

interface ClasshubGradeSyncScaffoldModalProps {
  isOpen: boolean;
  onClose: () => void;
  classData: ClassData;
  subject: string;
  academicYear: string;
  semester: 1 | 2;
  students: StudentData[];
  grades: Record<string, GradeData>;
  profile: UserProfile | null;
  user: FirebaseUser | null;
  onExportCsdlExcel: () => void;
}

const ALL_COLS: ClasshubGradeColumnKey[] = ["TX1", "TX2", "TX3", "TX4", "TX5", "GK", "CK"];

export default function ClasshubGradeSyncScaffoldModal({
  isOpen,
  onClose,
  classData,
  subject,
  academicYear,
  semester,
  students,
  grades,
  profile,
  user,
  onExportCsdlExcel,
}: ClasshubGradeSyncScaffoldModalProps) {
  const [classhubStatus, setClasshubStatus] = useState<string>("NONE");
  const [classhubUsername, setClasshubUsername] = useState<string>("");
  const [subjectDict, setSubjectDict] = useState<ClasshubSubjectDictionary>(
    DEFAULT_CLASSHUB_SUBJECT_DICTIONARY
  );
  const [keywordsInput, setKeywordsInput] = useState<string>("");
  const [selectedCols, setSelectedCols] = useState<ClasshubGradeColumnKey[]>([
    "TX1",
    "TX2",
    "GK",
    "CK",
  ]);
  const [savingDict, setSavingDict] = useState(false);
  const [checking, setChecking] = useState(false);
  const [validationResult, setValidationResult] = useState<{
    message: string;
    summary?: ClasshubGradeSyncValidationSummary;
  } | null>(null);

  useEffect(() => {
    if (!isOpen || !profile?.id) return;
    let active = true;

    const loadUserClasshub = async () => {
      try {
        const snap = await getDoc(doc(db, "users", profile.id));
        if (!active) return;

        setValidationResult(null);

        if (snap.exists()) {
          const data = snap.data();
          setClasshubStatus(String(data.classhubStatus || "NONE"));
          setClasshubUsername(String(data.classhubUsername || ""));
          const mergedDict: ClasshubSubjectDictionary = {
            ...DEFAULT_CLASSHUB_SUBJECT_DICTIONARY,
            ...(data.classhubSubjectDictionary || {}),
          };
          setSubjectDict(mergedDict);
          const existingKw = mergedDict[subject] || [subject];
          setKeywordsInput(existingKw.join(", "));
        }

        const activeCols = ALL_COLS.filter((col) => {
          const field = col.toLowerCase() as keyof GradeData;
          return students.some((s) => {
            const val = grades[s.id!]?.[field];
            return val !== null && val !== undefined && String(val).trim() !== "";
          });
        });
        setSelectedCols(activeCols.length > 0 ? activeCols : ["TX1", "TX2", "GK", "CK"]);
      } catch (err) {
        console.error("Load ClassHub config error:", err);
      }
    };

    loadUserClasshub();

    return () => {
      active = false;
    };
  }, [isOpen, profile?.id, subject, students, grades]);

  const rosterAudit = useMemo(() => {
    const seen = new Map<string, string>();
    const dupes = new Set<string>();
    let officialMoet = 0;

    students.forEach((s) => {
      if (isOfficialMoetCode(s.studentCode)) officialMoet++;
      const key = normalizeViNameForMatch(s.fullName);
      if (seen.has(key)) dupes.add(seen.get(key)!);
      else seen.set(key, s.fullName);
    });

    return {
      officialMoet,
      duplicateNames: Array.from(dupes),
    };
  }, [students]);

  const handleSaveDictionary = async () => {
    if (!profile?.id) return;
    setSavingDict(true);
    try {
      const kwList = keywordsInput
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const nextDict: ClasshubSubjectDictionary = {
        ...subjectDict,
        [subject]: kwList.length > 0 ? kwList : [subject],
      };
      await updateDoc(doc(db, "users", profile.id), {
        classhubSubjectDictionary: nextDict,
      });
      setSubjectDict(nextDict);
      toast.success("Đã lưu từ điển ánh xạ môn học ClassHub!");
    } catch {
      toast.error("Không lưu được từ điển môn học.");
    } finally {
      setSavingDict(false);
    }
  };

  const handleValidatePayload = async () => {
    if (!user) {
      toast.error("Vui lòng đăng nhập lại.");
      return;
    }
    setChecking(true);
    try {
      const token = await user.getIdToken();
      const payload: ClasshubGradeSyncPayload = {
        classId: classData.id!,
        className: classData.name,
        subject,
        classhubSubjectKeywords: keywordsInput
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        academicYear,
        semester,
        columnsToSync: selectedCols,
        rows: students.map((s) => {
          const g = grades[s.id!];
          return {
            studentId: s.id!,
            studentCode: s.studentCode,
            fullName: s.fullName,
            dob: s.dob,
            scores: {
              TX1: selectedCols.includes("TX1") ? g?.tx1 ?? null : null,
              TX2: selectedCols.includes("TX2") ? g?.tx2 ?? null : null,
              TX3: selectedCols.includes("TX3") ? g?.tx3 ?? null : null,
              TX4: selectedCols.includes("TX4") ? g?.tx4 ?? null : null,
              TX5: selectedCols.includes("TX5") ? g?.tx5 ?? null : null,
              GK: selectedCols.includes("GK") ? g?.gk ?? null : null,
              CK: selectedCols.includes("CK") ? g?.ck ?? null : null,
            },
          };
        }),
      };

      const res = await fetch("/api/classhub/sync/grades", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      setValidationResult({
        message: json.message,
        summary: json.validatedSummary,
      });
      if (json.code === "PHASE_2_PENDING") {
        toast.success("Đã kiểm tra & đóng gói dữ liệu sẵn sàng cho Pha 2!");
      } else if (!json.success) {
        toast.error(json.message || "Kiểm tra thất bại");
      }
    } catch {
      toast.error("Lỗi kết nối máy chủ.");
    } finally {
      setChecking(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden text-slate-900">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-indigo-100 text-indigo-700 rounded-xl">
              <CloudUpload size={22} />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-800">
                Chuẩn bị Đồng bộ Điểm lên ClassHub (Pha 2)
              </h2>
              <p className="text-xs text-slate-500">
                Lớp {classData.name} • Môn {subject} • HK{semester} ({academicYear})
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 hover:bg-slate-200 rounded-full text-slate-500 transition-colors"
          >
            <X size={20} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5 text-sm">
          {/* Status checks */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50">
              <div className="text-xs text-slate-500 font-semibold">Tài khoản ClassHub</div>
              <div className="mt-1 flex items-center justify-between">
                <span
                  className={`text-xs font-bold px-2.5 py-0.5 rounded-full ${
                    classhubStatus === "CONNECTED"
                      ? "bg-emerald-100 text-emerald-700"
                      : "bg-amber-100 text-amber-800"
                  }`}
                >
                  {classhubStatus === "CONNECTED"
                    ? `Đã kết nối (${classhubUsername})`
                    : "Chưa liên kết / Cần xác minh"}
                </span>
                <Link
                  href="/dashboard/profile"
                  className="text-xs text-blue-600 hover:underline inline-flex items-center gap-1"
                >
                  Cấu hình <ExternalLink size={12} />
                </Link>
              </div>
            </div>

            <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50">
              <div className="text-xs text-slate-500 font-semibold">Độ chuẩn Mã Bộ GD&amp;ĐT</div>
              <div className="mt-1 font-bold text-slate-800">
                {rosterAudit.officialMoet}/{students.length} học sinh có mã 8–12 chữ số
              </div>
            </div>
          </div>

          {rosterAudit.duplicateNames.length > 0 && (
            <div className="bg-amber-50 border border-amber-300 text-amber-900 p-3 rounded-xl text-xs flex items-start gap-2">
              <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5" />
              <div>
                <strong>Cảnh báo trùng tên trong lớp:</strong>{" "}
                {rosterAudit.duplicateNames.join(", ")}. Khi đẩy lên ClassHub Pro Tools, các em
                trùng tên sẽ cần đối chiếu tay để tránh nhầm ô điểm.
              </div>
            </div>
          )}

          {/* Subject keyword dictionary */}
          <div className="p-4 rounded-xl border border-slate-200 space-y-2">
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wide">
              Từ khóa ánh xạ tên môn trên ClassHub (ngăn cách bằng dấu phẩy)
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={keywordsInput}
                onChange={(e) => setKeywordsInput(e.target.value)}
                placeholder="VD: KHTN, Khoa học tự nhiên, KHTN Lý"
                className="flex-1 px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 text-sm"
              />
              <button
                type="button"
                onClick={handleSaveDictionary}
                disabled={savingDict}
                className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold inline-flex items-center gap-1.5"
              >
                {savingDict ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                <span>Lưu từ điển</span>
              </button>
            </div>
          </div>

          {/* Column selection */}
          <div className="p-4 rounded-xl border border-slate-200 space-y-2">
            <div className="text-xs font-bold text-slate-700 uppercase tracking-wide">
              Các cột điểm sẽ đồng bộ
            </div>
            <div className="flex flex-wrap gap-2">
              {ALL_COLS.map((col) => {
                const checked = selectedCols.includes(col);
                return (
                  <label
                    key={col}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-bold cursor-pointer ${
                      checked
                        ? "bg-blue-50 border-blue-300 text-blue-800"
                        : "bg-white border-slate-200 text-slate-600"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setSelectedCols((prev) =>
                          prev.includes(col) ? prev.filter((c) => c !== col) : [...prev, col]
                        )
                      }
                      className="accent-blue-600"
                    />
                    <span>{col}</span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Validation result */}
          {validationResult && (
            <div className="p-4 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-950 text-xs space-y-2">
              <div className="flex items-start gap-2 font-semibold">
                <CheckCircle2 size={16} className="text-indigo-600 shrink-0 mt-0.5" />
                <span>{validationResult.message}</span>
              </div>
              {validationResult.summary && (
                <div className="pl-6 text-indigo-800">
                  Tổng số điểm đóng gói: <strong>{validationResult.summary.totalScoreCount}</strong>{" "}
                  điểm trên <strong>{validationResult.summary.totalRows}</strong> học sinh (
                  {ALL_COLS.map(
                    (c) => `${c}: ${validationResult.summary!.columnCounts[c] || 0}`
                  ).join(" • ")}
                  )
                </div>
              )}
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex flex-wrap justify-between items-center gap-3">
          <button
            type="button"
            onClick={onExportCsdlExcel}
            className="px-4 py-2 rounded-xl text-xs sm:text-sm font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 inline-flex items-center gap-2"
          >
            <Download size={16} />
            <span>Xuất Excel chuẩn CSDL (dùng ngay)</span>
          </button>

          <div className="flex gap-2">
            <button
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100"
            >
              Đóng
            </button>
            <button
              type="button"
              onClick={handleValidatePayload}
              disabled={checking || selectedCols.length === 0}
              className="px-4 py-2 rounded-xl text-sm font-bold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 inline-flex items-center gap-2"
            >
              {checking ? <Loader2 size={16} className="animate-spin" /> : <CloudUpload size={16} />}
              <span>Kiểm tra &amp; Đóng gói Payload</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
