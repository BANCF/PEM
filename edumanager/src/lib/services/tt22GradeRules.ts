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
  provisionalValue: GradeCellValue;
  officialValue: GradeCellValue;
  isComplete: boolean;
  isProvisional: boolean;
  txCount: number;
  minTxRequired: number;
  missingParts: string[];
}

export interface YearComputationResult {
  value: GradeCellValue;
  provisionalValue: GradeCellValue;
  officialValue: GradeCellValue;
  isComplete: boolean;
  isProvisional: boolean;
}

export interface TT22ClassificationOptions {
  expectedScoredCount?: number;
  expectedCommentCount?: number;
}

export interface TT22ClassificationResult {
  level: TT22AcademicLevel;
  scoreAvg: number | null;
  scoredCount: number;
  commentCount: number;
  expectedScoredCount: number;
  expectedCommentCount: number;
  missingSubjects: string[];
  ge8: number;
  ge65: number;
  ge5: number;
  lt65: number;
  lt5: number;
  lt35: number;
  commentDat: number;
  commentChuaDat: number;
}

/**
 * Làm tròn 1 chữ số thập phân theo quy tắc nửa-lên (half-up) bằng số học nguyên,
 * tránh sai số dấu phẩy động IEEE-754 (VD: 30.9 / 6 = 5.1499999999999995 -> 5.2).
 */
export function roundHalfUp1FromScaled(
  sumTimes100: number,
  denominator: number
): number {
  if (
    !Number.isFinite(sumTimes100) ||
    !Number.isFinite(denominator) ||
    denominator <= 0
  ) {
    return 0;
  }
  if (sumTimes100 <= 0) return 0;
  const num100 = Math.round(sumTimes100);
  const den100 = Math.round(denominator * 100);
  if (den100 <= 0) return 0;
  const tenths = Math.floor((20 * num100 + den100) / (2 * den100));
  return tenths / 10;
}

export function roundHalfUp1(numerator: number, denominator = 1): number {
  if (
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    denominator <= 0
  ) {
    return 0;
  }
  if (numerator <= 0) return 0;
  return roundHalfUp1FromScaled(Math.round(numerator * 100), denominator);
}

export function roundHalfUp2(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const scaled10000 = Math.round(value * 10000);
  const hundredths = Math.floor((2 * scaled10000 + 100) / 200);
  return hundredths / 100;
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
    return { ok: true, value: roundHalfUp2(raw) };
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

  return { ok: true, value: roundHalfUp2(num) };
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
        provisionalValue: null,
        officialValue: null,
        isComplete: false,
        isProvisional: false,
        txCount: 0,
        minTxRequired,
        missingParts,
      };
    }

    const provisionalValue: GradeCellValue = allExempt
      ? "M"
      : allTokens.includes("CĐ")
      ? "CĐ"
      : "Đ";
    const isComplete =
      allExempt ||
      (txComments.length >= minTxRequired && gk !== null && ck !== null);
    const officialValue: GradeCellValue = isComplete ? provisionalValue : null;
    const isProvisional = provisionalValue !== null && !isComplete;

    return {
      value: provisionalValue,
      provisionalValue,
      officialValue,
      isComplete,
      isProvisional,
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
      provisionalValue: null,
      officialValue: null,
      isComplete: false,
      isProvisional: false,
      txCount: 0,
      minTxRequired,
      missingParts,
    };
  }

  let sum100 = txNums.reduce((acc, n) => acc + Math.round(n * 100), 0);
  let divisor = txNums.length;

  if (gkNum !== null) {
    sum100 += Math.round(gkNum * 100) * 2;
    divisor += 2;
  }
  if (ckNum !== null) {
    sum100 += Math.round(ckNum * 100) * 3;
    divisor += 3;
  }

  const provisionalValue =
    divisor > 0 ? roundHalfUp1FromScaled(sum100, divisor) : null;
  const isComplete =
    txNums.length >= minTxRequired && gkNum !== null && ckNum !== null;
  const officialValue = isComplete ? provisionalValue : null;
  const isProvisional = provisionalValue !== null && !isComplete;

  return {
    value: provisionalValue,
    provisionalValue,
    officialValue,
    isComplete,
    isProvisional,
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
    return roundHalfUp1FromScaled(
      Math.round(hk1 * 100) + Math.round(hk2 * 100) * 2,
      3
    );
  }
  return null;
}

