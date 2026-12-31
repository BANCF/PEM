export type ClasshubGradeColumnKey =
  | "TX1"
  | "TX2"
  | "TX3"
  | "TX4"
  | "TX5"
  | "GK"
  | "CK";

export type ClasshubSubjectDictionary = Record<string, string[]>;

export const DEFAULT_CLASSHUB_SUBJECT_DICTIONARY: ClasshubSubjectDictionary = {
  "Toán": ["Toán", "Toan"],
  "Ngữ văn": ["Ngữ văn", "Văn", "Ngu van"],
  "Tiếng Anh": ["Tiếng Anh", "Anh", "English", "KT Anh"],
  "Khoa học tự nhiên": ["KHTN", "Khoa học tự nhiên", "KHTN Lý", "KHTN Hóa", "KHTN Sinh"],
  "Lịch sử và Địa lí": ["Lịch sử", "Địa lí", "Lịch sử - Địa lí", "Sử - Địa"],
  "GDCD": ["GDCD", "Giáo dục công dân"],
  "Tin học": ["Tin học", "Tin"],
  "Công nghệ": ["Công nghệ", "CN", "CN/STEM"],
  "GDTC": ["GDTC", "Thể dục", "Giáo dục thể chất"],
  "Nghệ thuật": ["Nghệ thuật", "Âm nhạc", "Mĩ thuật"],
  "HĐTN-HN": ["HĐTN", "HĐTN-HN", "CN/HĐTN"],
  "GDĐP": ["GDĐP", "Giáo dục địa phương"],
};

export interface ClasshubGradeSyncStudentRow {
  studentId: string;
  studentCode: string;
  fullName: string;
  dob?: string;
  scores: Partial<Record<ClasshubGradeColumnKey, string | number | null>>;
}

export interface ClasshubGradeSyncPayload {
  classId: string;
  className: string;
  subject: string;
  classhubSubjectKeywords?: string[];
  academicYear: string;
  semester: 1 | 2;
  columnsToSync: ClasshubGradeColumnKey[];
  autoSubmitForApproval?: boolean;
  rows: ClasshubGradeSyncStudentRow[];
}

export interface ClasshubGradeSyncValidationSummary {
  totalRows: number;
  columnCounts: Record<ClasshubGradeColumnKey, number>;
  totalScoreCount: number;
  duplicateNames: string[];
  missingMoetCodeCount: number;
  hasLinkedAccount: boolean;
  classhubStatus: string;
}
