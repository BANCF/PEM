import JSZip from "jszip";
import {
  inspectCsdlExcelFile,
  type ExcelFormatKind,
} from "./csdlExcelInspector";
import {
  namesMatchWithToneFallback,
  normalizeDobToVi,
  normalizeMoetCode,
  type ParsedCsdlStudentRow,
} from "./csdlGradeExcel";
import {
  computeSemesterResult,
  computeYearResultDetailed,
  type GradeCellValue,
  type GradeEntryFields,
  type GradeMode,
} from "./tt22GradeRules";

export interface CsdlTemplateInjectStudentInput {
  id?: string;
  studentCode: string;
  fullName: string;
  dob?: string;
  gender?: string;
  hk1?: GradeEntryFields & { average?: GradeCellValue; comment?: string };
  hk2?: GradeEntryFields & { average?: GradeCellValue; comment?: string };
}

export interface CsdlTemplateInjectPayload {
  sheetName?: string;
  semester: 1 | 2;
  gradeMode: GradeMode;
  minTxRequired: number;
  onlyOfficialAverage?: boolean;
  includeFormulas?: boolean;
  writeAverageColumns?: boolean;
  students: CsdlTemplateInjectStudentInput[];
}

export interface CsdlTemplateInjectResult {
  buffer: Buffer;
  summary: {
    formatKind: ExcelFormatKind;
    formatLabel: string;
    sheetName: string;
    totalTemplateRows: number;
    matchedRows: number;
    updatedCells: number;
    unmatchedTemplateNames: string[];
    unmatchedPemNames: string[];
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function escapeXml(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function decodeXml(s: string): string {
  return String(s)
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function zeroIdxToColLetters(colIdx: number): string {
  let n = colIdx + 1;
  let letters = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function colLettersToZeroIdx(letters: string): number {
  let num = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    num = num * 26 + (upper.charCodeAt(i) - 64);
  }
  return num - 1;
}

function parseAttr(attrs: string, name: string): string {
  const rx = new RegExp(`\\b${escapeRegExp(name)}\\s*=\\s*"([^"]*)"`);
  const m = attrs.match(rx);
  return m ? decodeXml(m[1]) : "";
}

function matchTemplateRowsToPem(
  templateRows: ParsedCsdlStudentRow[],
  pemStudents: CsdlTemplateInjectStudentInput[]
): {
  matchedByRowIdx: Map<number, CsdlTemplateInjectStudentInput>;
  unmatchedTemplateNames: string[];
  unmatchedPemNames: string[];
} {
  const matchedByRowIdx = new Map<number, CsdlTemplateInjectStudentInput>();
  const usedPemIndices = new Set<number>();

  // Tier 1: exact normalized MoET code 1-1
  const tByCode = new Map<string, number[]>();
  templateRows.forEach((r, idx) => {
    const code = normalizeMoetCode(r.studentCode);
    if (!code) return;
    const list = tByCode.get(code) || [];
    list.push(idx);
    tByCode.set(code, list);
  });

  const pByCode = new Map<string, number[]>();
  pemStudents.forEach((p, idx) => {
    const code = normalizeMoetCode(p.studentCode);
    if (!code) return;
    const list = pByCode.get(code) || [];
    list.push(idx);
    pByCode.set(code, list);
  });

  tByCode.forEach((tIndices, code) => {
    const pIndices = pByCode.get(code);
    if (tIndices.length === 1 && pIndices && pIndices.length === 1) {
      matchedByRowIdx.set(tIndices[0], pemStudents[pIndices[0]]);
      usedPemIndices.add(pIndices[0]);
    }
  });

  // Tier 2: Full name + DOB 1-1
  templateRows.forEach((r, tIdx) => {
    if (matchedByRowIdx.has(tIdx)) return;
    const tDob = normalizeDobToVi(r.dob);
    if (!tDob) return;

    const sameT = templateRows.filter(
      (other, oIdx) =>
        !matchedByRowIdx.has(oIdx) &&
        normalizeDobToVi(other.dob) === tDob &&
        namesMatchWithToneFallback(other.fullName, r.fullName)
    ).length;
    if (sameT !== 1) return;

    const cands = pemStudents
      .map((p, pIdx) => ({ p, pIdx }))
      .filter(
        ({ p, pIdx }) =>
          !usedPemIndices.has(pIdx) &&
          normalizeDobToVi(p.dob) === tDob &&
          namesMatchWithToneFallback(p.fullName, r.fullName)
      );
    if (cands.length === 1) {
      matchedByRowIdx.set(tIdx, cands[0].p);
      usedPemIndices.add(cands[0].pIdx);
    }
  });

  // Tier 3: Unique full name 1-1
  templateRows.forEach((r, tIdx) => {
    if (matchedByRowIdx.has(tIdx)) return;
    const sameT = templateRows.filter(
      (other, oIdx) =>
        !matchedByRowIdx.has(oIdx) &&
        namesMatchWithToneFallback(other.fullName, r.fullName)
    ).length;
    if (sameT !== 1) return;

    const cands = pemStudents
      .map((p, pIdx) => ({ p, pIdx }))
      .filter(
        ({ p, pIdx }) =>
          !usedPemIndices.has(pIdx) &&
          namesMatchWithToneFallback(p.fullName, r.fullName)
      );
    if (cands.length === 1) {
      matchedByRowIdx.set(tIdx, cands[0].p);
      usedPemIndices.add(cands[0].pIdx);
    }
  });

  const unmatchedTemplateNames = templateRows
    .filter((_, tIdx) => !matchedByRowIdx.has(tIdx))
    .map((r) => r.fullName);
  const unmatchedPemNames = pemStudents
    .filter((_, pIdx) => !usedPemIndices.has(pIdx))
    .map((p) => p.fullName);

  return {
    matchedByRowIdx,
    unmatchedTemplateNames,
    unmatchedPemNames,
  };
}

interface SharedStringContext {
  xml: string | null;
  prefix: string;
  entriesCount: number;
  uniqueCount: number;
  map: Map<string, number>;
  appended: string[];
}

function initSharedStringContext(sstXml: string | null): SharedStringContext {
  if (!sstXml) {
    return {
      xml: null,
      prefix: "",
      entriesCount: 0,
      uniqueCount: 0,
      map: new Map(),
      appended: [],
    };
  }

  const sstTagMatch = sstXml.match(/<([a-zA-Z0-9_]+:)?sst\b([^>]*)>/);
  const prefix = sstTagMatch?.[1] || "";
  const sstAttrs = sstTagMatch?.[2] || "";
  const pEsc = escapeRegExp(prefix);

  const siRegex = new RegExp(`<${pEsc}si\\b[^>]*>([\\s\\S]*?)<\\/${pEsc}si>`, "g");
  const tRegex = new RegExp(`<${pEsc}t\\b[^>]*>([\\s\\S]*?)<\\/${pEsc}t>`, "g");

  const map = new Map<string, number>();
  let idx = 0;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRegex.exec(sstXml)) !== null) {
    const inner = siMatch[1];
    let text = "";
    let tMatch: RegExpExecArray | null;
    tRegex.lastIndex = 0;
    while ((tMatch = tRegex.exec(inner)) !== null) {
      text += decodeXml(tMatch[1]);
    }
    if (!map.has(text)) {
      map.set(text, idx);
    }
    idx++;
  }

  const parsedCount = Number(parseAttr(sstAttrs, "count")) || idx;
  const parsedUnique = Number(parseAttr(sstAttrs, "uniqueCount")) || idx;

  return {
    xml: sstXml,
    prefix,
    entriesCount: Math.max(parsedCount, idx),
    uniqueCount: Math.max(parsedUnique, idx),
    map,
    appended: [],
  };
}

function getOrAddSharedString(ctx: SharedStringContext, value: string): number | null {
  if (ctx.xml === null) return null;
  const existing = ctx.map.get(value);
  if (existing !== undefined) return existing;

  const newIdx = ctx.uniqueCount + ctx.appended.length;
  ctx.map.set(value, newIdx);
  ctx.appended.push(value);
  return newIdx;
}

function finalizeSharedStringsXml(ctx: SharedStringContext): string | null {
  if (ctx.xml === null || ctx.appended.length === 0) return ctx.xml;
  const p = ctx.prefix;
  const pEsc = escapeRegExp(p);

  const siChunks = ctx.appended
    .map((val) => {
      const needsPreserve = /^\s|\s$|\n|\r/.test(val);
      const tOpen = needsPreserve ? `<${p}t xml:space="preserve">` : `<${p}t>`;
      return `<${p}si>${tOpen}${escapeXml(val)}</${p}t></${p}si>`;
    })
    .join("");

  const newCount = ctx.entriesCount + ctx.appended.length;
  const newUnique = ctx.uniqueCount + ctx.appended.length;

  let updated = ctx.xml.replace(
    new RegExp(`(<${pEsc}sst\\b[^>]*?)\\bcount="\\d+"`),
    `$1count="${newCount}"`
  );
  updated = updated.replace(
    new RegExp(`(<${pEsc}sst\\b[^>]*?)\\buniqueCount="\\d+"`),
    `$1uniqueCount="${newUnique}"`
  );
  updated = updated.replace(
    new RegExp(`</${pEsc}sst>`),
    `${siChunks}</${p}sst>`
  );
  return updated;
}

function unhideWorksheetColumns(
  wsXml: string,
  wsPrefix: string,
  zeroBasedColsToUnhide: Set<number>
): string {
  if (zeroBasedColsToUnhide.size === 0) return wsXml;
  const pEsc = escapeRegExp(wsPrefix);
  const colRegex = new RegExp(`<${pEsc}col\\b([^>]*?)\\s*\\/?>`, "g");

  return wsXml.replace(colRegex, (fullTag, attrs) => {
    const hiddenAttr = parseAttr(attrs, "hidden");
    if (hiddenAttr !== "1" && hiddenAttr !== "true") {
      return fullTag;
    }

    const minC = Number(parseAttr(attrs, "min"));
    const maxC = Number(parseAttr(attrs, "max"));
    if (!Number.isFinite(minC) || !Number.isFinite(maxC) || minC < 1 || maxC < minC) {
      return fullTag;
    }

    let touchesRange = false;
    zeroBasedColsToUnhide.forEach((z) => {
      const c1 = z + 1;
      if (c1 >= minC && c1 <= maxC) touchesRange = true;
    });
    if (!touchesRange) return fullTag;

    const cleanAttrsWithoutMinMaxHidden = attrs
      .replace(/\s*\bmin="[^"]*"/g, "")
      .replace(/\s*\bmax="[^"]*"/g, "")
      .replace(/\s*\bhidden="[^"]*"/g, "")
      .trim();

    const runs: Array<{ min: number; max: number; hidden: boolean }> = [];
    for (let c = minC; c <= maxC; c++) {
      const shouldHide = !zeroBasedColsToUnhide.has(c - 1);
      const last = runs[runs.length - 1];
      if (last && last.hidden === shouldHide && last.max === c - 1) {
        last.max = c;
      } else {
        runs.push({ min: c, max: c, hidden: shouldHide });
      }
    }

    return runs
      .map((run) => {
        const extra = cleanAttrsWithoutMinMaxHidden
          ? ` ${cleanAttrsWithoutMinMaxHidden}`
          : "";
        const hiddenStr = run.hidden ? ' hidden="1"' : "";
        return `<${wsPrefix}col min="${run.min}" max="${run.max}"${extra}${hiddenStr} />`;
      })
      .join("");
  });
}

function formatGradeForXmlString(val: GradeCellValue | string | undefined): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "number") return Number.isFinite(val) ? String(val) : "";
  return String(val).trim();
}

