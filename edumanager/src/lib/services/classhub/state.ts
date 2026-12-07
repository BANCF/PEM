/**
 * Module quản lý trạng thái điểm danh (Cache hoàn tất 14 ngày, Bộ đếm lỗi 3 lần/ngày),
 * cấu hình Auto Hẹn giờ (16:15 & Trong Tiết), lịch điểm danh sắp tới (upcomingClasses),
 * phân loại tiết học (classifyClassesV33) và hàng đợi song song (runPoolV33).
 */

import {
    findMeInCoTeachers,
    getClassKey,
    getClassLabel,
    getMyRole,
    getPersonalRecordedStatus,
    getUniqueInstructorIds,
    isDoneStatus,
    isExcludedByTeacherName,
    isPersonalRecordPending,
    type TeacherIdentity,
    type TeacherRole
} from './identity';
import { getUnlockBufferMinutesForClass } from './multiTeacher';
import { addDaysYmdVN, extractClassDateYmd, getClassUnlockInfo, type UnlockInfo, ymdVN } from './time';

export const GHOST_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 ngày
export const DEFAULT_CATCH_UP_DAYS = 30;
export const CATCH_UP_DAYS = 30;
export const MAX_FAILS_PER_DAY = 3;
export const ATTENDANCE_CONCURRENCY = 2;
export const SESSION_ERROR_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 giờ tạm nghỉ khi tài khoản hết phiên/sai mật khẩu

export interface UpcomingClassItem {
    key: string;
    label: string;
    className: string;
    date: string;
    triggerTs: number;
    unlockTime: string;
    role: TeacherRole;
    isCatchUp: boolean;
    isMultiTeacher?: boolean;
    instructorCount?: number;
    autoUnlockTime?: string;
}

export interface ClasshubUserState {
    completed: Record<string, number>;
    failures: Record<string, { day: string; count: number }>;
    deferredLocks?: Record<string, string>;
    lastRunDate?: string;
    runLockUntil?: number;
    sessionBlockedUntil?: number;
    sessionErrorMessage?: string;
    // Cấu hình Auto giống hệt Extension 3.8.11
    dailyCronEnabled?: boolean;
    inClassAutoEnabled?: boolean;
    catchUpDays?: number;
    lastScoutDate?: string;
    upcomingClasses?: {
        scannedAt: number;
        items: UpcomingClassItem[];
    } | null;
    lastBatchRun?: {
        at: number;
        result: string;
        message?: string;
        done?: number;
        locked?: number;
        errors?: number;
    } | null;
    recentLogs?: string[];
}

export interface ClassifiedClassItem {
    id: string;
    slotId?: string;
    classCode: string;
    label: string;
    entity: any;
    sourceApi: string;
    unlockInfo: UnlockInfo;
    autoUnlockInfo: UnlockInfo;
    role: TeacherRole;
    isMultiTeacher: boolean;
    instructorIds: string[];
    isCatchUp: boolean;
    personalRecordedStatus: string;
    needsUnlockToTick: boolean;
    queueReasons: string[];
    failCount: number;
}

export interface ClassifyResult {
    ready: ClassifiedClassItem[];
    locked: ClassifiedClassItem[];
    doneCount: number;
    blockedCount: number;
    catchUpCount: number;
    outOfRangeCount: number;
    notMineCount: number;
}

export const createEmptyState = (): ClasshubUserState => ({
    completed: {},
    failures: {},
    deferredLocks: {},
    sessionBlockedUntil: 0,
    sessionErrorMessage: '',
    dailyCronEnabled: true,
    inClassAutoEnabled: true,
    catchUpDays: DEFAULT_CATCH_UP_DAYS,
    upcomingClasses: null,
    lastBatchRun: null,
    recentLogs: []
});

