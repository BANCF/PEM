import JSZip from "jszip";
import type { GradeData } from "./grade.service";
import type { StudentData } from "./student.service";
import {
  isOfficialMoetCode,
  normalizeDobToVi,
  normalizeGender,
  normalizeMoetCode,
  normalizeViNameForMatch,
  parseCsdlExcelWorkbook,
  removeVietnameseTones,
  type ParsedCsdlSheet,
} from "./csdlGradeExcel";
import {
  computeSemesterResult,
  type GradeMode,
} from "./tt22GradeRules";

export type ExcelFormatKind =
  | "CSDL_NPOI_EXPORT"
  | "CSDL_GRADE_IMPORT_TEMPLATE"
  | "CSDL_SCHOOL_ROSTER"
  | "PEM_LEGACY_EXCEL"
  | "CUSTOM_CLASS_EXCEL"
  | "UNKNOWN";

export type CsdlRoundtripStatus = "READY" | "NEEDS_FIX" | "NOT_COMPATIBLE";

export interface CsdlCheckItem {
  id: string;
  label: string;
  status: "pass" | "warn" | "fail";
  detail: string;
}

export interface CsdlSheetInspection {
  sheet: ParsedCsdlSheet;
  xmlPath?: string;
  sheetId?: string;
  hiddenCols: number[]; // 0-based col indices
  scoreCellStorage: "sharedString" | "numeric" | "empty";
  hasFormulaAverages: boolean;
  formatKind: ExcelFormatKind;
  formatLabel: string;
  formatDescription: string;
  canImportToPem: boolean;
  canInjectForCsdlRoundtrip: boolean;
  roundtripStatus: CsdlRoundtripStatus;
  roundtripReason: string;
  checks: CsdlCheckItem[];
  validMoetCodeCount: number;
  duplicateCodes: string[];
  completeRowsCount: number;
}

export interface CsdlWorkbookInspection {
  fileName: string;
  fileContainer: "xlsx" | "xls" | "unknown";
  isNpoiGenerated: boolean;
  generatorLabel: string;
  creator: string;
  primaryFormatKind: ExcelFormatKind;
  primaryFormatLabel: string;
  overallRoundtripStatus: CsdlRoundtripStatus;
  sheets: CsdlSheetInspection[];
}

export interface PemGradebookValidationIssue {
  severity: "error" | "warning";
  studentId?: string;
  studentName: string;
  message: string;
}

export interface PemGradebookValidationResult {
  status: CsdlRoundtripStatus;
  checks: CsdlCheckItem[];
  issues: PemGradebookValidationIssue[];
  stats: {
    totalStudents: number;
    validMoetCodes: number;
    duplicateCodes: number;
    completeCount: number;
    incompleteCount: number;
    missingDobOrGender: number;
  };
}

function detectFileContainer(bytes: Uint8Array): "xlsx" | "xls" | "unknown" {
  if (bytes.length < 4) return "unknown";
  // PK\x03\x04 or PK\x05\x06 (ZIP / OOXML)
  if (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05)
  ) {
    return "xlsx";
  }
  // OLE2 Compound Binary (.xls)
  if (
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  ) {
    return "xls";
  }
  return "unknown";
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseXmlAttr(tag: string, attrName: string): string {
  const rx = new RegExp(`\\b${attrName}\\s*=\\s*"([^"]*)"`);
  const m = tag.match(rx);
  return m ? decodeXmlEntities(m[1]) : "";
}

function colLettersToZeroIdx(letters: string): number {
  let num = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    num = num * 26 + (upper.charCodeAt(i) - 64);
  }
  return num - 1;
}

