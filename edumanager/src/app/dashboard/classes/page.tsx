"use client";

import React, { useState, useEffect } from "react";
import ProtectedRoute from "@/components/ProtectedRoute";
import { useAuth } from "@/contexts/AuthContext";
import { ClassData, classService } from "@/lib/services/class.service";
import { assignmentService } from "@/lib/services/assignment.service";
import ClassModal from "@/components/classes/ClassModal";
import SyncScheduleAssignmentModal from "@/components/classes/SyncScheduleAssignmentModal";
import CsdlSchoolRosterImportModal from "@/components/classes/CsdlSchoolRosterImportModal";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import {
  Loader2,
  Plus,
  Edit3,
  Trash2,
  Users,
  FileSpreadsheet,
  Building2,
} from "lucide-react";

async function loadVisibleClassesList(
  isAdminOrBGH: boolean,
  teacherId?: string
): Promise<ClassData[]> {
  const data = await classService.getAllClasses();
  if (isAdminOrBGH) {
    return data;
  }
  if (teacherId) {
    const assignments = await assignmentService.getAssignmentsByTeacherId(teacherId);
    const assignedClassIds = new Set(assignments.map((a) => a.classId));
    return data.filter((cls) => cls.id && assignedClassIds.has(cls.id));
  }
  return [];
}

export default function ClassesManagementPage() {
  const { profile } = useAuth();
  const router = useRouter();
  const [classes, setClasses] = useState<ClassData[]>([]);
  const [loading, setLoading] = useState(true);
  
  // Modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedClass, setSelectedClass] = useState<ClassData | null>(null);
  const [isSyncModalOpen, setIsSyncModalOpen] = useState(false);
  const [isSchoolRosterModalOpen, setIsSchoolRosterModalOpen] = useState(false);

  const isAdminOrBGH = profile?.role === "ADMIN" || profile?.role === "SUPER_ADMIN" || profile?.role === "BGH";
  const teacherId = profile?.id;
  const hasProfile = Boolean(profile);

  const fetchClasses = async () => {
    try {
      setLoading(true);
      const list = await loadVisibleClassesList(isAdminOrBGH, teacherId);
      setClasses(list);
    } catch (error) {
      console.error("Error fetching classes:", error);
      toast.error("Lỗi tải danh sách lớp học.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!hasProfile) return;
    let active = true;
    loadVisibleClassesList(isAdminOrBGH, teacherId)
      .then((list) => {
        if (!active) return;
        setClasses(list);
        setLoading(false);
      })
      .catch((error) => {
        if (!active) return;
        console.error("Error fetching classes:", error);
        toast.error("Lỗi tải danh sách lớp học.");
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [hasProfile, isAdminOrBGH, teacherId]);

  const handleOpenModal = (classItem: ClassData | null = null) => {
    setSelectedClass(classItem);
    setIsModalOpen(true);
  };

  const handleCloseModal = () => {
    setSelectedClass(null);
    setIsModalOpen(false);
  };

  const handleDelete = async (id: string, name: string) => {
    if (!confirm(`Bạn có chắc chắn muốn xóa lớp ${name}? Toàn bộ danh sách học sinh và phân công của lớp sẽ bị ảnh hưởng!`)) {
      return;
    }
    
    try {
      await classService.deleteClass(id);
      toast.success("Đã xóa lớp học");
      fetchClasses();
    } catch (error) {
      console.error("Error deleting class:", error);
      toast.error("Lỗi khi xóa lớp");
    }
  };

  return (
    <ProtectedRoute allowedRoles={["ADMIN", "SUPER_ADMIN", "BGH", "TEACHER", "TTCM", "TPCM"]}>
      <div className="p-6 max-w-7xl mx-auto">
        <div className="flex flex-col md:flex-row md:items-center justify-between mb-8 gap-4">
          <div>
            <h1 className="text-3xl font-bold text-gray-800">Quản lý Lớp học</h1>
            <p className="text-gray-500 mt-1">Quản lý danh sách lớp, học sinh và phân công chuyên môn</p>
          </div>
          
          {isAdminOrBGH && (
            <div className="flex flex-wrap items-center gap-3">
              <button
                onClick={() => setIsSchoolRosterModalOpen(true)}
                className="flex items-center gap-2 bg-teal-600 hover:bg-teal-700 text-white px-4 py-2 rounded-lg font-medium transition-colors shadow-sm"
              >
                <Building2 size={18} />
                <span>Nhập HS toàn trường (CSDL)</span>
              </button>
              <button
                onClick={() => setIsSyncModalOpen(true)}
                className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-lg font-medium transition-colors shadow-sm"
              >
                <FileSpreadsheet size={18} />
                <span>Đồng bộ từ TKB</span>
              </button>
              <button
                onClick={() => handleOpenModal()}
                className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg font-medium transition-colors shadow-sm"
              >
                <Plus size={20} />
                <span>Thêm Lớp học</span>
              </button>
            </div>
          )}
        </div>

        {loading ? (
          <div className="flex justify-center items-center h-64">
            <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
          </div>
        ) : (
          <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-100">
                    <th className="p-4 font-semibold text-gray-600">Tên Lớp</th>
                    <th className="p-4 font-semibold text-gray-600">Khối</th>
                    <th className="p-4 font-semibold text-gray-600">Năm học</th>
                    <th className="p-4 font-semibold text-gray-600 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {classes.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="p-8 text-center text-gray-500">
                        Chưa có lớp học nào. {isAdminOrBGH && "Vui lòng thêm lớp học mới."}
                      </td>
                    </tr>
                  ) : (
                    classes.map((cls) => (
                      <tr key={cls.id} className="hover:bg-gray-50 transition-colors">
                        <td className="p-4">
                          <div className="font-medium text-gray-800">{cls.name}</div>
                        </td>
                        <td className="p-4 text-gray-600">Khối {cls.grade}</td>
                        <td className="p-4 text-gray-600">{cls.academicYear}</td>
                        <td className="p-4 text-right">
                          <div className="flex justify-end gap-2">
                            <button
                              onClick={() => router.push(`/dashboard/classes/${cls.id}`)}
                              className="p-2 text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                              title="Chi tiết lớp (Học sinh & Phân công)"
                            >
                              <Users size={18} />
                            </button>
                            
                            {isAdminOrBGH && (
                              <>
                                <button
                                  onClick={() => handleOpenModal(cls)}
                                  className="p-2 text-orange-600 hover:bg-orange-50 rounded-lg transition-colors"
                                  title="Sửa thông tin"
                                >
                                  <Edit3 size={18} />
                                </button>
                                <button
                                  onClick={() => cls.id && handleDelete(cls.id, cls.name)}
                                  className="p-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                                  title="Xóa lớp"
                                >
                                  <Trash2 size={18} />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      <ClassModal
        isOpen={isModalOpen}
        onClose={handleCloseModal}
        onSuccess={() => {
          handleCloseModal();
          fetchClasses();
        }}
        initialData={selectedClass}
      />

      <SyncScheduleAssignmentModal
        isOpen={isSyncModalOpen}
        onClose={() => setIsSyncModalOpen(false)}
        onSuccess={() => {
          setIsSyncModalOpen(false);
          fetchClasses();
        }}
      />

      <CsdlSchoolRosterImportModal
        isOpen={isSchoolRosterModalOpen}
        onClose={() => setIsSchoolRosterModalOpen(false)}
        existingClasses={classes}
        profile={profile}
        onSuccess={() => {
          setIsSchoolRosterModalOpen(false);
          fetchClasses();
        }}
      />
    </ProtectedRoute>
  );
}
