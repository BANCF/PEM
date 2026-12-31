export type GradeMode = "score" | "comment";

export type CommentGradeValue = "Đ" | "CĐ" | "M" | null;

export type GradeCellValue = number | "Đ" | "CĐ" | "M" | null;

export type TT22AcademicLevel =
  | "Tốt"
  | "Khá"
  | "Đạt"
  | "Chưa đạt"
  | "Chưa đủ điểm";

export interface GradeEntryFields {
  tx1?: GradeCellValue;
  tx2?: GradeCellValue;
  tx3?: GradeCellValue;
  tx4?: GradeCellValue;
  tx5?: GradeCellValue;
  gk?: GradeCellValue;
  ck?: GradeCellValue;
}

export interface SemesterComputationResult {
  value: GradeCellValue;
  isComplete: boolean;
  txCount: number;
  minTxRequired: number;
  missingParts: string[];
}

export interface TT22ClassificationResult {
  level: TT22AcademicLevel;
  scoreAvg: number | null;
  scoredCount: number;
  commentCount: number;
  ge8: number;
  ge65: number;
  ge5: number;
  lt65: number;
  lt5: number;
  lt35: number;
  commentDat: number;
  commentChuaDat: number;
}

export interface SubjectStatsResult {
  totalStudents: number;
  completedCount: number;
  withResultCount: number;
  average: number | null;
  totCount: number;
  khaCount: number;
  datCount: number;
  chuaDatCount: number;
  mienCount: number;
}

function normalizeSubjectKey(subjectName: string): string {
  return String(subjectName || "")
    .normalize("NFC")
    .trim()
    .toLowerCase();
}

function stripTonesSimple(str: string): string {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .trim();
}

const COMMENT_SUBJECT_PATTERNS = [
  "gdtc",
  "giáo dục thể chất",
  "giao duc the chat",
  "thể dục",
  "the duc",
  "nghệ thuật",
  "nghe thuat",
  "âm nhạc",
  "am nhac",
  "mĩ thuật",
  "mi thuat",
  "mỹ thuật",
  "my thuat",
  "hđtn",
  "hdtn",
  "hoạt động trải nghiệm",
  "hoat dong trai nghiem",
  "gdđp",
  "gddp",
  "giáo dục địa phương",
  "giao duc dia phuong",
  "nội dung giáo dục của địa phương",
  "noi dung giao duc cua dia phuong",
];

/**
 * Nhận diện hình thức đánh giá của môn học theo Thông tư 22/2021/TT-BGDĐT.
 */
export function detectSubjectGradeMode(subjectName: string): GradeMode {
  const clean = normalizeSubjectKey(subjectName);
  const ascii = stripTonesSimple(clean);
  if (!clean) return "score";

  const isComment = COMMENT_SUBJECT_PATTERNS.some(
    (pattern) => clean.includes(pattern) || ascii.includes(pattern)
  );
  return isComment ? "comment" : "score";
}

/**
 * Số lượng ĐĐGtx khuyến nghị tối thiểu mỗi học kỳ theo số tiết/năm tại TT22/2021.
 */
export function getRecommendedTxCount(subjectName: string): number {
  const clean = normalizeSubjectKey(subjectName);
  const ascii = stripTonesSimple(clean);

  // Nhóm > 70 tiết/năm -> 4 cột TX
  if (
    /\btoan\b/.test(ascii) ||
    ascii.includes("ngu van") ||
    /\bvan\b/.test(ascii) ||
    ascii.includes("tieng anh") ||
    /\banh\b/.test(ascii) ||
    ascii.includes("ngoai ngu") ||
    ascii.includes("khoa hoc tu nhien") ||
    /\bkhtn\b/.test(ascii)
  ) {
    return 4;
  }

  // Nhóm > 35 - 70 tiết/năm -> 3 cột TX
  if (
    ascii.includes("lich su") ||
    ascii.includes("dia li") ||
    ascii.includes("dia ly") ||
    /\blsdl\b/.test(ascii) ||
    ascii.includes("gdtc") ||
    ascii.includes("the duc") ||
    ascii.includes("the chat") ||
    ascii.includes("hdtn") ||
    ascii.includes("trai nghiem")
  ) {
    return 3;
  }

  // Nhóm <= 35 tiết/năm -> 2 cột TX
  return 2;
}

export function isNumericGrade(val: unknown): val is number {
  return typeof val === "number" && Number.isFinite(val) && val >= 0 && val <= 10;
}

export function isCommentGradeToken(val: unknown): val is "Đ" | "CĐ" | "M" {
  return val === "Đ" || val === "CĐ" || val === "M";
}

/**
 * Chuẩn hóa giá trị 1 ô điểm khi nhập tay, dán từ Excel hoặc đọc từ file.
 */