export const pruneState = (raw?: Partial<ClasshubUserState> | null): ClasshubUserState => {
    const now = Date.now();
    const today = ymdVN();
    const completed: Record<string, number> = {};
    const failures: Record<string, { day: string; count: number }> = {};
    const deferredLocks: Record<string, string> = {};

    if (raw?.completed && typeof raw.completed === 'object') {
        for (const [key, val] of Object.entries(raw.completed)) {
            const ts = (val as any) === true ? now : Number(val);
            if (Number.isFinite(ts) && now - ts < GHOST_CACHE_TTL_MS) {
                completed[key] = ts;
            }
        }
    }

    if (raw?.failures && typeof raw.failures === 'object') {
        for (const [key, val] of Object.entries(raw.failures)) {
            if (val && val.day === today && Number(val.count) > 0) {
                failures[key] = { day: today, count: Number(val.count) };
            }
        }
    }

    if (raw?.deferredLocks && typeof raw.deferredLocks === 'object') {
        for (const [key, val] of Object.entries(raw.deferredLocks)) {
            if (val === today && !completed[key]) {
                deferredLocks[key] = today;
            }
        }
    }

    const rawCatchUp = Number(raw?.catchUpDays);
    const catchUpDays =
        Number.isFinite(rawCatchUp) && rawCatchUp >= 1 && rawCatchUp <= 365
            ? rawCatchUp
            : DEFAULT_CATCH_UP_DAYS;

    const sessionBlockedUntil = Number(raw?.sessionBlockedUntil || 0);
    const hasActiveSessionBlock = Number.isFinite(sessionBlockedUntil) && sessionBlockedUntil > now;

    const cleaned: ClasshubUserState = {
        completed,
        failures,
        deferredLocks,
        lastRunDate: raw?.lastRunDate || '',
        runLockUntil: raw?.runLockUntil || 0,
        sessionBlockedUntil: hasActiveSessionBlock ? sessionBlockedUntil : 0,
        sessionErrorMessage: hasActiveSessionBlock ? String(raw?.sessionErrorMessage || '') : '',
        dailyCronEnabled: raw?.dailyCronEnabled !== undefined ? Boolean(raw.dailyCronEnabled) : true,
        inClassAutoEnabled: raw?.inClassAutoEnabled !== undefined ? Boolean(raw.inClassAutoEnabled) : true,
        catchUpDays,
        lastScoutDate: raw?.lastScoutDate || '',
        upcomingClasses: raw?.upcomingClasses || null,
        lastBatchRun: raw?.lastBatchRun || null,
        recentLogs: Array.isArray(raw?.recentLogs) ? raw!.recentLogs.slice(-30) : []
    };

    return JSON.parse(JSON.stringify(cleaned));
};

export const isSessionBlockedInState = (
    state?: Partial<ClasshubUserState> | null,
    now = Date.now()
): boolean => {
    const blockedUntil = Number(state?.sessionBlockedUntil || 0);
    return Number.isFinite(blockedUntil) && blockedUntil > now;
};

export const isClassCachedInState = (state: ClasshubUserState, masterKey: string): boolean =>
    Boolean(state.completed[String(masterKey)]);

export const markClassCompletedInState = (state: ClasshubUserState, masterKey: string): void => {
    const key = String(masterKey);
    state.completed[key] = Date.now();
    delete state.failures[key];
    if (state.deferredLocks) delete state.deferredLocks[key];
};

export const unmarkClassCompletedInState = (state: ClasshubUserState, masterKey: string): void => {
    const key = String(masterKey);
    delete state.completed[key];
    delete state.failures[key];
    if (state.deferredLocks) delete state.deferredLocks[key];
};

export const markClassDeferredTodayInState = (state: ClasshubUserState, masterKey: string): void => {
    const key = String(masterKey);
    (state.deferredLocks ||= {})[key] = ymdVN();
    delete state.failures[key];
};

export const isClassDeferredTodayInState = (state: ClasshubUserState, masterKey: string): boolean =>
    state.deferredLocks?.[String(masterKey)] === ymdVN();

export const recordClassFailureInState = (state: ClasshubUserState, masterKey: string): number => {
    const key = String(masterKey);
    const today = ymdVN();
    const current = state.failures[key];
    const nextCount = current && current.day === today ? current.count + 1 : 1;
    state.failures[key] = { day: today, count: nextCount };
    return nextCount;
};

export const getClassFailCountToday = (state: ClasshubUserState, masterKey: string): number => {
    const f = state.failures[String(masterKey)];
    return f && f.day === ymdVN() ? f.count : 0;
};

export const isClassBlockedTodayInState = (state: ClasshubUserState, masterKey: string): boolean =>
    getClassFailCountToday(state, masterKey) >= MAX_FAILS_PER_DAY;

export const catchUpMinYmd = (daysBack = DEFAULT_CATCH_UP_DAYS): string => addDaysYmdVN(-daysBack);

/**
 * Phân loại tiết học chuẩn 3.8.11 (classifyClassesV33):
 * ĐÃ XONG / CẦN ĐIỂM DANH NGAY (ready) / CHƯA TỚI GIỜ (locked)
 */
