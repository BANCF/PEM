import { adminDb } from '@/lib/firebase/admin';
import crypto from 'crypto';
import { ClasshubAPI, type SubmitAttendanceResult } from './classhub.api';
import {
    type ClasshubUserState,
    DEFAULT_CATCH_UP_DAYS,
    SESSION_ERROR_COOLDOWN_MS,
    type UpcomingClassItem,
    catchUpMinYmd,
    createEmptyState,
    pruneState,
    runPool
} from './classhub/state';
import {
    ClasshubSessionError,
    ClasshubUpstreamError,
    extractSetCookieHeader,
    fetchWithTimeout,
    isSessionExpiredError,
    isTimeBudgetError,
    isTransientHttpStatus,
    isTransientNetworkError,
    isUpstreamError,
    retryTransient
} from './classhub/http';
import { getClassKey, getClassLabel, getMyRole, isExcludedByTeacherName } from './classhub/identity';
import {
    AUTO_CRON_LOOKBACK_DAYS,
    acquireClassLock,
    getUnlockBufferMinutesForClass,
    isPastDailySweepVN,
    releaseClassLock
} from './classhub/multiTeacher';
import { decodeOhkeText } from './classhub/text';
import { extractClassDateYmd, getClassUnlockInfo, ymdVN } from './classhub/time';
import type {
    ClasshubGradeColumnKey,
    ClasshubGradeSyncPayload,
    ClasshubGradeSyncValidationSummary
} from './classhub/gradeSyncTypes';

const IDCLOUD_LOGIN_URL = 'https://idcloud.vn/61892/appstart/digitalismspace/jsonPostSignIn';
const RUN_LOCK_TTL_MS = 65 * 1000; // Khoá chống chạy chồng 65s
const MANUAL_TIME_BUDGET_MS = 38 * 1000; // Ngân sách chạy tay đủ chốt 4-6 tiết trong 1 lượt (vẫn dưới ngưỡng 60s của Vercel)
const MANUAL_TOTAL_DEADLINE_MS = 46 * 1000; // Trần tổng thời gian chạy tay bao gồm login + quét + chốt
const AUTO_SINGLE_TIME_BUDGET_MS = 38 * 1000; // Ngân sách đủ chốt 2-4 tiết cho 1 GV khi Auto Daemon tự kích
const AUTO_SINGLE_TOTAL_DEADLINE_MS = 46 * 1000; // Trần tổng thời gian cho auto 1 GV (không truyền deadlineTs)
const CRON_TIME_BUDGET_MS = 30 * 1000; // Ngân sách thực thi 30s cho vòng lặp Cron nhiều GV
const COOKIE_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // Tái sử dụng cookie trong 6 giờ trừ khi bị hết phiên
const CLASS_CONCURRENCY = 2; // Giảm burst song song để tránh gây 502 cho idcloud.vn

export interface PushAttendanceParams {
    forceSync?: boolean;
    ignoreBlock?: boolean;
    catchUpDays?: number;
    targetClasses?: any[];
    targetKeys?: string[];
    classId?: string;
    dryRun?: boolean;
    triggerSource?: 'manual' | 'in_class' | 'daily_1615' | 'cron';
    deadlineTs?: number;
    sessionCookie?: string;
}

export class ClassHubService {
    static async getAutoConfig(uid: string): Promise<{ state: ClasshubUserState; hasCredentials: boolean }> {
        const userDoc = await adminDb.collection('users').doc(uid).get();
        if (!userDoc.exists) throw new Error('User not found');
        const userData = userDoc.data() || {};
        const state = pruneState(userData.classhubAttendanceState || createEmptyState());
        const hasCredentials = Boolean(userData.classhubUsername && userData.classhubPassword);
        return { state, hasCredentials };
    }

    static async updateAutoConfig(
        uid: string,
        patch: Partial<Pick<ClasshubUserState, 'dailyCronEnabled' | 'inClassAutoEnabled' | 'catchUpDays' | 'lastRunDate' | 'lastScoutDate'>>
    ): Promise<ClasshubUserState> {
        const { state } = await this.getAutoConfig(uid);
        if (patch.dailyCronEnabled !== undefined) state.dailyCronEnabled = Boolean(patch.dailyCronEnabled);
        if (patch.inClassAutoEnabled !== undefined) {
            state.inClassAutoEnabled = Boolean(patch.inClassAutoEnabled);
            if (!state.inClassAutoEnabled) {
                state.lastScoutDate = '';
            }
        }
        if (patch.catchUpDays !== undefined) {
            const val = Number(patch.catchUpDays);
            if (Number.isFinite(val) && val >= 1 && val <= 365) {
                state.catchUpDays = val;
            }
        }
        if (patch.lastRunDate !== undefined) {
            state.lastRunDate = patch.lastRunDate || '';
        }
        if (patch.lastScoutDate !== undefined) {
            state.lastScoutDate = patch.lastScoutDate || '';
        }
        await this.saveUserState(uid, state);
        return pruneState(state);
    }

