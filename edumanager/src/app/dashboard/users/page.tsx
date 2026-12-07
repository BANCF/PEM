"use client";

import React, { useState, useEffect, useMemo } from "react";
import ProtectedRoute from "@/components/ProtectedRoute";
import { useAuth } from "@/contexts/AuthContext";
import { db } from "@/lib/firebase/client";
import { collection, getDocs, doc, updateDoc } from "firebase/firestore";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import {
  Loader2,
  Users,
  Save,
  Shield,
  Edit3,
  Trash2,
  Eye,
  Sparkles,
  X,
  ArrowRight,
  CheckCircle2,
} from "lucide-react";
import {
  normalizeFullNameByEmail,
  type NameNormalizationMatchType,
} from "@/lib/utils/nameNormalizer";

interface UserData {
  id: string;
  uid: string;
  email: string;
  fullName: string;
  role: string;
  department: string;
}

const ROLES_BASE = [
  { value: "BGH", label: "Ban Giám Hiệu" },
  { value: "TTCM", label: "Tổ trưởng CM" },
  { value: "TPCM", label: "Tổ phó CM" },
  { value: "TEACHER", label: "Giáo viên" },
  { value: "ADMIN", label: "Admin Hệ thống" }
];

const ROLES_WITH_SUPER = [
  ...ROLES_BASE,
  { value: "SUPER_ADMIN", label: "Super Admin (Tối cao)" }
];

const SUPER_ADMIN_EMAILS = ["admin@school.com", "admin@pas.edu.vn", "super1@pas.edu.vn"];

interface NormalizeDraft {
  uid: string;
  email: string;
  currentName: string;
  targetName: string;
  reason: NameNormalizationMatchType;
  extraTag?: string;
  selected: boolean;
}

const REASON_LABELS: Record<
  NameNormalizationMatchType,
  { label: string; className: string }
> = {
  exact: {
    label: "Đảo theo email",
    className: "bg-indigo-50 text-indigo-700 border-indigo-200",
  },
  exact_with_tag: {
    label: "Đảo + giữ nhãn phụ",
    className: "bg-amber-50 text-amber-700 border-amber-200",
  },
  partial_anchored: {
    label: "Khớp đầu–cuối",
    className: "bg-sky-50 text-sky-700 border-sky-200",
  },
  case_only: {
    label: "Sửa viết HOA",
    className: "bg-purple-50 text-purple-700 border-purple-200",
  },
  nfc_only: {
    label: "Chuẩn Unicode",
    className: "bg-emerald-50 text-emerald-700 border-emerald-200",
  },
  already_ok: {
    label: "Đã chuẩn",
    className: "bg-slate-100 text-slate-600 border-slate-200",
  },
  unchanged: {
    label: "Giữ nguyên",
    className: "bg-slate-100 text-slate-600 border-slate-200",
  },
  no_match: {
    label: "Không khớp",
    className: "bg-slate-100 text-slate-600 border-slate-200",
  },
};