function buildInjectedCellXml(params: {
  wsPrefix: string;
  ref: string;
  styleAttr: string;
  existingInner: string;
  value: GradeCellValue | string | undefined;
  scoreCellStorage: "sharedString" | "numeric" | "empty";
  formulaText?: string;
  sst: SharedStringContext;
  forceStringStorage?: boolean;
}): { xml: string; usedFormula: boolean } {
  const {
    wsPrefix,
    ref,
    styleAttr,
    existingInner,
    value,
    scoreCellStorage,
    formulaText,
    sst,
    forceStringStorage,
  } = params;

  const strVal = formatGradeForXmlString(value);
  const existingFormulaMatch = existingInner.match(
    new RegExp(
      `<${escapeRegExp(wsPrefix)}f\\b[^>]*(?:\\/>|>[\\s\\S]*?<\\/${escapeRegExp(wsPrefix)}f>)`
    )
  );

  // Giữ nguyên công thức có sẵn nếu template dùng công thức hoặc chèn công thức mới
  if (formulaText || existingFormulaMatch) {
    const fXml = existingFormulaMatch
      ? existingFormulaMatch[0]
      : `<${wsPrefix}f>${escapeXml(formulaText!)}</${wsPrefix}f>`;
    let cachedV = "";
    if (typeof value === "number" && Number.isFinite(value)) {
      cachedV = `<${wsPrefix}v>${value}</${wsPrefix}v>`;
      return {
        xml: `<${wsPrefix}c r="${ref}"${styleAttr}>${fXml}${cachedV}</${wsPrefix}c>`,
        usedFormula: true,
      };
    }
    if (strVal) {
      cachedV = `<${wsPrefix}v>${escapeXml(strVal)}</${wsPrefix}v>`;
      return {
        xml: `<${wsPrefix}c r="${ref}"${styleAttr} t="str">${fXml}${cachedV}</${wsPrefix}c>`,
        usedFormula: true,
      };
    }
    return {
      xml: `<${wsPrefix}c r="${ref}"${styleAttr}>${fXml}</${wsPrefix}c>`,
      usedFormula: true,
    };
  }

  const preferSharedString =
    forceStringStorage ||
    scoreCellStorage === "sharedString" ||
    typeof value === "string";

  if (!strVal) {
    if (scoreCellStorage === "sharedString") {
      return {
        xml: `<${wsPrefix}c r="${ref}"${styleAttr} t="s" />`,
        usedFormula: false,
      };
    }
    return {
      xml: `<${wsPrefix}c r="${ref}"${styleAttr} />`,
      usedFormula: false,
    };
  }

  if (preferSharedString) {
    const sstIdx = getOrAddSharedString(sst, strVal);
    if (sstIdx !== null) {
      return {
        xml: `<${wsPrefix}c r="${ref}"${styleAttr} t="s"><${wsPrefix}v>${sstIdx}</${wsPrefix}v></${wsPrefix}c>`,
        usedFormula: false,
      };
    }
    return {
      xml: `<${wsPrefix}c r="${ref}"${styleAttr} t="inlineStr"><${wsPrefix}is><${wsPrefix}t>${escapeXml(
        strVal
      )}</${wsPrefix}t></${wsPrefix}is></${wsPrefix}c>`,
      usedFormula: false,
    };
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return {
      xml: `<${wsPrefix}c r="${ref}"${styleAttr}><${wsPrefix}v>${value}</${wsPrefix}v></${wsPrefix}c>`,
      usedFormula: false,
    };
  }

  // Numeric string or text fallback
  const numVal = Number(strVal.replace(",", "."));
  if (Number.isFinite(numVal) && /^\d+(\.\d+)?$/.test(strVal.replace(",", "."))) {
    return {
      xml: `<${wsPrefix}c r="${ref}"${styleAttr}><${wsPrefix}v>${numVal}</${wsPrefix}v></${wsPrefix}c>`,
      usedFormula: false,
    };
  }

  const sstIdx = getOrAddSharedString(sst, strVal);
  if (sstIdx !== null) {
    return {
      xml: `<${wsPrefix}c r="${ref}"${styleAttr} t="s"><${wsPrefix}v>${sstIdx}</${wsPrefix}v></${wsPrefix}c>`,
      usedFormula: false,
    };
  }
  return {
    xml: `<${wsPrefix}c r="${ref}"${styleAttr} t="inlineStr"><${wsPrefix}is><${wsPrefix}t>${escapeXml(
      strVal
    )}</${wsPrefix}t></${wsPrefix}is></${wsPrefix}c>`,
    usedFormula: false,
  };
}

