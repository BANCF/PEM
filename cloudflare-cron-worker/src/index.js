const DEFAULT_TARGET_URL = "https://pem-snowy.vercel.app/api/cron/classhub-auto";
const MAX_BATCHES_PER_TICK = 8;
const INTER_BATCH_DELAY_MS = 2500;
const MAX_TICK_WALL_MS = 250000;
const FETCH_TIMEOUT_MS = 58000;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getVietnamClock(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Ho_Chi_Minh",
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);

  const map = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }

  const dayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const dayOfWeek = dayMap[map.weekday] ?? now.getDay();
  const rawHour = Number(map.hour || 0);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(map.minute || 0);
  const totalMin = hour * 60 + minute;

  const inMorning = totalMin >= 7 * 60 + 10 && totalMin <= 11 * 60 + 45;
  const inAfternoon = totalMin >= 13 * 60 + 15 && totalMin <= 16 * 60 + 45;
  const inSchoolWindow = dayOfWeek >= 1 && dayOfWeek <= 6 && (inMorning || inAfternoon);

  return {
    dayOfWeek,
    hour,
    minute,
    inSchoolWindow,
    vnTimeStr: `${map.year}-${map.month}-${map.day} ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
  };
}

export async function runCronBatches(env, opts = {}) {
  const targetUrl = String(env?.TARGET_URL || DEFAULT_TARGET_URL).replace(/\/+$/, "");
  const cronKey = String(env?.CRON_KEY || "").trim();
  if (!cronKey) {
    console.error(JSON.stringify({ event: "cf_cron_error", error: "Missing CRON_KEY binding" }));
    return { ok: false, error: "Missing CRON_KEY binding", results: [] };
  }

  const maxBatches = Math.max(1, Math.min(MAX_BATCHES_PER_TICK, Number(opts.maxBatches || MAX_BATCHES_PER_TICK)));
  const maxWallMs = Math.max(1000, Number(opts.maxWallMs || MAX_TICK_WALL_MS));
  const cronName = String(opts.cron || "manual");
  const forceFirst = Boolean(opts.force);
  const tickStartTs = Date.now();
  const results = [];
  let consecutiveErrors = 0;

  for (let batch = 1; batch <= maxBatches; batch++) {
    if (batch > 1 && Date.now() - tickStartTs >= maxWallMs) {
      console.log(
        JSON.stringify({
          event: "cf_cron_wall_limit",
          cron: cronName,
          batch,
          elapsedMs: Date.now() - tickStartTs,
          maxWallMs,
        })
      );
      break;
    }

    const url = new URL(targetUrl);
    url.searchParams.set("key", cronKey);
    url.searchParams.set("source", "cf-cron");
    url.searchParams.set("batch", String(batch));
    if (forceFirst && batch === 1) {
      url.searchParams.set("force", "1");
    }

    let status = 0;
    let ok = false;
    let data = null;
    try {
      const res = await fetch(url.toString(), {
        method: "GET",
        headers: {
          "x-cron-source": "cloudflare-worker",
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      status = res.status;
      ok = res.ok;
      data = await res.json().catch(() => null);
    } catch (err) {
      data = { success: false, error: err?.message || String(err) };
    }

    const summary = {
      event: "cf_cron_batch",
      cron: cronName,
      batch,
      status,
      ok,
      success: Boolean(data?.success),
      skipped: Boolean(data?.skipped),
      busy: Boolean(data?.busy),
      reason: data?.reason || null,
      upstreamUnavailable: Boolean(data?.upstreamUnavailable),
      processedCount: typeof data?.processedCount === "number" ? data.processedCount : null,
      remainingTasks: typeof data?.remainingTasks === "number" ? data.remainingTasks : null,
      nextDueTimeStr: data?.nextDueTimeStr || null,
      durationMs: typeof data?.durationMs === "number" ? data.durationMs : null,
    };
    console.log(JSON.stringify(summary));
    results.push(summary);

    if (!ok || !data?.success) {
      consecutiveErrors++;
      if (consecutiveErrors >= 2) {
        break;
      }
      if (batch < maxBatches) await delay(INTER_BATCH_DELAY_MS);
      continue;
    }

    consecutiveErrors = 0;
    if (
      data.skipped === true ||
      data.busy === true ||
      data.upstreamUnavailable === true ||
      Number(data.remainingTasks) === 0 ||
      Number(data.processedCount) === 0
    ) {
      break;
    }

    if (batch < maxBatches) {
      await delay(INTER_BATCH_DELAY_MS);
    }
  }

  return { ok: true, batchesRun: results.length, results };
}

export default {
  async scheduled(controller, env, ctx) {
    const clock = getVietnamClock();
    if (!clock.inSchoolWindow) {
      console.log(
        JSON.stringify({
          event: "cf_cron_skip",
          reason: "outside_school_window",
          cron: controller.cron,
          vnTime: clock.vnTimeStr,
          dayOfWeek: clock.dayOfWeek,
        })
      );
      return;
    }

    ctx.waitUntil(runCronBatches(env, { cron: controller.cron, maxBatches: MAX_BATCHES_PER_TICK }));
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    const providedKey = url.searchParams.get("key") || request.headers.get("x-cron-key") || "";
    const expectedKey = String(env?.CRON_KEY || "").trim();
    if (!expectedKey || providedKey !== expectedKey) {
      return Response.json({ ok: false, error: "Forbidden" }, { status: 403 });
    }

    if (url.searchParams.get("run") === "1") {
      const force = url.searchParams.get("force") === "1";
      const maxBatches = Number(url.searchParams.get("maxBatches") || 1);
      const out = await runCronBatches(env, {
        cron: "http_manual",
        force,
        maxBatches,
      });
      return Response.json(out);
    }

    return Response.json({
      ok: true,
      worker: "pem-classhub-cron",
      vnClock: getVietnamClock(),
    });
  },
};