function parseSheetOoxmlDetails(
  wsXml: string,
  parsed: ParsedCsdlSheet
): {
  hiddenCols: number[];
  scoreCellStorage: "sharedString" | "numeric" | "empty";
  hasFormulaAverages: boolean;
} {
  const hiddenCols: number[] = [];
  const colMatches = wsXml.match(/<(?:[a-zA-Z0-9_]+:)?col\b[^>]*>/g) || [];
  for (const colTag of colMatches) {
    const hiddenAttr = parseXmlAttr(colTag, "hidden");
    if (hiddenAttr === "1" || hiddenAttr === "true") {
      const minC = Number(parseXmlAttr(colTag, "min"));
      const maxC = Number(parseXmlAttr(colTag, "max"));
      if (Number.isFinite(minC) && Number.isFinite(maxC) && minC >= 1 && maxC >= minC) {
        const cappedMax = Math.min(maxC, 50);
        for (let c = minC; c <= cappedMax; c++) {
          hiddenCols.push(c - 1);
        }
      }
    }
  }

  const gradeColSet = new Set<number>(
    [
      ...parsed.columnMap.txCols,
      parsed.columnMap.gkCol,
      parsed.columnMap.ckCol,
      parsed.columnMap.hk1Col,
      parsed.columnMap.hk2Col,
      parsed.columnMap.cnCol,
    ].filter((c) => c >= 0)
  );
  const avgColSet = new Set<number>(
    [parsed.columnMap.hk1Col, parsed.columnMap.hk2Col, parsed.columnMap.cnCol].filter(
      (c) => c >= 0
    )
  );

  let sharedStringCount = 0;
  let sharedStringNonEmpty = 0;
  let numericNonEmpty = 0;
  let hasFormulaAverages = false;

  const sampleRowLimit = Math.min(
    parsed.columnMap.dataStartRow + 1 + 20,
    parsed.columnMap.dataStartRow + 1 + parsed.students.length + 5
  );
  const rowStart = parsed.columnMap.dataStartRow + 1;

  const rowRegex = /<(?:[a-zA-Z0-9_]+:)?row\b[^>]*\br="(\d+)"[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?row>/g;
  let rMatch: RegExpExecArray | null;
  while ((rMatch = rowRegex.exec(wsXml)) !== null) {
    const rNum = Number(rMatch[1]);
    if (rNum < rowStart || rNum > sampleRowLimit) continue;
    const rowBody = rMatch[2];
    const cellRegex = /<(?:[a-zA-Z0-9_]+:)?c\b([^>]*)(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?c>)/g;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = cellRegex.exec(rowBody)) !== null) {
      const attrs = cMatch[1];
      const body = cMatch[2] || "";
      const ref = parseXmlAttr(attrs, "r");
      const lettersMatch = ref.match(/^([A-Z]+)\d+$/i);
      if (!lettersMatch) continue;
      const colIdx = colLettersToZeroIdx(lettersMatch[1]);
      if (!gradeColSet.has(colIdx)) continue;

      const tAttr = parseXmlAttr(attrs, "t");
      const hasV = /<(?:[a-zA-Z0-9_]+:)?v\b/.test(body);
      const hasF = /<(?:[a-zA-Z0-9_]+:)?f\b/.test(body);

      if (hasF && avgColSet.has(colIdx)) {
        hasFormulaAverages = true;
      }

      if (tAttr === "s" || tAttr === "inlineStr") {
        sharedStringCount++;
        if (hasV || /<(?:[a-zA-Z0-9_]+:)?is\b/.test(body)) {
          sharedStringNonEmpty++;
        }
      } else if (hasV) {
        numericNonEmpty++;
      }
    }
  }

  let scoreCellStorage: "sharedString" | "numeric" | "empty" = "empty";
  if (sharedStringNonEmpty > 0 || (sharedStringCount > 0 && numericNonEmpty === 0)) {
    scoreCellStorage = "sharedString";
  } else if (numericNonEmpty > 0) {
    scoreCellStorage = "numeric";
  }

  return { hiddenCols, scoreCellStorage, hasFormulaAverages };
}

