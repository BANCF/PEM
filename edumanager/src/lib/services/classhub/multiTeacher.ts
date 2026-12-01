/**
 * Điều phối điểm danh cho lớp nhiều giáo viên (GV chính & Trợ giảng):
 * 1. Lệch pha giờ mở khoá tự động (+5p GV chính / +9p Trợ giảng ở lớp nhiều GV).
 * 2. Nhường khoá Sổ GV nếu Trợ giảng vào trước khi GV chính kịp điểm danh trong tiết.
 * 3. Loại bỏ xung đột cùng 1 mã tiết trong cùng lô Cron giữa các giáo viên.
 * 4. Khoá phân tán ngắn hạn theo mã tiết (Firestore) để không bao giờ bắn đè nhau.
 */

import {
    isDoneStatus,
    isMultiTeacherClass,
    isPersonalRecordPending,
    type TeacherRole
} from './identity';

export const MAIN_UNLOCK_BUFFER_MINUTES = 5;
export const ASSISTANT_MULTI_UNLOCK_BUFFER_MINUTES = 9;
export const AUTO_CRON_LOOKBACK_DAYS = 7;
export const CLASS_LOCK_COLLECTION = 'classhub_locks';
export const CLASS_LOCK_TTL_MS = 45 * 1000;

export interface ClassLockHolder {
    uid: string;
    teacherId?: string;
    teacherName?: string;
    role?: TeacherRole;
}

export interface AcquireClassLockResult {
    acquired: boolean;
    holderName?: string;
    expiresInSec?: number;
}

export interface CronTaskDueItem {
    key: string;
    role?: TeacherRole;
    isMultiTeacher?: boolean;
}

/**
 * Xác định độ trễ mở khoá (phút sau giờ vào tiết):
 * - Chế độ thủ công (manual): luôn dùng mốc chuẩn 5 phút.
 * - Chế độ tự động (auto): nếu là lớp nhiều GV và mình là Trợ giảng -> lùi sang 9 phút
 *   để GV chính vào mở lớp, tick và chốt sổ xong hoàn toàn trước khi Trợ giảng vào.
 */
export const getUnlockBufferMinutesForClass = (
    entity: any,
    role: TeacherRole,
    mode: 'auto' | 'manual' = 'auto'
): number => {
    if (mode === 'manual') return MAIN_UNLOCK_BUFFER_MINUTES;
    if (isMultiTeacherClass(entity) && role === 'assistant') {
        return ASSISTANT_MULTI_UNLOCK_BUFFER_MINUTES;
    }
    return MAIN_UNLOCK_BUFFER_MINUTES;
};

/**
 * Quyết định Trợ giảng có nên tạm giữ Sổ GV ở trạng thái PENDING hay không khi tự tick xong:
 * - Nếu Trợ giảng (assistant) bấm tay vào tiết HÔM NAY trước 16:15 mà Sổ GV vốn chưa khoá
 *   và vẫn còn GV chính/đồng giảng viên chưa tick -> chỉ tick phần mình, KHÔNG khoá Sổ GV sớm
 *   để tránh làm khoá chặn đồng nghiệp. (Quá khứ/16:15 hoặc sổ vốn đã khoá thì vẫn khoá lại đủ).
 */
export const shouldAssistantDeferSheetLock = (params: {
    role: TeacherRole;
    isMultiTeacher: boolean;
    wasMasterLocked: boolean;
    allTeacherRecords: Array<{ isMine: boolean; status: string }>;
    triggerSource?: string;
    isCatchUp?: boolean;
    isDailySweep?: boolean;
}): { defer: boolean; reason?: string } => {
    if (
        params.role !== 'assistant' ||
        !params.isMultiTeacher ||
        params.wasMasterLocked ||
        params.isCatchUp ||
        params.isDailySweep ||
        params.triggerSource === 'daily_1615'
    ) {
        return { defer: false };
    }

    const otherRecords = (params.allTeacherRecords || []).filter(r => !r.isMine);
    const hasPendingOther = otherRecords.some(
        r => isPersonalRecordPending(r.status) || !isDoneStatus(r.status)
    );

    if (hasPendingOther) {
        return {
            defer: true,
            reason:
                'GV chính/đồng giảng viên chưa điểm danh trong tiết hôm nay -> chỉ tick cá nhân và để mở Sổ GV tránh khoá chặn đồng nghiệp (sẽ tự chốt khi GV chính vào hoặc ở lượt 16:15).'
        };
    }

    return { defer: false };
};

/**
 * Lọc lô chạy Cron sao cho:
 * - Không bao giờ có 2 giáo viên xử lý cùng 1 mã tiết trong cùng một lượt chạy.
 * - Nếu cùng 1 mã tiết có cả GV chính (`main`) và Trợ giảng (`assistant`), luôn ưu tiên cho
 *   GV chính chạy trước ở lượt này và lùi Trợ giảng sang nhịp Cron kế tiếp.
 */
export const selectNonConflictingCronBatch = <
    T extends {
        uid: string;
        priority: number;
        dueCount: number;
        dueItems?: CronTaskDueItem[];
    }
