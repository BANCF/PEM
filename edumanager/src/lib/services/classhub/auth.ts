import { adminAuth, adminDb } from "@/lib/firebase/admin";

export const SUPER_ADMIN_EMAILS = new Set([
  "admin@school.com",
  "admin@pas.edu.vn",
  "super1@pas.edu.vn",
]);

export class ClasshubAuthError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ClasshubAuthError";
    this.status = status;
  }
}

export interface VerifiedClasshubCaller {
  callerUid: string;
  callerEmail: string;
  isSuperAdmin: boolean;
}

export interface ResolvedClasshubTarget extends VerifiedClasshubCaller {
  targetUid: string;
  isActingAsOther: boolean;
}

/**
 * Kiểm tra quyền thao tác hộ tài khoản khác:
 * - Chỉ SUPER_ADMIN mới được truyền targetUid khác callerUid.
 */
export function checkTargetUidAccess(params: {
  callerUid: string;
  isSuperAdmin: boolean;
  requestedTargetUid?: string | null;
}): { targetUid: string; isActingAsOther: boolean } {
  const cleanTarget =
    typeof params.requestedTargetUid === "string"
      ? params.requestedTargetUid.trim()
      : "";

  if (!cleanTarget || cleanTarget === params.callerUid) {
    return { targetUid: params.callerUid, isActingAsOther: false };
  }

  if (!params.isSuperAdmin) {
    throw new ClasshubAuthError(
      403,
      "Chỉ tài khoản Super Admin mới có quyền thao tác điểm danh hộ giáo viên khác."
    );
  }

  return { targetUid: cleanTarget, isActingAsOther: true };
}

/**
 * Xác thực Firebase ID Token và xác định caller có phải SUPER_ADMIN hay không.
 */
export async function verifyClasshubCaller(
  request: Request
): Promise<VerifiedClasshubCaller> {
  const authHeader =
    request.headers.get("authorization") || request.headers.get("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw new ClasshubAuthError(401, "Unauthorized");
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    throw new ClasshubAuthError(401, "Unauthorized");
  }

  let decoded: any;
  try {
    decoded = await adminAuth.verifyIdToken(token);
  } catch {
    throw new ClasshubAuthError(401, "Invalid token");
  }

  const callerUid = String(decoded?.uid || "");
  if (!callerUid) {
    throw new ClasshubAuthError(401, "Invalid token");
  }

  let callerEmail = String(decoded?.email || "");
  let isSuperAdmin = SUPER_ADMIN_EMAILS.has(callerEmail.toLowerCase());

  if (adminDb) {
    try {
      const userSnap = await adminDb.collection("users").doc(callerUid).get();
      if (userSnap.exists) {
        const userData = userSnap.data() || {};
        if (!callerEmail && userData.email) {
          callerEmail = String(userData.email);
        }
        if (
          userData.role === "SUPER_ADMIN" ||
          SUPER_ADMIN_EMAILS.has(callerEmail.toLowerCase())
        ) {
          isSuperAdmin = true;
        }
      }
    } catch (e) {
      console.error("[ClassHub Auth] Lỗi đọc vai trò người gọi:", e);
    }
  }

  return { callerUid, callerEmail, isSuperAdmin };
}

/**
 * Xác thực caller và phân giải targetUid (hỗ trợ SUPER_ADMIN thao tác thay mặt giáo viên khác).
 */
export async function resolveClasshubTargetUid(
  request: Request,
  requestedTargetUid?: string | null
): Promise<ResolvedClasshubTarget> {
  const caller = await verifyClasshubCaller(request);
  const access = checkTargetUidAccess({
    callerUid: caller.callerUid,
    isSuperAdmin: caller.isSuperAdmin,
    requestedTargetUid,
  });
  return { ...caller, ...access };
}

/**
 * Ghi nhật ký audit khi Super Admin thực hiện điểm danh / chỉnh cấu hình hộ giáo viên khác.
 */
export async function logSuperAdminClasshubAudit(params: {
  callerUid: string;
  callerEmail: string;
  targetUid: string;
  action: string;
  details: string;
}): Promise<void> {
  if (!adminDb) return;
  try {
    await adminDb.collection("audit_logs").add({
      userId: params.callerUid,
      userEmail: params.callerEmail,
      action: params.action,
      details: params.details,
      targetUid: params.targetUid,
      createdAt: new Date().toISOString(),
    });
  } catch (error) {
    console.warn("[ClassHub Audit] Không thể ghi audit_logs:", error);
  }
}