function getFormatMeta(
  kind: ExcelFormatKind,
  generatorLabel: string,
  hasGradeColumns: boolean
): { label: string; description: string } {
  switch (kind) {
    case "CSDL_NPOI_EXPORT":
      return {
        label: generatorLabel
          ? `Chuẩn CSDL Ngành (${generatorLabel})`
          : "Chuẩn CSDL Ngành (15 cột TT22)",
        description:
          "Đúng cấu trúc sổ điểm xuất từ CSDL ngành (Mã Bộ GD&ĐT + 5 cột ĐĐGtx + ĐĐGgk/ck + ĐTBmhk1/2/cn). Hỗ trợ nhập vào PEM và bơm điểm nạp ngược giữ nguyên metadata.",
      };
    case "CSDL_GRADE_IMPORT_TEMPLATE":
      return {
        label: "File mẫu nhập điểm CSDL",
        description:
          "Có Mã định danh Bộ GD&ĐT và đủ các cột thành phần ĐĐGtx, ĐĐGgk, ĐĐGck chuẩn theo mẫu nhập điểm CSDL.",
      };
    case "CSDL_SCHOOL_ROSTER":
      return {
        label: "Danh sách Học sinh CSDL (có cột Lớp)",
        description:
          "Bảng danh sách học sinh xuất từ CSDL theo lớp/toàn trường. Dùng để tạo lớp hàng loạt và chuẩn hóa Mã Bộ GD&ĐT, Ngày sinh, Giới tính.",
      };
    case "PEM_LEGACY_EXCEL":
      return {
        label: "Mẫu Excel PEM cũ (4 cột TX)",
        description:
          "Bảng điểm theo định dạng PEM trước đây (4 cột TX, không có cấu trúc NPOI CSDL). Đọc vào PEM bình thường nhưng chưa thể bơm nạp ngược trực tiếp lên CSDL.",
      };
    case "CUSTOM_CLASS_EXCEL":
      return hasGradeColumns
        ? {
            label: "Bảng điểm Excel tự tạo của giáo viên",
            description:
              "Có cột Họ và tên và cột điểm nên PEM vẫn đọc được để nhập điểm vào hệ thống, nhưng thiếu cấu trúc/mẫu gốc CSDL để nạp ngược trực tiếp.",
          }
        : {
            label: "Danh sách học sinh 1 lớp",
            description:
              "Danh sách học sinh chưa có cột điểm (chỉ dùng để đồng bộ/chuẩn hóa danh sách lớp).",
          };
    default:
      return {
        label: "Không nhận diện được cấu trúc",
        description:
          "Không tìm thấy cột 'Họ và tên' hoặc dữ liệu hợp lệ trong file Excel.",
      };
  }
}

