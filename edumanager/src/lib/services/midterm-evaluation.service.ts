import {
  collection,
  doc,
  getDocs,
  setDoc,
  query,
  where,
  serverTimestamp,
} from "firebase/firestore";
import { db } from "@/lib/firebase/client";
import { GradeData } from "@/lib/services/grade.service";
import { isNumericGrade } from "@/lib/services/tt22GradeRules";

export interface SubjectScore {
  tx1?: number | string | null;
  tx2?: number | string | null;
  gk?: number | string | null;
  evaluation?: string; // "Đạt" | "Chưa đạt" cho môn nhận xét
  comment?: string;
}

export interface MidtermEvaluationData {
  id?: string;
  classId: string;
  studentId: string;
  academicYear: string;
  semester: number; // 1: Giữa HK1 (GHKI), 2: Giữa HK2 (GHKII)
  generalComment: string; // Nhận xét chung của GVCN
  subjects: Record<string, SubjectScore>; // key: subject id (toan, van, anh, khtn, ...)
  createdAt?: any;
  updatedAt?: any;
}

export interface MidtermSubjectConfig {
  id: string;
  name: string;
  isEvaluationOnly: boolean;
  hasComment: boolean;
  aliases: string[];
}

export const MIDTERM_SUBJECTS: MidtermSubjectConfig[] = [
  {
    id: "toan",
    name: "Toán",
    isEvaluationOnly: false,
    hasComment: true,
    aliases: ["toán", "toan", "math"],
  },
  {
    id: "van",
    name: "Ngữ Văn",
    isEvaluationOnly: false,
    hasComment: true,
    aliases: ["ngữ văn", "ngu van", "văn", "van", "literature"],
  },
  {
    id: "anh",
    name: "Tiếng Anh",
    isEvaluationOnly: false,
    hasComment: true,
    aliases: ["tiếng anh", "tieng anh", "anh", "english"],
  },
  {
    id: "khtn",
    name: "Khoa học tự nhiên",
    isEvaluationOnly: false,
    hasComment: false,
    aliases: [
      "khoa học tự nhiên",
      "khtn",
      "vật lý",
      "hóa học",
      "sinh học",
      "vat ly",
      "hoa hoc",
      "sinh hoc",
    ],
  },
  {
    id: "lsdl",
    name: "Lịch sử - Địa Lý",
    isEvaluationOnly: false,
    hasComment: false,
    aliases: [
      "lịch sử - địa lý",
      "lịch sử - địa lí",
      "lịch sử và địa lí",
      "lịch sử",
      "địa lý",
      "lich su",
      "dia ly",
    ],
  },
  {
    id: "gdcd",
    name: "GDCD",
    isEvaluationOnly: false,
    hasComment: false,
    aliases: ["gdcd", "giáo dục công dân", "giao duc cong dan"],
  },
  {
    id: "congnghe",
    name: "Công nghệ",
    isEvaluationOnly: false,
    hasComment: false,
    aliases: ["công nghệ", "cong nghe"],
  },
  {
    id: "tinhoc",
    name: "Tin học",
    isEvaluationOnly: false,
    hasComment: false,
    aliases: ["tin học", "tin hoc"],
  },
  {
    id: "nghethuat_theduc",
    name: "Âm nhạc - Mĩ thuật - Thể dục",
    isEvaluationOnly: true,
    hasComment: false,
    aliases: [
      "âm nhạc - mĩ thuật - thể dục",
      "thể dục",
      "nghệ thuật",
      "âm nhạc",
      "mĩ thuật",
      "mỹ thuật",
      "gdqp",
      "giáo dục thể chất",
      "gdtc",
    ],
  },
];

const COLLECTION_NAME = "midterm_evaluations";