function unwrapSemesterInput(
  input: SemesterComputationResult | GradeCellValue | undefined
): {
  provisional: GradeCellValue;
  official: GradeCellValue;
  isComplete: boolean;
} {
  if (input && typeof input === "object" && "officialValue" in input) {
    return {
      provisional: input.provisionalValue,
      official: input.officialValue,
      isComplete: input.isComplete,
    };
  }
  const v = input ?? null;
  return {
    provisional: v,
    official: v,
    isComplete: v !== null && v !== undefined,
  };
}

/**
 * Tính ĐTBmcn chi tiết: tách rõ giá trị tạm tính và giá trị chính thức (chỉ chốt khi HK1 và HK2 đã đủ cột).
 */
export function computeYearResultDetailed(
  hk1Input: SemesterComputationResult | GradeCellValue | undefined,
  hk2Input: SemesterComputationResult | GradeCellValue | undefined,
  mode: GradeMode
): YearComputationResult {
  const h1 = unwrapSemesterInput(hk1Input);
  const h2 = unwrapSemesterInput(hk2Input);

  if (mode === "comment") {
    const provisionalValue = computeYearResult(
      h1.provisional,
      h2.provisional,
      "comment"
    );
    const officialValue = h2.isComplete
      ? computeYearResult(h1.official ?? h1.provisional, h2.official, "comment")
      : null;
    const isComplete = officialValue !== null;
    return {
      value: provisionalValue,
      provisionalValue,
      officialValue,
      isComplete,
      isProvisional: provisionalValue !== null && !isComplete,
    };
  }

  const provisionalValue = computeYearResult(
    h1.provisional,
    h2.provisional,
    "score"
  );
  const officialValue =
    h1.official !== null && h2.official !== null
      ? computeYearResult(h1.official, h2.official, "score")
      : null;
  const isComplete = officialValue !== null;
  return {
    value: provisionalValue,
    provisionalValue,
    officialValue,
    isComplete,
    isProvisional: provisionalValue !== null && !isComplete,
  };
}

/**
 * Xếp loại kết quả học tập của học sinh theo Thông tư 22/2021 Điều 9 khoản 2.
 */
export function classifyStudentTT22(
  items: Array<{ subject: string; mode: GradeMode; value: GradeCellValue }>,
  options?: TT22ClassificationOptions
): TT22ClassificationResult {
  const numericValues: number[] = [];
  const missingSubjects: string[] = [];
  let commentDat = 0;
  let commentChuaDat = 0;
  let commentCount = 0;
  let itemScoredTotal = 0;
  let itemCommentTotal = 0;

  for (const item of items) {
    if (item.mode === "comment") {
      itemCommentTotal++;
      if (item.value === "Đ" || item.value === "M") {
        commentDat++;
        commentCount++;
      } else if (item.value === "CĐ") {
        commentChuaDat++;
        commentCount++;
      } else {
        missingSubjects.push(item.subject);
      }
    } else {
      itemScoredTotal++;
      if (isNumericGrade(item.value)) {
        numericValues.push(item.value);
      } else {
        missingSubjects.push(item.subject);
      }
    }
  }

  const scoredCount = numericValues.length;
  const expectedScoredCount = Math.max(
    6,
    options?.expectedScoredCount ?? itemScoredTotal
  );
  const expectedCommentCount = Math.max(
    0,
    options?.expectedCommentCount ?? itemCommentTotal
  );

  const ge8 = numericValues.filter((v) => v >= 8.0).length;
  const ge65 = numericValues.filter((v) => v >= 6.5).length;
  const ge5 = numericValues.filter((v) => v >= 5.0).length;
  const lt65 = numericValues.filter((v) => v < 6.5).length;
  const lt5 = numericValues.filter((v) => v < 5.0).length;
  const lt35 = numericValues.filter((v) => v < 3.5).length;

  const scoreAvg =
    scoredCount > 0
      ? roundHalfUp1FromScaled(
          numericValues.reduce((sum, n) => sum + Math.round(n * 100), 0),
          scoredCount
        )
      : null;

  let level: TT22AcademicLevel = "Chưa đủ điểm";

  if (scoredCount === 0 && commentCount === 0) {
    level = "Chưa đủ điểm";
  } else if (commentChuaDat >= 2 || lt35 > 0) {
    level = "Chưa đạt";
  } else if (
    scoredCount < expectedScoredCount ||
    commentCount < expectedCommentCount
  ) {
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
    expectedScoredCount,
    expectedCommentCount,
    missingSubjects,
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
      ? roundHalfUp1FromScaled(
          numericVals.reduce((s, n) => s + Math.round(n * 100), 0),
          numericVals.length
        )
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
