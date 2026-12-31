import * as XLSX from "xlsx";
import type { StudentData, StudentGender } from "./student.service";
import {
  detectSubjectGradeMode,
  parseGradeCellInput,
  type GradeCellValue,
  type GradeMode,
} from "./tt22GradeRules";

export interface ParsedCsdlStudentRow {
  rowIndex: number; // 1-based row number in Excel sheet
  stt: number | string;
  studentCode: string;
  fullName: string;
  dob: string;
  gender: StudentGender;
  className?: string;
  tx1: GradeCellValue;
  tx2: GradeCellValue;
  tx3: GradeCellValue;
  tx4: GradeCellValue;
  tx5: GradeCellValue;
  gk: GradeCellValue;
  ck: GradeCellValue;
  hk1Avg: GradeCellValue;
  hk2Avg: GradeCellValue;
  cnAvg: GradeCellValue;
  comment: string;
  invalidCells: string[];
}

export interface CsdlParsedColumnMap {
  headerRow: number; // 0-based
  subHeaderRow: number | null; // 0-based
  dataStartRow: number; // 0-based
  sttCol: number;
  codeCol: number;
  nameCol: number;
  dobCol: number;
  genderCol: number;
  classCol: number;
  txCols: number[];
  gkCol: number;
  ckCol: number;
  hk1Col: number;
  hk2Col: number;
  cnCol: number;
  commentCol: number;
}

export interface ParsedCsdlInvalidCell {
  rowIndex: number;
  fullName: string;
  field: string;
  message: string;
}

export interface ParsedCsdlSheet {
  sheetName: string;
  fileName: string;
  className: string;
  subjectName: string;
  teacherName: string;
  academicYear: string;
  semester: 1 | 2 | null;
  governingBody: string;
  schoolName: string;
  hasGradeColumns: boolean;
  hasClassColumn: boolean;
  detectedClassNames: string[];
  columnMap: CsdlParsedColumnMap;
  txColumnCount: number;
  detectedGradeMode: GradeMode;
  students: ParsedCsdlStudentRow[];
  duplicateNames: string[];
  invalidCells: ParsedCsdlInvalidCell[];
  scoreCount: number;
}

export type StudentSyncMatchTier =
  | "code"
  | "name_dob"
  | "name_unique"
  | "ambiguous"
  | "new";

export type StudentSyncAction = "update" | "unchanged" | "create" | "ambiguous";

export interface StudentFieldDiff {
  field: "studentCode" | "fullName" | "dob" | "gender";
  label: string;
  before: string;
  after: string;
}

export interface StudentSyncPlanItem {
  key: string;
  parsed: ParsedCsdlStudentRow;
  existing: StudentData | null;
  matchTier: StudentSyncMatchTier;
  action: StudentSyncAction;
  selected: boolean;
  fieldDiffs: StudentFieldDiff[];
  candidateExistingIds: string[];
}

export interface CsdlStudentSyncPlan {
  items: StudentSyncPlanItem[];
  extraOnPem: StudentData[];
  counts: {
    totalParsed: number;
    update: number;
    create: number;
    unchanged: number;
    ambiguous: number;
    extraOnPem: number;
  };
}

export interface RosterHealthSummary {
  total: number;
  withOfficialMoetCode: number;
  withAnyCode: number;
  withDob: number;
  withGender: number;
  fullyStandardized: number;
  needsNormalizationCount: number;
}

interface RawCell {
  v: unknown;
  w?: string;
  t?: string;
}

export function normalizeDisplayName(str: string): string {
  return String(str || "")
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim();
}

