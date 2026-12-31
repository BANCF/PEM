import ExcelJS from "exceljs";
import {
  computeSemesterResult,
  computeYearResult,
  detectSubjectGradeMode,
  getRecommendedTxCount,
  type GradeCellValue,
  type GradeMode,
  type TT22AcademicLevel,
} from "./tt22GradeRules";

export interface CsdlGradebookRowExport {
  studentCode: string;
  fullName: string;
  dob?: string;
  gender?: string;
  tx1?: GradeCellValue;
  tx2?: GradeCellValue;
  tx3?: GradeCellValue;
  tx4?: GradeCellValue;
  tx5?: GradeCellValue;
  gk?: GradeCellValue;
  ck?: GradeCellValue;
  hk1Avg?: GradeCellValue;
  hk2Avg?: GradeCellValue;
  cnAvg?: GradeCellValue;
  comment?: string;
}

export interface CsdlGradebookSheetExport {
  sheetName?: string;
  governingBody?: string;
  schoolName?: string;
  className: string;
  subject: string;
  teacherName: string;
  academicYear: string;
  semester: 1 | 2;
  gradeMode?: GradeMode;
  minTxRequired?: number;
  onlyOfficialAverage?: boolean;
  includeFormulas?: boolean;
  includeCommentCol?: boolean;
  hideUnusedTxCols?: boolean;
  visibleTxCount?: number;
  isTemplate?: boolean;
  rows: CsdlGradebookRowExport[];
}

export interface CsdlGradebookExportRequest {
  type: "gradebook";
  fileName?: string;
  sheets: CsdlGradebookSheetExport[];
}

export interface HomeroomSummaryRowExport {
  studentCode: string;
  fullName: string;
  dob?: string;
  gender?: string;
  subjectValues: Record<string, GradeCellValue>;
  scoreAvg: number | null;
  tt22Level: TT22AcademicLevel;
}

export interface HomeroomSummaryExportRequest {
  type: "homeroom-summary";
  governingBody?: string;
  schoolName?: string;
  className: string;
  academicYear: string;
  periodLabel: string;
  teacherName?: string;
  subjects: string[];
  rows: HomeroomSummaryRowExport[];
}

const FONT_NAME = "Times New Roman";
const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FF000000" } },
  left: { style: "thin", color: { argb: "FF000000" } },
  bottom: { style: "thin", color: { argb: "FF000000" } },
  right: { style: "thin", color: { argb: "FF000000" } },
};

