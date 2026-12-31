"use client";

import React, { useState, useEffect, useMemo } from "react";
import ProtectedRoute from "@/components/ProtectedRoute";
import { useAuth } from "@/contexts/AuthContext";
import { db } from "@/lib/firebase/client";
import { collection, getDocs, query, where } from "firebase/firestore";
import CsdlGradeImportModal from "@/components/grades/CsdlGradeImportModal";
import {
  Loader2,
  BookOpen,
  ChevronRight,
  Users,
  Layers,
  Search,
} from "lucide-react";
import Link from "next/link";
import toast from "react-hot-toast";

interface AssignmentWithClass {
  id: string;
  classId: string;
  className: string;
  grade: string;
  subject: string;
  academicYear: string;
}

export default function GradesIndexPage() {
  const { profile } = useAuth();
  const [assignments, setAssignments] = useState<AssignmentWithClass[]>([]);
  const [homeroomAssignments, setHomeroomAssignments] = useState<
    AssignmentWithClass[]
  >([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [yearFilter, setYearFilter] = useState("ALL");
  const [isBatchModalOpen, setIsBatchModalOpen] = useState(false);

  useEffect(() => {
    const fetchAssignments = async () => {
      try {
        if (!profile) return;

        const classSnap = await getDocs(collection(db, "classes"));
        const classMap: Record<string, { name?: string; grade?: string }> = {};
        classSnap.forEach((doc) => {
          classMap[doc.id] = doc.data();
        });

        let q;
        if (
          profile.role === "ADMIN" ||
          profile.role === "BGH" ||
          profile.role === "SUPER_ADMIN"
        ) {
          q = query(collection(db, "class_assignments"));
        } else {
          q = query(
            collection(db, "class_assignments"),
            where("teacherId", "==", profile.id)
          );
        }

        const snapshot = await getDocs(q);
        const gvbm: AssignmentWithClass[] = [];
        const gvcn: AssignmentWithClass[] = [];

        const gvcnMap = new Map<string, AssignmentWithClass>();

        snapshot.forEach((doc) => {
          const assignData = doc.data();
          const clsInfo = classMap[assignData.classId] || {};
          const mappedData = {
            id: doc.id,
            classId: assignData.classId,
            className: clsInfo.name || "Không xác định",
            grade: clsInfo.grade || "Khác",
            subject: assignData.subject || "",
            academicYear: assignData.academicYear || "2023-2024",
          };

          if (assignData.role === "GVBM" && assignData.subject) {
            gvbm.push(mappedData);
          } else if (assignData.role === "GVCN") {
            if (!gvcnMap.has(assignData.classId)) {
              gvcnMap.set(assignData.classId, mappedData);
              gvcn.push(mappedData);
            }
          }
        });

        gvbm.sort((a, b) => {
          if (a.className !== b.className)
            return a.className.localeCompare(b.className);
          return a.subject.localeCompare(b.subject);
        });

        gvcn.sort((a, b) => a.className.localeCompare(b.className));

        setAssignments(gvbm);
        setHomeroomAssignments(gvcn);
      } catch (error) {
        console.error("Error fetching assignments:", error);
        toast.error("Lỗi khi tải danh sách phân công.");
      } finally {
        setLoading(false);
      }
    };

    fetchAssignments();
  }, [profile]);

  const academicYears = useMemo(() => {
    const set = new Set<string>();
    assignments.forEach((a) => set.add(a.academicYear));
    homeroomAssignments.forEach((a) => set.add(a.academicYear));
    return Array.from(set).sort().reverse();
  }, [assignments, homeroomAssignments]);

  const filteredAssignments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return assignments.filter((a) => {
      if (yearFilter !== "ALL" && a.academicYear !== yearFilter) return false;
      if (!q) return true;
      return (
        a.className.toLowerCase().includes(q) ||
        a.subject.toLowerCase().includes(q)
      );
    });
  }, [assignments, searchQuery, yearFilter]);

  const filteredHomeroom = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return homeroomAssignments.filter((a) => {
      if (yearFilter !== "ALL" && a.academicYear !== yearFilter) return false;
      if (!q) return true;
      return a.className.toLowerCase().includes(q);
    });
  }, [homeroomAssignments, searchQuery, yearFilter]);

  return (
    <ProtectedRoute
      allowedRoles={["ADMIN", "SUPER_ADMIN", "BGH", "TEACHER", "TTCM", "TPCM"]}
    >
      <div className="p-4 lg:p-6 max-w-7xl mx-auto animate-in fade-in slide-in-from-bottom-4 duration-500">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6">
          <div>
            <h1 className="text-3xl font-bold text-slate-800">
              Sổ Điểm Chuẩn CSDL (Gradebook)
            </h1>
            <p className="text-slate-500 mt-1">
              Nhập điểm nhanh theo Thông tư 22/2021, chuẩn hóa học sinh CSDL &amp;
              tổng hợp kết quả lớp
            </p>
          </div>

          {assignments.length > 0 && (
            <button
              onClick={() => setIsBatchModalOpen(true)}
              className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-5 py-2.5 rounded-xl font-bold text-sm shadow-sm transition-colors self-start lg:self-auto"
            >
              <Layers size={18} />
              <span>Nhập điểm &amp; Chuẩn hóa Hàng loạt (Excel CSDL)</span>
            </button>
          )}
        </div>

        {/* Filter bar */}
        {!loading &&
          (assignments.length > 0 || homeroomAssignments.length > 0) && (
            <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-sm mb-6 flex flex-wrap items-center gap-3">
              <div className="relative flex-1 min-w-[200px] max-w-xs">
                <Search
                  size={16}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Tìm nhanh theo lớp hoặc môn học..."
                  className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>

              {academicYears.length > 1 && (
                <select
                  value={yearFilter}
                  onChange={(e) => setYearFilter(e.target.value)}
                  className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white text-slate-900 font-semibold"
                >
                  <option value="ALL">Tất cả năm học</option>
                  {academicYears.map((y) => (
                    <option key={y} value={y}>
                      Năm học {y}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

        {loading ? (
          <div className="flex justify-center items-center h-64">
            <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
          </div>
        ) : (
          <div className="space-y-10">
            {/* Lớp Chủ nhiệm */}
            {(filteredHomeroom.length > 0 ||
              profile?.role === "ADMIN" ||
              profile?.role === "BGH" ||
              profile?.role === "SUPER_ADMIN") && (
              <div>
                <h2 className="text-xl font-bold text-slate-700 mb-4 border-b pb-2 flex items-center gap-2">
                  <Users className="text-blue-500" size={24} />
                  Lớp Chủ Nhiệm (Tổng hợp điểm TT22)
                </h2>
                {filteredHomeroom.length === 0 ? (
                  <p className="text-slate-500 italic">
                    Không có lớp chủ nhiệm nào phù hợp.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {filteredHomeroom.map((assign) => (
                      <Link
                        href={`/dashboard/grades/summary/${
                          assign.classId
                        }?academicYear=${encodeURIComponent(assign.academicYear)}`}
                        key={assign.id}
                        className="bg-gradient-to-br from-blue-50 to-indigo-50 p-6 rounded-2xl shadow-sm border border-blue-100 hover:shadow-md hover:border-blue-300 transition-all group flex flex-col justify-between"
                      >
                        <div>
                          <div className="flex items-center justify-between mb-4">
                            <span className="bg-white text-blue-700 text-xs font-bold px-3 py-1 rounded-full shadow-sm">
                              Năm học: {assign.academicYear}
                            </span>
                            <Users
                              className="text-blue-400 group-hover:text-blue-600 transition-colors"
                              size={20}
                            />
                          </div>
                          <h2 className="text-2xl font-bold text-slate-800 mb-1 group-hover:text-blue-700 transition-colors">
                            Lớp {assign.className}
                          </h2>
                          <p className="text-blue-600 font-medium">
                            Giáo viên chủ nhiệm
                          </p>
                        </div>

                        <div className="mt-6 flex items-center text-blue-700 font-semibold text-sm bg-white/60 p-2 rounded-lg justify-center group-hover:bg-white transition-colors">
                          <span>Xem Tổng Hợp Điểm</span>
                          <ChevronRight
                            size={16}
                            className="ml-1 group-hover:translate-x-1 transition-transform"
                          />
                        </div>
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Lớp Bộ môn */}
            <div>
              <h2 className="text-xl font-bold text-slate-700 mb-4 border-b pb-2 flex items-center gap-2">
                <BookOpen className="text-emerald-500" size={24} />
                Lớp Giảng Dạy (Nhập điểm môn)
              </h2>
              {filteredAssignments.length === 0 ? (
                <div className="bg-white p-10 rounded-2xl shadow-sm border border-slate-100 text-center">
                  <BookOpen className="w-16 h-16 text-slate-300 mx-auto mb-4" />
                  <h3 className="text-xl font-bold text-slate-700 mb-2">
                    {assignments.length === 0
                      ? "Chưa có phân công giảng dạy"
                      : "Không tìm thấy lớp phù hợp"}
                  </h3>
                  <p className="text-slate-500">
                    {assignments.length === 0
                      ? "Bạn chưa được phân công làm Giáo viên bộ môn (GVBM) cho lớp nào."
                      : "Thử thay đổi từ khóa tìm kiếm hoặc năm học."}
                  </p>
                </div>
              ) : (
                <div className="space-y-8">
                  {Object.entries(
                    filteredAssignments.reduce((acc, assign) => {
                      const g = assign.grade;
                      if (!acc[g]) acc[g] = [];
                      acc[g].push(assign);
                      return acc;
                    }, {} as Record<string, AssignmentWithClass[]>)
                  )
                    .sort(([gA], [gB]) => gA.localeCompare(gB))
                    .map(([grade, groupAssignments]) => (
                      <div
                        key={grade}
                        className="bg-white/50 p-4 rounded-xl border border-slate-100 shadow-sm"
                      >
                        <h3 className="font-bold text-lg text-slate-700 mb-4 flex items-center gap-2">
                          <span className="w-2 h-2 bg-emerald-500 rounded-full"></span>
                          Khối {grade}
                        </h3>
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                          {groupAssignments.map((assign) => (
                            <Link
                              href={`/dashboard/grades/${
                                assign.classId
                              }?subject=${encodeURIComponent(
                                assign.subject
                              )}&academicYear=${encodeURIComponent(
                                assign.academicYear
                              )}`}
                              key={assign.id}
                              className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200 hover:shadow-md hover:border-emerald-300 transition-all group flex flex-col justify-between"
                            >
                              <div>
                                <div className="flex items-center justify-between mb-4">
                                  <span className="bg-emerald-50 text-emerald-700 text-xs font-bold px-3 py-1 rounded-full border border-emerald-100">
                                    Năm học: {assign.academicYear}
                                  </span>
                                  <BookOpen
                                    className="text-slate-400 group-hover:text-emerald-500 transition-colors"
                                    size={20}
                                  />
                                </div>
                                <h2 className="text-2xl font-bold text-slate-800 mb-1 group-hover:text-emerald-600 transition-colors">
                                  Lớp {assign.className}
                                </h2>
                                <p className="text-slate-500 font-medium">
                                  Môn: {assign.subject}
                                </p>
                              </div>

                              <div className="mt-6 flex items-center text-emerald-600 font-semibold text-sm">
                                <span>Mở Sổ điểm CSDL</span>
                                <ChevronRight
                                  size={16}
                                  className="ml-1 group-hover:translate-x-1 transition-transform"
                                />
                              </div>
                            </Link>
                          ))}
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <CsdlGradeImportModal
        mode="batch"
        isOpen={isBatchModalOpen}
        onClose={() => setIsBatchModalOpen(false)}
        assignments={assignments}
        profile={profile}
      />
    </ProtectedRoute>
  );
}
