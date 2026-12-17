
export type QuestionType = 'star' | 'slider' | 'text';

export interface Question {
  id: string;
  label: string;
  type: QuestionType;
}

export interface GlobalQuestion extends Question {
  category: 'facilitator' | 'process';
  isDefault: boolean;
}

export interface TrainingTheme {
  id: string;
  name: string;
  facilitatorQuestions: Question[];
  processQuestions: Question[];
}

export interface Contact {
  id: string;
  name: string;
  whatsapp: string;
  jobTitle?: string; // Jabatan
  unit?: string;     // Unit Kerja
  address?: string;  // Alamat
}

export interface Facilitator {
  id: string;
  name: string;
  subject: string;
  sessionDate: string;
  sessionStartTime?: string; // New: Waktu mulai sesi (HH:mm)
  whatsapp?: string; 
  isOpen?: boolean; 
  order?: number; 
  isHidden?: boolean; // Hide entire session
  hiddenQuestionIds?: string[]; // Hide specific questions for this session
  customLabels?: Record<string, string>; // Override question labels for this session { qId: "New Label" }
}

export interface ProcessDistributionCount {
  k: number;
  s: number;
  b: number;
  sb: number;
  total: number;
}

export interface FacilitatorSessionStats {
  name: string;
  subject: string;
  responseCount: number;
  questionSums: Record<string, number>;
  questionCounts: Record<string, number>;
  starSum: number;
  starCount: number;
  sliderSum: number;
  sliderCount: number;
  overallAverage: number;
}

export interface ProcessStats {
  responseCount: number;
  questionSums: Record<string, number>;
  questionCounts: Record<string, number>;
  distributions: Record<string, ProcessDistributionCount>;
  starSum: number;
  starCount: number;
  sliderSum: number;
  sliderCount: number;
}

export interface TrainingStats {
  version: number;
  updatedAt: number;
  totalResponses: number;
  grandAverage: number;
  answeredQuestionIds: string[];
  facilitatorSessions: Record<string, FacilitatorSessionStats>;
  process: ProcessStats;
}

export interface Training {
  id: string;
  accessCode: string; 
  title: string;
  description?: string; 
  startDate: string;
  endDate: string;
  processEvaluationDate: string;
  facilitators: Facilitator[];
  facilitatorQuestions: Question[];
  processQuestions: Question[];
  createdAt: number;
  
  // New Optional Information Fields
  learningMethod?: string; // Klasikal, Blended, Daring Learning
  location?: string;       // Malang, Surabaya, Madiun
  participantLimit?: number; // Batas maksimal responden
  allowManualInput?: boolean; // Izin input manual fasilitator oleh responden

  // Automation Features
  targets?: number[]; 
  reportedTargets?: Record<string, boolean>; 

  // Process Automation
  processOrganizer?: Contact; // Penanggung Jawab Penyelenggaraan
  processTargets?: number[]; // Multi-targets for process
  processTarget?: number; // Deprecated (Single target)
  processReported?: boolean; // Deprecated (Single flag)

  // Pre-aggregated Statistics
  stats?: TrainingStats;
}

export interface Response {
  id: string;
  trainingId: string;
  type: 'facilitator' | 'process';
  targetName?: string; 
  targetSubject?: string; 
  answers: Record<string, string | number>; 
  hiddenAnswers?: string[];
  timestamp: number;
}

export interface GuestEntry {
  id: string;
  name: string;
  institution: string;
  timestamp: number;
}

export interface AppSettings {
  waApiKey: string;
  waBaseUrl: string;
  waHeader: string;
  waFooter: string;
  defaultTrainingDescription?: string; 
  isGuestBookOpen?: boolean;
  
  // Security Settings
  adminPassword?: string;
  superAdminPassword?: string;
  deletePassword?: string;

  // Signature Settings (TTD)
  signatureTitle?: string;
  signatureName?: string;
  signatureNIP?: string;
}