export function parseGradeCellInput(
  raw: unknown,
  mode: GradeMode
): { ok: true; value: GradeCellValue } | { ok: false; error: string } {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null };
  }

  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) {
      return { ok: false, error: "Giá trị số không hợp lệ" };
    }
    if (mode === "comment") {
      return { ok: false, error: "Môn nhận xét chỉ nhập Đ, CĐ hoặc M" };
    }
    if (raw < 0 || raw > 10) {
      return { ok: false, error: `Điểm ${raw} nằm ngoài khoảng 0–10` };
    }
    return { ok: true, value: Math.round(raw * 100) / 100 };
  }

  const trimmed = String(raw).normalize("NFC").trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }

  if (mode === "comment") {
    const lower = trimmed.toLowerCase();
    const ascii = stripTonesSimple(lower);
    if (
      lower === "đ" ||
      lower === "đạt" ||
      ascii === "d" ||
      ascii === "dat" ||
      trimmed === "+"
    ) {
      return { ok: true, value: "Đ" };
    }
    if (
      lower === "cđ" ||
      lower === "chưa đạt" ||
      lower === "kđ" ||
      ascii === "cd" ||
      ascii === "chua dat" ||
      ascii === "kd"
    ) {
      return { ok: true, value: "CĐ" };
    }
    if (lower === "m" || lower === "miễn" || ascii === "mien") {
      return { ok: true, value: "M" };
    }
    return { ok: false, error: `Giá trị "${trimmed}" không hợp lệ (chỉ nhận Đ, CĐ, M)` };
  }

  const normalized = trimmed.replace(/,/g, ".");
  if (!/^\d{1,2}(\.\d+)?$/.test(normalized)) {
    return { ok: false, error: `Giá trị "${trimmed}" không phải điểm số 0–10` };
  }

  const num = Number(normalized);
  if (!Number.isFinite(num) || num < 0 || num > 10) {
    return { ok: false, error: `Điểm "${trimmed}" nằm ngoài khoảng 0–10` };
  }

  return { ok: true, value: Math.round(num * 100) / 100 };
}

export function formatGradeCellDisplay(val: GradeCellValue | undefined): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "number") {
    return Number.isFinite(val) ? String(val) : "";
  }
  return String(val);
}

/**
 * Tính kết quả học kỳ (ĐTBmhk hoặc Đ/CĐ) theo Thông tư 22/2021/TT-BGDĐT.
 */
export function computeSemesterResult(
  grade: GradeEntryFields,
  mode: GradeMode,
  minTxRequired = 2
): SemesterComputationResult {
  const txCandidates: GradeCellValue[] = [
    grade.tx1 ?? null,
    grade.tx2 ?? null,
    grade.tx3 ?? null,
    grade.tx4 ?? null,
    grade.tx5 ?? null,
  ];

  if (mode === "comment") {
    const txComments = txCandidates.filter(isCommentGradeToken);
    const gk = isCommentGradeToken(grade.gk) ? grade.gk : null;
    const ck = isCommentGradeToken(grade.ck) ? grade.ck : null;
    const allTokens: Array<"Đ" | "CĐ" | "M"> = [...txComments];
    if (gk) allTokens.push(gk);
    if (ck) allTokens.push(ck);

    const missingParts: string[] = [];
    const allExempt = allTokens.length > 0 && allTokens.every((v) => v === "M");
    if (!allExempt) {
      if (txComments.length < minTxRequired) {
        missingParts.push(`Thiếu ${minTxRequired - txComments.length} ĐĐGtx`);
      }
      if (!gk) missingParts.push("ĐĐGgk");
      if (!ck) missingParts.push("ĐĐGck");
    }

    if (allTokens.length === 0) {
      return {
        value: null,
        isComplete: false,
        txCount: 0,
        minTxRequired,
        missingParts,
      };
    }

    const value: GradeCellValue = allTokens.includes("CĐ") ? "CĐ" : "Đ";
    const isComplete =
      allExempt ||
      (txComments.length >= minTxRequired && gk !== null && ck !== null);

    return {
      value,
      isComplete,
      txCount: txComments.length,
      minTxRequired,
      missingParts,
    };
  }

  // Mode: "score"
  const txNums = txCandidates.filter(isNumericGrade);
  const gkNum = isNumericGrade(grade.gk) ? grade.gk : null;
  const ckNum = isNumericGrade(grade.ck) ? grade.ck : null;

  const missingParts: string[] = [];
  if (txNums.length < minTxRequired) {
    missingParts.push(`Thiếu ${minTxRequired - txNums.length} ĐĐGtx`);
  }
  if (gkNum === null) missingParts.push("ĐĐGgk");
  if (ckNum === null) missingParts.push("ĐĐGck");

  if (txNums.length === 0 && gkNum === null && ckNum === null) {
    return {
      value: null,
      isComplete: false,
      txCount: 0,
      minTxRequired,
      missingParts,
    };
  }

  let total = txNums.reduce((acc, n) => acc + n, 0);
  let divisor = txNums.length;

  if (gkNum !== null) {
    total += gkNum * 2;
    divisor += 2;
  }
  if (ckNum !== null) {
    total += ckNum * 3;
    divisor += 3;
  }

  const avg = divisor > 0 ? Math.round((total / divisor) * 10) / 10 : null;
  const isComplete =
    txNums.length >= minTxRequired && gkNum !== null && ckNum !== null;

  return {
    value: avg,
    isComplete,
    txCount: txNums.length,
    minTxRequired,
    missingParts,
  };
}

