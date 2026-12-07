/**
 * Tiện ích chịu lỗi HTTP cho ClassHub (idcloud.vn):
 * - Timeout mặc định cho mọi request
 * - Tự retry với exponential backoff + jitter cho lỗi tạm thời (502/503/504/429/mạng)
 * - Phân loại lỗi tạm thời (UPSTREAM_UNAVAILABLE) vs lỗi phiên đăng nhập (SESSION_EXPIRED)
 */

export const DEFAULT_REQUEST_TIMEOUT_MS = 12_000;

export const TRANSIENT_HTTP_STATUSES = new Set([429, 502, 503, 504, 520, 522, 524]);

export const TRANSIENT_ERROR_CODES = new Set([
    'ECONNRESET',
    'ETIMEDOUT',
    'ECONNABORTED',
    'EAI_AGAIN',
    'ENOTFOUND',
    'EPIPE',
    'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_HEADERS_TIMEOUT',
    'UND_ERR_SOCKET'
]);

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export class ClasshubUpstreamError extends Error {
    code: string;
    httpStatus?: number;
    isTransient: boolean;

    constructor(message: string, httpStatus?: number, code = 'UPSTREAM_UNAVAILABLE') {
        super(message);
        this.name = 'ClasshubUpstreamError';
        this.httpStatus = httpStatus;
        this.code = code;
        this.isTransient = code !== 'TIME_BUDGET_EXCEEDED';
    }
}

export class ClasshubSessionError extends Error {
    code = 'SESSION_EXPIRED';
    fatal = true;

    constructor(message = 'Phiên đăng nhập ClassHub đã hết hạn (SESSION_EXPIRED).') {
        super(message);
        this.name = 'ClasshubSessionError';
    }
}

export function isTransientHttpStatus(status?: number | null): boolean {
    return typeof status === 'number' && TRANSIENT_HTTP_STATUSES.has(status);
}

export function isTransientNetworkError(err: any): boolean {
    if (!err) return false;
    const code = String(err?.code || err?.cause?.code || '').toUpperCase();
    if (code && TRANSIENT_ERROR_CODES.has(code)) return true;
    if (err?.name === 'AbortError' || err?.cause?.name === 'AbortError') return true;
    const msg = String(err?.message || '');
    return /timeout|ETIMEDOUT|ECONNRESET|ECONNABORTED|socket hang up|fetch failed/i.test(msg);
}

export function isTimeBudgetError(errOrRes: any): boolean {
    if (!errOrRes) return false;
    if (errOrRes?.isTimeBudget === true) return true;
    const code = String(errOrRes?.code || '').toUpperCase();
    if (code === 'TIME_BUDGET_EXCEEDED') return true;
    const msg = String(errOrRes?.message || errOrRes?.error || '');
    return /TIME_BUDGET_EXCEEDED|Hết ngân sách thời gian|Quá ngân sách thời gian|Không đủ ngân sách thời gian/i.test(msg);
}

export function isUpstreamError(errOrRes: any): boolean {
    if (!errOrRes) return false;
    if (isTimeBudgetError(errOrRes)) return false;
    if (errOrRes?.isTransient === true) return true;
    const code = String(errOrRes?.code || '').toUpperCase();
    if (
        code === 'UPSTREAM_UNAVAILABLE' ||
        /^HTTP_(429|502|503|504|520|522|524)$/.test(code)
    ) {
        return true;
    }
    if (isTransientHttpStatus(errOrRes?.httpStatus ?? errOrRes?.status)) return true;
    if (isTransientNetworkError(errOrRes)) return true;
    const msg = String(errOrRes?.message || errOrRes?.error || '');
    return /HTTP\s*(429|502|503|504)|status\s*(429|502|503|504)|Bad Gateway|Gateway Timeout|ECONNRESET|ETIMEDOUT|timeout/i.test(
        msg
    );
}

export function isSessionExpiredError(errOrRes: any): boolean {
    if (!errOrRes) return false;
    if (errOrRes instanceof ClasshubSessionError) return true;
    if (String(errOrRes?.code || '').toUpperCase() === 'SESSION_EXPIRED') return true;
    const msg = String(errOrRes?.message || errOrRes?.error || '');
    return /SESSION_EXPIRED|Phiên đăng nhập.*hết hạn|Sai tài khoản hoặc mật khẩu/i.test(msg);
}

export function computeRequestTimeoutMs(
    deadlineTs?: number,
    defaultMs = DEFAULT_REQUEST_TIMEOUT_MS
): number {
    if (!deadlineTs || !Number.isFinite(deadlineTs)) {
        return defaultMs;
    }
    const remaining = deadlineTs - Date.now() - 500;
    if (remaining < 1500) {
        return 0;
    }
    return Math.min(defaultMs, remaining);
}

export async function fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number
): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(100, timeoutMs));
    try {
        return await fetch(url, {
            ...init,
            signal: controller.signal
        });
    } finally {
        clearTimeout(timer);
    }
}

export interface RetryTransientOptions<T> {
    maxRetries?: number;
    baseDelayMs?: number;
    deadlineTs?: number;
    shouldRetryResult?: (res: T) => boolean;
    onRetry?: (attempt: number, reason: string, waitMs: number) => void;
}

export async function retryTransient<T>(
    fn: (attempt: number, timeoutMs: number) => Promise<T>,
    options: RetryTransientOptions<T> = {}
): Promise<T> {
    const maxRetries = options.maxRetries ?? 2;
    const baseDelayMs = options.baseDelayMs ?? 800;
    const deadlineTs = options.deadlineTs;

    let lastResult: T | undefined;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const timeoutMs = computeRequestTimeoutMs(deadlineTs);
        if (timeoutMs <= 0) {
            throw new ClasshubUpstreamError('Hết ngân sách thời gian xử lý', undefined, 'TIME_BUDGET_EXCEEDED');
        }

        try {
            const res = await fn(attempt, timeoutMs);
            lastResult = res;

            if (options.shouldRetryResult && options.shouldRetryResult(res) && attempt < maxRetries) {
                const waitMs = Math.min(3500, baseDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 400));
                if (deadlineTs && Date.now() + waitMs + 2500 >= deadlineTs) {
                    return res;
                }
                const reason =
                    (res as any)?.error ||
                    ((res as any)?.status ? `HTTP ${(res as any).status}` : 'UPSTREAM_UNAVAILABLE');
                options.onRetry?.(attempt + 1, String(reason), waitMs);
                await delay(waitMs);
                continue;
            }
            return res;
        } catch (err: any) {
            if (err instanceof ClasshubSessionError || isSessionExpiredError(err)) {
                throw err;
            }
            const canRetry =
                isTransientNetworkError(err) ||
                (err instanceof ClasshubUpstreamError && err.code !== 'TIME_BUDGET_EXCEEDED');

            if (canRetry && attempt < maxRetries) {
                const waitMs = Math.min(3500, baseDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 400));
                if (deadlineTs && Date.now() + waitMs + 2500 >= deadlineTs) {
                    throw err;
                }
                options.onRetry?.(attempt + 1, err?.message || String(err), waitMs);
                await delay(waitMs);
                continue;
            }
            throw err;
        }
    }

    return lastResult as T;
}

export function extractSetCookieHeader(headers: Headers): string {
    const getter = (headers as any)?.getSetCookie;
    if (typeof getter === 'function') {
        const list = getter.call(headers);
        if (Array.isArray(list) && list.length > 0) {
            const joined = list.map(s => String(s || '').trim()).filter(Boolean).join(', ');
            if (joined) return joined;
        }
    }
    return headers.get('set-cookie') || '';
}