>(
    tasks: T[],
    maxBatchSize = 4
): {
    selected: T[];
    deferredConflicts: Array<{ uid: string; conflictKey: string; heldByUid: string }>;
} => {
    const ordered = tasks.map((task, idx) => ({ task, idx, rank: idx }));

    // Chỉ đẩy các task đóng vai trò `main` lên trước task `assistant` nếu cả hai cùng đang
    // tranh chấp một mã tiết giống nhau; giữ nguyên thứ tự gốc cho các task còn lại.
    const maxPasses = ordered.length;
    for (let pass = 0; pass < maxPasses; pass++) {
        let changed = false;
        const earliestAssistantRankByKey = new Map<string, number>();

        for (const entry of ordered) {
            for (const item of entry.task.dueItems || []) {
                if (item.role === 'assistant') {
                    const prev = earliestAssistantRankByKey.get(item.key);
                    if (prev === undefined || entry.rank < prev) {
                        earliestAssistantRankByKey.set(item.key, entry.rank);
                    }
                }
            }
        }

        for (const entry of ordered) {
            for (const item of entry.task.dueItems || []) {
                if (item.role === 'main') {
                    const asstRank = earliestAssistantRankByKey.get(item.key);
                    if (asstRank !== undefined && entry.rank > asstRank) {
                        entry.rank = asstRank - 0.01;
                        changed = true;
                    }
                }
            }
        }

        if (!changed) break;
    }

    ordered.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.idx - b.idx));

    const selected: T[] = [];
    const deferredConflicts: Array<{ uid: string; conflictKey: string; heldByUid: string }> = [];
    const claimedKeys = new Map<string, string>();

    for (const { task } of ordered) {
        const keys = (task.dueItems || []).map(it => String(it.key)).filter(Boolean);
        const conflictKey = keys.find(k => claimedKeys.has(k));

        if (conflictKey) {
            deferredConflicts.push({
                uid: task.uid,
                conflictKey,
                heldByUid: claimedKeys.get(conflictKey) || ''
            });
            continue;
        }

        if (selected.length >= maxBatchSize) {
            continue;
        }

        selected.push(task);
        for (const k of keys) {
            claimedKeys.set(k, task.uid);
        }
    }

    return { selected, deferredConflicts };
};

/**
 * Xin khoá phân tán ngắn hạn theo mã tiết trên Firestore để 2 giáo viên không bắn API
 * cùng lúc vào cùng 1 tiết học. Fail-open nếu Firestore tạm lỗi để không chặn thao tác tay.
 */
export const acquireClassLock = async (
    db: any,
    masterKey: string,
    holder: ClassLockHolder,
    ttlMs = CLASS_LOCK_TTL_MS
): Promise<AcquireClassLockResult> => {
    if (!db || typeof db.runTransaction !== 'function' || typeof db.collection !== 'function') {
        return { acquired: true };
    }

    try {
        const ref = db.collection(CLASS_LOCK_COLLECTION).doc(String(masterKey));
        const now = Date.now();
        return await db.runTransaction(async (tx: any) => {
            const snap = await tx.get(ref);
            const data = snap.exists ? snap.data() || {} : null;
            const expiresAt = Number(data?.expiresAt || 0);

            if (snap.exists && expiresAt > now && data?.uid && data.uid !== holder.uid) {
                return {
                    acquired: false,
                    holderName: String(data.teacherName || data.uid),
                    expiresInSec: Math.max(1, Math.ceil((expiresAt - now) / 1000))
                };
            }

            tx.set(ref, {
                uid: holder.uid,
                teacherId: holder.teacherId || '',
                teacherName: holder.teacherName || '',
                role: holder.role || 'unknown',
                acquiredAt: now,
                expiresAt: now + ttlMs
            });
            return { acquired: true };
        });
    } catch (err) {
        console.warn(`[MultiTeacher] acquireClassLock(${masterKey}) warning:`, err);
        return { acquired: true };
    }
};

/**
 * Giải phóng khoá mã tiết sau khi xử lý xong (chỉ xoá nếu vẫn thuộc về chính holder `uid`).
 */
export const releaseClassLock = async (db: any, masterKey: string, uid: string): Promise<void> => {
    if (!db || typeof db.collection !== 'function') return;

    try {
        const ref = db.collection(CLASS_LOCK_COLLECTION).doc(String(masterKey));
        const snap = await ref.get();
        if (snap.exists && snap.data()?.uid === uid) {
            await ref.delete();
        }
    } catch (err) {
        console.warn(`[MultiTeacher] releaseClassLock(${masterKey}) warning:`, err);
    }
};

/**
 * Kiểm tra đã qua mốc tổng quét cuối ngày 16:15 giờ Việt Nam hay chưa.
 */
export const isPastDailySweepVN = (d: Date = new Date()): boolean => {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Ho_Chi_Minh',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
    }).formatToParts(d);
    const rawHour = Number(parts.find(p => p.type === 'hour')?.value || 0);
    const hour = rawHour === 24 ? 0 : rawHour;
    const minute = Number(parts.find(p => p.type === 'minute')?.value || 0);
    return hour > 16 || (hour === 16 && minute >= 15);
};