export function removeVietnameseTones(str: string): string {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

function hasVietnameseTones(str: string): boolean {
  return removeVietnameseTones(str) !== String(str || "");
}

/**
 * Chuẩn hóa tên để so khớp: NFC, gộp khoảng trắng, chữ thường,
 * đồng bộ vị trí dấu thanh kiểu cũ/mới (hòa/hoà, thủy/thuỷ).
 */
export function normalizeViNameForMatch(str: string): string {
  return String(str || "")
    .normalize("NFD")
    .replace(/([oO])([\u0300\u0301\u0303\u0309\u0323])([aAeE])(?![\p{L}])/gu, "$1$3$2")
    .replace(/([uU])([\u0300\u0301\u0303\u0309\u0323])([yY])(?![\p{L}])/gu, "$1$3$2")
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function namesMatchWithToneFallback(a: string, b: string): boolean {
  const na = normalizeViNameForMatch(a);
  const nb = normalizeViNameForMatch(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (!hasVietnameseTones(na) || !hasVietnameseTones(nb)) {
    return removeVietnameseTones(na) === removeVietnameseTones(nb);
  }
  return false;
}

/**
 * Chuẩn hóa Mã định danh Bộ GD&ĐT (ưu tiên giữ số 0 đầu từ cell.w nếu Excel lưu dạng số).
 */
export function normalizeMoetCode(raw: unknown, formattedText?: string): string {
  const w = typeof formattedText === "string" ? formattedText.trim().replace(/^'+/, "") : "";

  if (typeof raw === "number" && Number.isFinite(raw)) {
    if (w && /^\d+$/.test(w)) {
      return w;
    }
    return String(Math.trunc(raw));
  }

  const s = String(raw ?? "")
    .normalize("NFC")
    .trim()
    .replace(/^'+/, "");
  if (!s) {
    return w && /^[A-Za-z0-9._-]+$/.test(w) ? w : "";
  }
  if (/^\d[\d\s]*\d$/.test(s)) {
    return s.replace(/\s+/g, "");
  }
  return s;
}

export function isOfficialMoetCode(code?: string): boolean {
  return /^\d{8,12}$/.test(String(code || "").trim());
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function excelSerialToViDate(serial: number): string {
  if (!Number.isFinite(serial) || serial < 1000 || serial > 90000) return "";
  const utcMs = Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000;
  const dt = new Date(utcMs);
  if (Number.isNaN(dt.getTime())) return "";
  return `${pad2(dt.getUTCDate())}/${pad2(dt.getUTCMonth() + 1)}/${dt.getUTCFullYear()}`;
}

/**
 * Chuẩn hóa ngày sinh về dạng DD/MM/YYYY.
 * Ưu tiên Excel serial numeric (tránh nhầm M/D/YYYY kiểu Mỹ trong file Excel).
 */
export function normalizeDobToVi(raw: unknown, formattedText?: string): string {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return `${pad2(raw.getUTCDate())}/${pad2(raw.getUTCMonth() + 1)}/${raw.getUTCFullYear()}`;
  }

  if (typeof raw === "number" && Number.isFinite(raw)) {
    const converted = excelSerialToViDate(raw);
    if (converted) return converted;
  }

  const rawStr = String(raw ?? "").normalize("NFC").trim();
  const str = rawStr || (typeof formattedText === "string" ? formattedText.trim() : "");
  if (!str) return "";

  // Chuỗi là số serial Excel 5 chữ số (VD: "41955")
  if (/^\d{5}$/.test(str)) {
    const serial = Number(str);
    if (serial >= 10000 && serial <= 75000) {
      const converted = excelSerialToViDate(serial);
      if (converted) return converted;
    }
  }

  // ISO YYYY-MM-DD hoặc YYYY/MM/DD
  const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return `${pad2(Number(d))}/${pad2(Number(m))}/${y}`;
  }

  // DD/MM/YYYY hoặc D/M/YYYY (hoặc -)
  const dmyMatch = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmyMatch) {
    const p1 = Number(dmyMatch[1]);
    const p2 = Number(dmyMatch[2]);
    const y = dmyMatch[3];
    // Nếu dạng M/D/YYYY rõ ràng (tháng <= 12, ngày > 12) thì đảo lại
    if (p1 <= 12 && p2 > 12 && p2 <= 31) {
      return `${pad2(p2)}/${pad2(p1)}/${y}`;
    }
    return `${pad2(p1)}/${pad2(p2)}/${y}`;
  }

  return str;
}

export function dobViToIso(dobVi?: string): string {
  const norm = normalizeDobToVi(dobVi);
  const m = norm.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return "";
  return `${m[3]}-${m[2]}-${m[1]}`;
}

export function normalizeGender(raw: unknown): StudentGender {
  const s = String(raw ?? "")
    .normalize("NFC")
    .trim()
    .toLowerCase();
  if (!s) return "";
  const ascii = removeVietnameseTones(s);
  if (s === "nam" || ascii === "nam" || ascii === "male" || ascii === "m") {
    return "Nam";
  }
  if (s === "nữ" || ascii === "nu" || ascii === "female" || ascii === "f") {
    return "Nữ";
  }
  return "";
}

function cleanHeaderKey(val: unknown): string {
  return String(val ?? "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\n\r\s\-_.()]/g, "");
}

function cellText(cell?: RawCell | null): string {
  if (!cell) return "";
  if (cell.v !== undefined && cell.v !== null && String(cell.v).trim() !== "") {
    return String(cell.v).normalize("NFC").trim();
  }
  return String(cell.w ?? "").normalize("NFC").trim();
}

function extractSheetGrid(ws: XLSX.WorkSheet): RawCell[][] {
  const ref = ws["!ref"];
  if (!ref) return [];
  const range = XLSX.utils.decode_range(ref);
  const maxRow = Math.min(range.e.r, 3000);
  const maxCol = Math.min(range.e.c, 45);
  const rows: RawCell[][] = [];

  for (let r = 0; r <= maxRow; r++) {
    const row: RawCell[] = [];
    for (let c = 0; c <= maxCol; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr] as XLSX.CellObject | undefined;
      row.push(cell ? { v: cell.v, w: cell.w, t: cell.t } : { v: null, w: undefined, t: undefined });
    }
    rows.push(row);
  }
  return rows;
}

function extractClassNameFromText(text: string): string {
  if (!text) return "";
  const clean = text.normalize("NFC").trim();

  // Dạng "Lớp 6C", "Lớp: 6G01", "Lớp TEST"
  const mExplicit = clean.match(
    /(?:lớp(?:\s*học)?|class)\s*[:\-]?\s*([A-Za-z0-9_.\-\/]+)/iu
  );
  if (mExplicit && mExplicit[1]) {
    const token = mExplicit[1].trim().toUpperCase();
    if (!["HỌC", "HOC", "MÔN", "MON"].includes(token)) {
      return token;
    }
  }

  // Dạng chuẩn lớp Việt Nam đầu chuỗi: "6C Tin hoc", "7A1 Toán", "10A2"
  const mLeading = clean.match(/^(\d{1,2}[A-Za-z]\d{0,3})\b/iu);
  if (mLeading && mLeading[1]) {
    return mLeading[1].toUpperCase();
  }

  // Tìm token lớp chuẩn trong tên file/sheet
  const mAny = clean.match(/\b(\d{1,2}[A-Za-z]\d{0,3})\b/iu);
  if (mAny && mAny[1]) {
    return mAny[1].toUpperCase();
  }

  return "";
}

function extractMetadata(
  grid: RawCell[][],
  sheetName: string,
  fileName: string
): {
  className: string;
  subjectName: string;
  teacherName: string;
  academicYear: string;
  semester: 1 | 2 | null;
  governingBody: string;
  schoolName: string;
} {
  let className = "";
  let subjectName = "";
  let teacherName = "";
  let academicYear = "";
  let semester: 1 | 2 | null = null;
  let governingBody = "";
  let schoolName = "";

  const scanLimit = Math.min(15, grid.length);
  for (let r = 0; r < scanLimit; r++) {
    const parts = grid[r].map(cellText).filter(Boolean);
    if (parts.length === 0) continue;
    const line = parts.join(" ").replace(/\s+/g, " ").trim();
    const lower = line.toLowerCase();

    if (!governingBody && (lower.includes("ubnd") || lower.includes("phòng gd") || lower.includes("sở gd"))) {
      governingBody = parts[0];
    }
    if (!schoolName && lower.includes("trường")) {
      schoolName = parts[0];
    }

    if (!academicYear) {
      const yMatch = line.match(/\b(20\d{2}\s*[-–]\s*20\d{2})\b/);
      if (yMatch) {
        academicYear = yMatch[1].replace(/\s+/g, "").replace("–", "-");
      }
    }

    if (semester === null) {
      if (/(?:học\s*k[ìỳ]|hk)\s*[:\-]?\s*(?:ii|2)\b/iu.test(line)) {
        semester = 2;
      } else if (/(?:học\s*k[ìỳ]|hk)\s*[:\-]?\s*(?:i|1)\b/iu.test(line)) {
        semester = 1;
      }
    }

    if (!className) {
      const clsMatch = line.match(
        /(?:lớp(?:\s*học|\/\s*nhóm)?|class)\s*[:\-]\s*([A-Za-z0-9_.\-\/]+)(?=\s|$)/iu
      );
      if (clsMatch && clsMatch[1]) {
        className = clsMatch[1].trim().toUpperCase();
      }
    }

    if (!subjectName) {
      const subjMatch = line.match(
        /(?:môn(?:\s*học)?|học\s*phần|subject)\s*[:\-]\s*(.+?)(?=\s*(?:-|–)?\s*(?:gv\b|giáo\s*viên\b|lớp\b|học\s*k[ìỳ]\b|năm\s*học\b)|$)/iu
      );
      if (subjMatch && subjMatch[1]) {
        const val = subjMatch[1].replace(/^[\s:,\-]+|[\s:,\-]+$/g, "").trim();
        if (val && val.length <= 60) {
          subjectName = val;
        }
      }
    }

    if (!teacherName) {
      const gvMatch = line.match(/(?:gv|giáo\s*viên)\s*[:\-]\s*(.+)$/iu);
      if (gvMatch && gvMatch[1]) {
        teacherName = gvMatch[1].trim();
      }
    }
  }

  if (!className) {
    className = extractClassNameFromText(sheetName);
  }
  if (!className) {
    const baseName = fileName.replace(/\.(xlsx|xls|xlsm)$/i, "");
    className = extractClassNameFromText(baseName);
  }

  if (semester === null) {
    const combined = `${sheetName} ${fileName}`;
    if (/\b(?:hk2|hkii|hk\s*2|hk\s*ii)\b/i.test(combined)) semester = 2;
    else if (/\b(?:hk1|hki|hk\s*1|hk\s*i)\b/i.test(combined)) semester = 1;
  }

  return {
    className,
    subjectName,
    teacherName,
    academicYear,
    semester,
    governingBody,
    schoolName,
  };
}

function isFooterOrNonStudentName(name: string): boolean {
  const clean = cleanHeaderKey(name);
  if (!clean) return true;
  return (
    clean.includes("họvàtên") ||
    clean.includes("họtên") ||
    clean.includes("ngườilậpbiểu") ||
    clean.includes("kývàghirõ") ||
    clean.includes("tổngsố") ||
    clean.includes("thốngkê") ||
    clean.includes("hànội,ngày")
  );
}

/**
 * Đọc toàn bộ các sheet hợp lệ từ file Excel (chuẩn CSDL 15 cột, PEM 4 TX hoặc Danh sách HS).
 */
export function parseCsdlExcelWorkbook(
  buffer: ArrayBuffer | Uint8Array,
  fileName: string
): ParsedCsdlSheet[] {
  const data = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const workbook = XLSX.read(data, { type: "array", raw: true });

  let validSheets = workbook.SheetNames.filter((name) => {
    const lower = name.toLowerCase();
    return (
      !lower.includes("hướng") &&
      !lower.includes("huong") &&
      !lower.includes("bìa") &&
      !lower.includes("bia")
    );
  });
  if (validSheets.length === 0 && workbook.SheetNames.length > 0) {
    validSheets = [workbook.SheetNames[0]];
  }

  const parsedSheets: ParsedCsdlSheet[] = [];

  for (const sheetName of validSheets) {
    const ws = workbook.Sheets[sheetName];
    if (!ws) continue;
    const grid = extractSheetGrid(ws);
    if (grid.length === 0) continue;

    const headerRowIdx = grid.findIndex((row) =>
      row.some((cell) => {
        const key = cleanHeaderKey(cellText(cell));
        return key.includes("họvàtên") || key.includes("họtên");
      })
    );
    if (headerRowIdx === -1) continue;

    let sttCol = -1;
    let codeCol = -1;
    let nameCol = -1;
    let dobCol = -1;
    let genderCol = -1;
    let classCol = -1;
    let txStartCol = -1;
    const explicitTxCols = new Map<number, number>(); // TX index (1..5) -> col index
    let gkCol = -1;
    let ckCol = -1;
    let hk1Col = -1;
    let hk2Col = -1;
    let cnCol = -1;
    let commentCol = -1;

    const headerScanEnd = Math.min(grid.length - 1, headerRowIdx + 1);
    for (let r = Math.max(0, headerRowIdx - 1); r <= headerScanEnd; r++) {
      const row = grid[r];
      for (let c = 0; c < row.length; c++) {
        const key = cleanHeaderKey(cellText(row[c]));
        if (!key) continue;

        if (sttCol === -1 && (key === "stt" || key === "sốtt")) sttCol = c;
        if (
          codeCol === -1 &&
          (key.includes("mãđịnhdanh") ||
            key.includes("mãbộ") ||
            key.includes("mãhs") ||
            key.includes("mãhọcsinh"))
        ) {
          codeCol = c;
        }
        if (nameCol === -1 && (key.includes("họvàtên") || key.includes("họtên"))) {
          nameCol = c;
        }
        if (dobCol === -1 && (key.includes("ngàysinh") || key === "dob")) {
          dobCol = c;
        }
        if (genderCol === -1 && (key.includes("giớitính") || key === "namnữ")) {
          genderCol = c;
        }
        if (
          classCol === -1 &&
          r >= headerRowIdx &&
          (key === "lớp" ||
            key === "tênlớp" ||
            key === "lớphọc" ||
            key === "mãlớp" ||
            key === "class" ||
            key === "classname")
        ) {
          classCol = c;
        }
        const txNumMatch = key.match(/^(?:đđgtx|đgtx|tx|thườngxuyên)([1-5])$/);
        if (txNumMatch) {
          const txNum = Number(txNumMatch[1]);
          if (!explicitTxCols.has(txNum)) {
            explicitTxCols.set(txNum, c);
          }
          if (txStartCol === -1) txStartCol = c;
        }
        if (
          txStartCol === -1 &&
          (key.includes("đđgtx") ||
            key.includes("đgtx") ||
            key.includes("thườngxuyên") ||
            key === "tx1")
        ) {
          txStartCol = c;
        }
        if (gkCol === -1 && (key.includes("đđggk") || key.includes("đgk") || key.includes("giữak") || key === "gk")) {
          gkCol = c;
        }
        if (ckCol === -1 && (key.includes("đđgck") || key.includes("đck") || key.includes("cuốik") || key === "ck")) {
          ckCol = c;
        }
        if (hk1Col === -1 && (key.includes("đtbmhk1") || key.includes("tbmhk1") || key === "tbhk1" || key === "hk1")) {
          hk1Col = c;
        }
        if (hk2Col === -1 && (key.includes("đtbmhk2") || key.includes("tbmhk2") || key === "tbhk2" || key === "hk2")) {
          hk2Col = c;
        }
        if (cnCol === -1 && (key.includes("đtbmcn") || key.includes("tbmcn") || key.includes("cảnăm"))) {
          cnCol = c;
        }
        if (commentCol === -1 && (key.includes("nhậnxét") || key.includes("ghichú"))) {
          commentCol = c;
        }
      }
    }

    if (nameCol === -1) continue;
    if (sttCol === -1) sttCol = 0;

    // Kiểm tra dòng sub-header (VD: Row 8 chứa 1, 2, 3, 4, 5 bên dưới ĐĐGtx)
    let hasSubHeaderRow = false;
    const txCols: number[] = [];
    const nextRow = grid[headerRowIdx + 1];
    if (nextRow) {
      const nextRowName = cellText(nextRow[nameCol]);
      const searchStart = txStartCol !== -1 ? txStartCol : nameCol + 1;
      const searchEnd = gkCol !== -1 ? gkCol - 1 : Math.min(nextRow.length - 1, searchStart + 6);
      const numberedCols: number[] = [];
      for (let c = searchStart; c <= searchEnd; c++) {
        const subTxt = cellText(nextRow[c]);
        if (/^[1-5]$/.test(subTxt) || /^tx\s*[1-5]$/i.test(subTxt)) {
          numberedCols.push(c);
        }
      }
      if ((!nextRowName || isFooterOrNonStudentName(nextRowName)) && numberedCols.length >= 2) {
        hasSubHeaderRow = true;
        txCols.push(...numberedCols.slice(0, 5));
      }
    }

    if (!hasSubHeaderRow && explicitTxCols.size >= 2) {
      for (let txIdx = 1; txIdx <= 5; txIdx++) {
        const colIdx = explicitTxCols.get(txIdx);
        if (colIdx !== undefined) txCols.push(colIdx);
      }
    } else if (!hasSubHeaderRow && txStartCol !== -1) {
      const txEnd =
        gkCol !== -1
          ? Math.min(gkCol - 1, txStartCol + 4)
          : Math.min(grid[headerRowIdx].length - 1, txStartCol + 4);
      for (let c = txStartCol; c <= txEnd; c++) {
        if (c !== nameCol && c !== codeCol && c !== dobCol && c !== genderCol && c !== classCol) {
          txCols.push(c);
        }
      }
    }

    const dataStartRow = hasSubHeaderRow ? headerRowIdx + 2 : headerRowIdx + 1;
    const hasGradeColumns = txCols.length > 0 || gkCol !== -1 || ckCol !== -1;

    const meta = extractMetadata(grid, sheetName, fileName);

    // Tự động nhận diện mode "score" hay "comment"
    let detectedGradeMode: GradeMode = detectSubjectGradeMode(meta.subjectName);
    if (hasGradeColumns && detectedGradeMode === "score") {
      const gradeCheckCols = [...txCols, gkCol, ckCol, hk1Col, hk2Col, cnCol].filter((c) => c >= 0);
      outer: for (let r = dataStartRow; r < Math.min(grid.length, dataStartRow + 15); r++) {
        for (const c of gradeCheckCols) {
          const txt = cellText(grid[r]?.[c]).toLowerCase();
          if (txt === "đ" || txt === "cđ" || txt === "đạt" || txt === "chưa đạt") {
            detectedGradeMode = "comment";
            break outer;
          }
        }
      }
    }

    const students: ParsedCsdlStudentRow[] = [];
    const seenNames = new Map<string, string>();
    const duplicateNameSet = new Set<string>();
    const detectedClassSet = new Set<string>();
    const invalidCells: ParsedCsdlInvalidCell[] = [];
    let scoreCount = 0;

    for (let r = dataStartRow; r < grid.length; r++) {
      const row = grid[r];
      if (!row) continue;

      const rawName = cellText(row[nameCol]);
      const fullName = normalizeDisplayName(rawName);
      if (!fullName || isFooterOrNonStudentName(fullName)) continue;

      const codeCell = codeCol >= 0 ? row[codeCol] : undefined;
      const studentCode = normalizeMoetCode(codeCell?.v, codeCell?.w);
      const sttText = sttCol >= 0 ? cellText(row[sttCol]) : "";
      const dobCell = dobCol >= 0 ? row[dobCol] : undefined;
      const dob = dobCell ? normalizeDobToVi(dobCell.v, dobCell.w) : "";
      const gender = genderCol >= 0 ? normalizeGender(row[genderCol]?.v ?? row[genderCol]?.w) : "";
      const rawRowClass = classCol >= 0 ? cellText(row[classCol]) : "";
      const rowClassName = rawRowClass
        ? rawRowClass.replace(/^lớp\s*[:\-]?\s*/i, "").trim().toUpperCase()
        : "";
      if (rowClassName) detectedClassSet.add(rowClassName);

      const normNameKey = normalizeViNameForMatch(fullName);
      if (seenNames.has(normNameKey)) {
        duplicateNameSet.add(seenNames.get(normNameKey)!);
      } else {
        seenNames.set(normNameKey, fullName);
      }

      const rowInvalidCells: string[] = [];
      const parseField = (colIdx: number, fieldLabel: string): GradeCellValue => {
        if (colIdx < 0) return null;
        const cell = row[colIdx];
        if (cell?.t === "e") {
          const msg = `Lỗi công thức Excel (${cell.w || cell.v || "#ERR"})`;
          rowInvalidCells.push(`${fieldLabel}: ${msg}`);
          invalidCells.push({
            rowIndex: r + 1,
            fullName,
            field: fieldLabel,
            message: msg,
          });
          return null;
        }
        const rawVal = cell?.v !== undefined && cell?.v !== null ? cell.v : cell?.w;
        const parsed = parseGradeCellInput(rawVal, detectedGradeMode);
        if (!parsed.ok) {
          rowInvalidCells.push(`${fieldLabel}: ${parsed.error}`);
          invalidCells.push({
            rowIndex: r + 1,
            fullName,
            field: fieldLabel,
            message: parsed.error,
          });
          return null;
        }
        return parsed.value;
      };

      const tx1 = parseField(txCols[0] ?? -1, "TX1");
      const tx2 = parseField(txCols[1] ?? -1, "TX2");
      const tx3 = parseField(txCols[2] ?? -1, "TX3");
      const tx4 = parseField(txCols[3] ?? -1, "TX4");
      const tx5 = parseField(txCols[4] ?? -1, "TX5");
      const gk = parseField(gkCol, "ĐĐGgk");
      const ck = parseField(ckCol, "ĐĐGck");
      const hk1Avg = parseField(hk1Col, "ĐTBmhk1");
      const hk2Avg = parseField(hk2Col, "ĐTBmhk2");
      const cnAvg = parseField(cnCol, "ĐTBmcn");
      const comment = commentCol >= 0 ? cellText(row[commentCol]) : "";

      [tx1, tx2, tx3, tx4, tx5, gk, ck].forEach((v) => {
        if (v !== null && v !== undefined) scoreCount++;
      });

      students.push({
        rowIndex: r + 1,
        stt: sttText || students.length + 1,
        studentCode,
        fullName,
        dob,
        gender,
        ...(rowClassName ? { className: rowClassName } : {}),
        tx1,
        tx2,
        tx3,
        tx4,
        tx5,
        gk,
        ck,
        hk1Avg,
        hk2Avg,
        cnAvg,
        comment,
        invalidCells: rowInvalidCells,
      });
    }

    if (students.length === 0) continue;

    if (detectedClassSet.size === 0 && meta.className) {
      detectedClassSet.add(meta.className);
    }

    parsedSheets.push({
      sheetName,
      fileName,
      className: meta.className,
      subjectName: meta.subjectName,
      teacherName: meta.teacherName,
      academicYear: meta.academicYear,
      semester: meta.semester,
      governingBody: meta.governingBody,
      schoolName: meta.schoolName,
      hasGradeColumns,
      hasClassColumn: classCol >= 0,
      detectedClassNames: Array.from(detectedClassSet),
      columnMap: {
        headerRow: headerRowIdx,
        subHeaderRow: hasSubHeaderRow ? headerRowIdx + 1 : null,
        dataStartRow,
        sttCol,
        codeCol,
        nameCol,
        dobCol,
        genderCol,
        classCol,
        txCols,
        gkCol,
        ckCol,
        hk1Col,
        hk2Col,
        cnCol,
        commentCol,
      },
      txColumnCount: txCols.length,
      detectedGradeMode,
      students,
      duplicateNames: Array.from(duplicateNameSet),
      invalidCells,
      scoreCount,
    });
  }

  return parsedSheets;
}

function buildFieldDiffs(
  parsed: ParsedCsdlStudentRow,
  existing: StudentData
): StudentFieldDiff[] {
  const diffs: StudentFieldDiff[] = [];

  const parsedCode = normalizeMoetCode(parsed.studentCode);
  const existingCode = normalizeMoetCode(existing.studentCode);
  if (parsedCode && parsedCode !== existingCode) {
    diffs.push({
      field: "studentCode",
      label: "Mã định danh",
      before: existingCode || "(trống)",
      after: parsedCode,
    });
  }

  const parsedName = normalizeDisplayName(parsed.fullName);
  const existingName = normalizeDisplayName(existing.fullName);
  if (parsedName && parsedName !== existingName) {
    diffs.push({
      field: "fullName",
      label: "Họ và tên",
      before: existingName || "(trống)",
      after: parsedName,
    });
  }

  const parsedDob = normalizeDobToVi(parsed.dob);
  const existingDob = normalizeDobToVi(existing.dob);
  if (parsedDob && parsedDob !== existingDob) {
    diffs.push({
      field: "dob",
      label: "Ngày sinh",
      before: existingDob || "(trống)",
      after: parsedDob,
    });
  }

  const parsedGender = normalizeGender(parsed.gender);
  const existingGender = normalizeGender(existing.gender);
  if (parsedGender && parsedGender !== existingGender) {
    diffs.push({
      field: "gender",
      label: "Giới tính",
      before: existingGender || "(trống)",
      after: parsedGender,
    });
  }

  return diffs;
}

/**
 * Bộ đối chiếu 3 tầng giúp chuẩn hóa danh sách học sinh PEM từ file CSDL
 * mà giữ nguyên Firestore student.id (bảo toàn 100% điểm số cũ).
 */
export function buildCsdlStudentSyncPlan(
  parsedStudents: ParsedCsdlStudentRow[],
  existingStudents: StudentData[]
): CsdlStudentSyncPlan {
  const matchedParsedIdx = new Set<number>();
  const matchedExistingIds = new Set<string>();
  const results = new Array<StudentSyncPlanItem>(parsedStudents.length);

  // Tầng 1: Khớp theo Mã định danh (duy nhất 1-1)
  const parsedByCode = new Map<string, number[]>();
  parsedStudents.forEach((p, idx) => {
    const code = normalizeMoetCode(p.studentCode);
    if (!code) return;
    const list = parsedByCode.get(code) || [];
    list.push(idx);
    parsedByCode.set(code, list);
  });

  const existingByCode = new Map<string, StudentData[]>();
  existingStudents.forEach((e) => {
    const code = normalizeMoetCode(e.studentCode);
    if (!code) return;
    const list = existingByCode.get(code) || [];
    list.push(e);
    existingByCode.set(code, list);
  });

  parsedByCode.forEach((pIndices, code) => {
    const eList = existingByCode.get(code);
    if (pIndices.length === 1 && eList && eList.length === 1 && eList[0].id) {
      const pIdx = pIndices[0];
      const existing = eList[0];
      matchedParsedIdx.add(pIdx);
      matchedExistingIds.add(existing.id!);
      const diffs = buildFieldDiffs(parsedStudents[pIdx], existing);
      results[pIdx] = {
        key: `row-${parsedStudents[pIdx].rowIndex}`,
        parsed: parsedStudents[pIdx],
        existing,
        matchTier: "code",
        action: diffs.length > 0 ? "update" : "unchanged",
        selected: diffs.length > 0,
        fieldDiffs: diffs,
        candidateExistingIds: [],
      };
    }
  });

  // Tầng 2: Khớp theo Họ tên + Ngày sinh (duy nhất 1-1 trong tập chưa khớp)
  const unmatchedExistingAfterT1 = () =>
    existingStudents.filter((e) => e.id && !matchedExistingIds.has(e.id));

  parsedStudents.forEach((p, pIdx) => {
    if (matchedParsedIdx.has(pIdx)) return;
    const pDob = normalizeDobToVi(p.dob);
    if (!pDob) return;

    const sameParsedCount = parsedStudents.filter(
      (other, oIdx) =>
        !matchedParsedIdx.has(oIdx) &&
        normalizeDobToVi(other.dob) === pDob &&
        namesMatchWithToneFallback(other.fullName, p.fullName)
    ).length;
    if (sameParsedCount !== 1) return;

    const candidates = unmatchedExistingAfterT1().filter(
      (e) =>
        normalizeDobToVi(e.dob) === pDob &&
        namesMatchWithToneFallback(e.fullName, p.fullName)
    );
    if (candidates.length === 1) {
      const existing = candidates[0];
      matchedParsedIdx.add(pIdx);
      matchedExistingIds.add(existing.id!);
      const diffs = buildFieldDiffs(p, existing);
      results[pIdx] = {
        key: `row-${p.rowIndex}`,
        parsed: p,
        existing,
        matchTier: "name_dob",
        action: diffs.length > 0 ? "update" : "unchanged",
        selected: diffs.length > 0,
        fieldDiffs: diffs,
        candidateExistingIds: [],
      };
    }
  });

  // Tầng 3: Khớp theo Họ và tên duy nhất (1-1 trong tập chưa khớp)
  parsedStudents.forEach((p, pIdx) => {
    if (matchedParsedIdx.has(pIdx)) return;

    const matchingParsedCount = parsedStudents.filter(
      (other, oIdx) =>
        !matchedParsedIdx.has(oIdx) &&
        namesMatchWithToneFallback(other.fullName, p.fullName)
    ).length;

    const candidates = existingStudents.filter(
      (e) =>
        e.id &&
        !matchedExistingIds.has(e.id) &&
        namesMatchWithToneFallback(e.fullName, p.fullName)
    );

    if (matchingParsedCount === 1 && candidates.length === 1) {
      const existing = candidates[0];
      matchedParsedIdx.add(pIdx);
      matchedExistingIds.add(existing.id!);
      const diffs = buildFieldDiffs(p, existing);
      results[pIdx] = {
        key: `row-${p.rowIndex}`,
        parsed: p,
        existing,
        matchTier: "name_unique",
        action: diffs.length > 0 ? "update" : "unchanged",
        selected: diffs.length > 0,
        fieldDiffs: diffs,
        candidateExistingIds: [],
      };
    } else if (candidates.length > 0) {
      // Có >= 2 khả năng trùng tên hoặc nhiều HS cùng tên trong file -> báo mơ hồ để GV chọn tay
      matchedParsedIdx.add(pIdx);
      results[pIdx] = {
        key: `row-${p.rowIndex}`,
        parsed: p,
        existing: null,
        matchTier: "ambiguous",
        action: "ambiguous",
        selected: false,
        fieldDiffs: [],
        candidateExistingIds: candidates.map((c) => c.id!),
      };
    } else {
      matchedParsedIdx.add(pIdx);
      results[pIdx] = {
        key: `row-${p.rowIndex}`,
        parsed: p,
        existing: null,
        matchTier: "new",
        action: "create",
        selected: true,
        fieldDiffs: [],
        candidateExistingIds: [],
      };
    }
  });

  const extraOnPem = existingStudents.filter(
    (e) => e.id && !matchedExistingIds.has(e.id)
  );

  const counts = {
    totalParsed: parsedStudents.length,
    update: results.filter((r) => r.action === "update").length,
    create: results.filter((r) => r.action === "create").length,
    unchanged: results.filter((r) => r.action === "unchanged").length,
    ambiguous: results.filter((r) => r.action === "ambiguous").length,
    extraOnPem: extraOnPem.length,
  };

  return {
    items: results,
    extraOnPem,
    counts,
  };
}

export function summarizeRosterHealth(
  students: StudentData[]
): RosterHealthSummary {
  let withOfficialMoetCode = 0;
  let withAnyCode = 0;
  let withDob = 0;
  let withGender = 0;
  let fullyStandardized = 0;

  for (const s of students) {
    const hasMoet = isOfficialMoetCode(s.studentCode);
    const hasCode = Boolean(String(s.studentCode || "").trim());
    const hasDob = Boolean(normalizeDobToVi(s.dob));
    const hasGender = Boolean(normalizeGender(s.gender));

    if (hasMoet) withOfficialMoetCode++;
    if (hasCode) withAnyCode++;
    if (hasDob) withDob++;
    if (hasGender) withGender++;
    if (hasMoet && hasDob && hasGender) fullyStandardized++;
  }

  return {
    total: students.length,
    withOfficialMoetCode,
    withAnyCode,
    withDob,
    withGender,
    fullyStandardized,
    needsNormalizationCount: Math.max(0, students.length - fullyStandardized),
  };
}

export interface ClassTargetOption {
  id: string;
  classId: string;
  className: string;
  subject: string;
  academicYear: string;
}

/**
 * Ghép một sheet Excel với phân công lớp/môn phù hợp nhất trên PEM.
 */
export function matchSheetToClassTarget(
  sheet: ParsedCsdlSheet,
  targets: ClassTargetOption[]
): ClassTargetOption | null {
  if (!targets.length) return null;
  const sheetClass = sheet.className.trim().toUpperCase();
  const sheetSubj = normalizeViNameForMatch(sheet.subjectName);
  const sheetSubjAscii = removeVietnameseTones(sheetSubj);

  let best: ClassTargetOption | null = null;
  let bestScore = 0;

  for (const t of targets) {
    let score = 0;
    const tClass = t.className.trim().toUpperCase();
    const tSubj = normalizeViNameForMatch(t.subject);
    const tSubjAscii = removeVietnameseTones(tSubj);

    if (sheetClass && tClass === sheetClass) {
      score += 10;
    } else if (sheetClass && (tClass.includes(sheetClass) || sheetClass.includes(tClass))) {
      score += 4;
    } else if (sheetClass) {
      continue;
    }

    if (sheetSubj && tSubj) {
      if (tSubj === sheetSubj || tSubjAscii === sheetSubjAscii) {
        score += 8;
      } else if (
        tSubjAscii.includes(sheetSubjAscii) ||
        sheetSubjAscii.includes(tSubjAscii)
      ) {
        score += 5;
      }
    }

    if (sheet.academicYear && t.academicYear === sheet.academicYear) {
      score += 2;
    }

    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }

  return bestScore >= 10 ? best : null;
}