function buildRangeFormulaFromCols(
  txCols: number[],
  gkCol: number,
  ckCol: number,
  hk1Col: number,
  hk2Col: number,
  excelRowNum: number,
  targetAvgKind: "sem" | "year",
  mode: GradeMode,
  minTx: number
): string | undefined {
  const r = excelRowNum;
  if (targetAvgKind === "sem") {
    if (txCols.length === 0 || gkCol < 0 || ckCol < 0) return undefined;
    const txFirst = `${zeroIdxToColLetters(txCols[0])}${r}`;
    const txLast = `${zeroIdxToColLetters(txCols[txCols.length - 1])}${r}`;
    const gkRef = `${zeroIdxToColLetters(gkCol)}${r}`;
    const ckRef = `${zeroIdxToColLetters(ckCol)}${r}`;

    if (mode === "comment") {
      return `IF(COUNTA(${txFirst}:${ckRef})=0,"",IF(COUNTIF(${txFirst}:${ckRef},"M")=COUNTA(${txFirst}:${ckRef}),"M",IF(AND(COUNTA(${txFirst}:${txLast})>=${minTx},${gkRef}<>"",${ckRef}<>""),IF(COUNTIF(${txFirst}:${ckRef},"CĐ")>0,"CĐ","Đ"),"")))`;
    }
    return `IF(AND(COUNT(${txFirst}:${txLast})>=${minTx},ISNUMBER(${gkRef}),ISNUMBER(${ckRef})),ROUND((SUM(${txFirst}:${txLast})+${gkRef}*2+${ckRef}*3)/(COUNT(${txFirst}:${txLast})+5),1),"")`;
  }

  if (hk1Col < 0 || hk2Col < 0) return undefined;
  const mRef = `${zeroIdxToColLetters(hk1Col)}${r}`;
  const nRef = `${zeroIdxToColLetters(hk2Col)}${r}`;
  if (mode === "comment") {
    return `IF(${nRef}<>"",${nRef},"")`;
  }
  return `IF(AND(ISNUMBER(${mRef}),ISNUMBER(${nRef})),ROUND((${mRef}+${nRef}*2)/3,1),"")`;
}

