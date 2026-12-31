"use client";

import React, { useState, useEffect, use, useMemo, useCallback } from "react";
import ProtectedRoute from "@/components/ProtectedRoute";
import { studentService, StudentData } from "@/lib/services/student.service";
import { classService, ClassData } from "@/lib/services/class.service";
import { gradeService, GradeData } from "@/lib/services/grade.service";
import { assignmentService } from "@/lib/services/assignment.service";
import { useAuth } from "@/contexts/AuthContext";
import {
  classifyStudentTT22,
  computeSemesterResult,
  computeYearResultDetailed,
  detectSubjectGradeMode,
  formatGradeCellDisplay,
  getRecommendedTxCount,
  type GradeCellValue,
  type GradeMode,
  type TT22AcademicLevel,
} from "@/lib/services/tt22GradeRules";
import { normalizeDobToVi, normalizeGender } from "@/lib/services/csdlGradeExcel";
import type { HomeroomSummaryExportRequest } from "@/lib/services/csdlGradeExport.server";
import { doc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase/client";
import { useSearchParams, useRouter } from "next/navigation";
import {
  Loader2,
  ArrowLeft,
  Users,
  FileSpreadsheet,
  X,
  Printer,
} from "lucide-react";
import Link from "next/link";
import toast from "react-hot-toast";

const LEVEL_BADGE_CLASS: Record<TT22AcademicLevel, string> = {
  "Tốt": "bg-blue-100 text-blue-800 border-blue-200",
  "Khá": "bg-emerald-100 text-emerald-800 border-emerald-200",
  "Đạt": "bg-amber-100 text-amber-800 border-amber-200",
  "Chưa đạt": "bg-red-100 text-red-800 border-red-200",
  "Chưa đủ điểm": "bg-slate-100 text-slate-600 border-slate-200",
};

export default function HomeroomGradeSummaryPage({
  params,
}: {
  params: Promise<{ classId: string }>;
}) {
  const resolvedParams = use(params);
  const classId = resolvedParams.classId;
  const searchParams = useSearchParams();
  const router = useRouter();
  const { user } = useAuth();

  const academicYear = searchParams.get("academicYear") || "";

  const [classData, setClassData] = useState<ClassData | null>(null);
  const [students, setStudents] = useState<StudentData[]>([]);
  const [grades, setGrades] = useState<
    Record<string, Record<string, Record<number, GradeData>>>
  >({});
  const [subjects, setSubjects] = useState<string[]>([]);
  const [homeroomTeacherName, setHomeroomTeacherName] = useState("");

  // 1: HK1, 2: HK2, 3: Cả năm
  const [viewMode, setViewMode] = useState<1 | 2 | 3>(1);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  const [selectedStudent, setSelectedStudent] = useState<StudentData | null>(
    null
  );

  useEffect(() => {
    if (!academicYear) {
      toast.error("Thiếu thông tin năm học.");
      router.push("/dashboard/grades");
      return;
    }

    const fetchData = async () => {
      try {
        setLoading(true);
        const cls = await classService.getClassById(classId);
        if (!cls) throw new Error("Không tìm thấy lớp.");
        setClassData(cls);

        const [stds, allGrades, assigns] = await Promise.all([
          studentService.getStudentsByClassId(classId),
          gradeService.getAllGradesForClass(classId, academicYear),
          assignmentService.getAssignmentsByClassId(classId),
        ]);
        setStudents(stds);

        const gvcn = assigns.find((a) => a.role === "GVCN" || a.role === "PCN");
        if (gvcn?.teacherId) {
          const uSnap = await getDoc(doc(db, "users", gvcn.teacherId));
          if (uSnap.exists()) {
            setHomeroomTeacherName(String(uSnap.data().fullName || ""));
          }
        }

        const gradeMap: Record<
          string,
          Record<string, Record<number, GradeData>>
        > = {};
        const subjectSet = new Set<string>();

        assigns.forEach((a) => {
          if (a.role === "GVBM" && a.subject?.trim()) {
            subjectSet.add(a.subject.trim());
          }
        });

        stds.forEach((std) => {
          gradeMap[std.id!] = {};
        });

        allGrades.forEach((g) => {
          if (!g.studentId) return;
          if (!gradeMap[g.studentId]) {
            gradeMap[g.studentId] = {};
          }
          if (!gradeMap[g.studentId][g.subject]) {
            gradeMap[g.studentId][g.subject] = {};
          }
          gradeMap[g.studentId][g.subject][g.semester] = g;
          subjectSet.add(g.subject);
        });

        setGrades(gradeMap);
        setSubjects(Array.from(subjectSet).sort());
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : "Lỗi tải dữ liệu";
        toast.error(msg);
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, [classId, academicYear, router]);

  const subjectModes = useMemo(() => {
    const map: Record<string, GradeMode> = {};
    subjects.forEach((subj) => {
      let mode = detectSubjectGradeMode(subj);
      for (const sid of Object.keys(grades)) {
        const sGrades = grades[sid]?.[subj];
        if (!sGrades) continue;
        for (const sem of [1, 2]) {
          const g = sGrades[sem];
          if (
            g &&
            (g.gradeMode === "comment" ||
              g.average === "Đ" ||
              g.average === "CĐ" ||
              g.average === "M")
          ) {
            mode = "comment";
            break;
          }
        }
        if (mode === "comment") break;
      }
      map[subj] = mode;
    });
    return map;
  }, [subjects, grades]);

  const getSubjectResult = useCallback(
    (
      studentId: string,
      subject: string,
      mode: 1 | 2 | 3
    ): {
      official: GradeCellValue;
      provisional: GradeCellValue;
      isProvisional: boolean;
      missingParts: string[];
    } => {
      const subjGrades = grades[studentId]?.[subject];
      if (!subjGrades) {
        return {
          official: null,
          provisional: null,
          isProvisional: false,
          missingParts: [],
        };
      }

      const gradeMode = subjectModes[subject] || "score";
      const minTx = getRecommendedTxCount(subject);

      const evalSem = (g?: GradeData) => {
        if (!g) {
          return {
            official: null as GradeCellValue,
            provisional: null as GradeCellValue,
            isProvisional: false,
            missingParts: [] as string[],
          };
        }
        const hasComp = [g.tx1, g.tx2, g.tx3, g.tx4, g.tx5, g.gk, g.ck].some(
          (v) => v != null && String(v) !== ""
        );
        if (!hasComp && g.average != null) {
          return {
            official: g.officialAverage ?? g.average,
            provisional: g.average,
            isProvisional: false,
            missingParts: [] as string[],
          };
        }
        const res = computeSemesterResult(g, gradeMode, minTx);
        return {
          official: res.officialValue,
          provisional: res.provisionalValue,
          isProvisional: res.isProvisional,
          missingParts: res.missingParts,
        };
      };

      if (mode === 1) return evalSem(subjGrades[1]);
      if (mode === 2) return evalSem(subjGrades[2]);

      const h1 = evalSem(subjGrades[1]);
      const h2 = evalSem(subjGrades[2]);
      const year = computeYearResultDetailed(
        h1.official ?? h1.provisional,
        h2.official ?? h2.provisional,
        gradeMode
      );
      const official =
        h1.official !== null && h2.official !== null
          ? year.officialValue
          : null;
      return {
        official,
        provisional: year.provisionalValue,
        isProvisional: year.provisionalValue !== null && official === null,
        missingParts: [...h1.missingParts, ...h2.missingParts],
      };
    },
    [grades, subjectModes]
  );

  const getSubjectAverage = useCallback(
    (studentId: string, subject: string, mode: 1 | 2 | 3): GradeCellValue => {
      return getSubjectResult(studentId, subject, mode).official;
    },
    [getSubjectResult]
  );

  const expectedCounts = useMemo(() => {
    let expectedScoredCount = 0;
    let expectedCommentCount = 0;
    subjects.forEach((s) => {
      if ((subjectModes[s] || "score") === "comment") expectedCommentCount++;
      else expectedScoredCount++;
    });
    return { expectedScoredCount, expectedCommentCount };
  }, [subjects, subjectModes]);

  const studentClassifications = useMemo(() => {
    const map: Record<string, ReturnType<typeof classifyStudentTT22>> = {};
    students.forEach((std) => {
      const sid = std.id!;
      const items = subjects.map((subj) => ({
        subject: subj,
        mode: subjectModes[subj] || "score",
        value: getSubjectAverage(sid, subj, viewMode),
      }));
      map[sid] = classifyStudentTT22(items, expectedCounts);
    });
    return map;
  }, [students, subjects, subjectModes, viewMode, getSubjectAverage, expectedCounts]);

  const levelSummary = useMemo(() => {
    const counts: Record<TT22AcademicLevel, number> = {
      "Tốt": 0,
      "Khá": 0,
      "Đạt": 0,
      "Chưa đạt": 0,
      "Chưa đủ điểm": 0,
    };
    students.forEach((s) => {
      const lv = studentClassifications[s.id!]?.level || "Chưa đủ điểm";
      counts[lv]++;
    });
    return counts;
  }, [students, studentClassifications]);

  const exportExcel = async () => {
    if (!user) {
      toast.error("Vui lòng đăng nhập lại.");
      return;
    }
    setExporting(true);
    const toastId = toast.loading("Đang xuất Bảng tổng hợp TT22 chuẩn CSDL...");
    try {
      const token = await user.getIdToken();
      const payload: HomeroomSummaryExportRequest = {
        type: "homeroom-summary",
        className: classData?.name || "",
        academicYear,
        periodLabel:
          viewMode === 1
            ? "Học kỳ 1"
            : viewMode === 2
            ? "Học kỳ 2"
            : "Cả năm",
        teacherName: homeroomTeacherName,
        subjects,
        rows: students.map((std) => {
          const subjectValues: Record<string, GradeCellValue> = {};
          subjects.forEach((subj) => {
            subjectValues[subj] = getSubjectAverage(std.id!, subj, viewMode);
          });
          const clsResult = studentClassifications[std.id!];
          return {
            studentCode: std.studentCode || "",
            fullName: std.fullName,
            dob: normalizeDobToVi(std.dob) || std.dob || "",
            gender: normalizeGender(std.gender) || "",
            subjectValues,
            scoreAvg: clsResult?.scoreAvg ?? null,
            tt22Level: clsResult?.level || "Chưa đủ điểm",
          };
        }),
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
        throw new Error("Không thể xuất file Excel tổng hợp");
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Tong_Hop_Diem_${classData?.name}_${
        viewMode === 1 ? "HK1" : viewMode === 2 ? "HK2" : "CaNam"
      }_TT22.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success("Đã tải file Excel Tổng hợp TT22!", { id: toastId });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Lỗi khi xuất Excel";
      toast.error(msg, { id: toastId });
    } finally {
      setExporting(false);
    }
  };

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
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
          <div>
            <div className="flex items-center gap-3 mb-2">
              <Link
                href="/dashboard/grades"
                className="p-2 bg-slate-200 hover:bg-slate-300 rounded-full transition-colors text-slate-600"
              >
                <ArrowLeft size={18} />
              </Link>
              <h1 className="text-2xl lg:text-3xl font-bold text-slate-800 flex items-center gap-2">
                <Users className="text-blue-500" />
                Tổng hợp điểm Lớp {classData?.name}
              </h1>
            </div>
            <p className="text-slate-500 ml-12">
              Năm học: {academicYear} • Xếp loại học tập theo Thông tư 22/2021
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="bg-slate-100 p-1 rounded-lg flex mr-2">
              <button
                onClick={() => setViewMode(1)}
                className={`px-4 py-2 text-sm font-semibold rounded-md transition-all ${
                  viewMode === 1
                    ? "bg-white shadow-sm text-blue-600"
                    : "text-slate-500 hover:text-slate-700"
                }`}
              >
                Học kỳ 1
              </button>
              <button
                onClick={() => setViewMode(2)}
                className={`px-4 py-2 text-sm font-semibold rounded-md transition-all ${
                  viewMode === 2
                    ? "bg-white shadow-sm text-blue-600"
                    : "text-slate-500 hover:text-slate-700"
                }`}
              >
                Học kỳ 2
              </button>
              <button
                onClick={() => setViewMode(3)}
                className={`px-4 py-2 text-sm font-semibold rounded-md transition-all ${
                  viewMode === 3
                    ? "bg-white shadow-sm text-blue-600"
                    : "text-slate-500 hover:text-slate-700"
                }`}
              >
                Cả năm
              </button>
            </div>

            <button
              onClick={exportExcel}
              disabled={exporting}
              className="flex items-center gap-2 bg-emerald-100 text-emerald-700 hover:bg-emerald-200 px-4 py-2 rounded-lg font-bold transition-colors disabled:opacity-50"
            >
              {exporting ? (
                <Loader2 size={18} className="animate-spin" />
              ) : (
                <FileSpreadsheet size={18} />
              )}
              <span className="hidden sm:inline">Xuất Excel TT22</span>
            </button>

            <Link
              href={`/dashboard/print/midterm-evaluation?classId=${classId}&semester=${
                viewMode === 2 ? 2 : 1
              }`}
              target="_blank"
              className="flex items-center gap-2 bg-purple-100 text-purple-700 hover:bg-purple-200 px-4 py-2 rounded-lg font-bold transition-colors shadow-sm"
              title="In hoặc xuất PDF phiếu báo điểm giữa kỳ cho cả lớp"
            >
              <Printer size={18} />
              <span className="hidden sm:inline">In Phiếu GHKI</span>
            </Link>
          </div>
        </div>

        {/* Thống kê xếp loại TT22 */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mb-6">
          <div className="bg-blue-50 border border-blue-200 rounded-xl p-3.5">
            <div className="text-xs font-bold text-blue-700 uppercase">Tốt</div>
            <div className="text-2xl font-black text-blue-900 mt-0.5">
              {levelSummary["Tốt"]}
            </div>
          </div>
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5">
            <div className="text-xs font-bold text-emerald-700 uppercase">Khá</div>
            <div className="text-2xl font-black text-emerald-900 mt-0.5">
              {levelSummary["Khá"]}
            </div>
          </div>
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5">
            <div className="text-xs font-bold text-amber-700 uppercase">Đạt</div>
            <div className="text-2xl font-black text-amber-900 mt-0.5">
              {levelSummary["Đạt"]}
            </div>
          </div>
          <div className="bg-red-50 border border-red-200 rounded-xl p-3.5">
            <div className="text-xs font-bold text-red-700 uppercase">Chưa đạt</div>
            <div className="text-2xl font-black text-red-900 mt-0.5">
              {levelSummary["Chưa đạt"]}
            </div>
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 col-span-2 sm:col-span-1">
            <div className="text-xs font-bold text-slate-600 uppercase">
              Chưa đủ môn
            </div>
            <div className="text-2xl font-black text-slate-800 mt-0.5">
              {levelSummary["Chưa đủ điểm"]}
            </div>
          </div>
        </div>

        <div className="bg-blue-50 text-blue-800 p-4 rounded-xl mb-6 text-sm">
          Nhấn vào từng học sinh trong danh sách để xem chi tiết điểm thành phần (TX1–TX5,
          GK, CK) và <strong>Nhận xét</strong> của các Giáo viên bộ môn.
        </div>

        {/* Grade Grid */}
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse whitespace-nowrap min-w-[850px]">
              <thead>
                <tr className="bg-slate-800 text-white text-sm font-semibold">
                  <th className="p-3 w-12 text-center border-r border-slate-700">
                    STT
                  </th>
                  <th className="p-3 border-r border-slate-700">
                    Mã Bộ GD&amp;ĐT / Họ và tên
                  </th>
                  {subjects.map((subj) => (
                    <th
                      key={subj}
                      className="p-3 text-center border-r border-slate-700 w-24"
                    >
                      <div>{subj}</div>
                      {subjectModes[subj] === "comment" && (
                        <div className="text-[10px] font-normal text-purple-200">
                          (Đ/CĐ)
                        </div>
                      )}
                    </th>
                  ))}
                  <th className="p-3 text-center w-24 border-r border-slate-700 bg-slate-900">
                    ĐTB tham khảo
                  </th>
                  <th className="p-3 text-center w-36 bg-slate-900 text-amber-300">
                    Xếp loại TT22
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {students.length === 0 ? (
                  <tr>
                    <td
                      colSpan={subjects.length + 4}
                      className="p-8 text-center text-slate-500"
                    >
                      Lớp chưa có học sinh nào.
                    </td>
                  </tr>
                ) : (
                  students.map((student, index) => {
                    const clsRes = studentClassifications[student.id!];
                    const overallAvg = clsRes?.scoreAvg ?? null;
                    const level = clsRes?.level || "Chưa đủ điểm";

                    return (
                      <tr
                        key={student.id}
                        onClick={() => setSelectedStudent(student)}
                        className="hover:bg-blue-50 transition-colors cursor-pointer group"
                      >
                        <td className="p-3 text-center text-slate-500 border-r border-slate-100 group-hover:bg-blue-100/50">
                          {index + 1}
                        </td>
                        <td className="p-3 border-r border-slate-100 group-hover:bg-blue-100/50">
                          <p className="font-bold text-slate-800 text-sm">
                            {student.fullName}
                          </p>
                          <p className="text-xs text-slate-400 font-mono mt-0.5">
                            {student.studentCode}
                          </p>
                        </td>

                        {subjects.map((subj) => {
                          const cellRes = getSubjectResult(
                            student.id!,
                            subj,
                            viewMode
                          );
                          const isComment = subjectModes[subj] === "comment";
                          return (
                            <td
                              key={subj}
                              className="p-3 text-center border-r border-slate-100"
                            >
                              {cellRes.official !== null ? (
                                <span
                                  className={`font-bold ${
                                    isComment && cellRes.official === "CĐ"
                                      ? "text-red-700 bg-red-100 px-2 py-0.5 rounded"
                                      : isComment &&
                                        (cellRes.official === "Đ" ||
                                          cellRes.official === "M")
                                      ? "text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded"
                                      : "text-slate-700"
                                  }`}
                                >
                                  {formatGradeCellDisplay(cellRes.official)}
                                </span>
                              ) : cellRes.isProvisional ? (
                                <span
                                  className="text-xs italic font-semibold text-amber-700"
                                  title={`Điểm tạm tính — chưa chốt CSDL (${cellRes.missingParts.join(", ") || "chưa đủ cột"})`}
                                >
                                  {formatGradeCellDisplay(cellRes.provisional)}
                                  <sup className="text-[9px] not-italic font-bold ml-0.5">
                                    tạm
                                  </sup>
                                </span>
                              ) : (
                                <span className="font-bold text-slate-300">-</span>
                              )}
                            </td>
                          );
                        })}

                        <td className="p-3 text-center border-r border-slate-100 bg-slate-50 group-hover:bg-blue-100 transition-colors">
                          <span className="font-bold text-sm text-slate-800">
                            {overallAvg ?? "-"}
                          </span>
                        </td>

                        <td className="p-3 text-center bg-slate-50 group-hover:bg-blue-100 transition-colors">
                          <span
                            className={`inline-block px-2.5 py-1 rounded-full border font-bold text-xs ${LEVEL_BADGE_CLASS[level]}`}
                            title={
                              clsRes?.missingSubjects?.length
                                ? `Chưa đủ cột chốt ở ${clsRes.missingSubjects.length} môn: ${clsRes.missingSubjects.join(", ")}`
                                : undefined
                            }
                          >
                            {level}
                          </span>
                          {level === "Chưa đủ điểm" &&
                            clsRes?.missingSubjects &&
                            clsRes.missingSubjects.length > 0 && (
                              <div className="text-[10px] text-slate-500 mt-0.5">
                                Thiếu {clsRes.missingSubjects.length} môn
                              </div>
                            )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Modal Chi tiết Học Sinh */}
        {selectedStudent && (
          <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl shadow-xl w-full max-w-4xl max-h-[90vh] flex flex-col animate-in zoom-in-95 duration-200">
              <div className="flex justify-between items-center p-5 border-b border-slate-100">
                <div>
                  <div className="flex items-center gap-3">
                    <h3 className="text-xl font-bold text-slate-800">
                      {selectedStudent.fullName}
                    </h3>
                    {studentClassifications[selectedStudent.id!] && (
                      <span
                        className={`px-2.5 py-0.5 rounded-full border text-xs font-bold ${
                          LEVEL_BADGE_CLASS[
                            studentClassifications[selectedStudent.id!].level
                          ]
                        }`}
                      >
                        TT22:{" "}
                        {studentClassifications[selectedStudent.id!].level}
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-slate-500">
                    Mã Bộ GD&amp;ĐT: {selectedStudent.studentCode} • NS:{" "}
                    {normalizeDobToVi(selectedStudent.dob) ||
                      selectedStudent.dob ||
                      "-"}{" "}
                    • GT: {normalizeGender(selectedStudent.gender) || "-"}
                  </p>
                </div>
                <button
                  onClick={() => setSelectedStudent(null)}
                  className="p-2 hover:bg-slate-100 rounded-full text-slate-500 transition-colors"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="overflow-y-auto p-5">
                <div className="space-y-4">
                  {subjects.map((subj) => {
                    const subjGrades = grades[selectedStudent.id!]?.[subj];
                    if (!subjGrades) return null;

                    const gHK1 = subjGrades[1];
                    const gHK2 = subjGrades[2];
                    const activeG = viewMode === 1 ? gHK1 : gHK2;
                    const hk1Val = getSubjectAverage(
                      selectedStudent.id!,
                      subj,
                      1
                    );
                    const hk2Val = getSubjectAverage(
                      selectedStudent.id!,
                      subj,
                      2
                    );
                    const yearVal = getSubjectAverage(
                      selectedStudent.id!,
                      subj,
                      3
                    );

                    return (
                      <div
                        key={subj}
                        className="border border-slate-200 rounded-xl overflow-hidden"
                      >
                        <div className="bg-slate-50 p-3 border-b border-slate-200 flex justify-between items-center">
                          <h4 className="font-bold text-slate-800">{subj}</h4>
                          <div className="flex gap-4 text-sm font-semibold">
                            <span className="text-slate-600">
                              HK1:{" "}
                              {formatGradeCellDisplay(hk1Val) || "-"}
                            </span>
                            <span className="text-slate-600">
                              HK2:{" "}
                              {formatGradeCellDisplay(hk2Val) || "-"}
                            </span>
                            <span className="text-blue-700">
                              Cả năm: {formatGradeCellDisplay(yearVal) || "-"}
                            </span>
                          </div>
                        </div>
                        <div className="p-4 grid grid-cols-1 md:grid-cols-3 gap-4">
                          <div className="md:col-span-2 space-y-2">
                            <div className="grid grid-cols-4 gap-2 text-center">
                              <div className="bg-slate-50 p-2 rounded border border-slate-200">
                                <p className="text-xs text-slate-500 mb-1 font-semibold">
                                  Thường xuyên (TX1–5)
                                </p>
                                <p className="font-bold text-slate-800">
                                  {[
                                    activeG?.tx1,
                                    activeG?.tx2,
                                    activeG?.tx3,
                                    activeG?.tx4,
                                    activeG?.tx5,
                                  ]
                                    .filter((x) => x != null && String(x) !== "")
                                    .join(" • ") || "-"}
                                </p>
                              </div>
                              <div className="bg-amber-50 p-2 rounded border border-amber-200">
                                <p className="text-xs text-amber-600 mb-1 font-semibold">
                                  Giữa kỳ
                                </p>
                                <p className="font-bold text-amber-700">
                                  {formatGradeCellDisplay(activeG?.gk) || "-"}
                                </p>
                              </div>
                              <div className="bg-emerald-50 p-2 rounded border border-emerald-200">
                                <p className="text-xs text-emerald-600 mb-1 font-semibold">
                                  Cuối kỳ
                                </p>
                                <p className="font-bold text-emerald-700">
                                  {formatGradeCellDisplay(activeG?.ck) || "-"}
                                </p>
                              </div>
                              <div className="bg-blue-50 p-2 rounded border border-blue-200">
                                <p className="text-xs text-blue-600 mb-1 font-semibold">
                                  KQ ({viewMode === 1 ? "HK1" : "HK2"})
                                </p>
                                <p className="font-bold text-lg text-blue-700">
                                  {formatGradeCellDisplay(activeG?.average) ||
                                    "-"}
                                </p>
                              </div>
                            </div>
                          </div>

                          <div className="md:col-span-1">
                            <p className="text-xs font-bold text-slate-500 mb-2 uppercase">
                              Nhận xét của giáo viên (HK
                              {viewMode === 1 ? 1 : 2})
                            </p>
                            <div className="bg-yellow-50/50 p-3 rounded-lg border border-yellow-100 text-sm min-h-[4.5rem]">
                              {activeG?.comment ? (
                                <span className="text-slate-700 italic">
                                  &quot;{activeG.comment}&quot;
                                </span>
                              ) : (
                                <span className="text-slate-400 italic">
                                  Chưa có nhận xét.
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}

                  {subjects.length === 0 && (
                    <div className="text-center py-8 text-slate-500">
                      Chưa có điểm thành phần nào được nhập.
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </ProtectedRoute>
  );
}