function sanitizeSheetName(raw: string, usedNames: Set<string>): string {
  const cleaned = String(raw || "BangDiem")
    .replace(/[:\\/?*\[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const base = cleaned.slice(0, 31) || "BangDiem";
  let candidate = base;
  let suffix = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    const tag = ` (${suffix})`;
    candidate = `${base.slice(0, Math.max(1, 31 - tag.length))}${tag}`;
    suffix++;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function toExcelCellValue(val: GradeCellValue | undefined): string | number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === "number") {
    return Number.isFinite(val) ? val : null;
  }
  const s = String(val).trim();
  return s || null;
}

function buildSemesterAverageFormula(
  excelRowNum: number,
  mode: GradeMode,
  minTx: number
): string {
  const r = excelRowNum;
  if (mode === "comment") {
    return `IF(COUNTA(F${r}:L${r})=0,"",IF(COUNTIF(F${r}:L${r},"M")=COUNTA(F${r}:L${r}),"M",IF(AND(COUNTA(F${r}:J${r})>=${minTx},K${r}<>"",L${r}<>""),IF(COUNTIF(F${r}:L${r},"CĐ")>0,"CĐ","Đ"),"")))`;
  }
  return `IF(AND(COUNT(F${r}:J${r})>=${minTx},ISNUMBER(K${r}),ISNUMBER(L${r})),ROUND((SUM(F${r}:J${r})+K${r}*2+L${r}*3)/(COUNT(F${r}:J${r})+5),1),"")`;
}

function buildYearAverageFormula(excelRowNum: number, mode: GradeMode): string {
  const r = excelRowNum;
  if (mode === "comment") {
    return `IF(N${r}<>"",N${r},"")`;
  }
  return `IF(AND(ISNUMBER(M${r}),ISNUMBER(N${r})),ROUND((M${r}+N${r}*2)/3,1),"")`;
}

function hasAnyComponentGrade(rowData: CsdlGradebookRowExport): boolean {
  return [
    rowData.tx1,
    rowData.tx2,
    rowData.tx3,
    rowData.tx4,
    rowData.tx5,
    rowData.gk,
    rowData.ck,
  ].some((v) => v !== null && v !== undefined && String(v).trim() !== "");
}

export async function buildCsdlGradebookWorkbook(
  payload: CsdlGradebookExportRequest
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "PEM - Pascal Education Manager";
  workbook.created = new Date();

  const usedNames = new Set<string>();
  const sheets = payload.sheets && payload.sheets.length > 0 ? payload.sheets : [];
  if (sheets.some((s) => !s.isTemplate && s.includeFormulas !== false)) {
    workbook.calcProperties.fullCalcOnLoad = true;
  }

  for (const sheetReq of sheets) {
    const rawSheetName =
      sheetReq.sheetName || `${sheetReq.className} ${sheetReq.subject}`;
    const ws = workbook.addWorksheet(sanitizeSheetName(rawSheetName, usedNames), {
      views: [{ state: "frozen", ySplit: 8 }],
      pageSetup: {
        paperSize: 9, // A4
        orientation: "landscape",
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        margins: {
          left: 0.35,
          right: 0.35,
          top: 0.4,
          bottom: 0.4,
          header: 0.2,
          footer: 0.2,
        },
      },
    });

    const includeComment = Boolean(sheetReq.includeCommentCol);
    const totalCols = includeComment ? 16 : 15;
    const lastColLetter = includeComment ? "P" : "O";

    // Header 5 dòng theo đúng mẫu filemau_xuat_diem_c23_tt58_sua_doi.xlsx
    ws.mergeCells("A1:D1");
    ws.getCell("A1").value = sheetReq.governingBody || "UBND PHƯỜNG NGHĨA ĐÔ";
    ws.getCell("A1").font = { name: FONT_NAME, size: 11 };
    ws.getCell("A1").alignment = { horizontal: "center", vertical: "middle" };

    ws.mergeCells("A2:D2");
    ws.getCell("A2").value = sheetReq.schoolName || "TRƯỜNG TH - THCS PASCAL";
    ws.getCell("A2").font = { name: FONT_NAME, size: 11, bold: true };
    ws.getCell("A2").alignment = { horizontal: "center", vertical: "middle" };

    ws.mergeCells(`A3:${lastColLetter}3`);
    ws.getCell("A3").value = "BẢNG ĐIỂM HỌC KỲ";
    ws.getCell("A3").font = { name: FONT_NAME, size: 14, bold: true };
    ws.getCell("A3").alignment = { horizontal: "center", vertical: "middle" };
    ws.getRow(3).height = 24;

    ws.mergeCells(`A4:${lastColLetter}4`);
    ws.getCell("A4").value = `Năm học: ${sheetReq.academicYear} - Học kỳ: ${
      sheetReq.semester === 2 ? "II" : "I"
    }`;
    ws.getCell("A4").font = { name: FONT_NAME, size: 11 };
    ws.getCell("A4").alignment = { horizontal: "center", vertical: "middle" };

    ws.mergeCells(`A5:${lastColLetter}5`);
    const gvPart = sheetReq.teacherName ? ` - GV: ${sheetReq.teacherName}` : "";
    ws.getCell("A5").value = `Môn học: ${String(
      sheetReq.subject || ""
    ).toUpperCase()} - Lớp: ${sheetReq.className}${gvPart}`;
    ws.getCell("A5").font = { name: FONT_NAME, size: 11 };
    ws.getCell("A5").alignment = { horizontal: "center", vertical: "middle" };

    ws.getRow(6).height = 8;

    // 2 dòng Header bảng điểm (Row 7 & Row 8)
    ws.mergeCells("A7:A8");
    ws.getCell("A7").value = "STT";

    ws.mergeCells("B7:B8");
    ws.getCell("B7").value = "Mã định danh\nBộ GD&ĐT";

    ws.mergeCells("C7:C8");
    ws.getCell("C7").value = "Họ và tên";

    ws.mergeCells("D7:D8");
    ws.getCell("D7").value = "Ngày sinh";

    ws.mergeCells("E7:E8");
    ws.getCell("E7").value = "Giới\ntính";

    ws.mergeCells("F7:J7");
    ws.getCell("F7").value = "ĐĐGtx";
    ws.getCell("F8").value = 1;
    ws.getCell("G8").value = 2;
    ws.getCell("H8").value = 3;
    ws.getCell("I8").value = 4;
    ws.getCell("J8").value = 5;

    ws.mergeCells("K7:K8");
    ws.getCell("K7").value = "ĐĐGgk";

    ws.mergeCells("L7:L8");
    ws.getCell("L7").value = "ĐĐGck";

    ws.mergeCells("M7:M8");
    ws.getCell("M7").value = "ĐTBmhk1";

    ws.mergeCells("N7:N8");
    ws.getCell("N7").value = "ĐTBmhk2";

    ws.mergeCells("O7:O8");
    ws.getCell("O7").value = "ĐTBmcn";

    if (includeComment) {
      ws.mergeCells("P7:P8");
      ws.getCell("P7").value = "Nhận xét của GVBM";
    }

    ws.getRow(7).height = 24;
    ws.getRow(8).height = 20;

    for (let r = 7; r <= 8; r++) {
      for (let c = 1; c <= totalCols; c++) {
        const cell = ws.getCell(r, c);
        cell.font = { name: FONT_NAME, size: 11, bold: true };
        cell.alignment = {
          horizontal: "center",
          vertical: "middle",
          wrapText: true,
        };
        cell.border = THIN_BORDER;
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FFF8FAFC" },
        };
      }
    }

    // Dữ liệu học sinh từ Row 9
    let maxTxUsed = 0;
    const rows = sheetReq.rows || [];
    const mode = sheetReq.gradeMode || detectSubjectGradeMode(sheetReq.subject);
    const minTx = sheetReq.minTxRequired ?? getRecommendedTxCount(sheetReq.subject);
    const onlyOfficial = sheetReq.onlyOfficialAverage !== false;
    const useFormulas = !sheetReq.isTemplate && sheetReq.includeFormulas !== false;

    rows.forEach((rowData, idx) => {
      const excelRowNum = 9 + idx;
      const row = ws.getRow(excelRowNum);
      row.height = 20;

      const txVals = [
        rowData.tx1,
        rowData.tx2,
        rowData.tx3,
        rowData.tx4,
        rowData.tx5,
      ];
      txVals.forEach((val, txIdx) => {
        if (val !== null && val !== undefined && String(val).trim() !== "") {
          maxTxUsed = Math.max(maxTxUsed, txIdx + 1);
        }
      });

      row.getCell(1).value = idx + 1;

      const codeCell = row.getCell(2);
      codeCell.value = String(rowData.studentCode || "");
      codeCell.numFmt = "@";

      row.getCell(3).value = String(rowData.fullName || "");

      const dobCell = row.getCell(4);
      dobCell.value = String(rowData.dob || "");
      dobCell.numFmt = "@";

      row.getCell(5).value = String(rowData.gender || "");

      row.getCell(6).value = sheetReq.isTemplate ? null : toExcelCellValue(rowData.tx1);
      row.getCell(7).value = sheetReq.isTemplate ? null : toExcelCellValue(rowData.tx2);
      row.getCell(8).value = sheetReq.isTemplate ? null : toExcelCellValue(rowData.tx3);
      row.getCell(9).value = sheetReq.isTemplate ? null : toExcelCellValue(rowData.tx4);
      row.getCell(10).value = sheetReq.isTemplate ? null : toExcelCellValue(rowData.tx5);
      row.getCell(11).value = sheetReq.isTemplate ? null : toExcelCellValue(rowData.gk);
      row.getCell(12).value = sheetReq.isTemplate ? null : toExcelCellValue(rowData.ck);

      const curComp = computeSemesterResult(rowData, mode, minTx);
      const hasComp = hasAnyComponentGrade(rowData);
      const curOutVal = hasComp
        ? onlyOfficial
          ? curComp.officialValue
          : curComp.value
        : sheetReq.semester === 1
        ? rowData.hk1Avg ?? null
        : rowData.hk2Avg ?? null;

      const hk1Out: GradeCellValue =
        sheetReq.semester === 1 ? curOutVal : rowData.hk1Avg ?? null;
      const hk2Out: GradeCellValue =
        sheetReq.semester === 2 ? curOutVal : rowData.hk2Avg ?? null;
      const cnOut: GradeCellValue =
        rowData.cnAvg !== undefined && rowData.cnAvg !== null && !hasComp
          ? rowData.cnAvg
          : computeYearResult(hk1Out, hk2Out, mode);

      if (sheetReq.isTemplate) {
        row.getCell(13).value = null;
        row.getCell(14).value = null;
        row.getCell(15).value = null;
      } else {
        const hk1Excel = toExcelCellValue(hk1Out);
        const hk2Excel = toExcelCellValue(hk2Out);
        const cnExcel = toExcelCellValue(cnOut);

        if (useFormulas && sheetReq.semester === 1) {
          row.getCell(13).value = {
            formula: buildSemesterAverageFormula(excelRowNum, mode, minTx),
            result: hk1Excel === null ? "" : hk1Excel,
          };
        } else {
          row.getCell(13).value = hk1Excel;
        }

        if (useFormulas && sheetReq.semester === 2) {
          row.getCell(14).value = {
            formula: buildSemesterAverageFormula(excelRowNum, mode, minTx),
            result: hk2Excel === null ? "" : hk2Excel,
          };
        } else {
          row.getCell(14).value = hk2Excel;
        }

        if (useFormulas && (sheetReq.semester === 2 || (hk1Out !== null && hk2Out !== null))) {
          row.getCell(15).value = {
            formula: buildYearAverageFormula(excelRowNum, mode),
            result: cnExcel === null ? "" : cnExcel,
          };
        } else {
          row.getCell(15).value = cnExcel;
        }
      }

      if (includeComment) {
        row.getCell(16).value = sheetReq.isTemplate ? "" : String(rowData.comment || "");
      }

      for (let c = 1; c <= totalCols; c++) {
        const cell = row.getCell(c);
        cell.font = {
          name: FONT_NAME,
          size: 11,
          bold: c === 13 || c === 14 || c === 15,
        };
        cell.border = THIN_BORDER;
        cell.alignment = {
          horizontal: c === 3 || c === 16 ? "left" : "center",
          vertical: "middle",
          wrapText: c === 16,
        };
      }
    });

    // Độ rộng cột
    const colWidths = [5.5, 16, 26, 13, 9, 6.5, 6.5, 6.5, 6.5, 6.5, 9, 9, 10, 10, 10];
    if (includeComment) colWidths.push(28);
    colWidths.forEach((w, i) => {
      ws.getColumn(i + 1).width = w;
    });

    // Ẩn cột TX trống phía sau (vẫn giữ cấu trúc cột F..J & K..O chuẩn CSDL)
    if (sheetReq.hideUnusedTxCols) {
      const keepCount = Math.min(
        5,
        Math.max(2, sheetReq.visibleTxCount ?? 2, maxTxUsed)
      );
      for (let txIdx = keepCount + 1; txIdx <= 5; txIdx++) {
        ws.getColumn(5 + txIdx).hidden = true;
      }
    }

    // Footer chữ ký
    const footerRow = 9 + rows.length + 2;
    ws.mergeCells(`L${footerRow}:M${footerRow}`);
    ws.getCell(`L${footerRow}`).value = "Người lập biểu";
    ws.getCell(`L${footerRow}`).font = { name: FONT_NAME, size: 11, bold: true };
    ws.getCell(`L${footerRow}`).alignment = { horizontal: "center", vertical: "middle" };

    ws.mergeCells(`L${footerRow + 1}:M${footerRow + 1}`);
    ws.getCell(`L${footerRow + 1}`).value = "(Ký và ghi rõ họ tên)";
    ws.getCell(`L${footerRow + 1}`).font = { name: FONT_NAME, size: 11, italic: true };
    ws.getCell(`L${footerRow + 1}`).alignment = { horizontal: "center", vertical: "middle" };

    if (sheetReq.teacherName) {
      ws.mergeCells(`L${footerRow + 5}:M${footerRow + 5}`);
      ws.getCell(`L${footerRow + 5}`).value = sheetReq.teacherName;
      ws.getCell(`L${footerRow + 5}`).font = { name: FONT_NAME, size: 11, bold: true };
      ws.getCell(`L${footerRow + 5}`).alignment = { horizontal: "center", vertical: "middle" };
    }

    ws.pageSetup.printTitlesRow = "7:8";
  }

  const arrBuf = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrBuf);
}

