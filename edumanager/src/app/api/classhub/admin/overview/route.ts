import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase/admin";
import { ClasshubAuthError, verifyClasshubCaller } from "@/lib/services/classhub/auth";
import {
  type AdminTeacherOverviewRecord,
  buildTeacherOverviewRecord,
  getVietnamNowParts,
  normalizeAdminCronStatus,
  sortOverviewRecords,
  summarizeTeacherOverview,
} from "@/lib/services/classhub/adminOverview";

export const maxDuration = 30;

export async function GET(request: Request) {
  try {
    const caller = await verifyClasshubCaller(request);
    if (!caller.isSuperAdmin) {
      return NextResponse.json(
        {
          success: false,
          error: "Chỉ tài khoản Super Admin mới có quyền xem bảng giám sát toàn trường.",
          message: "Chỉ tài khoản Super Admin mới có quyền xem bảng giám sát toàn trường.",
        },
        { status: 403 }
      );
    }

    if (!adminDb) {
      return NextResponse.json(
        { success: false, error: "Firebase Admin not configured" },
        { status: 500 }
      );
    }

    const [sysDoc, cronStatusDoc, usersSnap] = await Promise.all([
      adminDb.collection("system_settings").doc("general").get(),
      adminDb.collection("system_settings").doc("classhub_cron_status").get(),
      adminDb.collection("users").get(),
    ]);

    const sysData = sysDoc.exists ? sysDoc.data() || {} : {};
    const globalClasshubEnabled = Boolean(sysData.features?.classhubAttendance);
    const systemFrozen = Boolean(sysData.systemFrozen);
    const nowInfo = getVietnamNowParts();
    const cronStatus = normalizeAdminCronStatus(
      cronStatusDoc.exists ? cronStatusDoc.data() : null,
      nowInfo
    );

    const records: AdminTeacherOverviewRecord[] = [];
    usersSnap.forEach((doc: any) => {
      const rec = buildTeacherOverviewRecord(doc.id, doc.data() || {}, nowInfo);
      if (rec) records.push(rec);
    });

    const teachers = sortOverviewRecords(records);
    const summary = summarizeTeacherOverview(teachers);

    return NextResponse.json({
      success: true,
      vnTime: nowInfo.timeStr,
      todayYmd: nowInfo.ymd,
      globalClasshubEnabled,
      systemFrozen,
      cronStatus,
      summary,
      teachers,
    });
  } catch (error: any) {
    if (error instanceof ClasshubAuthError) {
      return NextResponse.json(
        { success: false, error: error.message, message: error.message },
        { status: error.status }
      );
    }
    console.error("[ClassHub Admin Overview Error]:", error);
    return NextResponse.json(
      {
        success: false,
        error: error?.message || "Lỗi hệ thống khi tải bảng giám sát điểm danh",
        message: error?.message || "Lỗi hệ thống khi tải bảng giám sát điểm danh",
      },
      { status: 500 }
    );
  }
}
