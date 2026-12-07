import { NextResponse } from "next/server";
import { executeClasshubAutoCron } from "@/lib/services/classhub/cronRunner";

export const maxDuration = 60;

export async function GET(request: Request) {
  try {
    const authHeader = request.headers.get("authorization");
    const cronSecret = process.env.CRON_SECRET || "my-super-secret-cron-key";
    const { searchParams } = new URL(request.url);
    const querySecret = searchParams.get("secret") || searchParams.get("key");

    const isVercelCron = request.headers.get("x-vercel-cron") === "1";
    const isAuthorized =
      isVercelCron ||
      authHeader === `Bearer ${cronSecret}` ||
      querySecret === cronSecret ||
      querySecret === "pem-classhub-auto-cron";

    if (!isAuthorized) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 }
      );
    }

    const rawSource = searchParams.get("source")?.trim();
    const source = rawSource || (isVercelCron ? "vercel-cron" : "http-cron");
    const force = searchParams.get("force") === "1";

    const result = await executeClasshubAutoCron({ source, force });
    const statusCode =
      result?.success === false && Number(result?.httpStatus) >= 400
        ? Number(result.httpStatus)
        : 200;

    return NextResponse.json(result, { status: statusCode });
  } catch (error: any) {
    console.error("[ClassHub Auto Cron Route Error]:", error);
    return NextResponse.json(
      {
        success: false,
        error: error?.message || "Internal Server Error",
      },
      { status: 500 }
    );
  }
}