    static async getValidSession(
        uid: string,
        options: { forceRefresh?: boolean; deadlineTs?: number } = {}
    ): Promise<{ cookie: string; state: ClasshubUserState; fromCache: boolean }> {
        const userDoc = await adminDb.collection('users').doc(uid).get();
        if (!userDoc.exists) throw new Error('User not found');

        const userData = userDoc.data();
        if (!userData?.classhubUsername || !userData?.classhubPassword) {
            throw new Error('Tài khoản chưa cấu hình ClassHub. Vui lòng vào Hồ sơ cá nhân để liên kết.');
        }

        const state = pruneState(userData.classhubAttendanceState || createEmptyState());

        const lastVerifiedMs = userData.classhubLastVerified
            ? new Date(userData.classhubLastVerified).getTime()
            : 0;
        const canUseCachedCookie =
            !options.forceRefresh &&
            Boolean(userData.classhubCookie) &&
            userData.classhubStatus === 'CONNECTED' &&
            Number.isFinite(lastVerifiedMs) &&
            lastVerifiedMs > 0 &&
            Date.now() - lastVerifiedMs < COOKIE_CACHE_TTL_MS;

        if (canUseCachedCookie) {
            return { cookie: String(userData.classhubCookie), state, fromCache: true };
        }

        const username = userData.classhubUsername;
        const rawPassword = Buffer.from(userData.classhubPassword, 'base64').toString('utf8');
        const password = crypto.createHash('sha256').update(rawPassword).digest('hex');

        let response: Response;
        try {
            response = await retryTransient(
                async (_attempt, timeoutMs) =>
                    fetchWithTimeout(
                        IDCLOUD_LOGIN_URL,
                        {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json;charset=UTF-8',
                                'ohke-ajax': '1',
                                'User-Agent': 'Mozilla/5.0'
                            },
                            body: JSON.stringify({
                                'login-form': { username, password, remember_me: '1' }
                            })
                        },
                        timeoutMs
                    ),
                {
                    maxRetries: 2,
                    deadlineTs: options.deadlineTs,
                    shouldRetryResult: res => isTransientHttpStatus(res.status)
                }
            );
        } catch (err: any) {
            if (err instanceof ClasshubUpstreamError || isTransientNetworkError(err)) {
                throw new ClasshubUpstreamError(
                    `ClassHub Login tạm lỗi kết nối (${err?.message || 'timeout'})`,
                    err?.httpStatus,
                    err?.code || 'UPSTREAM_UNAVAILABLE'
                );
            }
            throw err;
        }

        if (isTransientHttpStatus(response.status)) {
            throw new ClasshubUpstreamError(
                `ClassHub Login tạm lỗi HTTP ${response.status}`,
                response.status,
                'UPSTREAM_UNAVAILABLE'
            );
        }
        if (!response.ok) {
            throw new Error(`ClassHub Login Failed with status ${response.status}`);
        }

        const responseText = await response.text();
        let jsonBody: any = null;
        try {
            jsonBody = JSON.parse(responseText);
        } catch {
            // Một số trường hợp máy chủ trả không phải JSON nhưng vẫn cấp cookie
        }
        if (jsonBody && jsonBody.type && jsonBody.type !== 'success') {
            throw new ClasshubSessionError(
                jsonBody?.data?.error ||
                    jsonBody?.message ||
                    'Sai tài khoản hoặc mật khẩu ClassHub (SESSION_EXPIRED)'
            );
        }

        const setCookieHeader = extractSetCookieHeader(response.headers);
        if (!setCookieHeader) {
            throw new ClasshubSessionError('Đăng nhập ClassHub không lấy được Cookie (SESSION_EXPIRED)');
        }

        state.sessionBlockedUntil = 0;
        state.sessionErrorMessage = '';
        const cleanedState = pruneState(state);

        await adminDb.collection('users').doc(uid).update({
            classhubCookie: setCookieHeader,
            classhubLastVerified: new Date().toISOString(),
            classhubStatus: 'CONNECTED',
            classhubAttendanceState: cleanedState
        });