export default function UsersManagementPage() {
  const { user: authUser, actualProfile, setImpersonatedUid } = useAuth();
  const router = useRouter();
  const [users, setUsers] = useState<UserData[]>([]);
  const [departments, setDepartments] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [showNormalizeModal, setShowNormalizeModal] = useState(false);
  const [normalizeDrafts, setNormalizeDrafts] = useState<NormalizeDraft[]>([]);
  const [applyingNormalize, setApplyingNormalize] = useState(false);

  const normalizationCandidates = useMemo(() => {
    return users
      .map((u) => {
        const res = normalizeFullNameByEmail(u.fullName || "", u.email || "");
        return {
          uid: u.id,
          email: u.email || "",
          currentName: u.fullName || "",
          suggestedName: res.normalized,
          reason: res.reason,
          extraTag: res.extraTag,
          changed: res.changed,
        };
      })
      .filter((item) => item.changed);
  }, [users]);

  const fetchData = async () => {
    try {
      // Fetch users
      const usersSnap = await getDocs(collection(db, "users"));
      let usersData: UserData[] = [];
      usersSnap.forEach(doc => {
        usersData.push({ id: doc.id, ...doc.data() } as UserData);
      });
      
      // Hide SUPER_ADMIN from normal ADMIN
      if (actualProfile?.role !== "SUPER_ADMIN") {
        usersData = usersData.filter(u => u.role !== "SUPER_ADMIN");
      }
      
      setUsers(usersData);

      // Fetch departments
      const depsSnap = await getDocs(collection(db, "departments"));
      const depsData: string[] = ["Chưa phân tổ"];
      depsSnap.forEach(doc => {
        depsData.push(doc.data().name);
      });
      setDepartments(depsData);

    } catch (error) {
      console.error("Error fetching data:", error);
      toast.error("Lỗi tải dữ liệu nhân sự.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  const handleUpdate = async (userId: string, field: "role" | "department", value: string) => {
    // Guard: prevent changing role of super admin accounts
    if (field === "role") {
      const targetUser = users.find(u => u.id === userId);
      if (targetUser && SUPER_ADMIN_EMAILS.includes(targetUser.email)) {
        toast.error("Không thể thay đổi quyền của tài khoản Super Admin.");
        return;
      }
    }
    setSavingId(userId);
    try {
      const userRef = doc(db, "users", userId);
      await updateDoc(userRef, { [field]: value });
      
      // Update local state
      setUsers(prev => prev.map(u => u.id === userId ? { ...u, [field]: value } : u));
      toast.success("Cập nhật thành công!");
    } catch (error) {
      toast.error("Lỗi khi cập nhật.");
      console.error(error);
    } finally {
      setSavingId(null);
    }
  };

  const handleDeleteUser = async (user: UserData) => {
    if (SUPER_ADMIN_EMAILS.includes(user.email)) {
      toast.error("Không thể xóa tài khoản Admin hệ thống gốc.");
      return;
    }
    
    if (!confirm(`Bạn có chắc chắn muốn xóa nhân sự ${user.fullName}?\nToàn bộ điểm số KPI và phiếu đánh giá của người này sẽ bị xóa vĩnh viễn và không thể khôi phục!`)) {
      return;
    }

    setDeletingId(user.id);
    try {
      const res = await fetch(`/api/users/${user.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        let errorMessage = "Delete failed";
        try {
          const clone = res.clone();
          const data = await clone.json();
          errorMessage = data.error || errorMessage;
        } catch (e) {
          const text = await res.text();
          console.error("Non-JSON error response:", text);
          errorMessage = `Server error (${res.status}). Vui lòng kiểm tra lại cấu hình server.`;
        }
        throw new Error(errorMessage);
      }
      
      toast.success("Đã xóa nhân sự và toàn bộ dữ liệu liên quan.");
      setUsers(users.filter(u => u.id !== user.id));
    } catch (error: any) {
      console.error("Lỗi xóa nhân sự:", error);
      toast.error("Xóa thất bại: " + error.message);
    } finally {
      setDeletingId(null);
    }
  };

  const handleImpersonate = (userId: string) => {
    setImpersonatedUid(userId);
    toast.success("Đang đăng nhập giả danh...");
    router.push("/dashboard");
  };

  const openNormalizeModal = () => {
    setNormalizeDrafts(
      normalizationCandidates.map((c) => ({
        uid: c.uid,
        email: c.email,
        currentName: c.currentName,
        targetName: c.suggestedName,
        reason: c.reason,
        extraTag: c.extraTag,
        selected: true,
      }))
    );
    setShowNormalizeModal(true);
  };

  const allNormalizeSelected =
    normalizeDrafts.length > 0 && normalizeDrafts.every((d) => d.selected);

  const selectedNormalizeUpdates = useMemo(() => {
    return normalizeDrafts
      .filter((d) => {
        const cleaned = d.targetName.normalize("NFC").replace(/\s+/g, " ").trim();
        return d.selected && cleaned !== "" && cleaned !== d.currentName;
      })
      .map((d) => ({
        uid: d.uid,
        fullName: d.targetName.normalize("NFC").replace(/\s+/g, " ").trim(),
      }));
  }, [normalizeDrafts]);

  const handleToggleAllNormalize = () => {
    const nextSelected = !allNormalizeSelected;
    setNormalizeDrafts((prev) =>
      prev.map((d) => ({ ...d, selected: nextSelected }))
    );
  };

  const handleApplyNormalization = async () => {
    if (selectedNormalizeUpdates.length === 0) {
      toast.error("Vui lòng chọn ít nhất 1 tài khoản có tên thay đổi hợp lệ.");
      return;
    }
    if (!authUser) {
      toast.error("Phiên đăng nhập chưa sẵn sàng, vui lòng thử lại.");
      return;
    }

    setApplyingNormalize(true);
    try {
      const token = await authUser.getIdToken();
      const res = await fetch("/api/users/normalize-names", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ updates: selectedNormalizeUpdates }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        throw new Error(
          data?.error || data?.message || `Lỗi máy chủ (${res.status})`
        );
      }

      const updatedMap = new Map<string, string>();
      if (Array.isArray(data.updated)) {
        for (const item of data.updated) {
          if (item?.uid && item?.after) {
            updatedMap.set(String(item.uid), String(item.after));
          }
        }
      }

      setUsers((prev) =>
        prev.map((u) =>
          updatedMap.has(u.id) ? { ...u, fullName: updatedMap.get(u.id)! } : u
        )
      );

      if (Number(data.updatedCount || 0) > 0) {
        toast.success(`Đã chuẩn hoá họ tên cho ${data.updatedCount} tài khoản!`);
      } else {
        toast("Không có tài khoản nào cần cập nhật thêm.");
      }
      setShowNormalizeModal(false);
    } catch (error: any) {
      console.error("Bulk normalize names error:", error);
      toast.error(error?.message || "Lỗi khi chuẩn hoá họ tên.");
    } finally {
      setApplyingNormalize(false);
    }
  };

  return (
    <ProtectedRoute allowedRoles={["ADMIN", "SUPER_ADMIN"]}>
      <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
        <div>
          <h1 className="text-3xl font-bold text-slate-800 mb-2">Quản lý Nhân sự & Phân quyền</h1>
          <p className="text-slate-500">Chỉ định Tổ bộ môn và phân quyền hạn (Role) cho tài khoản.</p>
        </div>

        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="p-6 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xl font-bold text-slate-800 flex items-center">
              <Users className="mr-2 text-blue-600" />
              Danh sách Tài khoản
            </h2>
            {!loading && (
              normalizationCandidates.length > 0 ? (
                <button
                  type="button"
                  onClick={openNormalizeModal}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold shadow-sm transition-colors cursor-pointer"
                >
                  <Sparkles size={16} />
                  <span>Chuẩn hoá họ tên theo email</span>
                  <span className="px-2 py-0.5 rounded-full bg-white/20 text-xs font-bold">
                    {normalizationCandidates.length}
                  </span>
                </button>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-semibold">
                  <CheckCircle2 size={15} />
                  Họ tên đã chuẩn
                </span>
              )
            )}
          </div>

          {loading ? (
            <div className="flex justify-center p-10"><Loader2 className="animate-spin text-blue-600" size={32} /></div>
          ) : users.length === 0 ? (
            <p className="text-slate-500 text-center p-10 bg-slate-50">Chưa có người dùng nào.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/50 text-xs uppercase tracking-wider text-slate-500 border-b border-slate-100">
                    <th className="p-4 font-semibold">Nhân sự</th>
                    <th className="p-4 font-semibold w-64">Tổ bộ môn</th>
                    <th className="p-4 font-semibold w-56">Phân Quyền (Role)</th>
                    <th className="p-4 font-semibold w-32 text-center">Auto Attendance</th>
                    <th className="p-4 font-semibold w-24 text-center">THAO TÁC</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((user) => (
                    <tr key={user.id} className="border-b border-slate-50 hover:bg-blue-50/30 transition-colors group">
                      <td className="p-4">
                        <input
                          key={`${user.id}:${user.fullName}`}
                          type="text"
                          defaultValue={user.fullName}
                          onBlur={(e) => {
                            if (e.target.value.trim() !== "" && e.target.value.trim() !== user.fullName) {
                              handleUpdate(user.id, "fullName" as any, e.target.value.trim());
                            }
                          }}
                          className="font-bold text-slate-800 text-base bg-transparent border border-transparent hover:border-slate-300 focus:border-blue-500 focus:outline-none focus:bg-white w-full px-1 py-0.5 rounded transition cursor-text"
                          title="Click để sửa họ tên"
                        />
                        <p className="text-xs text-slate-500 font-medium px-1">{user.email}</p>
                      </td>
                      <td className="p-4">
                        <div className="relative">
                          <select
                            value={user.department || "Chưa phân tổ"}
                            onChange={(e) => handleUpdate(user.id, "department", e.target.value)}
                            disabled={savingId === user.id}
                            className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm font-medium text-slate-700 transition disabled:opacity-50 appearance-none"
                          >
                            {departments.map(dep => (
                              <option key={dep} value={dep}>{dep}</option>
                            ))}
                          </select>
                          <Edit3 className="absolute right-3 top-3 text-slate-400 pointer-events-none" size={14} />
                        </div>
                      </td>
                      <td className="p-4">
                         <div className="relative">
                          <select
                            value={user.role || "TEACHER"}
                            onChange={(e) => handleUpdate(user.id, "role", e.target.value)}
                            disabled={savingId === user.id || SUPER_ADMIN_EMAILS.includes(user.email)} // Không cho tự đổi quyền admin root
                            className={`w-full p-2.5 border rounded-xl focus:ring-2 focus:ring-blue-500 outline-none text-sm font-bold transition disabled:opacity-50 appearance-none ${
                              user.role === "SUPER_ADMIN" ? "bg-slate-900 text-amber-400 border-slate-700" :
                              user.role === "ADMIN" ? "bg-red-50 text-red-700 border-red-200" :
                              user.role === "BGH" ? "bg-purple-50 text-purple-700 border-purple-200" :
                              user.role === "TTCM" ? "bg-orange-50 text-orange-700 border-orange-200" :
                              user.role === "TPCM" ? "bg-amber-50 text-amber-700 border-amber-200" :
                              "bg-blue-50 text-blue-700 border-blue-200"
                            }`}
                          >
                            {(actualProfile?.role === "SUPER_ADMIN" ? ROLES_WITH_SUPER : ROLES_BASE).map(role => (
                              <option key={role.value} value={role.value}>{role.label}</option>
                            ))}
                          </select>
                          <Shield className={`absolute right-3 top-3 pointer-events-none ${user.role === "SUPER_ADMIN" ? "text-amber-400" : user.role === "ADMIN" ? "text-red-400" : "text-slate-400"}`} size={14} />
                        </div>
                      </td>
                      <td className="p-4 text-center">
                        {actualProfile?.role === "SUPER_ADMIN" ? (
                          <label className="relative inline-flex items-center cursor-pointer">
                            <input 
                              type="checkbox" 
                              className="sr-only peer"
                              checked={!!(user as any).canUseAutoAttendance}
                              onChange={(e) => handleUpdate(user.id, "canUseAutoAttendance" as any, e.target.checked as any)}
                              disabled={savingId === user.id}
                            />
                            <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-600"></div>
                          </label>
                        ) : (
                          <span className="text-xs text-slate-400">Không có quyền</span>
                        )}
                      </td>
                      <td className="p-4 text-center">
                        <div className="flex items-center justify-center space-x-2">
                          {savingId === user.id ? (
                            <Loader2 className="animate-spin text-blue-600" size={20} />
                          ) : (
                            <span className="text-green-500 bg-green-50 p-2 rounded-lg inline-block opacity-0 group-hover:opacity-100 transition" title="Tự động lưu khi thay đổi"><Save size={18}/></span>
                          )}

                          {actualProfile?.role === "SUPER_ADMIN" && user.role !== "SUPER_ADMIN" && (
                            <button
                              onClick={() => handleImpersonate(user.id)}
                              className="text-amber-500 bg-amber-50 hover:bg-amber-100 p-2 rounded-lg inline-block opacity-0 group-hover:opacity-100 transition"
                              title="Đăng nhập giả danh"
                            >
                              <Eye size={18} />
                            </button>
                          )}

                          {deletingId === user.id ? (
                            <Loader2 className="animate-spin text-red-600" size={20} />
                          ) : (
                            <button 
                              onClick={() => handleDeleteUser(user)}
                              disabled={SUPER_ADMIN_EMAILS.includes(user.email) || deletingId !== null}
                              className="text-red-500 bg-red-50 hover:bg-red-100 p-2 rounded-lg inline-block opacity-0 group-hover:opacity-100 transition disabled:opacity-0"
                              title="Xóa nhân sự"
                            >
                              <Trash2 size={18}/>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {showNormalizeModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
            <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-5xl overflow-hidden flex flex-col max-h-[90vh]">
              <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
                <div>
                  <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                    <Sparkles className="text-indigo-600" size={20} />
                    Xem trước chuẩn hoá họ tên theo email
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Phát hiện {normalizeDrafts.length} tài khoản có họ tên chưa đúng thứ tự / định dạng so với email trường. Bạn có thể bỏ chọn hoặc sửa trực tiếp trước khi lưu.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => !applyingNormalize && setShowNormalizeModal(false)}
                  disabled={applyingNormalize}
                  className="p-2 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition disabled:opacity-50"
                  title="Đóng"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="px-6 py-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 bg-white text-xs">
                <label className="inline-flex items-center gap-2 font-semibold text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={allNormalizeSelected}
                    onChange={handleToggleAllNormalize}
                    disabled={applyingNormalize}
                    className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>
                    {allNormalizeSelected ? "Bỏ chọn tất cả" : "Chọn tất cả"} (
                    {normalizeDrafts.filter((d) => d.selected).length}/
                    {normalizeDrafts.length} dòng)
                  </span>
                </label>
                <span className="text-slate-500">
                  Sẽ cập nhật{" "}
                  <strong className="text-indigo-700">
                    {selectedNormalizeUpdates.length}
                  </strong>{" "}
                  tài khoản hợp lệ
                </span>
              </div>

              <div className="max-h-[60vh] overflow-y-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-xs uppercase tracking-wider text-slate-500 z-10">
                    <tr>
                      <th className="py-3 px-4 w-10 text-center">Chọn</th>
                      <th className="py-3 px-4">Email</th>
                      <th className="py-3 px-4">Tên hiện tại</th>
                      <th className="py-3 px-2 w-8 text-center"></th>
                      <th className="py-3 px-4">Tên sau chuẩn hoá (có thể sửa)</th>
                      <th className="py-3 px-4 w-40">Phân loại</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {normalizeDrafts.map((draft, idx) => {
                      const badge =
                        REASON_LABELS[draft.reason] || REASON_LABELS.unchanged;
                      return (
                        <tr
                          key={draft.uid}
                          className={`transition-colors ${
                            draft.selected
                              ? "bg-white hover:bg-indigo-50/30"
                              : "bg-slate-50/60 opacity-60"
                          }`}
                        >
                          <td className="py-3 px-4 text-center">
                            <input
                              type="checkbox"
                              checked={draft.selected}
                              disabled={applyingNormalize}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setNormalizeDrafts((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, selected: checked } : item
                                  )
                                );
                              }}
                              className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                            />
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-600 font-medium break-all">
                            {draft.email}
                          </td>
                          <td className="py-3 px-4">
                            <span className="inline-block px-2 py-1 rounded-lg bg-rose-50 text-rose-700 border border-rose-200 font-medium text-xs">
                              {draft.currentName}
                            </span>
                          </td>
                          <td className="py-3 px-2 text-center text-slate-400">
                            <ArrowRight size={15} className="inline" />
                          </td>
                          <td className="py-3 px-4">
                            <input
                              type="text"
                              value={draft.targetName}
                              disabled={applyingNormalize}
                              onChange={(e) => {
                                const value = e.target.value;
                                setNormalizeDrafts((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, targetName: value } : item
                                  )
                                );
                              }}
                              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-200 outline-none text-slate-800 font-semibold text-sm bg-white"
                            />
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold border ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="px-6 py-4 border-t border-slate-100 bg-slate-50/70 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowNormalizeModal(false)}
                  disabled={applyingNormalize}
                  className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-medium transition disabled:opacity-50"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  onClick={handleApplyNormalization}
                  disabled={
                    applyingNormalize || selectedNormalizeUpdates.length === 0
                  }
                  className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold shadow-sm transition disabled:bg-indigo-300 disabled:cursor-not-allowed cursor-pointer"
                >
                  {applyingNormalize ? (
                    <Loader2 className="animate-spin" size={16} />
                  ) : (
                    <Save size={16} />
                  )}
                  <span>
                    {applyingNormalize
                      ? "Đang lưu..."
                      : `Áp dụng cho ${selectedNormalizeUpdates.length} tài khoản`}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </ProtectedRoute>
  );
}
