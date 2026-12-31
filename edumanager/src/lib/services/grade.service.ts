import {
  collection,
  doc,
  getDocs,
  query,
  where,
  writeBatch,
  serverTimestamp,
} from "firebase/firestore";
import { db } from "@/lib/firebase/client";
import type { GradeCellValue, GradeMode } from "./tt22GradeRules";

export interface GradeData {
  id?: string;
  studentId: string;
  classId: string;
  subject: string;
  academicYear: string;
  semester: number;
  gradeMode?: GradeMode;
  tx1?: GradeCellValue;
  tx2?: GradeCellValue;
  tx3?: GradeCellValue;
  tx4?: GradeCellValue;
  tx5?: GradeCellValue;
  gk?: GradeCellValue;
  ck?: GradeCellValue;
  average?: GradeCellValue;
  officialAverage?: GradeCellValue;
  isComplete?: boolean;
  comment?: string;
  classhubSyncedAt?: string;
  classhubSyncStatus?: "pending" | "synced" | "error";
  updatedAt?: unknown;
}

const COLLECTION_NAME = "grades";
const BATCH_CHUNK_SIZE = 400;

function stripUndefinedFields<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {};
  Object.keys(obj).forEach((key) => {
    if (obj[key] !== undefined) {
      out[key] = obj[key];
    }
  });
  return out as Partial<T>;
}

export const gradeService = {
  async getGrades(
    classId: string,
    subject: string,
    academicYear: string,
    semester: number
  ): Promise<GradeData[]> {
    const q = query(
      collection(db, COLLECTION_NAME),
      where("classId", "==", classId),
      where("subject", "==", subject),
      where("academicYear", "==", academicYear),
      where("semester", "==", semester)
    );
    const snapshot = await getDocs(q);
    return snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    })) as GradeData[];
  },

  async getAllSemesterGrades(
    classId: string,
    subject: string,
    academicYear: string
  ): Promise<GradeData[]> {
    const q = query(
      collection(db, COLLECTION_NAME),
      where("classId", "==", classId),
      where("subject", "==", subject),
      where("academicYear", "==", academicYear)
    );
    const snapshot = await getDocs(q);
    return snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    })) as GradeData[];
  },

  async getAllGradesForClass(
    classId: string,
    academicYear: string
  ): Promise<GradeData[]> {
    const q = query(
      collection(db, COLLECTION_NAME),
      where("classId", "==", classId),
      where("academicYear", "==", academicYear)
    );
    const snapshot = await getDocs(q);
    return snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    })) as GradeData[];
  },

  async saveGradesBatch(grades: GradeData[]): Promise<void> {
    if (!grades || grades.length === 0) return;
    const colRef = collection(db, COLLECTION_NAME);

    for (let i = 0; i < grades.length; i += BATCH_CHUNK_SIZE) {
      const chunk = grades.slice(i, i + BATCH_CHUNK_SIZE);
      const batch = writeBatch(db);

      chunk.forEach((grade) => {
        if (grade.id) {
          const docRef = doc(db, COLLECTION_NAME, grade.id);
          const dataToUpdate = stripUndefinedFields({
            ...grade,
            updatedAt: serverTimestamp(),
          });
          delete dataToUpdate.id;
          batch.update(docRef, dataToUpdate);
        } else {
          const docRef = doc(colRef);
          const dataToCreate = stripUndefinedFields({
            ...grade,
            updatedAt: serverTimestamp(),
          });
          delete dataToCreate.id;
          batch.set(docRef, dataToCreate);
        }
      });

      await batch.commit();
    }
  },
};