export async function inspectCsdlExcelFile(
  buffer: ArrayBuffer | Uint8Array,
  fileName: string,
  options?: {
    expectedSubject?: string;
    expectedGradeMode?: GradeMode;
    minTxRequired?: number;
  }
): Promise<CsdlWorkbookInspection> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const fileContainer = detectFileContainer(bytes);

  let isNpoiGenerated = false;
  let generatorLabel = "";
  let creator = "";

  const sheetXmlLookup = new Map<
    string,
    { xmlPath: string; sheetId: string; xmlContent: string }
  >();

  if (fileContainer === "xlsx") {
    try {
      const zip = await JSZip.loadAsync(bytes);

      for (const propPath of ["docProps/custom2.xml", "docProps/custom.xml"]) {
        const f = zip.file(propPath);
        if (!f) continue;
        const xml = await f.async("string");
        const genMatch = xml.match(
          /name="Generator"[\s\S]*?<[^>]*:lpwstr>([^<]*)<\/[^>]*:lpwstr>/i
        );
        const verMatch = xml.match(
          /name="Generator Version"[\s\S]*?<[^>]*:lpwstr>([^<]*)<\/[^>]*:lpwstr>/i
        );
        if (genMatch && genMatch[1]) {
          const genName = decodeXmlEntities(genMatch[1].trim());
          const ver = verMatch?.[1] ? decodeXmlEntities(verMatch[1].trim()) : "";
          generatorLabel = ver ? `${genName} ${ver}` : genName;
          if (genName.toUpperCase().includes("NPOI")) {
            isNpoiGenerated = true;
          }
          break;
        }
      }

      const coreFile = zip.file("docProps/core.xml");
      if (coreFile) {
        const coreXml = await coreFile.async("string");
        const creatorMatch = coreXml.match(/<dc:creator>([^<]*)<\/dc:creator>/i);
        if (creatorMatch?.[1]) {
          creator = decodeXmlEntities(creatorMatch[1].trim());
        }
      }

      const wbFile = zip.file("xl/workbook.xml");
      const relsFile = zip.file("xl/_rels/workbook.xml.rels");
      if (wbFile && relsFile) {
        const wbXml = await wbFile.async("string");
        const relsXml = await relsFile.async("string");

        const relTargetById = new Map<string, string>();
        const relTags = relsXml.match(/<Relationship\b[^>]*>/g) || [];
        for (const rt of relTags) {
          const id = parseXmlAttr(rt, "Id");
          const target = parseXmlAttr(rt, "Target");
          if (id && target) {
            const cleanTarget = target.replace(/^\/+/, "");
            const fullPath = cleanTarget.startsWith("xl/")
              ? cleanTarget
              : `xl/${cleanTarget}`;
            relTargetById.set(id, fullPath);
          }
        }

        const sheetTags = wbXml.match(/<(?:[a-zA-Z0-9_]+:)?sheet\b[^>]*>/g) || [];
        for (const st of sheetTags) {
          const name = parseXmlAttr(st, "name");
          const sheetId = parseXmlAttr(st, "sheetId");
          const rId = parseXmlAttr(st, "r:id") || parseXmlAttr(st, "id");
          const xmlPath = relTargetById.get(rId);
          if (name && xmlPath) {
            const wsFile = zip.file(xmlPath);
            if (wsFile) {
              const xmlContent = await wsFile.async("string");
              sheetXmlLookup.set(name, { xmlPath, sheetId, xmlContent });
            }
          }
        }
      }
    } catch (zipErr) {
      console.warn("inspectCsdlExcelFile ZIP inspect warning:", zipErr);
    }
  }

  let parsedSheets: ParsedCsdlSheet[] = [];
  if (fileContainer === "xlsx" || fileContainer === "xls") {
    try {
      parsedSheets = parseCsdlExcelWorkbook(bytes, fileName);
    } catch (parseErr) {
      console.warn("inspectCsdlExcelFile parse warning:", parseErr);
    }
  }

  const sheets: CsdlSheetInspection[] = parsedSheets.map((sheet) => {
    const xmlMeta = sheetXmlLookup.get(sheet.sheetName);
    const xmlDetails = xmlMeta
      ? parseSheetOoxmlDetails(xmlMeta.xmlContent, sheet)
      : {
          hiddenCols: [] as number[],
          scoreCellStorage: "empty" as const,
          hasFormulaAverages: false,
        };

    const validMoetCodeCount = sheet.students.filter((st) =>
      isOfficialMoetCode(st.studentCode)
    ).length;
    const validMoetRatio =
      sheet.students.length > 0 ? validMoetCodeCount / sheet.students.length : 0;

    const codeCounts = new Map<string, number>();
    sheet.students.forEach((st) => {
      const code = normalizeMoetCode(st.studentCode);
      if (!code) return;
      codeCounts.set(code, (codeCounts.get(code) || 0) + 1);
    });
    const duplicateCodes: string[] = [];
    codeCounts.forEach((cnt, code) => {
      if (cnt > 1) duplicateCodes.push(code);
    });

    const minTxReq = options?.minTxRequired ?? 2;
    const effectiveMode = options?.expectedGradeMode ?? sheet.detectedGradeMode;
    let completeRowsCount = 0;
    sheet.students.forEach((st) => {
      const res = computeSemesterResult(st, effectiveMode, minTxReq);
      if (res.isComplete) completeRowsCount++;
    });

    const colMap = sheet.columnMap;
    const has2RowSubHeader = colMap.subHeaderRow !== null;

    let formatKind: ExcelFormatKind = "UNKNOWN";
    if (!sheet.hasGradeColumns) {
      if (
        sheet.hasClassColumn ||
        (parsedSheets.length > 1 && validMoetRatio >= 0.4)
      ) {
        formatKind = "CSDL_SCHOOL_ROSTER";
      } else {
        formatKind = "CUSTOM_CLASS_EXCEL";
      }
    } else if (
      (isNpoiGenerated &&
        colMap.codeCol >= 0 &&
        (colMap.hk1Col >= 0 || colMap.hk2Col >= 0 || colMap.cnCol >= 0)) ||
      (has2RowSubHeader &&
        colMap.codeCol >= 0 &&
        colMap.txCols.length >= 4 &&
        colMap.gkCol >= 0 &&
        colMap.ckCol >= 0 &&
        (colMap.hk1Col >= 0 || colMap.hk2Col >= 0))
    ) {
      formatKind = "CSDL_NPOI_EXPORT";
    } else if (
      colMap.codeCol >= 0 &&
      (validMoetRatio >= 0.5 || isNpoiGenerated) &&
      colMap.txCols.length >= 2 &&
      colMap.gkCol >= 0 &&
      colMap.ckCol >= 0
    ) {
      formatKind = "CSDL_GRADE_IMPORT_TEMPLATE";
    } else if (
      !has2RowSubHeader &&
      colMap.txCols.length === 4 &&
      colMap.gkCol >= 0 &&
      colMap.ckCol >= 0 &&
      !isNpoiGenerated
    ) {
      formatKind = "PEM_LEGACY_EXCEL";
    } else {
      formatKind = "CUSTOM_CLASS_EXCEL";
    }

    const metaDesc = getFormatMeta(
      formatKind,
      generatorLabel,
      sheet.hasGradeColumns
    );

    const canImportToPem = sheet.students.length > 0;
    const isCsdlCompatibleLayout =
      formatKind === "CSDL_NPOI_EXPORT" ||
      formatKind === "CSDL_GRADE_IMPORT_TEMPLATE";

    let canInjectForCsdlRoundtrip = false;
    let roundtripStatus: CsdlRoundtripStatus = "NOT_COMPATIBLE";
    let roundtripReason = "";

    if (fileContainer !== "xlsx") {
      roundtripReason =
        "File ở định dạng .xls cũ (hoặc không phải .xlsx), không thể chỉnh sửa XML để nạp ngược giữ nguyên mẫu. Hãy lưu lại dưới dạng .xlsx hoặc tải file mẫu trực tiếp từ CSDL.";
    } else if (!xmlMeta) {
      roundtripReason =
        "Không tìm thấy XML sheet tương ứng trong gói .xlsx để bơm điểm.";
    } else if (!sheet.hasGradeColumns) {
      roundtripReason =
        "File chỉ có danh sách học sinh (chưa có cột ĐĐGtx, ĐĐGgk, ĐĐGck) nên không thể bơm điểm nạp ngược lên CSDL.";
    } else if (colMap.codeCol < 0) {
      roundtripReason =
        "Thiếu cột 'Mã định danh Bộ GD&ĐT'. CSDL bắt buộc khớp học sinh bằng mã định danh khi tải file điểm lên.";
    } else if (colMap.txCols.length < 2 || colMap.gkCol < 0 || colMap.ckCol < 0) {
      roundtripReason =
        "Thiếu cấu trúc cột chuẩn CSDL (tối thiểu ĐĐGtx 1–2, ĐĐGgk, ĐĐGck).";
    } else if (!isCsdlCompatibleLayout) {
      roundtripReason =
        "Đây là file tự tạo / mẫu PEM cũ không phải file mẫu tải từ CSDL. PEM đọc được để nhập điểm vào hệ thống, nhưng nếu tải file này lên CSDL Ngành có thể bị báo sai cấu trúc.";
    } else {
      canInjectForCsdlRoundtrip = true;
      const hasWarnings =
        validMoetCodeCount < sheet.students.length ||
        duplicateCodes.length > 0 ||
        sheet.invalidCells.length > 0;
      roundtripStatus = hasWarnings ? "NEEDS_FIX" : "READY";
      roundtripReason = hasWarnings
        ? "File đúng cấu trúc CSDL để bơm điểm, nhưng cần kiểm tra thêm một số cảnh báo về Mã Bộ GD&ĐT hoặc ô điểm."
        : "File đạt chuẩn cấu trúc CSDL (OOXML). Có thể bơm điểm từ PEM vào đúng file này để tải ngược lên CSDL.";
    }

    const checks: CsdlCheckItem[] = [];

    checks.push({
      id: "container",
      label: "Định dạng file Excel (.xlsx OOXML)",
      status: fileContainer === "xlsx" ? "pass" : "fail",
      detail:
        fileContainer === "xlsx"
          ? isNpoiGenerated
            ? `Đúng chuẩn .xlsx (${generatorLabel})`
            : "Đúng chuẩn .xlsx (OOXML)"
          : `Định dạng ${fileContainer.toUpperCase()} không hỗ trợ bơm điểm giữ nguyên mẫu`,
    });

    checks.push({
      id: "columns",
      label: "Cấu trúc cột điểm CSDL",
      status:
        isCsdlCompatibleLayout && sheet.hasGradeColumns
          ? "pass"
          : sheet.hasGradeColumns
          ? "warn"
          : "fail",
      detail: sheet.hasGradeColumns
        ? `Nhận diện ${colMap.txCols.length} cột TX${
            xmlDetails.hiddenCols.length > 0
              ? ` (đang ẩn ${xmlDetails.hiddenCols.length} cột)`
              : ""
          }, GK, CK${colMap.hk1Col >= 0 || colMap.hk2Col >= 0 ? ", ĐTBmhk" : ""}${
            colMap.cnCol >= 0 ? ", ĐTBmcn" : ""
          }`
        : "Chưa phát hiện các cột ĐĐGtx, ĐĐGgk, ĐĐGck",
    });

    checks.push({
      id: "moet-codes",
      label: "Mã định danh Bộ GD&ĐT (8–12 chữ số)",
      status:
        colMap.codeCol < 0
          ? "fail"
          : duplicateCodes.length > 0
          ? "fail"
          : validMoetCodeCount === sheet.students.length && sheet.students.length > 0
          ? "pass"
          : "warn",
      detail:
        colMap.codeCol < 0
          ? "Không có cột Mã định danh Bộ GD&ĐT"
          : `${validMoetCodeCount}/${sheet.students.length} HS có mã chuẩn${
              duplicateCodes.length > 0
                ? ` • Trùng mã: ${duplicateCodes.join(", ")}`
                : ""
            }`,
    });

    if (sheet.hasGradeColumns) {
      checks.push({
        id: "cells",
        label: "Tính hợp lệ ô điểm trong file",
        status: sheet.invalidCells.length === 0 ? "pass" : "warn",
        detail:
          sheet.invalidCells.length === 0
            ? `Tất cả ô điểm hợp lệ (${sheet.scoreCount} điểm đã nhập)`
            : `${sheet.invalidCells.length} ô sai định dạng/lỗi công thức`,
      });
    }

    if (options?.expectedSubject && sheet.subjectName) {
      const a = removeVietnameseTones(normalizeViNameForMatch(options.expectedSubject));
      const b = removeVietnameseTones(normalizeViNameForMatch(sheet.subjectName));
      const matchSubj = a && b && (a.includes(b) || b.includes(a));
      checks.push({
        id: "subject-match",
        label: "Đối chiếu môn học với PEM",
        status: matchSubj ? "pass" : "warn",
        detail: matchSubj
          ? `Khớp môn "${sheet.subjectName}"`
          : `Trong file ghi "${sheet.subjectName}", PEM đang mở "${options.expectedSubject}"`,
      });
    }

    return {
      sheet,
      xmlPath: xmlMeta?.xmlPath,
      sheetId: xmlMeta?.sheetId,
      hiddenCols: xmlDetails.hiddenCols,
      scoreCellStorage: xmlDetails.scoreCellStorage,
      hasFormulaAverages: xmlDetails.hasFormulaAverages,
      formatKind,
      formatLabel: metaDesc.label,
      formatDescription: metaDesc.description,
      canImportToPem,
      canInjectForCsdlRoundtrip,
      roundtripStatus,
      roundtripReason,
      checks,
      validMoetCodeCount,
      duplicateCodes,
      completeRowsCount,
    };
  });

  const primary = sheets[0];
  const overallRoundtripStatus: CsdlRoundtripStatus =
    sheets.length === 0
      ? "NOT_COMPATIBLE"
      : sheets.some((s) => s.roundtripStatus === "READY")
      ? "READY"
      : sheets.some((s) => s.roundtripStatus === "NEEDS_FIX")
      ? "NEEDS_FIX"
      : "NOT_COMPATIBLE";

  return {
    fileName,
    fileContainer,
    isNpoiGenerated,
    generatorLabel,
    creator,
    primaryFormatKind: primary?.formatKind || "UNKNOWN",
    primaryFormatLabel:
      primary?.formatLabel || "Không nhận diện được bảng dữ liệu hợp lệ",
    overallRoundtripStatus,
    sheets,
  };
}