/**
 * Bơm điểm từ PEM trực tiếp vào XML của file mẫu tải từ CSDL (.xlsx),
 * giữ nguyên 100% metadata NPOI, sheetId, tiêu đề, định dạng, công thức/vùng in.
 */
export async function injectGradesIntoCsdlTemplate(
  templateBuffer: Buffer,
  fileName: string,
  payload: CsdlTemplateInjectPayload
): Promise<CsdlTemplateInjectResult> {
  const inspection = await inspectCsdlExcelFile(templateBuffer, fileName, {
    expectedGradeMode: payload.gradeMode,
    minTxRequired: payload.minTxRequired,
  });

  if (inspection.fileContainer !== "xlsx") {
    throw new Error(
      "File mẫu phải ở định dạng .xlsx (OOXML). Định dạng .xls cũ không hỗ trợ bơm dữ liệu giữ nguyên cấu trúc."
    );
  }

  const targetInspection = payload.sheetName
    ? inspection.sheets.find((s) => s.sheet.sheetName === payload.sheetName) ||
      inspection.sheets[0]
    : inspection.sheets[0];

  if (!targetInspection || !targetInspection.xmlPath) {
    throw new Error(
      "Không tìm thấy bảng điểm hợp lệ trong file Excel để bơm dữ liệu."
    );
  }

  if (!targetInspection.canInjectForCsdlRoundtrip) {
    throw new Error(
      targetInspection.roundtripReason ||
        "File này chưa đúng cấu trúc mẫu CSDL để bơm điểm nạp ngược."
    );
  }

  const zip = await JSZip.loadAsync(templateBuffer);
  const wsFile = zip.file(targetInspection.xmlPath);
  if (!wsFile) {
    throw new Error(
      `Không đọc được XML sheet (${targetInspection.xmlPath}) trong file mẫu.`
    );
  }

  let wsXml = await wsFile.async("string");
  const rootMatch = wsXml.match(/<([a-zA-Z0-9_]+:)?worksheet\b/);
  const wsPrefix = rootMatch?.[1] || "";
  const pEsc = escapeRegExp(wsPrefix);

  const sstFile = zip.file("xl/sharedStrings.xml");
  const sstXml = sstFile ? await sstFile.async("string") : null;
  const sst = initSharedStringContext(sstXml);

  const colMap = targetInspection.sheet.columnMap;
  const { matchedByRowIdx, unmatchedTemplateNames, unmatchedPemNames } =
    matchTemplateRowsToPem(targetInspection.sheet.students, payload.students);

  const onlyOfficial = payload.onlyOfficialAverage !== false;
  const writeAvgCols = payload.writeAverageColumns !== false;
  const includeFormulas = Boolean(payload.includeFormulas);

  let matchedRows = 0;
  let updatedCells = 0;
  let touchedFormula = false;
  let maxInjectedTxCount = 0;

  matchedByRowIdx.forEach((pemStudent, tIdx) => {
    const templateRow = targetInspection.sheet.students[tIdx];
    const rowIndex = templateRow.rowIndex;

    const rowRegex = new RegExp(
      `<${pEsc}row\\b([^>]*\\br="${rowIndex}"[^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${pEsc}row>)`
    );
    const rowMatch = wsXml.match(rowRegex);
    if (!rowMatch) return;

    const rowAttrs = rowMatch[1];
    const rowBody = rowMatch[2] || "";

    // Parse all existing cells in this row
    const cellsByCol = new Map<
      number,
      { rawXml: string; styleAttr: string; inner: string }
    >();
    let fallbackStyleAttr = "";

    const cellRegex = new RegExp(
      `<${pEsc}c\\b([^>]*)(?:\\/>|>([\\s\\S]*?)<\\/${pEsc}c>)`,
      "g"
    );
    let cMatch: RegExpExecArray | null;
    while ((cMatch = cellRegex.exec(rowBody)) !== null) {
      const cAttrs = cMatch[1];
      const cInner = cMatch[2] || "";
      const ref = parseAttr(cAttrs, "r");
      const lettersM = ref.match(/^([A-Z]+)\d+$/i);
      if (!lettersM) continue;
      const colIdx = colLettersToZeroIdx(lettersM[1]);
      const sVal = parseAttr(cAttrs, "s");
      const styleAttr = sVal ? ` s="${escapeXml(sVal)}"` : "";
      if (
        !fallbackStyleAttr &&
        styleAttr &&
        (colMap.txCols.includes(colIdx) ||
          colIdx === colMap.gkCol ||
          colIdx === colMap.ckCol)
      ) {
        fallbackStyleAttr = styleAttr;
      }
      cellsByCol.set(colIdx, { rawXml: cMatch[0], styleAttr, inner: cInner });
    }

    const activeSemData =
      payload.semester === 1 ? pemStudent.hk1 : pemStudent.hk2;
    const hk1Data = pemStudent.hk1;
    const hk2Data = pemStudent.hk2;

    const updates: Array<{
      colIdx: number;
      value: GradeCellValue | string | undefined;
      formulaText?: string;
      forceStringStorage?: boolean;
    }> = [];

    const txFields: Array<keyof GradeEntryFields> = [
      "tx1",
      "tx2",
      "tx3",
      "tx4",
      "tx5",
    ];
    colMap.txCols.slice(0, 5).forEach((colIdx, txIdx) => {
      const field = txFields[txIdx];
      const v = activeSemData?.[field] ?? null;
      if (v !== null && v !== undefined && String(v).trim() !== "") {
        maxInjectedTxCount = Math.max(maxInjectedTxCount, txIdx + 1);
      }
      updates.push({ colIdx, value: v });
    });

    if (colMap.gkCol >= 0) {
      updates.push({ colIdx: colMap.gkCol, value: activeSemData?.gk ?? null });
    }
    if (colMap.ckCol >= 0) {
      updates.push({ colIdx: colMap.ckCol, value: activeSemData?.ck ?? null });
    }

    if (writeAvgCols) {
      const hasAnyComp = (g?: GradeEntryFields) =>
        Boolean(
          g &&
            [g.tx1, g.tx2, g.tx3, g.tx4, g.tx5, g.gk, g.ck].some(
              (v) => v !== null && v !== undefined && String(v).trim() !== ""
            )
        );

      const hk1HasComp = hasAnyComp(hk1Data);
      const hk2HasComp = hasAnyComp(hk2Data);
      const hk1Res = computeSemesterResult(
        hk1Data || {},
        payload.gradeMode,
        payload.minTxRequired
      );
      const hk2Res = computeSemesterResult(
        hk2Data || {},
        payload.gradeMode,
        payload.minTxRequired
      );

      const hk1Val = hk1HasComp
        ? onlyOfficial
          ? hk1Res.officialValue
          : hk1Res.value
        : hk1Data?.average ?? null;
      const hk2Val = hk2HasComp
        ? onlyOfficial
          ? hk2Res.officialValue
          : hk2Res.value
        : hk2Data?.average ?? null;

      const cnRes = computeYearResultDetailed(
        hk1HasComp && onlyOfficial ? hk1Res : hk1Val,
        hk2HasComp && onlyOfficial ? hk2Res : hk2Val,
        payload.gradeMode
      );
      const cnVal = onlyOfficial ? cnRes.officialValue : cnRes.value;

      if (colMap.hk1Col >= 0) {
        const wantsFormula = includeFormulas && payload.semester === 1;
        updates.push({
          colIdx: colMap.hk1Col,
          value: hk1Val,
          formulaText: wantsFormula
            ? buildRangeFormulaFromCols(
                colMap.txCols,
                colMap.gkCol,
                colMap.ckCol,
                colMap.hk1Col,
                colMap.hk2Col,
                rowIndex,
                "sem",
                payload.gradeMode,
                payload.minTxRequired
              )
            : undefined,
        });
      }

      if (colMap.hk2Col >= 0) {
        const wantsFormula = includeFormulas && payload.semester === 2;
        updates.push({
          colIdx: colMap.hk2Col,
          value: hk2Val,
          formulaText: wantsFormula
            ? buildRangeFormulaFromCols(
                colMap.txCols,
                colMap.gkCol,
                colMap.ckCol,
                colMap.hk1Col,
                colMap.hk2Col,
                rowIndex,
                "sem",
                payload.gradeMode,
                payload.minTxRequired
              )
            : undefined,
        });
      }

      if (colMap.cnCol >= 0) {
        const wantsFormula =
          includeFormulas &&
          (payload.semester === 2 || (hk1Val !== null && hk2Val !== null));
        updates.push({
          colIdx: colMap.cnCol,
          value: cnVal,
          formulaText: wantsFormula
            ? buildRangeFormulaFromCols(
                colMap.txCols,
                colMap.gkCol,
                colMap.ckCol,
                colMap.hk1Col,
                colMap.hk2Col,
                rowIndex,
                "year",
                payload.gradeMode,
                payload.minTxRequired
              )
            : undefined,
        });
      }
    }

    if (colMap.commentCol >= 0) {
      updates.push({
        colIdx: colMap.commentCol,
        value: activeSemData?.comment || "",
        forceStringStorage: true,
      });
    }

    updates.forEach((upd) => {
      if (upd.colIdx < 0) return;
      const existing = cellsByCol.get(upd.colIdx);
      const ref = `${zeroIdxToColLetters(upd.colIdx)}${rowIndex}`;
      const styleAttr = existing?.styleAttr || fallbackStyleAttr;

      const built = buildInjectedCellXml({
        wsPrefix,
        ref,
        styleAttr,
        existingInner: existing?.inner || "",
        value: upd.value,
        scoreCellStorage: targetInspection.scoreCellStorage,
        formulaText: upd.formulaText,
        sst,
        forceStringStorage: upd.forceStringStorage,
      });

      if (built.usedFormula) touchedFormula = true;
      cellsByCol.set(upd.colIdx, {
        rawXml: built.xml,
        styleAttr,
        inner: "",
      });
      updatedCells++;
    });

    const sortedCols = Array.from(cellsByCol.keys()).sort((a, b) => a - b);
    const rebuiltCells = sortedCols
      .map((cIdx) => cellsByCol.get(cIdx)!.rawXml)
      .join("");
    const rebuiltRow = `<${wsPrefix}row${rowAttrs}>${rebuiltCells}</${wsPrefix}row>`;

    wsXml = wsXml.replace(rowMatch[0], rebuiltRow);
    matchedRows++;
  });

  // Tự bỏ ẩn các cột ĐĐGtx đang bị hidden nếu dữ liệu PEM có dùng tới (VD: TX3..TX5)
  const unhideCols = new Set<number>();
  for (let i = 0; i < Math.min(maxInjectedTxCount, colMap.txCols.length); i++) {
    const colIdx = colMap.txCols[i];
    if (targetInspection.hiddenCols.includes(colIdx)) {
      unhideCols.add(colIdx);
    }
  }
  if (unhideCols.size > 0) {
    wsXml = unhideWorksheetColumns(wsXml, wsPrefix, unhideCols);
  }

  zip.file(targetInspection.xmlPath, wsXml);

  const finalizedSst = finalizeSharedStringsXml(sst);
  if (finalizedSst && sstFile) {
    zip.file("xl/sharedStrings.xml", finalizedSst);
  }

  if (touchedFormula) {
    if (zip.file("xl/calcChain.xml")) {
      zip.remove("xl/calcChain.xml");
    }
    const wbFile = zip.file("xl/workbook.xml");
    if (wbFile) {
      let wbXml = await wbFile.async("string");
      if (/\bfullCalcOnLoad="/.test(wbXml)) {
        wbXml = wbXml.replace(/\bfullCalcOnLoad="0"/g, 'fullCalcOnLoad="1"');
      } else {
        wbXml = wbXml.replace(
          /<([a-zA-Z0-9_]+:)?calcPr\b/,
          '<$1calcPr fullCalcOnLoad="1"'
        );
      }
      zip.file("xl/workbook.xml", wbXml);
    }
  }

  const outBuf = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
  });

  return {
    buffer: outBuf,
    summary: {
      formatKind: targetInspection.formatKind,
      formatLabel: targetInspection.formatLabel,
      sheetName: targetInspection.sheet.sheetName,
      totalTemplateRows: targetInspection.sheet.students.length,
      matchedRows,
      updatedCells,
      unmatchedTemplateNames,
      unmatchedPemNames,
    },
  };
}