function deriveEvaluationTextFromGrade(grade: GradeData): string {
  const vals = [grade.tx1, grade.tx2, grade.tx3, grade.tx4, grade.tx5, grade.gk, grade.ck];
  if (vals.includes("CĐ")) return "Chưa đạt";
  if (vals.includes("Đ") || vals.includes("M")) return "Đạt";
  const hasScore = vals.some((v) => v !== null && v !== undefined && String(v) !== "");
  return hasScore ? "Đạt" : "";
}

function toNumericMidtermScore(val: unknown): number | null | undefined {
  if (val === undefined) return undefined;
  if (val === null || val === "") return null;
  if (isNumericGrade(val)) return val;
  if (typeof val === "string") {
    const n = Number(val.replace(",", "."));
    if (Number.isFinite(n) && n >= 0 && n <= 10) return n;
  }
  return null;
}

export const midtermEvaluationService = {
  /**
   * Lấy danh sách phiếu điểm giữa kỳ theo lớp, năm học và học kỳ (1: GHKI, 2: GHKII)
   */
  async getEvaluationsByClassAndSemester(
    classId: string,
    academicYear: string,
    semester: number = 1
  ): Promise<MidtermEvaluationData[]> {
    const q = query(
      collection(db, COLLECTION_NAME),
      where("classId", "==", classId),
      where("academicYear", "==", academicYear),
      where("semester", "==", semester)
    );
    const snapshot = await getDocs(q);
    return snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    })) as MidtermEvaluationData[];
  },

  /**
   * Lưu hàng loạt phiếu điểm giữa kỳ (Batch save)
   */
  async saveEvaluationsBatch(evaluations: MidtermEvaluationData[]): Promise<void> {
    const batchPromises = evaluations.map(async (ev) => {
      const safeYear = ev.academicYear.replace(/[^a-zA-Z0-9-]/g, "_");
      const docId = `${ev.classId}_${safeYear}_midterm${ev.semester || 1}_${ev.studentId}`;
      const docRef = doc(db, COLLECTION_NAME, docId);

      const payload: any = {
        ...ev,
        updatedAt: serverTimestamp(),
      };

      if (!ev.id) {
        payload.createdAt = serverTimestamp();
      }

      await setDoc(docRef, payload, { merge: true });
    });

    await Promise.all(batchPromises);
  },

  /**
   * Tìm subject config theo tên môn học (hoặc alias)
   */
  findSubjectConfig(subjectName: string): MidtermSubjectConfig | undefined {
    if (!subjectName) return undefined;
    const clean = subjectName.trim().toLowerCase();
    return MIDTERM_SUBJECTS.find(
      (s) =>
        s.id === clean ||
        s.name.toLowerCase() === clean ||
        s.aliases.some((a) => clean.includes(a) || a.includes(clean))
    );
  },

  /**
   * Đồng bộ điểm từ Sổ điểm (GradeData) sang Phiếu báo điểm giữa kỳ (MidtermEvaluationData)
   */
  async syncSubjectGradesToMidterm(
    classId: string,
    academicYear: string,
    semester: number,
    subjectName: string,
    grades: GradeData[]
  ): Promise<number> {
    const subjConfig = this.findSubjectConfig(subjectName);
    if (!subjConfig) {
      console.warn(
        `[syncSubjectGradesToMidterm] Không tìm thấy cấu hình môn học cho "${subjectName}"`
      );
      return 0;
    }

    const existingEvals = await this.getEvaluationsByClassAndSemester(
      classId,
      academicYear,
      semester
    );
    const evalMap: Record<string, MidtermEvaluationData> = {};
    existingEvals.forEach((e) => {
      evalMap[e.studentId] = e;
    });

    let updatedCount = 0;
    const toSave: MidtermEvaluationData[] = [];

    grades.forEach((grade) => {
      const studentId = grade.studentId;
      if (!studentId) return;

      let currentEval = evalMap[studentId];
      if (!currentEval) {
        const defaultSubjects: Record<string, SubjectScore> = {};
        MIDTERM_SUBJECTS.forEach((subj) => {
          defaultSubjects[subj.id] = {
            tx1: null,
            tx2: null,
            gk: null,
            evaluation: subj.isEvaluationOnly ? "Đạt" : "",
            comment: "",
          };
        });

        currentEval = {
          classId,
          studentId,
          academicYear,
          semester,
          generalComment: "",
          subjects: defaultSubjects,
        };
        evalMap[studentId] = currentEval;
      }

      const existingSubj = currentEval.subjects[subjConfig.id] || {
        tx1: null,
        tx2: null,
        gk: null,
        evaluation: subjConfig.isEvaluationOnly ? "Đạt" : "",
        comment: "",
      };

      if (subjConfig.isEvaluationOnly) {
        const derivedEval = deriveEvaluationTextFromGrade(grade);
        currentEval.subjects[subjConfig.id] = {
          ...existingSubj,
          evaluation: derivedEval || existingSubj.evaluation || "Đạt",
          comment: grade.comment || existingSubj.comment || "",
        };
      } else {
        const tx1 = toNumericMidtermScore(grade.tx1);
        const tx2 = toNumericMidtermScore(grade.tx2);
        const gk = toNumericMidtermScore(grade.gk);

        currentEval.subjects[subjConfig.id] = {
          ...existingSubj,
          tx1: tx1 !== undefined ? tx1 : existingSubj.tx1 ?? null,
          tx2: tx2 !== undefined ? tx2 : existingSubj.tx2 ?? null,
          gk: gk !== undefined ? gk : existingSubj.gk ?? null,
          comment:
            grade.comment !== undefined && grade.comment !== ""
              ? grade.comment
              : existingSubj.comment || "",
        };
      }

      toSave.push(currentEval);
      updatedCount++;
    });

    if (toSave.length > 0) {
      await this.saveEvaluationsBatch(toSave);
    }

    return updatedCount;
  },

  /**
   * Kết hợp dữ liệu Phiếu điểm giữa kỳ với dữ liệu Sổ điểm môn học.
   */
  mergeEvaluationsWithGrades(
    evaluations: Record<string, MidtermEvaluationData>,
    allGrades: GradeData[],
    semester: number
  ): Record<string, MidtermEvaluationData> {
    const merged = { ...evaluations };
    const semGrades = allGrades.filter((g) => g.semester === semester);

    semGrades.forEach((g) => {
      const studentId = g.studentId;
      if (!studentId || !merged[studentId]) return;

      const cfg = this.findSubjectConfig(g.subject);
      if (!cfg) return;

      const currentSubj = merged[studentId].subjects[cfg.id] || {
        tx1: null,
        tx2: null,
        gk: null,
        evaluation: cfg.isEvaluationOnly ? "Đạt" : "",
        comment: "",
      };

      if (cfg.isEvaluationOnly) {
        if (!currentSubj.evaluation) {
          currentSubj.evaluation = deriveEvaluationTextFromGrade(g) || "Đạt";
        }
        if (!currentSubj.comment && g.comment) {
          currentSubj.comment = g.comment;
        }
      } else {
        const tx1 = toNumericMidtermScore(g.tx1);
        const tx2 = toNumericMidtermScore(g.tx2);
        const gk = toNumericMidtermScore(g.gk);

        if (
          (currentSubj.tx1 === null || currentSubj.tx1 === undefined) &&
          tx1 !== null &&
          tx1 !== undefined
        ) {
          currentSubj.tx1 = tx1;
        }
        if (
          (currentSubj.tx2 === null || currentSubj.tx2 === undefined) &&
          tx2 !== null &&
          tx2 !== undefined
        ) {
          currentSubj.tx2 = tx2;
        }
        if (
          (currentSubj.gk === null || currentSubj.gk === undefined) &&
          gk !== null &&
          gk !== undefined
        ) {
          currentSubj.gk = gk;
        }
        if (!currentSubj.comment && g.comment) {
          currentSubj.comment = g.comment;
        }
      }

      merged[studentId].subjects[cfg.id] = currentSubj;
    });

    return merged;
  },
};
