"use client";

import React, { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { classService, ClassData } from "@/lib/services/class.service";
import { studentService, StudentData } from "@/lib/services/student.service";
import { gradeService, GradeData } from "@/lib/services/grade.service";
import { assignmentService } from "@/lib/services/assignment.service";
import { normalizeDobToVi, normalizeGender } from "@/lib/services/csdlGradeExcel";
import {
  computeSemesterResult,
  computeSubjectStats,
  computeYearResultDetailed,
  detectSubjectGradeMode,
  formatGradeCellDisplay,
  getRecommendedTxCount,
} from "@/lib/services/tt22GradeRules";
import { doc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase/client";
import { Loader2 } from "lucide-react";

const TX_FIELDS = ["tx1", "tx2", "tx3", "tx4", "tx5"] as const;

function PrintGradebookContent() {
  const searchParams = useSearchParams();
  const classId = searchParams.get("classId") || "";
  const subject = searchParams.get("subject") || "";
  const academicYear = searchParams.get("academicYear") || "";
  const semester = (parseInt(searchParams.get("semester") || "1", 10) === 2 ? 2 : 1) as 1 | 2;
  const requestedTxCols = parseInt(searchParams.get("txCols") || "0", 10);

  const missingParams = !classId || !subject || !academicYear;

  const [classData, setClassData] = useState<ClassData | null>(null);
  const [students, setStudents] = useState<StudentData[]>([]);
  const [gradeMap, setGradeMap] = useState<Record<string, Record<number, GradeData>>>({});
  const [teacherName, setTeacherName] = useState("");
  const [loading, setLoading] = useState(!missingParams);

  useEffect(() => {
    if (missingParams) return;

    const fetchAll = async () => {
      try {
        const [cls, stds, allGrades, assigns] = await Promise.all([
          classService.getClassById(classId),
          studentService.getStudentsByClassId(classId),
          gradeService.getAllSemesterGrades(classId, subject, academicYear),
          assignmentService.getAssignmentsByClassId(classId),
        ]);

        setClassData(cls);
        setStudents(stds);

        const map: Record<string, Record<number, GradeData>> = {};
        stds.forEach((s) => {
          if (s.id) map[s.id] = {};
        });
        allGrades.forEach((g) => {
          if (!map[g.studentId]) map[g.studentId] = {};
          map[g.studentId][g.semester] = g;
        });
        setGradeMap(map);

        const subjAssign = assigns.find(
          (a) =>
            a.role === "GVBM" &&
            a.subject?.trim().toLowerCase() === subject.trim().toLowerCase()
        );
        if (subjAssign?.teacherId) {
          const uSnap = await getDoc(doc(db, "users", subjAssign.teacherId));
          if (uSnap.exists()) {
            setTeacherName(String(uSnap.data().fullName || ""));
          }
        }

        setLoading(false);
        setTimeout(() => {
          window.print();
        }, 800);
      } catch (err) {
        console.error("Print gradebook load error:", err);
        setLoading(false);
      }
    };

    fetchAll();
  }, [missingParams, classId, subject, academicYear]);

  const gradeMode = useMemo(() => {
    const hasCommentVal = Object.values(gradeMap).some((sems) =>
      [1, 2].some((sem) => {
        const g = sems[sem];
        if (!g) return false;
        return [g.tx1, g.tx2, g.tx3, g.tx4, g.tx5, g.gk, g.ck, g.average].some(
          (v) => v === "Đ" || v === "CĐ" || v === "M"
        );
      })
    );
    return hasCommentVal ? "comment" : detectSubjectGradeMode(subject);
  }, [gradeMap, subject]);

  const visibleTxCount = useMemo(() => {
    let maxUsed = 0;
    Object.values(gradeMap).forEach((sems) => {
      const g = sems[semester];
      if (!g) return;
      TX_FIELDS.forEach((f, idx) => {
        const v = g[f];
        if (v !== null && v !== undefined && String(v).trim() !== "") {
          maxUsed = Math.max(maxUsed, idx + 1);
        }
      });
    });
    return Math.min(
      5,
      Math.max(2, requestedTxCols || getRecommendedTxCount(subject), maxUsed)
    );
  }, [gradeMap, semester, requestedTxCols, subject]);

  const stats = useMemo(() => {
    const minTx = getRecommendedTxCount(subject);
    const items = students.map((s) => {
      const g = gradeMap[s.id!]?.[semester];
      if (!g) return { value: null, isComplete: false };
      return computeSemesterResult(g, gradeMode, minTx);
    });
    return computeSubjectStats(items, gradeMode);
  }, [students, gradeMap, semester, gradeMode, subject]);

  if (loading) {
    return (
      <div className="flex justify-center items-center h-screen bg-slate-50">
        <Loader2 className="animate-spin text-blue-600 w-10 h-10" />
        <span className="ml-3 text-slate-600 font-semibold">
          Đang chuẩn bị sổ điểm A4 ngang...
        </span>
      </div>
    );
  }

  if (!classData) {
    return (
      <div className="p-10 text-center text-slate-600">
        Không tìm thấy dữ liệu lớp học để in sổ điểm.
      </div>
    );
  }

  const activeTxFields = TX_FIELDS.slice(0, visibleTxCount);

  return (
    <div className="bg-slate-200 min-h-screen py-8 print:bg-white print:py-0 print:block flex flex-col items-center">
      {/* Print Controls */}
      <div className="mb-4 print:hidden flex gap-3">
        <button
          onClick={() => window.print()}
          className="bg-blue-600 text-white px-5 py-2 rounded-lg font-bold shadow hover:bg-blue-700"
        >
          In Sổ điểm (hoặc Lưu PDF)
        </button>
        <button
          onClick={() => window.close()}
          className="bg-white text-slate-700 px-5 py-2 rounded-lg font-bold border border-slate-300 hover:bg-slate-100"
        >
          Đóng tab
        </button>
      </div>

      <style
        dangerouslySetInnerHTML={{
          __html: `
            @import url('https://fonts.googleapis.com/css2?family=Tinos:ital,wght@0,400;0,700;1,400;1,700&display=swap');
            @page { size: A4 landscape; margin: 10mm; }
            @media print {
              html, body { background: white; margin: 0; padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
            }
            .font-tinos { font-family: 'Tinos', 'Times New Roman', serif; }
          `,
        }}
      />

      <div className="w-[277mm] bg-white text-black font-tinos p-6 print:p-0 shadow-xl print:shadow-none">
        {/* Header block */}
        <div className="flex justify-between items-start mb-2">
          <div className="text-center">
            <p className="text-[13px] uppercase">UBND PHƯỜNG NGHĨA ĐÔ</p>
            <p className="text-[13px] font-bold uppercase">
              TRƯỜNG TH - THCS PASCAL
            </p>
          </div>
          <div className="text-right text-[12px] italic">
            Năm học: {academicYear} • Học kỳ: {semester === 2 ? "II" : "I"}
          </div>
        </div>

        <div className="text-center my-3">
          <h1 className="text-[18px] font-bold uppercase">
            BẢNG ĐIỂM HỌC KỲ (CHUẨN CSDL)
          </h1>
          <p className="text-[14px] mt-1">
            Lớp: <strong>{classData.name}</strong> • Môn học:{" "}
            <strong className="uppercase">{subject}</strong>
            {teacherName && (
              <>
                {" "}
                • Giáo viên: <strong>{teacherName}</strong>
              </>
            )}
          </p>
        </div>

        {/* Table */}
        <table className="w-full border-collapse border border-black text-[12px]">
          <thead>
            <tr className="bg-slate-100">
              <th rowSpan={2} className="border border-black p-1 text-center w-9">
                STT
              </th>
              <th rowSpan={2} className="border border-black p-1 text-center w-24">
                Mã định danh
                <br />
                Bộ GD&amp;ĐT
              </th>
              <th rowSpan={2} className="border border-black p-1 text-left pl-2 w-44">
                Họ và tên
              </th>
              <th rowSpan={2} className="border border-black p-1 text-center w-20">
                Ngày sinh
              </th>
              <th rowSpan={2} className="border border-black p-1 text-center w-11">
                Giới
                <br />
                tính
              </th>
              <th colSpan={visibleTxCount} className="border border-black p-1 text-center">
                ĐĐGtx
              </th>
              <th rowSpan={2} className="border border-black p-1 text-center w-12">
                ĐĐGgk
              </th>
              <th rowSpan={2} className="border border-black p-1 text-center w-12">
                ĐĐGck
              </th>
              <th rowSpan={2} className="border border-black p-1 text-center w-14">
                ĐTBmhk1
              </th>
              <th rowSpan={2} className="border border-black p-1 text-center w-14">
                ĐTBmhk2
              </th>
              <th rowSpan={2} className="border border-black p-1 text-center w-14">
                ĐTBmcn
              </th>
              <th rowSpan={2} className="border border-black p-1 text-left pl-2">
                Nhận xét
              </th>
            </tr>
            <tr className="bg-slate-100">
              {activeTxFields.map((f, idx) => (
                <th key={f} className="border border-black p-1 text-center w-10">
                  {idx + 1}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {students.map((std, idx) => {
              const g1 = gradeMap[std.id!]?.[1];
              const g2 = gradeMap[std.id!]?.[2];
              const g = gradeMap[std.id!]?.[semester];
              const minTx = getRecommendedTxCount(subject);
              const hk1Res = g1 ? computeSemesterResult(g1, gradeMode, minTx) : null;
              const hk2Res = g2 ? computeSemesterResult(g2, gradeMode, minTx) : null;
              const hk1HasComp = Boolean(
                g1 &&
                  [g1.tx1, g1.tx2, g1.tx3, g1.tx4, g1.tx5, g1.gk, g1.ck].some(
                    (v) => v != null && String(v) !== ""
                  )
              );
              const hk2HasComp = Boolean(
                g2 &&
                  [g2.tx1, g2.tx2, g2.tx3, g2.tx4, g2.tx5, g2.gk, g2.ck].some(
                    (v) => v != null && String(v) !== ""
                  )
              );
              const hk1Official = hk1HasComp
                ? hk1Res?.officialValue ?? null
                : g1?.officialAverage ?? g1?.average ?? null;
              const hk2Official = hk2HasComp
                ? hk2Res?.officialValue ?? null
                : g2?.officialAverage ?? g2?.average ?? null;
              const cn = computeYearResultDetailed(
                hk1HasComp && hk1Res ? hk1Res : hk1Official,
                hk2HasComp && hk2Res ? hk2Res : hk2Official,
                gradeMode
              ).officialValue;
              return (
                <tr key={std.id} className="h-[22px]">
                  <td className="border border-black text-center p-1">{idx + 1}</td>
                  <td className="border border-black text-center p-1 font-mono text-[11px]">
                    {std.studentCode}
                  </td>
                  <td className="border border-black p-1 pl-2 font-bold">
                    {std.fullName}
                  </td>
                  <td className="border border-black text-center p-1">
                    {normalizeDobToVi(std.dob) || std.dob || ""}
                  </td>
                  <td className="border border-black text-center p-1">
                    {normalizeGender(std.gender) || ""}
                  </td>
                  {activeTxFields.map((f) => (
                    <td key={f} className="border border-black text-center p-1">
                      {formatGradeCellDisplay(g?.[f])}
                    </td>
                  ))}
                  <td className="border border-black text-center p-1 font-bold">
                    {formatGradeCellDisplay(g?.gk)}
                  </td>
                  <td className="border border-black text-center p-1 font-bold">
                    {formatGradeCellDisplay(g?.ck)}
                  </td>
                  <td className="border border-black text-center p-1 font-bold">
                    {formatGradeCellDisplay(hk1Official)}
                  </td>
                  <td className="border border-black text-center p-1 font-bold">
                    {formatGradeCellDisplay(hk2Official)}
                  </td>
                  <td className="border border-black text-center p-1 font-bold">
                    {formatGradeCellDisplay(cn)}
                  </td>
                  <td className="border border-black p-1 pl-2 text-[11px]">
                    {g?.comment || ""}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {/* Footer stats + signature */}
        <div className="mt-4 flex justify-between items-start text-[12px]">
          <div>
            <p className="font-bold mb-1">
              Thống kê kết quả Học kỳ {semester === 2 ? "II" : "I"} (Sĩ số:{" "}
              {stats.totalStudents}):
            </p>
            {gradeMode === "score" ? (
              <p>
                ĐTB lớp: <strong>{stats.average ?? "-"}</strong> • Tốt:{" "}
                <strong>{stats.totCount}</strong> • Khá:{" "}
                <strong>{stats.khaCount}</strong> • Đạt:{" "}
                <strong>{stats.datCount}</strong> • Chưa đạt:{" "}
                <strong>{stats.chuaDatCount}</strong>
              </p>
            ) : (
              <p>
                Đạt (Đ): <strong>{stats.datCount}</strong> • Chưa đạt (CĐ):{" "}
                <strong>{stats.chuaDatCount}</strong>
              </p>
            )}
          </div>

          <div className="text-center pr-10">
            <p className="font-bold">Người lập biểu</p>
            <p className="italic text-[11px] mb-12">(Ký và ghi rõ họ tên)</p>
            {teacherName && <p className="font-bold">{teacherName}</p>}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function PrintGradebookPage() {
  return (
    <Suspense
      fallback={
        <div className="flex justify-center items-center h-screen bg-slate-50">
          <Loader2 className="animate-spin text-blue-600 w-10 h-10" />
          <span className="ml-3 text-slate-600 font-semibold">
            Đang tải sổ điểm...
          </span>
        </div>
      }
    >
      <PrintGradebookContent />
    </Suspense>
  );
}