export const classifyClasses = (
    apiItems: any[],
    identity: TeacherIdentity,
    state: ClasshubUserState,
    bufferMinutes = 5,
    options: {
        minDateYmd?: string | null;
        ignoreBlock?: boolean;
        ignoreCompletedCache?: boolean;
        mode?: 'auto' | 'manual';
        isDailySweep?: boolean;
    } = {}
): ClassifyResult => {
    const daysBack = state.catchUpDays || DEFAULT_CATCH_UP_DAYS;
    const minDateYmd = options.minDateYmd === undefined ? catchUpMinYmd(daysBack) : options.minDateYmd;
    const todayYmd = ymdVN();
    const mode = options.mode || 'auto';

    const ready: ClassifiedClassItem[] = [];
    const locked: ClassifiedClassItem[] = [];
    let doneCount = 0;
    let blockedCount = 0;
    let catchUpCount = 0;
    let outOfRangeCount = 0;
    let notMineCount = 0;

    const seenKeys = new Set<string>();

    for (const rawItem of apiItems || []) {
        const entity = rawItem?.entity || rawItem;
        if (!entity) continue;

        const masterKey = getClassKey(entity);
        if (!masterKey || masterKey === 'undefined' || masterKey === 'null') continue;
        if (seenKeys.has(masterKey)) continue;
        seenKeys.add(masterKey);

        // Lọc ngày phía tool: tab "quá khứ" của ClassHub có thể bỏ qua start_date và trả về toàn bộ tiết cũ
        const classDate = extractClassDateYmd(entity) || String(entity.class_schedule_date || '').slice(0, 10);
        if (classDate && minDateYmd && classDate < minDateYmd) {
            outOfRangeCount++;
            continue;
        }

        const role = getMyRole(entity, identity.id);
        // Tiết không có mình trong danh sách GV -> không đụng tới
        if (role === 'none' || (role === 'unknown' && isExcludedByTeacherName(entity, identity))) {
            notMineCount++;
            continue;
        }

        const instructorIds = getUniqueInstructorIds(entity);
        const isMultiTeacher = instructorIds.length > 1;
        const personalRecordedStatus = getPersonalRecordedStatus(entity);
        const hasPersonalStatus = Boolean(personalRecordedStatus);

        const isTeacherPending = !isDoneStatus(
            entity.instructor_attendance_status || entity.instructor_attendance_sheet_status || entity.status
        );
        const isStudentPending = !String(entity.attendance_sheet_status || '').toUpperCase().includes('ACCEPTED');
        const isCatchUp = Boolean(classDate && classDate < todayYmd);

        const hasCoTeachers = Array.isArray(entity.co_teachers) && entity.co_teachers.length > 0;
        const me = findMeInCoTeachers(entity.co_teachers, identity);
        const isDeferredToday = isClassDeferredTodayInState(state, masterKey);

        // Mình đã tick cá nhân chưa? Ưu tiên trường `your_attendance_recorded` do API danh sách trả sẵn.
        let isMyTickPending: boolean;
        if (hasPersonalStatus) isMyTickPending = isPersonalRecordPending(personalRecordedStatus);
        else if (me) isMyTickPending = !isDoneStatus(me.status);
        else if (isDeferredToday && role === 'assistant') isMyTickPending = false;
        else if (hasCoTeachers) isMyTickPending = isTeacherPending;
        else isMyTickPending = isTeacherPending || (role !== 'assistant' && isStudentPending);

        // Trợ giảng ở tiết nhiều GV hôm nay (trước 16:15) đã tự tick cá nhân nhưng nhường GV chính khoá sổ -> giữ trong `locked` tới 16:15
        const assistantWaitingForMain =
            role === 'assistant' &&
            isMultiTeacher &&
            (isDeferredToday || ((hasPersonalStatus || Boolean(me)) && !isMyTickPending)) &&
            isTeacherPending &&
            !isCatchUp &&
            !options.isDailySweep;

        const isFullyDoneOnServer =
            !isMyTickPending &&
            !isTeacherPending &&
            (role !== 'main' || !isStudentPending);

        // Nếu sổ trên ClassHub đã hoàn tất trọn vẹn cả phần cá nhân và nằm trong cache -> bỏ qua ngay trên RAM
        if (!options.ignoreCompletedCache && isClassCachedInState(state, masterKey)) {
            if (isFullyDoneOnServer) {
                doneCount++;
                continue;
            }
            // Cache cũ không còn đúng với server (bị mở khoá lại hoặc GV kia khoá trước khi mình tick) -> tự gỡ cache
            unmarkClassCompletedInState(state, masterKey);
        }

        if (!options.ignoreBlock && isClassBlockedTodayInState(state, masterKey)) {
            blockedCount++;
            continue;
        }

        if (isFullyDoneOnServer) {
            doneCount++;
            continue;
        }

        const classCode = String(entity.class_hour_code || masterKey);
        const needsUnlockToTick = !isTeacherPending && isMyTickPending;

        const queueReasons: string[] = [];
        if (assistantWaitingForMain) {
            queueReasons.push('Đã tick cá nhân · Nhường GV chính chốt Sổ GV (tự chốt lúc 16:15)');
        } else if (needsUnlockToTick) {
            queueReasons.push('Sổ GV đã khoá nhưng bạn chưa tick (cần mở khoá -> tick -> khoá lại)');
        } else {
            if (isTeacherPending) queueReasons.push('Sổ GV chưa ACCEPT');
            if (role !== 'assistant' && isStudentPending) queueReasons.push('Sổ HS chưa ACCEPT');
            if (isMyTickPending) queueReasons.push('Chưa tick cá nhân');
        }

        const unlockInfo = getClassUnlockInfo(entity, bufferMinutes);
        const autoBuffer = getUnlockBufferMinutesForClass(entity, role, 'auto');
        let autoUnlockInfo =
            autoBuffer === bufferMinutes ? unlockInfo : getClassUnlockInfo(entity, autoBuffer);
        let effectiveUnlockInfo = mode === 'manual' ? unlockInfo : autoUnlockInfo;

        if (assistantWaitingForMain) {
            const sweep1615Ts = new Date(`${todayYmd}T16:15:00+07:00`).getTime();
            const deferUnlockInfo: UnlockInfo = {
                isSafe: false,
                unlockTimestamp: sweep1615Ts,
                startTimestamp: unlockInfo.startTimestamp,
                timeString: '16:15',
                dateYmd: todayYmd
            };
            autoUnlockInfo = deferUnlockInfo;
            effectiveUnlockInfo = deferUnlockInfo;
        }

        const classItem: ClassifiedClassItem = {
            id: masterKey,
            slotId: String(rawItem?.id || entity.class_schedule_slot_id || masterKey),
            classCode,
            label: getClassLabel(entity),
            entity,
            sourceApi: rawItem?.sourceApi || entity.sourceApi || '',
            unlockInfo,
            autoUnlockInfo,
            role,
            isMultiTeacher,
            instructorIds,
            isCatchUp,
            personalRecordedStatus,
            needsUnlockToTick,
            queueReasons,
            failCount: getClassFailCountToday(state, masterKey)
        };

        if (effectiveUnlockInfo.isSafe) {
            ready.push(classItem);
            if (isCatchUp) catchUpCount++;
        } else {
            locked.push(classItem);
        }
    }

    const getSortTs = (item: ClassifiedClassItem) =>
        (mode === 'manual' ? item.unlockInfo : item.autoUnlockInfo).unlockTimestamp;
    const byUnlock = (a: ClassifiedClassItem, b: ClassifiedClassItem) => getSortTs(a) - getSortTs(b);
    ready.sort(byUnlock);
    locked.sort(byUnlock);

    return {
        ready,
        locked,
        doneCount,
        blockedCount,
        catchUpCount,
        outOfRangeCount,
        notMineCount
    };
};

