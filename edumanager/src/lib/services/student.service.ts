import {
  collection,
  doc,
  getDoc,
  getDocs,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  writeBatch,
  serverTimestamp,
} from "firebase/firestore";
import { db } from "@/lib/firebase/client";

export type StudentGender = "Nam" | "Nữ" | "";

export interface StudentData {
  id?: string;
  studentCode: string;
  fullName: string;
  classId: string;
  dob?: string;
  gender?: StudentGender;
  legacyStudentCode?: string;
  csdlSyncedAt?: string;
  csdlSyncedBy?: string;
  createdAt?: any;
  updatedAt?: any;
}

export interface StudentBatchSyncUpdate {
  id: string;
  data: Partial<Omit<StudentData, "id" | "createdAt" | "updatedAt">>;
}

export interface StudentBatchSyncCreate {
  studentCode: string;
  fullName: string;
  dob?: string;
  gender?: StudentGender;
}

const COLLECTION_NAME = "students";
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

export const studentService = {
  async getStudentsByClassId(classId: string): Promise<StudentData[]> {
    const q = query(
      collection(db, COLLECTION_NAME),
      where("classId", "==", classId)
    );
    const snapshot = await getDocs(q);
    const students = snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    })) as StudentData[];

    // Sort in memory to avoid requiring a composite index in Firestore
    return students.sort((a, b) => {
      const getParts = (name: string) => {
        const p = name.trim().split(" ");
        const firstName = p.pop() || "";
        const lastName = p.join(" ");
        return { firstName, lastName };
      };

      const partsA = getParts(a.fullName);
      const partsB = getParts(b.fullName);

      const fnCompare = partsA.firstName.localeCompare(partsB.firstName, "vi");
      if (fnCompare !== 0) return fnCompare;

      const lnCompare = partsA.lastName.localeCompare(partsB.lastName, "vi");
      if (lnCompare !== 0) return lnCompare;

      return (a.studentCode || "").localeCompare(b.studentCode || "");
    });
  },

  async getStudentById(id: string): Promise<StudentData | null> {
    const docRef = doc(db, COLLECTION_NAME, id);
    const snapshot = await getDoc(docRef);
    if (snapshot.exists()) {
      return { id: snapshot.id, ...snapshot.data() } as StudentData;
    }
    return null;
  },

  async createStudent(
    data: Omit<StudentData, "id" | "createdAt" | "updatedAt">
  ): Promise<string> {
    const payload = stripUndefinedFields({
      ...data,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const docRef = await addDoc(collection(db, COLLECTION_NAME), payload);
    return docRef.id;
  },

  async updateStudent(
    id: string,
    data: Partial<Omit<StudentData, "id" | "createdAt" | "updatedAt">>
  ): Promise<void> {
    const docRef = doc(db, COLLECTION_NAME, id);
    const payload = stripUndefinedFields({
      ...data,
      updatedAt: serverTimestamp(),
    });
    await updateDoc(docRef, payload);
  },

  async deleteStudent(id: string): Promise<void> {
    const docRef = doc(db, COLLECTION_NAME, id);
    await deleteDoc(docRef);
  },

  /**
   * Đồng bộ / chuẩn hóa hàng loạt học sinh theo file CSDL.
   * Luôn giữ nguyên Firestore doc.id khi update để bảo toàn toàn bộ điểm và phiếu đánh giá đã nhập.
   */
  async batchSyncStudentsFromCsdl(
    classId: string,
    params: {
      updates?: StudentBatchSyncUpdate[];
      creates?: StudentBatchSyncCreate[];
      deletes?: string[];
      syncedBy?: string;
    }
  ): Promise<{ updated: number; created: number; deleted: number }> {
    const updates = params.updates || [];
    const creates = params.creates || [];
    const deletes = params.deletes || [];
    const nowIso = new Date().toISOString();

    type Op =
      | { kind: "update"; id: string; data: Record<string, unknown> }
      | { kind: "create"; data: Record<string, unknown> }
      | { kind: "delete"; id: string };

    const ops: Op[] = [];

    updates.forEach((u) => {
      ops.push({
        kind: "update",
        id: u.id,
        data: stripUndefinedFields({
          ...u.data,
          csdlSyncedAt: nowIso,
          csdlSyncedBy: params.syncedBy,
          updatedAt: serverTimestamp(),
        }),
      });
    });

    creates.forEach((c) => {
      ops.push({
        kind: "create",
        data: stripUndefinedFields({
          classId,
          studentCode: c.studentCode,
          fullName: c.fullName,
          dob: c.dob || "",
          gender: c.gender || "",
          csdlSyncedAt: nowIso,
          csdlSyncedBy: params.syncedBy,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      });
    });

    deletes.forEach((id) => {
      ops.push({ kind: "delete", id });
    });

    for (let i = 0; i < ops.length; i += BATCH_CHUNK_SIZE) {
      const chunk = ops.slice(i, i + BATCH_CHUNK_SIZE);
      const batch = writeBatch(db);
      const colRef = collection(db, COLLECTION_NAME);

      chunk.forEach((op) => {
        if (op.kind === "update") {
          batch.update(doc(db, COLLECTION_NAME, op.id), op.data);
        } else if (op.kind === "create") {
          batch.set(doc(colRef), op.data);
        } else {
          batch.delete(doc(db, COLLECTION_NAME, op.id));
        }
      });

      await batch.commit();
    }

    return {
      updated: updates.length,
      created: creates.length,
      deleted: deletes.length,
    };
  },
};