export async function buildHomeroomSummaryWorkbook(
  payload: HomeroomSummaryExportRequest
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "PEM - Pascal Education Manager";
  workbook.created = new Date();

  const usedNames = new Set<string>();
  const ws = workbook.addWorksheet(
    sanitizeSheetName(`TongHop_${payload.className}`, usedNames),
    {
      views: [{ state: "frozen", xSplit: 3, ySplit: 7 }],
      pageSetup: {
        paperSize: 9,
        orientation: "landscape",
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
      },
    }
  );

  const subjects = payload.subjects || [];
  const totalCols = 5 + subjects.length + 2; // STT, MaHS, HoTen, NgaySinh, GioiTinh, ...subjects, DTB, XepLoai
  const lastColLetter = ws.getColumn(totalCols).letter;

  ws.mergeCells("A1:D1");
  ws.getCell("A1").value = payload.governingBody || "UBND PHƯỜNG NGHĨA ĐÔ";
  ws.getCell("A1").font = { name: FONT_NAME, size: 11 };
  ws.getCell("A1").alignment = { horizontal: "center", vertical: "middle" };

  ws.mergeCells("A2:D2");
  ws.getCell("A2").value = payload.schoolName || "TRƯỜNG TH - THCS PASCAL";
  ws.getCell("A2").font = { name: FONT_NAME, size: 11, bold: true };
  ws.getCell("A2").alignment = { horizontal: "center", vertical: "middle" };

  ws.mergeCells(`A3:${lastColLetter}3`);
  ws.getCell("A3").value = `BẢNG TỔNG HỢP KẾT QUẢ HỌC TẬP LỚP ${payload.className}`;
  ws.getCell("A3").font = { name: FONT_NAME, size: 14, bold: true };
  ws.getCell("A3").alignment = { horizontal: "center", vertical: "middle" };
  ws.getRow(3).height = 24;

  ws.mergeCells(`A4:${lastColLetter}4`);
  ws.getCell("A4").value = `Năm học: ${payload.academicYear} - Kỳ: ${payload.periodLabel}${
    payload.teacherName ? ` - GVCN: ${payload.teacherName}` : ""
  }`;
  ws.getCell("A4").font = { name: FONT_NAME, size: 11 };
  ws.getCell("A4").alignment = { horizontal: "center", vertical: "middle" };

  ws.getRow(5).height = 8;

  const headers = [
    "STT",
    "Mã định danh Bộ GD&ĐT",
    "Họ và tên",
    "Ngày sinh",
    "Giới tính",
    ...subjects,
    "ĐTB các môn",
    "Kết quả học tập (TT22)",
  ];
  const headerRow = ws.getRow(6);
  headerRow.height = 28;
  headers.forEach((h, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = h;
    cell.font = { name: FONT_NAME, size: 11, bold: true };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.border = THIN_BORDER;
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFEFF6FF" },
    };
  });

  const levelCounts: Record<TT22AcademicLevel, number> = {
    "Tốt": 0,
    "Khá": 0,
    "Đạt": 0,
    "Chưa đạt": 0,
    "Chưa đủ điểm": 0,
  };

  payload.rows.forEach((r, idx) => {
    levelCounts[r.tt22Level] = (levelCounts[r.tt22Level] || 0) + 1;
    const row = ws.getRow(7 + idx);
    row.height = 20;

    row.getCell(1).value = idx + 1;
    const codeCell = row.getCell(2);
    codeCell.value = String(r.studentCode || "");
    codeCell.numFmt = "@";

    row.getCell(3).value = String(r.fullName || "");
    const dobCell = row.getCell(4);
    dobCell.value = String(r.dob || "");
    dobCell.numFmt = "@";
    row.getCell(5).value = String(r.gender || "");

    subjects.forEach((subj, sIdx) => {
      row.getCell(6 + sIdx).value = toExcelCellValue(r.subjectValues?.[subj]);
    });

    row.getCell(6 + subjects.length).value =
      r.scoreAvg !== null && r.scoreAvg !== undefined ? r.scoreAvg : null;
    row.getCell(7 + subjects.length).value = r.tt22Level;

    for (let c = 1; c <= totalCols; c++) {
      const cell = row.getCell(c);
      cell.font = {
        name: FONT_NAME,
        size: 11,
        bold: c >= 6 + subjects.length,
      };
      cell.border = THIN_BORDER;
      cell.alignment = {
        horizontal: c === 3 ? "left" : "center",
        vertical: "middle",
      };
    }
  });

  // Thống kê cuối bảng
  const statStart = 7 + payload.rows.length + 2;
  ws.getCell(statStart, 2).value = `Thống kê xếp loại (Tổng: ${payload.rows.length} HS):`;
  ws.getCell(statStart, 2).font = { name: FONT_NAME, size: 11, bold: true };
  ws.getCell(
    statStart + 1,
    2
  ).value = `Tốt: ${levelCounts["Tốt"]} | Khá: ${levelCounts["Khá"]} | Đạt: ${levelCounts["Đạt"]} | Chưa đạt: ${levelCounts["Chưa đạt"]} | Chưa đủ điểm: ${levelCounts["Chưa đủ điểm"]}`;
  ws.getCell(statStart + 1, 2).font = { name: FONT_NAME, size: 11 };

  ws.getColumn(1).width = 5.5;
  ws.getColumn(2).width = 16;
  ws.getColumn(3).width = 25;
  ws.getColumn(4).width = 13;
  ws.getColumn(5).width = 10;
  for (let i = 0; i < subjects.length; i++) {
    ws.getColumn(6 + i).width = Math.max(10, Math.min(18, subjects[i].length + 2));
  }
  ws.getColumn(6 + subjects.length).width = 12;
  ws.getColumn(7 + subjects.length).width = 18;
  ws.pageSetup.printTitlesRow = "6:6";

  const arrBuf = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrBuf);
}
