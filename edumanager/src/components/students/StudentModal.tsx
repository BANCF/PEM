import React, { useState, useEffect } from "react";
import { StudentData, StudentGender, studentService } from "@/lib/services/student.service";
import { dobViToIso, normalizeDobToVi, normalizeGender } from "@/lib/services/csdlGradeExcel";
import toast from "react-hot-toast";

interface StudentModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  classId: string;
  initialData?: StudentData | null;
}

export default function StudentModal({
  isOpen,
  onClose,
  onSuccess,
  classId,
  initialData,
}: StudentModalProps) {
  const [fullName, setFullName] = useState("");
  const [studentCode, setStudentCode] = useState("");
  const [dob, setDob] = useState("");
  const [gender, setGender] = useState<StudentGender>("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (initialData) {
      setFullName(initialData.fullName);
      setStudentCode(initialData.studentCode);
      setDob(dobViToIso(initialData.dob) || initialData.dob || "");
      setGender(normalizeGender(initialData.gender));
    } else {
      setFullName("");
      setStudentCode("");
      setDob("");
      setGender("");
    }
  }, [initialData, isOpen]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!fullName.trim() || !studentCode.trim()) {
      toast.error("Vui lòng nhập Tên và Mã học sinh");
      return;
    }

    setLoading(true);
    try {
      const normalizedDob = dob.trim() ? normalizeDobToVi(dob.trim()) : "";
      const data = {
        fullName: fullName.trim(),
        studentCode: studentCode.trim(),
        classId,
        dob: normalizedDob,
        gender,
      };

      if (initialData?.id) {
        await studentService.updateStudent(initialData.id, data);
        toast.success("Cập nhật học sinh thành công!");
      } else {
        await studentService.createStudent(data);
        toast.success("Thêm học sinh thành công!");
      }
      onSuccess();
    } catch (error: any) {
      console.error("Error saving student:", error);
      toast.error("Đã có lỗi xảy ra");
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 text-slate-900">
        <h2 className="text-xl font-bold text-slate-800 mb-4">
          {initialData ? "Sửa thông tin Học sinh" : "Thêm Học sinh mới"}
        </h2>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1">
              Họ và tên <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="VD: Nguyễn Văn A"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
              required
            />
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1">
              Mã định danh Bộ GD&amp;ĐT (Mã HS) <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              value={studentCode}
              onChange={(e) => setStudentCode(e.target.value)}
              placeholder="VD: 0150548178"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1">
                Ngày sinh
              </label>
              <input
                type="date"
                value={dob}
                onChange={(e) => setDob(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1">
                Giới tính
              </label>
              <select
                value={gender}
                onChange={(e) => setGender(e.target.value as StudentGender)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">Chưa rõ</option>
                <option value="Nam">Nam</option>
                <option value="Nữ">Nữ</option>
              </select>
            </div>
          </div>

          <div className="flex justify-end space-x-3 pt-4 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="px-4 py-2 text-sm font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg disabled:opacity-50"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={loading}
              className="px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg flex items-center disabled:opacity-50"
            >
              {loading ? <span className="inline-block animate-spin mr-2">⟳</span> : null}
              {initialData ? "Lưu thay đổi" : "Thêm Học sinh"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
