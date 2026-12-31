"use client";

import React, { useState, useEffect, use } from "react";
import ProtectedRoute from "@/components/ProtectedRoute";
import { useAuth } from "@/contexts/AuthContext";
import { ClassData, classService } from "@/lib/services/class.service";
import { StudentData, studentService } from "@/lib/services/student.service";
import { ClassAssignmentData, assignmentService } from "@/lib/services/assignment.service";
import StudentModal from "@/components/students/StudentModal";
import AssignmentModal from "@/components/classes/AssignmentModal";
import SyncScheduleAssignmentModal from "@/components/classes/SyncScheduleAssignmentModal";
import CsdlStudentSyncModal from "@/components/grades/CsdlStudentSyncModal";
import {
  isOfficialMoetCode,
  normalizeDobToVi,
  normalizeGender,
  summarizeRosterHealth,
} from "@/lib/services/csdlGradeExcel";

import { doc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase/client";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import {
  Loader2,
  ArrowLeft,
  Plus,
  Trash2,
  UserPlus,
  Download,
  Upload,
  Edit3,
  FileSpreadsheet,
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
} from "lucide-react";
import * as XLSX from "xlsx";

export default function ClassDetailsPage({ params }: { params: Promise<{ id: string }> }) {
  const resolvedParams = use(params);
  const classId = resolvedParams.id;
  const { profile, user } = useAuth();
  const router = useRouter();

  const [classData, setClassData] = useState<ClassData | null>(null);
  const [students, setStudents] = useState<StudentData[]>([]);
  const [assignments, setAssignments] = useState<ClassAssignmentData[]>([]);
  
  // Ánh xạ teacherId sang tên giáo viên
  const [teacherNames, setTeacherNames] = useState<Record<string, string>>({});
  
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<"students" | "assignments">("students");
  
  const [isStudentModalOpen, setIsStudentModalOpen] = useState(false);
  const [isAssignmentModalOpen, setIsAssignmentModalOpen] = useState(false);
  const [isCsdlSyncModalOpen, setIsCsdlSyncModalOpen] = useState(false);
  const [csdlSyncInitialFile, setCsdlSyncInitialFile] = useState<File | null>(null);
  const [editingStudent, setEditingStudent] = useState<StudentData | null>(null);
  const [editingAssignment, setEditingAssignment] = useState<ClassAssignmentData | null>(null);
  const [isSyncModalOpen, setIsSyncModalOpen] = useState(false);
  const [isSyncingAttendance, setIsSyncingAttendance] = useState(false);

  const isAdminOrBGH = profile?.role === "ADMIN" || profile?.role === "SUPER_ADMIN" || profile?.role === "BGH";
  const isGVCN = assignments.some(a => a.teacherId === profile?.id && (a.role === "GVCN" || a.role === "PCN"));
  const canManageStudents = isAdminOrBGH || isGVCN;

  const fetchAllData = async () => {
    try {
      setLoading(true);
      
      // 1. Fetch Class Info
      const cls = await classService.getClassById(classId);
      if (!cls) {
        toast.error("Không tìm thấy lớp học");
        router.push("/dashboard/classes");
        return;
      }
      setClassData(cls);

      // 2. Fetch Students
      const stds = await studentService.getStudentsByClassId(classId);
      setStudents(stds);

      // 3. Fetch Assignments
      const assigns = await assignmentService.getAssignmentsByClassId(classId);
      setAssignments(assigns);

      // 4. Resolve Teacher Names for assignments
      const names: Record<string, string> = {};
      for (const assign of assigns) {
        if (!names[assign.teacherId]) {
          const tDoc = await getDoc(doc(db, "users", assign.teacherId));
          if (tDoc.exists()) {
            names[assign.teacherId] = tDoc.data().fullName || "Không xác định";
          } else {
            names[assign.teacherId] = "Không xác định";
          }
        }
      }
      setTeacherNames(names);

    } catch (error) {
      console.error("Error fetching class details:", error);
      toast.error("Lỗi tải chi tiết lớp học.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAllData();
  }, [classId]);

  const handleDeleteStudent = async (id: string, name: string) => {
    if (!confirm(`Xóa học sinh ${name}?`)) return;
    try {
      await studentService.deleteStudent(id);
      toast.success("Đã xóa học sinh");
      fetchAllData();
    } catch (error) {
      toast.error("Lỗi khi xóa");
    }
  };

  const handleDeleteAssignment = async (id: string) => {
    if (!confirm(`Xóa phân công giáo viên này?`)) return;
    try {
      await assignmentService.deleteAssignment(id);
      toast.success("Đã xóa phân công");
      fetchAllData();
    } catch (error) {
      toast.error("Lỗi khi xóa");
    }
  };

  const handleAutoAttendance = async () => {
    // Tạm thời yêu cầu nhập ID lớp học trên ClassHub (ví dụ: 84305)
    const chClassId = prompt("Nhập ID lớp học trên ClassHub (ví dụ: 84305, xem trên URL của ClassHub):");
    if (!chClassId) return;

    try {
      setIsSyncingAttendance(true);
      const toastId = toast.loading("Bot đang xử lý điểm danh trên ClassHub (khoảng 10-15s)...");
      
      const res = await fetch("/api/classhub/sync/attendance", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${await user?.getIdToken()}`
        },
        body: JSON.stringify({ classId: chClassId })
      });
      
      const data = await res.json();
      
      if (res.ok) {
        toast.success(data.message || "Điểm danh thành công!", { id: toastId });
      } else {
        toast.error(data.error || "Có lỗi xảy ra", { id: toastId });
      }
    } catch (error) {
      console.error("Sync error:", error);
      toast.error("Lỗi kết nối tới Server");
    } finally {
      setIsSyncingAttendance(false);
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center h-full min-h-[400px]">
        <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
      </div>
    );
  }

  const handleDownloadTemplate = () => {
    const wsData: string[][] = [
      ["STT", "Mã định danh Bộ GD&ĐT", "Họ và Tên", "Ngày sinh", "Giới tính"],
      ["1", "0150548178", "Nguyễn Văn A", "23/03/2014", "Nam"],
      ["2", "0150580300", "Trần Thị B", "15/10/2014", "Nữ"],
    ];
    const ws = XLSX.utils.aoa_to_sheet(wsData);
    ws["!cols"] = [{ wch: 5 }, { wch: 22 }, { wch: 25 }, { wch: 15 }, { wch: 12 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "DanhSachHocSinh");
    XLSX.writeFile(wb, `Mau_Danh_Sach_Hoc_Sinh_Lop_${classData?.name}.xlsx`);
  };

  const handleExcelImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCsdlSyncInitialFile(file);
    setIsCsdlSyncModalOpen(true);
    e.target.value = "";
  };

  if (!classData) return null;

  const rosterHealth = summarizeRosterHealth(students);

  return (
    <ProtectedRoute allowedRoles={["ADMIN", "SUPER_ADMIN", "BGH", "TEACHER", "TTCM", "TPCM"]}>
      <div className="p-6 max-w-7xl mx-auto">
        {/* Header */}
        <div className="flex items-center gap-4 mb-6">
          <button 
            onClick={() => router.push("/dashboard/classes")}
            className="p-2 bg-gray-100 hover:bg-gray-200 rounded-full transition-colors"
          >
            <ArrowLeft size={20} className="text-gray-600" />
          </button>
          <div className="flex-1">
            <h1 className="text-3xl font-bold text-gray-800">Lớp {classData.name}</h1>
            <p className="text-gray-500 mt-1">Khối {classData.grade} • Năm học: {classData.academicYear} • Sĩ số: {students.length}</p>
          </div>
          {canManageStudents && (profile?.role === "SUPER_ADMIN" || profile?.canUseAutoAttendance === true) && (
            <button
              onClick={handleAutoAttendance}
              disabled={isSyncingAttendance}
              className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2 rounded-lg font-medium transition-colors disabled:opacity-50"
            >
              {isSyncingAttendance ? <Loader2 className="w-5 h-5 animate-spin" /> : <i className="fa fa-refresh" />}
              <span className="hidden sm:inline">Auto Điểm Danh (ClassHub)</span>
            </button>
          )}
        </div>

        {/* Tabs */}
        <div className="flex border-b border-gray-200 mb-6">
          <button
            onClick={() => setActiveTab("students")}
            className={`px-6 py-3 font-medium text-sm transition-colors border-b-2 ${
              activeTab === "students" 
                ? "border-blue-600 text-blue-600" 
                : "border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300"
            }`}
          >
            Danh sách Học sinh
          </button>
          <button
            onClick={() => setActiveTab("assignments")}
            className={`px-6 py-3 font-medium text-sm transition-colors border-b-2 ${
              activeTab === "assignments" 
                ? "border-blue-600 text-blue-600" 
                : "border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300"
            }`}
          >
            Phân công Giảng dạy
          </button>
        </div>

        {/* Content: Học sinh */}
        {activeTab === "students" && (
          <div className="space-y-4">
            {/* Trạng thái chuẩn hóa CSDL */}
            {students.length > 0 && (
              <div
                className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm ${
                  rosterHealth.needsNormalizationCount === 0
                    ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                    : "bg-amber-50 border-amber-200 text-amber-950"
                }`}
              >
                <div className="flex items-start gap-2.5">
                  {rosterHealth.needsNormalizationCount === 0 ? (
                    <CheckCircle2 size={18} className="text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
                  )}
                  <div>
                    <strong>Hồ sơ chuẩn CSDL ngành:</strong>{" "}
                    <span>
                      {rosterHealth.fullyStandardized}/{rosterHealth.total} học sinh đã đủ Mã định
                      danh Bộ GD&amp;ĐT (8–12 số), Ngày sinh (DD/MM/YYYY) và Giới tính.
                    </span>
                  </div>
                </div>
                {canManageStudents && rosterHealth.needsNormalizationCount > 0 && (
                  <button
                    onClick={() => {
                      setCsdlSyncInitialFile(null);
                      setIsCsdlSyncModalOpen(true);
                    }}
                    className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shrink-0 inline-flex items-center gap-1.5"
                  >
                    <ShieldCheck size={14} />
                    <span>Chuẩn hóa từ file CSDL</span>
                  </button>
                )}
              </div>
            )}

            {canManageStudents && (
              <div className="flex flex-wrap gap-3 justify-end">
                <button
                  onClick={handleDownloadTemplate}
                  className="flex items-center gap-2 bg-slate-100 hover:bg-slate-200 text-slate-700 px-4 py-2 rounded-lg font-medium transition-colors border border-slate-300"
                >
                  <Download size={18} />
                  <span className="hidden sm:inline">Tải file mẫu</span>
                </button>
                <button
                  onClick={() => {
                    setCsdlSyncInitialFile(null);
                    setIsCsdlSyncModalOpen(true);
                  }}
                  className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-lg font-medium transition-colors shadow-sm"
                >
                  <ShieldCheck size={18} />
                  <span>Đồng bộ HS từ file CSDL</span>
                </button>
                <div className="relative">
                  <input
                    type="file"
                    accept=".xlsx, .xls"
                    onChange={handleExcelImport}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                    title="Chọn nhanh file Excel danh sách hoặc bảng điểm CSDL"
                  />
                  <button className="flex items-center gap-2 bg-green-600 hover:bg-green-700 text-white px-4 py-2 rounded-lg font-medium transition-colors">
                    <Upload size={18} />
                    <span className="hidden sm:inline">Import Excel</span>
                  </button>
                </div>
                <button
                  onClick={() => {
                    setEditingStudent(null);
                    setIsStudentModalOpen(true);
                  }}
                  className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg font-medium transition-colors"
                >
                  <UserPlus size={18} />
                  <span>Thêm Học sinh</span>
                </button>
              </div>
            )}

            <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-gray-50 border-b border-gray-100">
                      <th className="p-4 font-semibold text-gray-600 w-16 text-center">STT</th>
                      <th className="p-4 font-semibold text-gray-600">Mã định danh Bộ GD&amp;ĐT</th>
                      <th className="p-4 font-semibold text-gray-600">Họ và Tên</th>
                      <th className="p-4 font-semibold text-gray-600">Ngày sinh</th>
                      <th className="p-4 font-semibold text-gray-600">Giới tính</th>
                      <th className="p-4 font-semibold text-gray-600">Trạng thái CSDL</th>
                      {canManageStudents && <th className="p-4 font-semibold text-gray-600 text-right">Thao tác</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {students.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="p-8 text-center text-gray-500">
                          Lớp chưa có học sinh nào.
                        </td>
                      </tr>
                    ) : (
                      students.map((student, index) => {
                        const normDob = normalizeDobToVi(student.dob);
                        const normGender = normalizeGender(student.gender);
                        const isStandardized =
                          isOfficialMoetCode(student.studentCode) &&
                          Boolean(normDob) &&
                          Boolean(normGender);

                        return (
                          <tr key={student.id} className="hover:bg-gray-50 transition-colors">
                            <td className="p-4 text-center text-gray-500">{index + 1}</td>
                            <td className="p-4 font-mono text-gray-700">
                              <div>{student.studentCode}</div>
                              {student.legacyStudentCode && (
                                <div className="text-[11px] text-slate-400">
                                  Mã cũ: {student.legacyStudentCode}
                                </div>
                              )}
                            </td>
                            <td className="p-4 font-medium text-gray-800">{student.fullName}</td>
                            <td className="p-4 text-gray-600">{normDob || student.dob || "-"}</td>
                            <td className="p-4 text-gray-600">{normGender || "-"}</td>
                            <td className="p-4">
                              {isStandardized ? (
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  <CheckCircle2 size={12} /> Chuẩn CSDL
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                                  Chưa chuẩn
                                </span>
                              )}
                            </td>
                            {canManageStudents && (
                              <td className="p-4 text-right">
                                <div className="flex items-center justify-end gap-1">
                                  <button
                                    onClick={() => {
                                      setEditingStudent(student);
                                      setIsStudentModalOpen(true);
                                    }}
                                    className="p-2 text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                                    title="Sửa thông tin học sinh"
                                  >
                                    <Edit3 size={18} />
                                  </button>
                                  <button
                                    onClick={() => student.id && handleDeleteStudent(student.id, student.fullName)}
                                    className="p-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                                    title="Xóa học sinh"
                                  >
                                    <Trash2 size={18} />
                                  </button>
                                </div>
                              </td>
                            )}
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* Content: Phân công */}
        {activeTab === "assignments" && (
          <div>
            {isAdminOrBGH && (
              <div className="flex gap-3 mb-4 justify-end">
                <button
                  onClick={() => setIsSyncModalOpen(true)}
                  className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-lg font-medium transition-colors shadow-sm"
                >
                  <FileSpreadsheet size={18} />
                  <span>Đồng bộ từ TKB</span>
                </button>
                <button
                  onClick={() => {
                    setEditingAssignment(null);
                    setIsAssignmentModalOpen(true);
                  }}
                  className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg font-medium transition-colors shadow-sm"
                >
                  <Plus size={18} />
                  <span>Thêm Phân công</span>
                </button>
              </div>
            )}

            <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-100">
                    <th className="p-4 font-semibold text-gray-600">Giáo viên</th>
                    <th className="p-4 font-semibold text-gray-600">Vai trò</th>
                    <th className="p-4 font-semibold text-gray-600">Môn học</th>
                    {isAdminOrBGH && <th className="p-4 font-semibold text-gray-600 text-right">Thao tác</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {assignments.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="p-8 text-center text-gray-500">
                        Chưa có phân công giáo viên nào cho lớp này.
                      </td>
                    </tr>
                  ) : (
                    assignments.map((assign) => (
                      <tr key={assign.id} className="hover:bg-gray-50 transition-colors">
                        <td className="p-4">
                          <div className="font-medium text-gray-800">
                            {teacherNames[assign.teacherId] || "Đang tải..."}
                          </div>
                        </td>
                        <td className="p-4">
                          <span className={`inline-block px-2 py-1 text-xs font-semibold rounded-full ${
                            assign.role === "GVCN" ? "bg-purple-100 text-purple-700" :
                            assign.role === "PCN" ? "bg-orange-100 text-orange-700" :
                            "bg-blue-100 text-blue-700"
                          }`}>
                            {assign.role}
                          </span>
                        </td>
                        <td className="p-4 text-gray-600 font-medium">
                          {assign.subject || "-"}
                        </td>
                        {isAdminOrBGH && (
                          <td className="p-4 text-right">
                            <div className="flex items-center justify-end gap-1">
                              <button
                                onClick={() => {
                                  setEditingAssignment(assign);
                                  setIsAssignmentModalOpen(true);
                                }}
                                className="p-2 text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                                title="Sửa / Đổi giáo viên"
                              >
                                <Edit3 size={18} />
                              </button>
                              <button
                                onClick={() => assign.id && handleDeleteAssignment(assign.id)}
                                className="p-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                                title="Xóa phân công"
                              >
                                <Trash2 size={18} />
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

      </div>

      <StudentModal
        isOpen={isStudentModalOpen}
        onClose={() => setIsStudentModalOpen(false)}
        onSuccess={() => {
          setIsStudentModalOpen(false);
          fetchAllData();
        }}
        classId={classId}
        initialData={editingStudent}
      />

      <AssignmentModal
        isOpen={isAssignmentModalOpen}
        onClose={() => {
          setIsAssignmentModalOpen(false);
          setEditingAssignment(null);
        }}
        onSuccess={() => {
          setIsAssignmentModalOpen(false);
          setEditingAssignment(null);
          fetchAllData();
        }}
        classId={classId}
        academicYear={classData.academicYear}
        initialData={editingAssignment}
      />

      <SyncScheduleAssignmentModal
        isOpen={isSyncModalOpen}
        onClose={() => setIsSyncModalOpen(false)}
        onSuccess={() => {
          setIsSyncModalOpen(false);
          fetchAllData();
        }}
        defaultAcademicYear={classData.academicYear}
      />

      <CsdlStudentSyncModal
        isOpen={isCsdlSyncModalOpen}
        onClose={() => {
          setIsCsdlSyncModalOpen(false);
          setCsdlSyncInitialFile(null);
        }}
        classData={classData}
        students={students}
        canDeleteMissing={canManageStudents}
        profile={profile}
        initialFile={csdlSyncInitialFile}
        onSuccess={(freshStudents) => setStudents(freshStudents)}
      />
    </ProtectedRoute>
  );
}