export const describeClassify = (
    { ready, locked, doneCount, blockedCount, catchUpCount, outOfRangeCount }: ClassifyResult,
    catchUpDays = DEFAULT_CATCH_UP_DAYS
): string => {
    const parts = [
        `${doneCount} đã xong`,
        `${ready.length} cần điểm danh ngay${catchUpCount ? ` (trong đó ${catchUpCount} tiết BÙ ngày trước)` : ''}`
    ];
    if (locked.length > 0) {
        parts.push(`${locked.length} chưa tới giờ`);
    }
    if (blockedCount > 0) {
        parts.push(`${blockedCount} tạm dừng do lỗi quá ${MAX_FAILS_PER_DAY} lần hôm nay`);
    }
    if (outOfRangeCount > 0) {
        parts.push(`${outOfRangeCount} tiết cũ hơn ${catchUpDays} ngày (bỏ qua)`);
    }
    return parts.join(' - ');
};

/**
 * Hàng đợi song song liên tục (worker pool chuẩn 3.8.11):
 * luôn giữ `concurrency` tiết đang chạy, tiết nào xong lấy ngay tiết kế tiếp.
 */
export const runPool = async <T, R>(
    items: T[],
    worker: (item: T, index: number) => Promise<R>,
    options: {
        concurrency?: number;
        shouldContinue?: () => boolean;
        onError?: (err: any, index: number) => void;
    } = {}
): Promise<Array<R | { error: any }>> => {
    const concurrency = options.concurrency ?? ATTENDANCE_CONCURRENCY;
    const shouldContinue = options.shouldContinue ?? (() => true);
    let next = 0;
    const results = new Array<R | { error: any }>(items.length);

    const runner = async () => {
        while (next < items.length && shouldContinue()) {
            const idx = next++;
            try {
                results[idx] = await worker(items[idx], idx);
            } catch (e: any) {
                results[idx] = { error: e };
                if (options.onError) options.onError(e, idx);
            }
        }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, runner));
    return results;
};