        return { cookie: setCookieHeader, state: cleanedState, fromCache: false };
    }

    private static async markSessionExpired(
        uid: string,
        state: ClasshubUserState,
        reason: string
    ): Promise<void> {
        state.sessionBlockedUntil = Date.now() + SESSION_ERROR_COOLDOWN_MS;
        state.sessionErrorMessage = reason;
        state.runLockUntil = 0;
        const cleaned = pruneState(state);
        try {
            await adminDb.collection('users').doc(uid).update({
                classhubStatus: 'ERROR',
                classhubAttendanceState: cleaned
            });
        } catch (e) {
            console.error('[ClassHubService] Không thể đánh dấu SESSION_EXPIRED:', e);
        }
    }

    private static async executeWithSession<T>(
        uid: string,
        options: { deadlineTs?: number; sessionCookie?: string },
        runner: (cookie: string, state: ClasshubUserState) => Promise<T>
    ): Promise<T> {
        let cookie: string;
        let state: ClasshubUserState;
        let fromCache: boolean;

        if (options.sessionCookie) {
            const cfg = await this.getAutoConfig(uid);
            cookie = options.sessionCookie;
            state = cfg.state;
            fromCache = true;
        } else {
            try {
                const session = await this.getValidSession(uid, {
                    forceRefresh: false,
                    deadlineTs: options.deadlineTs
                });
                cookie = session.cookie;
                state = session.state;
                fromCache = session.fromCache;
            } catch (err: any) {
                if (isSessionExpiredError(err)) {
                    const cfg = await this.getAutoConfig(uid).catch(() => ({
                        state: createEmptyState(),
                        hasCredentials: false
                    }));
                    await this.markSessionExpired(uid, cfg.state, err?.message || 'SESSION_EXPIRED');
                    throw new ClasshubSessionError(
                        err?.message || 'Phiên đăng nhập ClassHub đã hết hạn (SESSION_EXPIRED).'
                    );
                }
                throw err;
            }
        }

        try {
            return await runner(cookie, state);
        } catch (err: any) {
            if (!isSessionExpiredError(err)) {
                throw err;
            }

            if (fromCache) {
                if (options.deadlineTs && Date.now() + 3000 >= options.deadlineTs) {
                    throw new ClasshubUpstreamError(
                        'Không đủ ngân sách thời gian làm mới phiên ClassHub',
                        undefined,
                        'TIME_BUDGET_EXCEEDED'
                    );
                }

                let fresh: { cookie: string; state: ClasshubUserState; fromCache: boolean };
                try {
                    fresh = await this.getValidSession(uid, {
                        forceRefresh: true,
                        deadlineTs: options.deadlineTs
                    });
                } catch (refreshErr: any) {
                    if (isSessionExpiredError(refreshErr)) {
                        await this.markSessionExpired(
                            uid,
                            state,
                            refreshErr?.message || err?.message || 'SESSION_EXPIRED'
                        );
                        throw new ClasshubSessionError(
                            refreshErr?.message || 'Phiên đăng nhập ClassHub đã hết hạn (SESSION_EXPIRED).'
                        );
                    }
                    throw refreshErr;
                }

                try {
                    return await runner(fresh.cookie, fresh.state);
                } catch (retryErr: any) {
                    if (isSessionExpiredError(retryErr)) {
                        await this.markSessionExpired(
                            uid,
                            fresh.state,
                            retryErr?.message || 'SESSION_EXPIRED'
                        );
                        throw new ClasshubSessionError(
                            retryErr?.message || 'Phiên đăng nhập ClassHub đã hết hạn (SESSION_EXPIRED).'
                        );
                    }
                    throw retryErr;
                }
            }

            await this.markSessionExpired(uid, state, err?.message || 'SESSION_EXPIRED');
            throw new ClasshubSessionError(
                err?.message || 'Phiên đăng nhập ClassHub đã hết hạn (SESSION_EXPIRED).'
            );
        }
    }

    static async saveUserState(uid: string, state: ClasshubUserState): Promise<void> {
        try {
            const pruned = pruneState(state);
            await adminDb.collection('users').doc(uid).update({
                classhubAttendanceState: pruned
            });
        } catch (e) {
            console.error('[ClassHubService] Không thể lưu classhubAttendanceState:', e);
        }
    }

    static async fetchClasses(
        uid: string,
        forceSync = false,
        catchUpDaysOverride?: number,
        options?: { triggerSource?: 'manual' | 'in_class' | 'daily_1615' | 'cron'; deadlineTs?: number }
    ) {
        return this.executeWithSession(uid, { deadlineTs: options?.deadlineTs }, async (cookie, state) => {
            const triggerSource = options?.triggerSource || 'manual';
            const mode = triggerSource === 'manual' ? 'manual' : 'auto';
            const isDailySweep = triggerSource === 'daily_1615' || isPastDailySweepVN();
            const configuredDays =
                catchUpDaysOverride &&
                Number.isFinite(catchUpDaysOverride) &&
                catchUpDaysOverride >= 1 &&
                catchUpDaysOverride <= 365
                    ? catchUpDaysOverride
                    : state.catchUpDays || DEFAULT_CATCH_UP_DAYS;
            const daysBack =
                mode === 'auto'
                    ? Math.min(configuredDays, AUTO_CRON_LOOKBACK_DAYS)
                    : forceSync
                        ? Math.max(30, configuredDays)
                        : configuredDays;

            console.log(`[ClassHub 3.8.11] Fetching classes. Mode=${mode}, ForceSync=${forceSync}, daysBack=${daysBack}`);
            const api = new ClasshubAPI('61892', '', cookie, (msg: string) => console.log(msg), state);
            api.setDeadline(options?.deadlineTs);

            // 1. Xác định danh tính Giáo viên (ID + Họ tên từ Ohke.worker)
            const identity = await api.requireIdentity();

            // 2. Quét danh sách các tiết từ các tab _Model chuẩn 3.8.11
            const allClasses = await api.scanAllClasses({
                daysBack,
                daysAhead: 6,
                maxPages: Math.max(30, Math.ceil(daysBack / 2))
            });

            // 3. Phân loại tiết học theo vai trò ID, trạng thái cá nhân `your_attendance_recorded` và giờ mở khoá
            const classified = api.classifyAllClasses(allClasses, 5, {
                minDateYmd: catchUpMinYmd(daysBack),
                ignoreBlock: forceSync,
                ignoreCompletedCache: forceSync,
                mode,
                isDailySweep,
                daysBack
            });

            // 4. Lưu lịch điểm danh sắp tới (dùng autoUnlockInfo: GV phụ lớp nhiều GV trễ +9p)
            const now = Date.now();
            const upcomingItems: UpcomingClassItem[] = [];
            for (const item of [...classified.ready, ...classified.locked]) {
                const autoUnlock = item.autoUnlockInfo || item.unlockInfo;
                const unlockTs = autoUnlock.unlockTimestamp;
                if (!Number.isFinite(unlockTs)) continue;
                const triggerTimeMs = unlockTs <= now ? unlockTs : Math.ceil(unlockTs / 60000) * 60000;
                const entity = item.entity || {};
                upcomingItems.push({
                    key: item.id,
                    label: item.label || getClassLabel(entity),
                    className: decodeOhkeText(entity.student_class_name || entity.class_name || 'Lớp học'),
                    date: autoUnlock?.dateYmd || String(entity.class_schedule_date || '').slice(0, 10),
                    triggerTs: triggerTimeMs,
                    unlockTime: autoUnlock?.timeString || '',
                    role: item.role,
                    isCatchUp: Boolean(item.isCatchUp),
                    isMultiTeacher: item.isMultiTeacher,
                    instructorCount: item.instructorIds.length,
                    autoUnlockTime: autoUnlock?.timeString || ''
                });
            }

            api.state.upcomingClasses = {
                scannedAt: now,
                items: upcomingItems
            };
            api.state.lastScoutDate = ymdVN();
            api.state.recentLogs = [...(api.state.recentLogs || []), ...(api.logBuffer || [])].slice(-30);
            await this.saveUserState(uid, api.state);

            const mapItemForFrontend = (c: any, isLocked = false) => {
                const entity = c.entity || {};
                return {
                    id: c.id,
                    slotId: c.slotId || c.id,
                    className: decodeOhkeText(entity.student_class_name || entity.class_name || 'Lớp học'),
                    moduleName: decodeOhkeText(entity.module_name || entity.__study_module_code || entity.study_module_code || ''),
                    code: decodeOhkeText(entity.code || entity.class_hour_code || ''),
                    numberOfStudents: parseInt(entity.number_of_students || '0', 10),
                    studyClassStatus: entity.attendance_sheet_status || entity.status,
                    teacherSheetStatus: entity.instructor_attendance_status || entity.instructor_attendance_sheet_status || '',
                    role: c.role,
                    isMultiTeacher: Boolean(c.isMultiTeacher),
                    instructorCount: Array.isArray(c.instructorIds) ? c.instructorIds.length : 1,
                    needsUnlockToTick: Boolean(c.needsUnlockToTick),
                    personalRecordedStatus: c.personalRecordedStatus || '',
                    isCatchUp: Boolean(c.isCatchUp),
                    isLocked,
                    unlockTime: c.unlockInfo?.timeString || '',
                    autoUnlockTime: c.autoUnlockInfo?.timeString || c.unlockInfo?.timeString || '',
                    unlockTimestamp: c.unlockInfo?.unlockTimestamp,
                    dateYmd: c.unlockInfo?.dateYmd || String(entity.class_schedule_date || '').slice(0, 10),
                    label: c.label || getClassLabel(entity),
                    queueReasons: c.queueReasons || [],
                    failCount: c.failCount || 0,
                    raw_data: entity,
                    raw_classItem: {
                        id: c.id,
                        slotId: c.slotId,
                        sourceApi: c.sourceApi,
                        entity
                    }
                };
            };

            const resultClasses = classified.ready.map(c => mapItemForFrontend(c, false));
            const lockedClasses = classified.locked.map(c => mapItemForFrontend(c, true));

            return {
                success: true,
                message: 'Lấy danh sách lớp thành công',
                sessionCookie: cookie,
                teacher: identity,
                state: pruneState(api.state),
                summary: {
                    readyCount: classified.ready.length,
                    lockedCount: classified.locked.length,
                    doneCount: classified.doneCount,
                    blockedCount: classified.blockedCount,
                    catchUpCount: classified.catchUpCount,
                    outOfRangeCount: classified.outOfRangeCount,
                    notMineCount: classified.notMineCount
                },
                data: resultClasses,
                lockedData: lockedClasses,
                logs: api.logBuffer || []
            };
        });
    }

    static async pushAttendance(
        uid: string,
        forceSyncOrParams: boolean | PushAttendanceParams = false,
        legacyTargetClasses?: any[]
    ) {
        const params: PushAttendanceParams =
            typeof forceSyncOrParams === 'boolean'
                ? {
                    forceSync: forceSyncOrParams,
                    targetClasses: legacyTargetClasses
                }
                : forceSyncOrParams;

        const forceSync = Boolean(params.forceSync);
        const dryRun = Boolean(params.dryRun);
        const triggerSource = params.triggerSource || 'manual';
        const mode = triggerSource === 'manual' ? 'manual' : 'auto';
        const isDailySweep = triggerSource === 'daily_1615' || isPastDailySweepVN();
        const requestStartTs = Date.now();
        const outerDeadlineTs =
            params.deadlineTs ||
            (mode === 'manual'
                ? requestStartTs + MANUAL_TOTAL_DEADLINE_MS
                : requestStartTs + AUTO_SINGLE_TOTAL_DEADLINE_MS);

        let api: ClasshubAPI | null = null;
        let lockAcquiredBySelf = false;
        try {
            return await this.executeWithSession(
                uid,
                { deadlineTs: outerDeadlineTs, sessionCookie: params.sessionCookie },
                async (cookie, state) => {
                    // Khoá chống chạy chồng (tương tự isGhostRunning của background.js 3.8.11)
                    if (!dryRun && !lockAcquiredBySelf && state.runLockUntil && Date.now() < state.runLockUntil) {
                        const remainSec = Math.ceil((state.runLockUntil - Date.now()) / 1000);
                        state.lastBatchRun = {
                            at: Date.now(),
                            result: 'postponed',
                            message: `Đang có lượt chạy khác (còn ~${remainSec}s)`
                        };
                        await this.saveUserState(uid, state);
                        return {
                            success: false,
                            busy: true,
                            state: pruneState(state),
                            message: `Đang có một tiến trình điểm danh khác đang chạy cho tài khoản này (còn ~${remainSec}s). Vui lòng đợi hoàn tất.`
                        };
                    }

                    if (!dryRun && !lockAcquiredBySelf) {
                        state.runLockUntil = Date.now() + RUN_LOCK_TTL_MS;
                        await this.saveUserState(uid, state);
                        lockAcquiredBySelf = true;
                    }

                    api = new ClasshubAPI('61892', '', cookie, (msg: string) => console.log(msg), state);
                    api.setDeadline(outerDeadlineTs);
                    const identity = await api.requireIdentity();

                    let myClasses: any[] = [];
                    const requestedKeys = new Set<string>(
                        [
                            ...(params.targetKeys || []),
                            ...(params.classId ? [String(params.classId).trim()] : [])
                        ].filter(Boolean)
                    );

                    if (params.targetClasses && Array.isArray(params.targetClasses) && params.targetClasses.length > 0 && requestedKeys.size === 0) {
                        const todayYmd = ymdVN();
                        for (const rawItem of params.targetClasses) {
                            const entity = rawItem?.entity || rawItem;
                            if (!entity) continue;
                            const masterKey = getClassKey(entity) || String(rawItem.id || '');
                            if (!masterKey) continue;
                            const role = getMyRole(entity, identity.id);
                            if (role === 'none' || (role === 'unknown' && isExcludedByTeacherName(entity, identity))) {
                                api.log(`⚠️ Bỏ qua tiết [${masterKey}] do không thuộc danh sách giảng dạy của [${identity.id}] ${identity.name}.`);
                                continue;
                            }
                            const effectiveBuffer = getUnlockBufferMinutesForClass(entity, role, mode);
                            const unlockInfo = getClassUnlockInfo(entity, effectiveBuffer);
                            if (!unlockInfo.isSafe) {
                                api.log(`⏳ Bỏ qua tiết [${masterKey}] do chưa đến giờ mở khoá (${unlockInfo.timeString}).`);
                                continue;
                            }
                            const classDate = extractClassDateYmd(entity) || String(entity.class_schedule_date || '').slice(0, 10);
                            myClasses.push({
                                id: masterKey,
                                sourceApi: rawItem.sourceApi || entity.sourceApi || '',
                                unlockInfo,
                                isCatchUp: Boolean(classDate && classDate < todayYmd),
                                entity
                            });
                        }
                    } else {
                        const configuredDays = Number.isFinite(params.catchUpDays)
                            ? Number(params.catchUpDays)
                            : (api.state.catchUpDays || DEFAULT_CATCH_UP_DAYS);
                        const daysBack =
                            mode === 'auto' && !Number.isFinite(params.catchUpDays)
                                ? Math.min(configuredDays, AUTO_CRON_LOOKBACK_DAYS)
                                : forceSync
                                    ? Math.max(30, configuredDays)
                                    : configuredDays;

                        const allClasses = await api.scanAllClasses({
                            daysBack,
                            daysAhead: 6,
                            maxPages: Math.max(30, Math.ceil(daysBack / 2))
                        });
                        const classified = api.classifyAllClasses(allClasses, 5, {
                            minDateYmd: catchUpMinYmd(daysBack),
                            ignoreBlock: forceSync || Boolean(params.ignoreBlock) || requestedKeys.size > 0,
                            ignoreCompletedCache: forceSync || requestedKeys.size > 0,
                            mode,
                            isDailySweep,
                            daysBack
                        });

                        // Cập nhật luôn upcomingClasses khi chạy ngầm (dùng autoUnlockInfo)
                        const now = Date.now();
                        api.state.upcomingClasses = {
                            scannedAt: now,
                            items: [...classified.ready, ...classified.locked]
                                .filter(item => Number.isFinite((item.autoUnlockInfo || item.unlockInfo).unlockTimestamp))
                                .map(item => {
                                    const autoUnlock = item.autoUnlockInfo || item.unlockInfo;
                                    return {
                                        key: item.id,
                                        label: item.label || getClassLabel(item.entity || {}),
                                        className: decodeOhkeText(item.entity?.student_class_name || item.entity?.class_name || 'Lớp học'),
                                        date: autoUnlock?.dateYmd || String(item.entity?.class_schedule_date || '').slice(0, 10),
                                        triggerTs:
                                            autoUnlock.unlockTimestamp <= now
                                                ? autoUnlock.unlockTimestamp
                                                : Math.ceil(autoUnlock.unlockTimestamp / 60000) * 60000,
                                        unlockTime: autoUnlock?.timeString || '',
                                        role: item.role,
                                        isCatchUp: Boolean(item.isCatchUp),
                                        isMultiTeacher: item.isMultiTeacher,
                                        instructorCount: item.instructorIds.length,
                                        autoUnlockTime: autoUnlock?.timeString || ''
                                    };
                                })
                        };
                        api.state.lastScoutDate = ymdVN();

                        myClasses = classified.ready;

                        if (requestedKeys.size > 0) {
                            myClasses = myClasses.filter(c => {
                                const entity = c.entity || {};
                                return (
                                    requestedKeys.has(String(c.id)) ||
                                    requestedKeys.has(String(c.slotId)) ||
                                    requestedKeys.has(String(entity.study_class_id)) ||
                                    requestedKeys.has(String(entity.class_schedule_slot_id))
                                );
                            });
                        }
                    }

                    if (myClasses.length === 0) {
                        if (!dryRun) {
                            const vnParts = new Intl.DateTimeFormat('en-GB', {
                                timeZone: 'Asia/Ho_Chi_Minh',
                                hour: '2-digit',
                                minute: '2-digit',
                                hourCycle: 'h23'
                            }).formatToParts(new Date());
                            const rawH = parseInt(vnParts.find(p => p.type === 'hour')?.value || '0', 10) || 0;
                            const h = rawH === 24 ? 0 : rawH;
                            const m = parseInt(vnParts.find(p => p.type === 'minute')?.value || '0', 10) || 0;
                            if (h > 16 || (h === 16 && m >= 15)) {
                                api.state.lastRunDate = ymdVN();
                                api.log(`📅 Đã đóng dấu hoàn thành điểm danh cho ngày hôm nay (${api.state.lastRunDate}).`);
                            }
                            api.state.runLockUntil = 0;
                            api.state.lastBatchRun = {
                                at: Date.now(),
                                result: 'opened',
                                message: 'Không có tiết nào cần điểm danh ngay',
                                done: 0,
                                locked: 0,
                                errors: 0
                            };
                            api.state.recentLogs = [...(api.state.recentLogs || []), ...(api.logBuffer || [])].slice(-30);
                            await this.saveUserState(uid, api.state);
                        }
                        return {
                            success: true,
                            dryRun,
                            teacher: identity,
                            state: pruneState(api.state),
                            message: 'Tất cả các lớp đã được điểm danh hoặc chưa đến giờ mở khoá.',
                            summary: { total: 0, successCount: 0, skippedCount: 0, errorCount: 0, dryRun },
                            details: [],
                            logs: api.logBuffer || []
                        };
                    }

                    // Ưu tiên điểm danh các tiết HÔM NAY và tiết mới nhất trước, tiết bù tháng cũ xử lý cuốn chiếu theo từng đợt 10 tiết
                    myClasses.sort((a: any, b: any) => {
                        const aCatch = Boolean(a.isCatchUp);
                        const bCatch = Boolean(b.isCatchUp);
                        if (aCatch !== bCatch) return aCatch ? 1 : -1;
                        const aTs = Number(a.unlockInfo?.unlockTimestamp || 0);
                        const bTs = Number(b.unlockInfo?.unlockTimestamp || 0);
                        return bTs - aTs;
                    });

                    const totalReadyCount = myClasses.length;
                    const MAX_CLASSES_PER_BATCH = 10;
                    let stoppedByBudget = totalReadyCount > MAX_CLASSES_PER_BATCH;
                    if (stoppedByBudget) {
                        myClasses = myClasses.slice(0, MAX_CLASSES_PER_BATCH);
                    }

                    const loopBudgetMs = !params.deadlineTs
                        ? mode === 'manual'
                            ? MANUAL_TIME_BUDGET_MS
                            : AUTO_SINGLE_TIME_BUDGET_MS
                        : CRON_TIME_BUDGET_MS;
                    const effectiveDeadlineTs = Math.min(Date.now() + loopBudgetMs, outerDeadlineTs);
                    api.setDeadline(effectiveDeadlineTs);

                    const details: SubmitAttendanceResult[] = [];
                    let successCount = 0;
                    let skippedCount = 0;
                    let postponedCount = 0;
                    let deferredLockCount = 0;
                    let budgetStoppedCount = 0;
                    let errorCount = 0;
                    let upstreamErrorCount = 0;
                    let upstreamUnavailable = false;
                    let sessionError: any = null;

                    await runPool(
                        myClasses,
                        async classItem => {
                            if (sessionError || upstreamUnavailable || Date.now() >= effectiveDeadlineTs) {
                                if (!upstreamUnavailable && !sessionError) stoppedByBudget = true;
                                return;
                            }
                            const res = await api!.submitAttendanceFlow(classItem, false, {
                                dryRun,
                                triggerSource,
                                mode,
                                acquireLock: dryRun
                                    ? undefined
                                    : (masterKey, meta) =>
                                          acquireClassLock(adminDb, masterKey, {
                                              uid,
                                              teacherId: identity.id,
                                              teacherName: identity.name,
                                              role: meta.role
                                          }),
                                releaseLock: dryRun
                                    ? undefined
                                    : masterKey => releaseClassLock(adminDb, masterKey, uid)
                            });
                            details.push(res);

                            if (res.deferredLock === true) {
                                deferredLockCount++;
                                if (!dryRun && Array.isArray(api!.state.upcomingClasses?.items)) {
                                    const sweep1615Ts = new Date(`${ymdVN()}T16:15:00+07:00`).getTime();
                                    const upcomingMatch = api!.state.upcomingClasses!.items.find(
                                        it => String(it.key) === String(res.class)
                                    );
                                    if (upcomingMatch) {
                                        upcomingMatch.triggerTs = sweep1615Ts;
                                        upcomingMatch.unlockTime = '16:15';
                                        upcomingMatch.autoUnlockTime = '16:15';
                                    }
                                }
                            }

                            if (res.status === 'success' || res.status === 'dry_run') {
                                successCount++;
                            } else if (res.status === 'postponed') {
                                postponedCount++;
                                skippedCount++;
                            } else if (res.status === 'skipped' || res.status === 'done') {
                                skippedCount++;
                            } else if (res.isTimeBudget || isTimeBudgetError(res)) {
                                budgetStoppedCount++;
                                stoppedByBudget = true;
                            } else {
                                errorCount++;
                                if (res.isTransient || res.code === 'UPSTREAM_UNAVAILABLE') {
                                    upstreamErrorCount++;
                                    if (upstreamErrorCount >= 2) {
                                        upstreamUnavailable = true;
                                        api!.log(`⚡ [Circuit Breaker] Ngắt sớm lượt điểm danh vì ClassHub liên tiếp lỗi 502/timeout.`);
                                    }
                                }
                            }

                            if (!sessionError && !upstreamUnavailable && Date.now() + 1000 < effectiveDeadlineTs) {
                                await new Promise(resolve =>
                                    setTimeout(resolve, 150 + Math.floor(Math.random() * 150))
                                );
                            }
                        },
                        {
                            concurrency: CLASS_CONCURRENCY,
                            shouldContinue: () => !sessionError && !upstreamUnavailable && Date.now() < effectiveDeadlineTs,
                            onError: err => {
                                if (isSessionExpiredError(err)) {
                                    sessionError = err;
                                }
                            }
                        }
                    );

                    if (sessionError) {
                        throw sessionError;
                    }

                    if (details.length < myClasses.length && !upstreamUnavailable) {
                        stoppedByBudget = true;
                    }

                    const remainingCount = Math.max(
                        0,
                        totalReadyCount - (successCount + skippedCount + errorCount)
                    );

                    // Đóng dấu hoàn thành trong ngày nếu đã sau 16:15 giờ VN, không có tiết lỗi, không tạm ngưng và ClassHub không 502
                    if (!dryRun && !upstreamUnavailable && upstreamErrorCount === 0 && errorCount === 0 && postponedCount === 0 && !stoppedByBudget) {
                        if (isPastDailySweepVN()) {
                            api.state.lastRunDate = ymdVN();
                            api.log(`📅 Đã đóng dấu hoàn thành điểm danh cho ngày hôm nay (${api.state.lastRunDate}).`);
                        }
                    }

                    if (!dryRun) {
                        api.state.runLockUntil = 0;
                        api.state.lastBatchRun = {
                            at: Date.now(),
                            result: upstreamUnavailable
                                ? 'upstream_unavailable'
                                : stoppedByBudget && successCount === 0 && skippedCount === 0
                                ? 'budget_stopped'
                                : postponedCount > 0
                                ? 'postponed'
                                : 'opened',
                            message: upstreamUnavailable
                                ? `ClassHub tạm quá tải (502/timeout), đã hoàn thành ${successCount}/${myClasses.length} tiết`
                                : stoppedByBudget
                                ? `Chốt thành công ${successCount}/${myClasses.length} tiết (chạm giới hạn thời gian — còn ${remainingCount} tiết)`
                                : `Chốt thành công ${successCount}/${myClasses.length} tiết${
                                      postponedCount > 0 ? ` (hoãn ${postponedCount} tiết tránh xung đột)` : ''
                                  }${deferredLockCount > 0 ? ` (${deferredLockCount} tiết GV phụ chờ 16:15)` : ''}`,
                            done: successCount,
                            locked: postponedCount + remainingCount,
                            errors: errorCount
                        };
                        api.state.recentLogs = [...(api.state.recentLogs || []), ...(api.logBuffer || [])].slice(-30);
                        await this.saveUserState(uid, api.state);
                    }

                    const modePrefix = dryRun ? '[DRY-RUN] ' : '';
                    const budgetNote = upstreamUnavailable
                        ? ' (Đã tạm ngưng do máy chủ ClassHub đang 502/quá tải, sẽ tự chạy lại ở nhịp sau)'
                        : stoppedByBudget
                            ? ` (Đã tạm dừng do chạm ngưỡng thời gian, còn ${remainingCount} tiết sẽ xử lý tiếp)`
                            : '';

                    const isOverallSuccess =
                        errorCount === 0 &&
                        !upstreamUnavailable &&
                        !(stoppedByBudget && successCount === 0 && skippedCount === 0);

                    return {
                        success: isOverallSuccess,
                        dryRun,
                        stoppedByBudget,
                        upstreamUnavailable,
                        upstreamErrorCount,
                        code: upstreamUnavailable
                            ? 'UPSTREAM_UNAVAILABLE'
                            : stoppedByBudget && successCount === 0 && skippedCount === 0
                            ? 'TIME_BUDGET_EXCEEDED'
                            : undefined,
                        teacher: identity,
                        state: pruneState(api.state),
                        message: `${modePrefix}Hoàn tất xử lý ${details.length}/${myClasses.length} tiết. Thành công: ${successCount}, Đã xong/Bỏ qua: ${skippedCount}${
                            postponedCount > 0 ? ` (Hoãn tránh đụng độ: ${postponedCount})` : ''
                        }${deferredLockCount > 0 ? ` (Chờ 16:15 khoá sổ GV: ${deferredLockCount})` : ''}, Lỗi: ${errorCount}${budgetNote}`,
                        summary: {
                            total: myClasses.length,
                            processed: details.length,
                            successCount,
                            skippedCount,
                            postponedCount,
                            deferredLockCount,
                            budgetStoppedCount,
                            remainingCount,
                            errorCount,
                            upstreamErrorCount,
                            upstreamUnavailable,
                            stoppedByBudget,
                            dryRun
                        },
                        details,
                        logs: api.logBuffer || []
                    };
                }
            );
        } catch (error: any) {
            console.error('[ClassHub Push Attendance Error]', error);
            if (api && !dryRun && !isSessionExpiredError(error)) {
                (api as ClasshubAPI).state.runLockUntil = 0;
                (api as ClasshubAPI).state.recentLogs = [
                    ...((api as ClasshubAPI).state.recentLogs || []),
                    ...((api as ClasshubAPI).logBuffer || [])
                ].slice(-30);
                await this.saveUserState(uid, (api as ClasshubAPI).state);
            }
            if (isTimeBudgetError(error)) {
                return {
                    success: false,
                    code: 'TIME_BUDGET_EXCEEDED',
                    stoppedByBudget: true,
                    upstreamUnavailable: false,
                    message: 'Chạm giới hạn thời gian xử lý — vui lòng chạy tiếp ở lượt sau',
                    logs: (api as ClasshubAPI | null)?.logBuffer || []
                };
            }
            if (isUpstreamError(error)) {
                return {
                    success: false,
                    code: error?.code || 'UPSTREAM_UNAVAILABLE',
                    upstreamUnavailable: true,
                    message: error?.message || 'Máy chủ ClassHub tạm lỗi (502/timeout)',
                    logs: (api as ClasshubAPI | null)?.logBuffer || []
                };
            }
            return {
                success: false,
                code: error.code || (isSessionExpiredError(error) ? 'SESSION_EXPIRED' : undefined),
                message: error.message || 'Lỗi khi điểm danh tự động',
                logs: (api as ClasshubAPI | null)?.logBuffer || []
            };
        }
    }

    static async revertFutureClassesDev(
        uid: string,
        options: {
            includeMyTick?: boolean;
            includeStudentTicks?: boolean;
            targetKeys?: string[];
            fromYmd?: string;
            untilTs?: number;
            previewOnly?: boolean;
        } = {}
    ) {
        try {
            const { cookie, state } = await this.getValidSession(uid);
            const api = new ClasshubAPI('61892', '', cookie, (msg: string) => console.log(msg), state);
            const identity = await api.requireIdentity();

            // Chế độ Công cụ Test chuẩn 3.8.11: tìm/hủy các tiết trong khoảng [fromYmd, untilTs]
            if (options.fromYmd && Number.isFinite(options.untilTs)) {
                const fromYmd = String(options.fromYmd).slice(0, 10);
                const untilTs = Number(options.untilTs);
                const diffDays = Math.max(7, Math.ceil((Date.now() - new Date(fromYmd).getTime()) / 86400000) + 2);
                const allClasses = await api.scanAllClasses({
                    daysBack: Math.min(365, diffDays),
                    daysAhead: 7,
                    maxPages: 40
                });

                const matched: Array<{
                    id: string;
                    date: string;
                    label: string;
                    startTs: number;
                    sourceApi: string;
                    entity: any;
                }> = [];
                const seen = new Set<string>();

                for (const item of allClasses) {
                    const entity = item.entity || item;
                    const key = getClassKey(entity);
                    if (!key || seen.has(key)) continue;
                    seen.add(key);

                    const role = getMyRole(entity, identity.id);
                    if (role === 'none' || (role === 'unknown' && isExcludedByTeacherName(entity, identity))) continue;

                    const dateYmd = extractClassDateYmd(entity) || String(entity.class_schedule_date || '').slice(0, 10);
                    if (!dateYmd || dateYmd < fromYmd) continue;

                    const unlock = getClassUnlockInfo(entity, 0);
                    if (!Number.isFinite(unlock.startTimestamp) || unlock.startTimestamp > untilTs) continue;

                    matched.push({
                        id: key,
                        date: dateYmd,
                        label: getClassLabel(entity),
                        startTs: unlock.startTimestamp,
                        sourceApi: item.sourceApi || '',
                        entity
                    });
                }

                matched.sort((a, b) => a.startTs - b.startTs);

                if (options.previewOnly) {
                    const mappedItems = matched.map(m => ({
                        id: m.id,
                        date: m.date,
                        dateYmd: m.date,
                        label: m.label,
                        role: getMyRole(m.entity, identity.id)
                    }));
                    return {
                        success: true,
                        preview: true,
                        count: matched.length,
                        items: mappedItems,
                        candidates: mappedItems,
                        teacher: identity,
                        logs: api.logBuffer
                    };
                }

                let okCount = 0;
                await runPool(matched, async c => {
                    const r = await api.revertAttendanceFlow(c, '', {
                        includeMyTick: options.includeMyTick,
                        includeStudentTicks: options.includeStudentTicks
                    });
                    if (r.success) okCount++;
                });

                api.state.recentLogs = [...(api.state.recentLogs || []), ...(api.logBuffer || [])].slice(-30);
                await this.saveUserState(uid, api.state);
                return {
                    success: okCount === matched.length,
                    count: okCount,
                    totalFound: matched.length,
                    totalCandidates: matched.length,
                    skipped: 0,
                    errors: matched.length - okCount,
                    teacher: identity,
                    state: pruneState(api.state),
                    logs: api.logBuffer
                };
            }

            if (options.targetKeys && options.targetKeys.length > 0) {
                const keySet = new Set(options.targetKeys.map(String));
                const allClasses = await api.scanAllClasses({ daysBack: 30, daysAhead: 14 });
                const targets = allClasses.filter(
                    c => keySet.has(String(c.id)) || keySet.has(String(c.slotId))
                );
                let okCount = 0;
                await runPool(targets, async c => {
                    const r = await api.revertAttendanceFlow(c, '', {
                        includeMyTick: options.includeMyTick,
                        includeStudentTicks: options.includeStudentTicks
                    });
                    if (r.success) okCount++;
                });
                api.state.recentLogs = [...(api.state.recentLogs || []), ...(api.logBuffer || [])].slice(-30);
                await this.saveUserState(uid, api.state);
                return {
                    success: okCount === targets.length,
                    count: okCount,
                    totalFound: targets.length,
                    teacher: identity,
                    state: pruneState(api.state),
                    logs: api.logBuffer
                };
            }

            const res = await api.revertFutureClasses(undefined, {
                includeMyTick: options.includeMyTick,
                includeStudentTicks: options.includeStudentTicks
            });
            api.state.recentLogs = [...(api.state.recentLogs || []), ...(api.logBuffer || [])].slice(-30);
            await this.saveUserState(uid, api.state);
            return {
                ...res,
                teacher: identity,
                state: pruneState(api.state),
                logs: api.logBuffer
            };
        } catch (e: any) {
            return { success: false, error: e.message };
        }
    }

    static async pushGrades(uid: string, payload: ClasshubGradeSyncPayload): Promise<{
        success: boolean;
        code?: string;
        message: string;
        validatedSummary?: ClasshubGradeSyncValidationSummary;
    }> {
        if (
            !payload ||
            !payload.classId ||
            !payload.subject ||
            !payload.academicYear ||
            (payload.semester !== 1 && payload.semester !== 2) ||
            !Array.isArray(payload.rows)
        ) {
            return {
                success: false,
                code: 'INVALID_PAYLOAD',
                message: 'Dữ liệu đồng bộ điểm không hợp lệ (thiếu lớp, môn học, học kỳ hoặc danh sách học sinh).'
            };
        }

        const userDoc = await adminDb.collection('users').doc(uid).get();
        const userData = userDoc.exists ? userDoc.data() || {} : {};
        const hasLinkedAccount = Boolean(userData.classhubUsername && userData.classhubPassword);
        const classhubStatus = String(userData.classhubStatus || 'NONE');

        const columns: ClasshubGradeColumnKey[] = ['TX1', 'TX2', 'TX3', 'TX4', 'TX5', 'GK', 'CK'];
        const columnCounts: Record<ClasshubGradeColumnKey, number> = {
            TX1: 0,
            TX2: 0,
            TX3: 0,
            TX4: 0,
            TX5: 0,
            GK: 0,
            CK: 0
        };

        const seenNames = new Map<string, string>();
        const duplicateSet = new Set<string>();
        let missingMoetCodeCount = 0;
        let totalScoreCount = 0;

        for (const row of payload.rows) {
            if (!/^\d{8,12}$/.test(String(row.studentCode || '').trim())) {
                missingMoetCodeCount++;
            }
            const normName = String(row.fullName || '')
                .normalize('NFC')
                .replace(/\s+/g, ' ')
                .trim()
                .toLowerCase();
            if (normName) {
                if (seenNames.has(normName)) {
                    duplicateSet.add(seenNames.get(normName)!);
                } else {
                    seenNames.set(normName, row.fullName);
                }
            }
            for (const col of columns) {
                const val = row.scores?.[col];
                if (val !== null && val !== undefined && String(val).trim() !== '') {
                    columnCounts[col]++;
                    totalScoreCount++;
                }
            }
        }

        const validatedSummary: ClasshubGradeSyncValidationSummary = {
            totalRows: payload.rows.length,
            columnCounts,
            totalScoreCount,
            duplicateNames: Array.from(duplicateSet),
            missingMoetCodeCount,
            hasLinkedAccount,
            classhubStatus
        };

        return {
            success: false,
            code: 'PHASE_2_PENDING',
            message:
                'Đã kiểm tra & đóng gói xong dữ liệu điểm chuẩn CSDL. Kết nối API đẩy điểm tự động trực tiếp lên ClassHub (idcloud.vn) đang ở Pha 2 — hiện tại hãy xuất file Excel CSDL để dùng với ClassHub Pro Tools.',
            validatedSummary
        };
    }
}