/**
 * Tính kết quả cả năm môn học theo TT22/2021 Điều 9 khoản 1.
 */
export function computeYearResult(
  hk1: GradeCellValue | undefined,
  hk2: GradeCellValue | undefined,
  mode: GradeMode
): GradeCellValue {
  if (mode === "comment") {
    if (hk2 === "Đ" || hk2 === "CĐ" || hk2 === "M") {
      return hk2;
    }
    return null;
  }

  if (isNumericGrade(hk1) && isNumericGrade(hk2)) {
    return Math.round(((hk1 + hk2 * 2) / 3) * 10) / 10;
  }
  return null;
}

/**
 * Xếp loại kết quả học tập của học sinh theo Thông tư 22/2021 Điều 9 khoản 2.
 */
export function classifyStudentTT22(
  items: Array<{ subject: string; mode: GradeMode; value: GradeCellValue }>
): TT22ClassificationResult {
  const numericValues: number[] = [];
  let commentDat = 0;
  let commentChuaDat = 0;
  let commentCount = 0;

  for (const item of items) {
    if (item.mode === "comment") {
      if (item.value === "Đ" || item.value === "M") {
        commentDat++;
        commentCount++;
      } else if (item.value === "CĐ") {
        commentChuaDat++;
        commentCount++;
      }
    } else if (isNumericGrade(item.value)) {
      numericValues.push(item.value);
    }
  }

  const scoredCount = numericValues.length;
  const ge8 = numericValues.filter((v) => v >= 8.0).length;
  const ge65 = numericValues.filter((v) => v >= 6.5).length;
  const ge5 = numericValues.filter((v) => v >= 5.0).length;
  const lt65 = numericValues.filter((v) => v < 6.5).length;
  const lt5 = numericValues.filter((v) => v < 5.0).length;
  const lt35 = numericValues.filter((v) => v < 3.5).length;

  const scoreAvg =
    scoredCount > 0
      ? Math.round(
          (numericValues.reduce((sum, n) => sum + n, 0) / scoredCount) * 10
        ) / 10
      : null;

  let level: TT22AcademicLevel = "Chưa đủ điểm";

  if (scoredCount === 0 && commentCount === 0) {
    level = "Chưa đủ điểm";
  } else if (commentChuaDat >= 2 || lt35 > 0) {
    level = "Chưa đạt";
  } else if (scoredCount < 6) {
    level = "Chưa đủ điểm";
  } else if (commentChuaDat === 0 && lt65 === 0 && ge8 >= 6) {
    level = "Tốt";
  } else if (commentChuaDat === 0 && lt5 === 0 && ge65 >= 6) {
    level = "Khá";
  } else if (commentChuaDat <= 1 && ge5 >= 6 && lt35 === 0) {
    level = "Đạt";
  } else {
    level = "Chưa đạt";
  }

  return {
    level,
    scoreAvg,
    scoredCount,
    commentCount,
    ge8,
    ge65,
    ge5,
    lt65,
    lt5,
    lt35,
    commentDat,
    commentChuaDat,
  };
}

/**
 * Thống kê nhanh kết quả môn học trong 1 lớp.
 */
export function computeSubjectStats(
  results: Array<{ value: GradeCellValue; isComplete: boolean }>,
  mode: GradeMode
): SubjectStatsResult {
  const totalStudents = results.length;
  let completedCount = 0;
  let withResultCount = 0;
  let totCount = 0;
  let khaCount = 0;
  let datCount = 0;
  let chuaDatCount = 0;
  let mienCount = 0;
  const numericVals: number[] = [];

  for (const r of results) {
    if (r.isComplete) completedCount++;
    if (r.value === null || r.value === undefined) continue;
    withResultCount++;

    if (mode === "comment") {
      if (r.value === "Đ") datCount++;
      else if (r.value === "CĐ") chuaDatCount++;
      else if (r.value === "M") mienCount++;
    } else if (isNumericGrade(r.value)) {
      numericVals.push(r.value);
      if (r.value >= 8.0) totCount++;
      else if (r.value >= 6.5) khaCount++;
      else if (r.value >= 5.0) datCount++;
      else chuaDatCount++;
    }
  }

  const average =
    numericVals.length > 0
      ? Math.round(
          (numericVals.reduce((s, n) => s + n, 0) / numericVals.length) * 10
        ) / 10
      : null;

  return {
    totalStudents,
    completedCount,
    withResultCount,
    average,
    totCount,
    khaCount,
    datCount,
    chuaDatCount,
    mienCount,
  };
}