/**
 * Bộ kiểm định chuẩn CSDL cho sổ điểm đang mở trên PEM trước khi xuất/nạp ngược.
 */
export function validatePemGradebookForCsdl(params: {
  students: StudentData[];
  gradesByStudentId: Record<string, GradeData | undefined>;
  semester: 1 | 2;
  gradeMode: GradeMode;
  minTxRequired: number;
}): PemGradebookValidationResult {
  const { students, gradesByStudentId, gradeMode, minTxRequired } = params;
  const issues: PemGradebookValidationIssue[] = [];

  let validMoetCodes = 0;
  let duplicateCodes = 0;
  let completeCount = 0;
  let incompleteCount = 0;
  let missingDobOrGender = 0;

  const seenCodeNames = new Map<string, string[]>();

  students.forEach((std) => {
    const code = normalizeMoetCode(std.studentCode);
    if (isOfficialMoetCode(code)) {
      validMoetCodes++;
    } else {
      issues.push({
        severity: "error",
        studentId: std.id,
        studentName: std.fullName,
        message: code
          ? `Mã HS "${code}" chưa phải Mã định danh Bộ GD&ĐT chuẩn (8–12 số)`
          : "Thiếu Mã định danh Bộ GD&ĐT",
      });
    }

    if (code) {
      const list = seenCodeNames.get(code) || [];
      list.push(std.fullName);
      seenCodeNames.set(code, list);
    }

    const dob = normalizeDobToVi(std.dob);
    const gender = normalizeGender(std.gender);
    if (!dob || !gender) {
      missingDobOrGender++;
    }

    const g = std.id ? gradesByStudentId[std.id] : undefined;
    const res = computeSemesterResult(g || {}, gradeMode, minTxRequired);
    if (res.isComplete) {
      completeCount++;
    } else {
      incompleteCount++;
      if (res.provisionalValue !== null || res.missingParts.length > 0) {
        issues.push({
          severity: "warning",
          studentId: std.id,
          studentName: std.fullName,
          message: `Chưa đủ điểm chốt HK${params.semester}: thiếu ${res.missingParts.join(", ")}`,
        });
      }
    }
  });

  seenCodeNames.forEach((names, code) => {
    if (names.length > 1) {
      duplicateCodes++;
      issues.push({
        severity: "error",
        studentName: names.join(", "),
        message: `Trùng Mã định danh "${code}" giữa ${names.length} học sinh`,
      });
    }
  });

  const checks: CsdlCheckItem[] = [
    {
      id: "moet",
      label: "Mã định danh Bộ GD&ĐT",
      status:
        duplicateCodes > 0 || validMoetCodes < students.length
          ? validMoetCodes === 0
            ? "fail"
            : "warn"
          : "pass",
      detail: `${validMoetCodes}/${students.length} HS có mã chuẩn${
        duplicateCodes > 0 ? ` • ${duplicateCodes} mã bị trùng` : ""
      }`,
    },
    {
      id: "completeness",
      label: `Đủ cột TT22 HK${params.semester} (tối thiểu ${minTxRequired} TX + GK + CK)`,
      status:
        students.length === 0
          ? "warn"
          : completeCount === students.length
          ? "pass"
          : completeCount > 0
          ? "warn"
          : "warn",
      detail: `${completeCount}/${students.length} HS đủ điều kiện chốt ĐTBmhk chính thức`,
    },
    {
      id: "bio",
      label: "Ngày sinh & Giới tính chuẩn CSDL",
      status: missingDobOrGender === 0 ? "pass" : "warn",
      detail:
        missingDobOrGender === 0
          ? "Đầy đủ 100% học sinh"
          : `${missingDobOrGender} HS còn thiếu Ngày sinh hoặc Giới tính`,
    },
  ];

  let status: CsdlRoundtripStatus = "READY";
  if (students.length === 0 || validMoetCodes === 0) {
    status = "NOT_COMPATIBLE";
  } else if (
    validMoetCodes < students.length ||
    duplicateCodes > 0 ||
    incompleteCount > 0 ||
    missingDobOrGender > 0
  ) {
    status = "NEEDS_FIX";
  }

  return {
    status,
    checks,
    issues,
    stats: {
      totalStudents: students.length,
      validMoetCodes,
      duplicateCodes,
      completeCount,
      incompleteCount,
      missingDobOrGender,
    },
  };
}
