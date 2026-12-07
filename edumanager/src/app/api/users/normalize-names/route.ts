import { NextResponse } from "next/server";
import { adminAuth, adminDb } from "@/lib/firebase/admin";
import { SUPER_ADMIN_EMAILS } from "@/lib/services/classhub/auth";

interface NormalizeUpdateInput {
  uid?: unknown;
  fullName?: unknown;
}

const MAX_UPDATES_PER_REQUEST = 500;
const FIRESTORE_GET_ALL_CHUNK = 100;
const FIRESTORE_BATCH_LIMIT = 400;

export async function POST(req: Request) {
  try {
    if (!adminDb || !adminAuth) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Firebase Admin is not properly initialized. Check server environment variables.",
        },
        { status: 500 }
      );
    }

    const authHeader =
      req.headers.get("authorization") || req.headers.get("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 }
      );
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 }
      );
    }

    let decoded: any;
    try {
      decoded = await adminAuth.verifyIdToken(token);
    } catch {
      return NextResponse.json(
        { success: false, error: "Invalid token" },
        { status: 401 }
      );
    }

    const callerUid = String(decoded?.uid || "").trim();
    if (!callerUid) {
      return NextResponse.json(
        { success: false, error: "Invalid token" },
        { status: 401 }
      );
    }

    let callerEmail = String(decoded?.email || "").trim();
    const callerSnap = await adminDb.collection("users").doc(callerUid).get();
    const callerData = callerSnap.exists ? callerSnap.data() || {} : {};
    if (!callerEmail && callerData.email) {
      callerEmail = String(callerData.email).trim();
    }

    const isSuperAdmin =
      callerData.role === "SUPER_ADMIN" ||
      SUPER_ADMIN_EMAILS.has(callerEmail.toLowerCase());
    const isAdmin = isSuperAdmin || callerData.role === "ADMIN";

    if (!isAdmin) {
      return NextResponse.json(
        {
          success: false,
          error: "Chỉ Admin hoặc Super Admin mới có quyền chuẩn hoá họ tên.",
        },
        { status: 403 }
      );
    }

    let body: any;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { success: false, error: "Dữ liệu JSON không hợp lệ." },
        { status: 400 }
      );
    }

    const rawUpdates: NormalizeUpdateInput[] = body?.updates;
    if (
      !Array.isArray(rawUpdates) ||
      rawUpdates.length === 0 ||
      rawUpdates.length > MAX_UPDATES_PER_REQUEST
    ) {
      return NextResponse.json(
        {
          success: false,
          error: `Danh sách cập nhật phải chứa từ 1 đến ${MAX_UPDATES_PER_REQUEST} tài khoản.`,
        },
        { status: 400 }
      );
    }

    const sanitizedMap = new Map<string, string>();
    let invalidInputCount = 0;

    for (const item of rawUpdates) {
      const uid = String(item?.uid || "").trim();
      const fullName = String(item?.fullName || "")
        .normalize("NFC")
        .replace(/\s+/g, " ")
        .trim();

      if (!uid || uid.includes("/") || !fullName || fullName.length > 120) {
        invalidInputCount++;
        continue;
      }

      sanitizedMap.set(uid, fullName);
    }

    if (sanitizedMap.size === 0) {
      return NextResponse.json(
        { success: false, error: "Không có bản ghi hợp lệ để cập nhật." },
        { status: 400 }
      );
    }

    const targetEntries = Array.from(sanitizedMap.entries());
    const docRefs = targetEntries.map(([uid]) =>
      adminDb.collection("users").doc(uid)
    );

    const existingSnaps: any[] = [];
    for (let i = 0; i < docRefs.length; i += FIRESTORE_GET_ALL_CHUNK) {
      const chunkRefs = docRefs.slice(i, i + FIRESTORE_GET_ALL_CHUNK);
      const chunkSnaps = await adminDb.getAll(...chunkRefs);
      existingSnaps.push(...chunkSnaps);
    }

    const toUpdate: Array<{
      uid: string;
      ref: any;
      email: string;
      before: string;
      after: string;
    }> = [];
    let skippedCount = invalidInputCount;

    for (const snap of existingSnaps) {
      if (!snap || !snap.exists) {
        skippedCount++;
        continue;
      }

      const data = snap.data() || {};
      const targetRole = String(data.role || "");
      const targetEmail = String(data.email || "").trim().toLowerCase();

      if (
        !isSuperAdmin &&
        (targetRole === "SUPER_ADMIN" || SUPER_ADMIN_EMAILS.has(targetEmail))
      ) {
        skippedCount++;
        continue;
      }

      const before = String(data.fullName || "");
      const after = sanitizedMap.get(snap.id);
      if (!after || before === after) {
        skippedCount++;
        continue;
      }

      toUpdate.push({
        uid: snap.id,
        ref: snap.ref,
        email: String(data.email || ""),
        before,
        after,
      });
    }

    if (toUpdate.length > 0) {
      for (let i = 0; i < toUpdate.length; i += FIRESTORE_BATCH_LIMIT) {
        const chunk = toUpdate.slice(i, i + FIRESTORE_BATCH_LIMIT);
        const batch = adminDb.batch();
        for (const item of chunk) {
          batch.update(item.ref, { fullName: item.after });
        }
        await batch.commit();
      }

      const samplePreview = toUpdate
        .slice(0, 10)
        .map((item) => `${item.before} -> ${item.after} (${item.email || item.uid})`)
        .join("; ");
      const moreSuffix =
        toUpdate.length > 10 ? ` ... (+${toUpdate.length - 10} người khác)` : "";

      try {
        await adminDb.collection("audit_logs").add({
          userId: callerUid,
          userEmail: callerEmail,
          action: "NORMALIZE_USER_NAMES",
          details: `Chuẩn hoá họ tên theo email cho ${toUpdate.length} tài khoản (bỏ qua ${skippedCount}): ${samplePreview}${moreSuffix}`,
          createdAt: new Date().toISOString(),
        });
      } catch (auditErr) {
        console.warn("[Normalize Names] Không thể ghi audit_logs:", auditErr);
      }
    }

    return NextResponse.json({
      success: true,
      updatedCount: toUpdate.length,
      skippedCount,
      updated: toUpdate.map(({ uid, before, after }) => ({
        uid,
        before,
        after,
      })),
    });
  } catch (error: any) {
    console.error("[Normalize User Names Error]:", error);
    return NextResponse.json(
      {
        success: false,
        error: error?.message || "Lỗi hệ thống khi chuẩn hoá họ tên.",
      },
      { status: 500 }
    );
  }
}
