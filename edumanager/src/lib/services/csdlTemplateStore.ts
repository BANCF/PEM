import type { ExcelFormatKind } from "./csdlExcelInspector";

export interface CsdlTemplateRecord {
  key: string;
  fileName: string;
  savedAt: string;
  formatKind: ExcelFormatKind;
  formatLabel: string;
  sheetName: string;
  studentCount: number;
  buffer: ArrayBuffer;
}

const DB_NAME = "pem_csdl_templates_v1";
const DB_VERSION = 1;
const STORE_NAME = "templates";

export function buildTemplateStorageKey(
  classId: string,
  subject: string,
  academicYear: string,
  semester: 1 | 2
): string {
  return [
    classId.trim(),
    subject.trim().toLowerCase(),
    academicYear.trim(),
    `HK${semester}`,
  ].join("__");
}

function openTemplateDb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || !("indexedDB" in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveCsdlTemplate(
  record: CsdlTemplateRecord
): Promise<void> {
  const db = await openTemplateDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    } finally {
      db.close();
    }
  });
}

export async function getCsdlTemplate(
  classId: string,
  subject: string,
  academicYear: string,
  semester: 1 | 2
): Promise<CsdlTemplateRecord | null> {
  const db = await openTemplateDb();
  if (!db) return null;
  const key = buildTemplateStorageKey(classId, subject, academicYear, semester);

  return new Promise<CsdlTemplateRecord | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        resolve((req.result as CsdlTemplateRecord | undefined) || null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    } finally {
      db.close();
    }
  });
}

export async function deleteCsdlTemplate(key: string): Promise<void> {
  const db = await openTemplateDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    } finally {
      db.close();
    }
  });
}
