import {
  Training,
  Response,
  GlobalQuestion,
  Contact,
  AppSettings,
  TrainingTheme,
  GuestEntry,
  Facilitator,
  TrainingStats,
  FacilitatorSessionStats,
  ProcessStats,
  QuestionType,
  ProcessDistributionCount,
} from '../types';
import { db } from './firebaseConfig';
import {
  collection,
  doc,
  getDocs,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  writeBatch,
  increment,
  arrayUnion,
  getCountFromServer,
  QueryDocumentSnapshot,
  DocumentData,
} from 'firebase/firestore';
import { v4 as uuidv4 } from 'uuid';

const RESPONDENT_HISTORY_KEY = 'simep_respondent_history_v1';
const DEFAULTS_INITIALIZED_KEY = 'simep_defaults_initialized_v1';

export const STATS_VERSION = 1;
export const COMMENTS_PAGE_SIZE = 15;

// --- CACHE KEYS FOR INSTANT LOCAL-FIRST LOADING (Metadata & Config Only) ---
const CACHE_KEYS = {
  TRAININGS: 'simep_cache_trainings_v2',
  TRAINING_PREFIX: 'simep_cache_training_v2_',
  SETTINGS: 'simep_cache_settings_v2',
  GLOBAL_QUESTIONS: 'simep_cache_gq_v2',
  THEMES: 'simep_cache_themes_v2',
  CONTACTS: 'simep_cache_contacts_v2',
  GUEST_ENTRIES: 'simep_cache_guest_v2',
};

// --- HELPER: SANITIZE FIRESTORE DATA ---
const sanitizeData = <T>(data: T): T => {
  return JSON.parse(JSON.stringify(data));
};

// --- HELPER: DETERMINISTIC FIRESTORE-SAFE KEY FOR FACILITATOR SESSIONS ---
// Avoids '.', '/', '[', ']', '*', '~' from academic titles like "Dr. Budi, M.Kes."
export const toSessionStatsKey = (name: string, subject: string): string => {
  const raw = `${name.trim().toLowerCase()}|${subject.trim().toLowerCase()}`;
  const bytes = new TextEncoder().encode(raw);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64url = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `s_${base64url}`;
};

// --- STATS ENGINE (PRE-AGGREGATION) ---

export const createEmptyProcessStats = (): ProcessStats => ({
  responseCount: 0,
  questionSums: {},
  questionCounts: {},
  distributions: {},
  starSum: 0,
  starCount: 0,
  sliderSum: 0,
  sliderCount: 0,
});

export const createEmptyTrainingStats = (): TrainingStats => ({
  version: STATS_VERSION,
  updatedAt: Date.now(),
  totalResponses: 0,
  grandAverage: 0,
  answeredQuestionIds: [],
  facilitatorSessions: {},
  process: createEmptyProcessStats(),
});

const inferNumericType = (
  qId: string,
  val: number,
  questions: { id: string; type: QuestionType }[]
): 'star' | 'slider' => {
  const found = questions.find((q) => q.id === qId);
  if (found && (found.type === 'star' || found.type === 'slider')) {
    return found.type;
  }
  return val > 5 ? 'slider' : 'star';
};

const updateDistributionCount = (
  dist: ProcessDistributionCount,
  val: number,
  type: 'star' | 'slider'
): void => {
  dist.total += 1;
  if (type === 'star') {
    if (val <= 1) dist.k += 1;
    else if (val <= 3) dist.s += 1;
    else if (val === 4) dist.b += 1;
    else if (val >= 5) dist.sb += 1;
  } else {
    if (val <= 55) dist.k += 1;
    else if (val <= 75) dist.s += 1;
    else if (val <= 85) dist.b += 1;
    else dist.sb += 1;
  }
};

const computeSessionOverallAverage = (
  session: FacilitatorSessionStats,
  training: Training
): number => {
  const nameLower = session.name.trim().toLowerCase();
  const subjectLower = session.subject.trim().toLowerCase();
  const facConfig = training.facilitators.find(
    (f) =>
      f.name.trim().toLowerCase() === nameLower &&
      f.subject.trim().toLowerCase() === subjectLower
  );
  const hiddenIds = new Set(facConfig?.hiddenQuestionIds || []);

  let sessionTotalScore = 0;
  let sessionMetricCount = 0;

  training.facilitatorQuestions.forEach((q) => {
    if (q.type !== 'text' && !hiddenIds.has(q.id)) {
      const count = session.questionCounts[q.id] || 0;
      const sum = session.questionSums[q.id] || 0;
      if (count > 0) {
        sessionTotalScore += sum / count;
        sessionMetricCount += 1;
      }
    }
  });

  if (sessionMetricCount === 0) return 0;
  return Number((sessionTotalScore / sessionMetricCount).toFixed(2));
};

export const computeGrandAverageFromStats = (
  stats: TrainingStats,
  training: Training
): number => {
  let totalSessionAvg = 0;
  let visibleSessionCount = 0;

  Object.values(stats.facilitatorSessions).forEach((session) => {
    if (session.responseCount <= 0) return;

    const nameLower = session.name.trim().toLowerCase();
    const subjectLower = session.subject.trim().toLowerCase();
    const facConfig = training.facilitators.find(
      (f) =>
        f.name.trim().toLowerCase() === nameLower &&
        f.subject.trim().toLowerCase() === subjectLower
    );

    if (facConfig?.isHidden) return;

    const avg = computeSessionOverallAverage(session, training);
    session.overallAverage = avg;

    const hiddenIds = new Set(facConfig?.hiddenQuestionIds || []);
    const hasActiveMetric = training.facilitatorQuestions.some(
      (q) =>
        q.type !== 'text' &&
        !hiddenIds.has(q.id) &&
        (session.questionCounts[q.id] || 0) > 0
    );

    if (hasActiveMetric) {
      totalSessionAvg += avg;
      visibleSessionCount += 1;
    }
  });

  if (visibleSessionCount === 0) return 0;
  return Number((totalSessionAvg / visibleSessionCount).toFixed(2));
};

export const applyResponseToStats = (
  stats: TrainingStats,
  training: Training,
  response: Response
): TrainingStats => {
  const answeredSet = new Set(stats.answeredQuestionIds || []);
  if (response.answers) {
    Object.keys(response.answers).forEach((qId) => answeredSet.add(qId));
  }
  stats.answeredQuestionIds = Array.from(answeredSet);
  stats.totalResponses = (stats.totalResponses || 0) + 1;

  if (response.type === 'facilitator') {
    const name = (response.targetName || 'Umum').trim();
    const subject = (response.targetSubject || 'Umum').trim();
    const key = toSessionStatsKey(name, subject);

    if (!stats.facilitatorSessions[key]) {
      stats.facilitatorSessions[key] = {
        name,
        subject,
        responseCount: 0,
        questionSums: {},
        questionCounts: {},
        starSum: 0,
        starCount: 0,
        sliderSum: 0,
        sliderCount: 0,
        overallAverage: 0,
      };
    }

    const session = stats.facilitatorSessions[key];
    session.responseCount += 1;

    if (response.answers) {
      Object.entries(response.answers).forEach(([qId, val]) => {
        if (typeof val === 'number') {
          session.questionSums[qId] = (session.questionSums[qId] || 0) + val;
          session.questionCounts[qId] = (session.questionCounts[qId] || 0) + 1;

          const qType = inferNumericType(qId, val, training.facilitatorQuestions);
          if (qType === 'star') {
            session.starSum += val;
            session.starCount += 1;
          } else {
            session.sliderSum += val;
            session.sliderCount += 1;
          }
        }
      });
    }

    session.overallAverage = computeSessionOverallAverage(session, training);
  } else {
    const proc = stats.process;
    proc.responseCount += 1;

    if (response.answers) {
      Object.entries(response.answers).forEach(([qId, val]) => {
        if (typeof val === 'number') {
          proc.questionSums[qId] = (proc.questionSums[qId] || 0) + val;
          proc.questionCounts[qId] = (proc.questionCounts[qId] || 0) + 1;

          const qType = inferNumericType(qId, val, training.processQuestions);
          if (!proc.distributions[qId]) {
            proc.distributions[qId] = { k: 0, s: 0, b: 0, sb: 0, total: 0 };
          }
          updateDistributionCount(proc.distributions[qId], val, qType);

          if (qType === 'star') {
            proc.starSum += val;
            proc.starCount += 1;
          } else {
            proc.sliderSum += val;
            proc.sliderCount += 1;
          }
        }
      });
    }
  }

  stats.grandAverage = computeGrandAverageFromStats(stats, training);
  stats.updatedAt = Date.now();
  return stats;
};

export const computeTrainingStatsFromResponses = (
  training: Training,
  responses: Response[]
): TrainingStats => {
  const stats = createEmptyTrainingStats();
  responses.forEach((resp) => {
    applyResponseToStats(stats, training, resp);
  });
  stats.grandAverage = computeGrandAverageFromStats(stats, training);
  stats.updatedAt = Date.now();
  return stats;
};

// --- INITIALIZATION ---
const ensureDefaults = async (): Promise<void> => {
  try {
    if (typeof localStorage === 'undefined' || localStorage.getItem(DEFAULTS_INITIALIZED_KEY) === 'true') {
      return;
    }

    const qCol = collection(db, 'global_questions');
    const snap = await getDocs(query(qCol, limit(1)));

    if (snap.empty) {
      const batch = writeBatch(db);
      const defaults = [
        { id: uuidv4(), label: 'Penguasaan Materi', type: 'star', category: 'facilitator', isDefault: true },
        { id: uuidv4(), label: 'Metode Penyampaian', type: 'star', category: 'facilitator', isDefault: true },
        { id: uuidv4(), label: 'Interaksi dengan Peserta', type: 'slider', category: 'facilitator', isDefault: true },
        { id: uuidv4(), label: 'Kenyamanan Ruangan', type: 'star', category: 'process', isDefault: true },
        { id: uuidv4(), label: 'Kualitas Konsumsi', type: 'star', category: 'process', isDefault: true },
      ];

      defaults.forEach((item) => {
        const ref = doc(db, 'global_questions', item.id);
        batch.set(ref, item);
      });

      const settingsRef = doc(db, 'settings', 'global');
      const defaultSettings: AppSettings = {
        waApiKey: 'EK2EfGtaTtnQxdwTnWW7',
        waBaseUrl: 'https://api.fonnte.com/send',
        waHeader: 'SIMEP - Laporan Evaluasi Otomatis --- UPT LATKESMAS MURNAJATI',
        waFooter:
          'Terima kasih telah memberikan yang terbaik !\nSIMEP (Sistem Informasi Monitoring dan Evaluasi Pelatihan).',
        defaultTrainingDescription:
          'Silakan isi evaluasi ini dengan objektif demi peningkatan kualitas pelatihan kami.',
        isGuestBookOpen: false,
        adminPassword: '12345',
        superAdminPassword: 'supersimep',
        deletePassword: 'adm123',
        signatureTitle: 'Kepala Seksi Penyelenggaraan Pelatihan',
        signatureName: 'MUNCUL WIYANA, S.Kep., Ns., M.Kep.',
        signatureNIP: '19710124 199703 1 004',
      };
      batch.set(settingsRef, defaultSettings);
      localStorage.setItem(CACHE_KEYS.SETTINGS, JSON.stringify(defaultSettings));

      await batch.commit();
    }

    localStorage.setItem(DEFAULTS_INITIALIZED_KEY, 'true');
  } catch (e) {
    console.error('Ensure defaults error:', e);
  }
};

ensureDefaults();

// --- TRAININGS ---

export interface FetchOptions<T> {
  forceRefresh?: boolean;
  onFreshData?: (data: T) => void;
}

const updateLocalTrainingCache = (training: Training): void => {
  try {
    localStorage.setItem(CACHE_KEYS.TRAINING_PREFIX + training.id, JSON.stringify(training));
    const cachedStr = localStorage.getItem(CACHE_KEYS.TRAININGS);
    if (cachedStr) {
      const cached: Training[] = JSON.parse(cachedStr);
      const idx = cached.findIndex((t) => t.id === training.id);
      if (idx >= 0) {
        cached[idx] = training;
      } else {
        cached.unshift(training);
      }
      localStorage.setItem(CACHE_KEYS.TRAININGS, JSON.stringify(cached));
    }
  } catch (e) {
    // Ignore storage quota errors
  }
};

export const getTrainings = async (options?: FetchOptions<Training[]>): Promise<Training[]> => {
  const { forceRefresh = false, onFreshData } = options || {};
  try {
    let cached: Training[] = [];
    if (!forceRefresh) {
      try {
        const cachedStr = localStorage.getItem(CACHE_KEYS.TRAININGS);
        if (cachedStr) cached = JSON.parse(cachedStr);
      } catch (e) {}
    }

    const fetchFresh = async (): Promise<Training[]> => {
      const q = query(collection(db, 'trainings'), orderBy('createdAt', 'desc'));
      const snapshot = await getDocs(q);
      const fresh = snapshot.docs.map((d) => d.data() as Training);
      try {
        localStorage.setItem(CACHE_KEYS.TRAININGS, JSON.stringify(fresh));
      } catch (e) {}
      if (onFreshData) onFreshData(fresh);
      return fresh;
    };

    if (cached.length > 0 && !forceRefresh) {
      fetchFresh().catch((err) => console.error('Background trainings sync error:', err));
      return cached;
    }

    return await fetchFresh();
  } catch (error) {
    console.error('Error getting trainings:', error);
    try {
      const cachedStr = localStorage.getItem(CACHE_KEYS.TRAININGS);
      if (cachedStr) return JSON.parse(cachedStr);
    } catch (e) {}
    return [];
  }
};

export const saveTraining = async (training: Training): Promise<void> => {
  if (!training.accessCode) {
    training.accessCode = Math.random().toString(36).substring(2, 7).toUpperCase();
  }
  try {
    // Recompute grandAverage if stats exist (questions/hidden flags might have changed)
    if (training.stats && training.stats.version === STATS_VERSION) {
      training.stats.grandAverage = computeGrandAverageFromStats(training.stats, training);
      training.stats.updatedAt = Date.now();
    }

    const cleanTraining = sanitizeData(training);
    await setDoc(doc(db, 'trainings', training.id), cleanTraining);
    updateLocalTrainingCache(cleanTraining);
  } catch (error) {
    console.error('Error saving training:', error);
    throw error;
  }
};

export const markTargetReported = async (
  trainingId: string,
  reportKey: string,
  isLegacyProcess = false
): Promise<void> => {
  try {
    const trainingRef = doc(db, 'trainings', trainingId);
    const updates: Record<string, boolean> = {
      [`reportedTargets.${reportKey}`]: true,
    };
    if (isLegacyProcess) {
      updates.processReported = true;
    }
    await updateDoc(trainingRef, updates);
  } catch (error) {
    console.error('Error marking target reported:', error);
  }
};

export const deleteTraining = async (id: string): Promise<void> => {
  try {
    await deleteDoc(doc(db, 'trainings', id));

    const respQuery = query(collection(db, 'responses'), where('trainingId', '==', id));
    const respSnap = await getDocs(respQuery);

    // Chunk deletes in batches of 450 (Firestore batch limit is 500)
    const docs = respSnap.docs;
    for (let i = 0; i < docs.length; i += 450) {
      const batch = writeBatch(db);
      docs.slice(i, i + 450).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }

    try {
      const cachedStr = localStorage.getItem(CACHE_KEYS.TRAININGS);
      if (cachedStr) {
        const cached: Training[] = JSON.parse(cachedStr);
        localStorage.setItem(
          CACHE_KEYS.TRAININGS,
          JSON.stringify(cached.filter((t) => t.id !== id))
        );
      }
      localStorage.removeItem(CACHE_KEYS.TRAINING_PREFIX + id);
    } catch (e) {}
  } catch (error) {
    console.error('Error deleting training:', error);
    throw error;
  }
};

export const getTrainingById = async (
  id: string,
  options?: FetchOptions<Training | undefined>
): Promise<Training | undefined> => {
  const { forceRefresh = false, onFreshData } = options || {};
  try {
    let cached: Training | undefined = undefined;
    if (!forceRefresh) {
      try {
        const cachedStr = localStorage.getItem(CACHE_KEYS.TRAINING_PREFIX + id);
        if (cachedStr) cached = JSON.parse(cachedStr);
      } catch (e) {}
    }

    const fetchFresh = async (): Promise<Training | undefined> => {
      const docRef = doc(db, 'trainings', id);
      const docSnap = await getDoc(docRef);
      if (docSnap.exists()) {
        const fresh = docSnap.data() as Training;
        updateLocalTrainingCache(fresh);
        if (onFreshData) onFreshData(fresh);
        return fresh;
      }
      if (onFreshData) onFreshData(undefined);
      return undefined;
    };

    if (cached && !forceRefresh) {
      fetchFresh().catch((err) => console.error('Background training sync error:', err));
      return cached;
    }

    return await fetchFresh();
  } catch (error) {
    console.error('Error getting training by ID:', error);
    try {
      const cachedStr = localStorage.getItem(CACHE_KEYS.TRAINING_PREFIX + id);
      if (cachedStr) return JSON.parse(cachedStr);
    } catch (e) {}
    return undefined;
  }
};

export const getTrainingByCode = async (code: string): Promise<Training | undefined> => {
  try {
    const upperCode = code.toUpperCase();
    try {
      const cachedStr = localStorage.getItem(CACHE_KEYS.TRAININGS);
      if (cachedStr) {
        const cached: Training[] = JSON.parse(cachedStr);
        const found = cached.find((t) => t.accessCode === upperCode);
        if (found) return found;
      }
    } catch (e) {}

    const q = query(collection(db, 'trainings'), where('accessCode', '==', upperCode), limit(1));
    const snapshot = await getDocs(q);
    if (!snapshot.empty) {
      const training = snapshot.docs[0].data() as Training;
      updateLocalTrainingCache(training);
      return training;
    }
    return undefined;
  } catch (error) {
    console.error('Error getting training by code:', error);
    return undefined;
  }
};

// --- BACKFILL / RECALCULATE STATS ---

export const recalculateTrainingStats = async (
  trainingId: string
): Promise<Training | undefined> => {
  try {
    const trainingRef = doc(db, 'trainings', trainingId);
    const trainingSnap = await getDoc(trainingRef);
    if (!trainingSnap.exists()) return undefined;

    const training = trainingSnap.data() as Training;
    const responses = await getResponses(trainingId);
    const newStats = computeTrainingStatsFromResponses(training, responses);
    const cleanStats = sanitizeData(newStats);

    await updateDoc(trainingRef, { stats: cleanStats });
    const updatedTraining: Training = { ...training, stats: cleanStats };
    updateLocalTrainingCache(updatedTraining);
    return updatedTraining;
  } catch (error) {
    console.error('Error recalculating training stats:', error);
    throw error;
  }
};

// --- RESPONSES (FILTERED QUERIES & PAGINATION) ---

// Used ONLY for full exports, orphan restoration, and stats backfill
export const getResponses = async (trainingId: string): Promise<Response[]> => {
  try {
    const q = query(collection(db, 'responses'), where('trainingId', '==', trainingId));
    const snapshot = await getDocs(q);
    return snapshot.docs.map((d) => d.data() as Response);
  } catch (error) {
    console.error('Error getting responses:', error);
    return [];
  }
};

// Lightweight server-side count ONLY for legacy trainings missing pre-aggregated stats
export const getResponseCount = async (trainingId: string): Promise<number> => {
  try {
    const q = query(collection(db, 'responses'), where('trainingId', '==', trainingId));
    const snapshot = await getCountFromServer(q);
    return snapshot.data().count;
  } catch (error: any) {
    if (error?.code === 'resource-exhausted' || error?.message?.includes('Quota exceeded')) {
      console.warn('Firebase quota exceeded when getting response count. Falling back to 0.');
    } else {
      console.error('Error getting response count:', error);
    }
    return 0;
  }
};

export interface PaginatedCommentsParams {
  trainingId: string;
  type: 'facilitator' | 'process';
  targetName?: string;
  targetSubject?: string;
  pageSize?: number;
  cursorDoc?: QueryDocumentSnapshot<DocumentData> | null;
  fallbackOffset?: number;
}

export interface PaginatedCommentsResult {
  items: Response[];
  lastDoc: QueryDocumentSnapshot<DocumentData> | null;
  nextFallbackOffset: number;
  hasMore: boolean;
  usedFallbackIndex: boolean;
}

export const getPaginatedComments = async ({
  trainingId,
  type,
  targetName,
  targetSubject,
  pageSize = COMMENTS_PAGE_SIZE,
  cursorDoc = null,
  fallbackOffset = 0,
}: PaginatedCommentsParams): Promise<PaginatedCommentsResult> => {
  try {
    const coll = collection(db, 'responses');
    const constraints = [
      where('trainingId', '==', trainingId),
      where('type', '==', type),
      ...(type === 'facilitator' && targetName ? [where('targetName', '==', targetName)] : []),
      ...(type === 'facilitator' && targetSubject ? [where('targetSubject', '==', targetSubject)] : []),
      orderBy('timestamp', 'desc'),
      ...(cursorDoc ? [startAfter(cursorDoc)] : []),
      limit(pageSize + 1),
    ];

    const q = query(coll, ...constraints);
    const snapshot = await getDocs(q);
    const hasMore = snapshot.docs.length > pageSize;
    const docs = hasMore ? snapshot.docs.slice(0, pageSize) : snapshot.docs;

    return {
      items: docs.map((d) => d.data() as Response),
      lastDoc: docs.length > 0 ? docs[docs.length - 1] : null,
      nextFallbackOffset: fallbackOffset + docs.length,
      hasMore,
      usedFallbackIndex: false,
    };
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : String(error);
    if (errMsg.includes('index') || errMsg.includes('failed-precondition')) {
      console.warn(
        'Firestore composite index missing for paginated comments query; using filtered fallback:',
        errMsg
      );
      const q = query(
        collection(db, 'responses'),
        where('trainingId', '==', trainingId),
        where('type', '==', type)
      );
      const snapshot = await getDocs(q);
      let all = snapshot.docs.map((d) => d.data() as Response);

      if (type === 'facilitator') {
        const nameLower = (targetName || '').trim().toLowerCase();
        const subjLower = (targetSubject || '').trim().toLowerCase();
        all = all.filter(
          (r) =>
            (!targetName || (r.targetName || '').trim().toLowerCase() === nameLower) &&
            (!targetSubject || (r.targetSubject || '').trim().toLowerCase() === subjLower)
        );
      }

      all.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
      const slice = all.slice(fallbackOffset, fallbackOffset + pageSize);
      return {
        items: slice,
        lastDoc: null,
        nextFallbackOffset: fallbackOffset + slice.length,
        hasMore: fallbackOffset + slice.length < all.length,
        usedFallbackIndex: true,
      };
    }

    console.error('Error getting paginated comments:', error);
    return {
      items: [],
      lastDoc: null,
      nextFallbackOffset: fallbackOffset,
      hasMore: false,
      usedFallbackIndex: false,
    };
  }
};

export const getLatestCommentsForAutoReport = async (
  trainingId: string,
  type: 'facilitator' | 'process',
  targetName?: string,
  targetSubject?: string
): Promise<Response[]> => {
  const res = await getPaginatedComments({
    trainingId,
    type,
    targetName,
    targetSubject,
    pageSize: 10,
  });
  return res.items;
};

export const saveResponse = async (response: Response): Promise<void> => {
  try {
    const cleanResponse = sanitizeData(response);
    await setDoc(doc(db, 'responses', response.id), cleanResponse);
  } catch (error) {
    console.error('Error saving response:', error);
    throw error;
  }
};

export interface SubmitEvaluationResult {
  success: boolean;
  limitReachedTarget?: { name: string; subject?: string };
  updatedTraining?: Training;
}

// ATOMIC BATCH: Saves 1 or multiple (Team Facilitator) responses + updates TrainingStats via increment/arrayUnion
export const submitResponsesWithStats = async (
  trainingId: string,
  responsesToSave: Response[],
  options?: { enforceLimit?: boolean }
): Promise<SubmitEvaluationResult> => {
  const { enforceLimit = true } = options || {};
  if (responsesToSave.length === 0) {
    return { success: true };
  }

  const trainingRef = doc(db, 'trainings', trainingId);
  const tSnap = await getDoc(trainingRef);
  if (!tSnap.exists()) {
    throw new Error('Pelatihan tidak ditemukan');
  }

  const trainingData = tSnap.data() as Training;
  const limitVal = trainingData.participantLimit || 0;
  const hasValidStats = Boolean(
    trainingData.stats && trainingData.stats.version === STATS_VERSION
  );

  // 1. Enforce participant limit
  if (enforceLimit && limitVal > 0) {
    if (hasValidStats && trainingData.stats) {
      for (const r of responsesToSave) {
        if (r.type === 'facilitator') {
          const sKey = toSessionStatsKey(r.targetName || 'Umum', r.targetSubject || 'Umum');
          const currentCount = trainingData.stats.facilitatorSessions[sKey]?.responseCount || 0;
          if (currentCount >= limitVal) {
            return {
              success: false,
              limitReachedTarget: { name: r.targetName || 'Umum', subject: r.targetSubject },
            };
          }
        } else {
          const currentCount = trainingData.stats.process.responseCount || 0;
          if (currentCount >= limitVal) {
            return {
              success: false,
              limitReachedTarget: { name: 'Penyelenggaraan' },
            };
          }
        }
      }
    } else {
      for (const r of responsesToSave) {
        const reached = await checkParticipantLimitReached(
          trainingId,
          limitVal,
          r.type,
          r.targetName,
          r.targetSubject
        );
        if (reached) {
          return {
            success: false,
            limitReachedTarget: { name: r.targetName || 'Penyelenggaraan', subject: r.targetSubject },
          };
        }
      }
    }
  }

  // 2. Build atomic writeBatch (all responses + stats increments commit together in 1 round-trip)
  const batch = writeBatch(db);
  const cleanResponses = responsesToSave.map((r) => sanitizeData(r));

  cleanResponses.forEach((cleanResp) => {
    batch.set(doc(db, 'responses', cleanResp.id), cleanResp);
  });

  let finalTraining: Training = trainingData;

  if (hasValidStats && trainingData.stats) {
    let localStats: TrainingStats = sanitizeData(trainingData.stats);
    const answeredIdsSet = new Set<string>();

    interface SessionDelta {
      name: string;
      subject: string;
      responseCount: number;
      starSum: number;
      starCount: number;
      sliderSum: number;
      sliderCount: number;
      questionSums: Record<string, number>;
      questionCounts: Record<string, number>;
    }
    const sessionDeltas: Record<string, SessionDelta> = {};

    const procDelta = {
      responseCount: 0,
      starSum: 0,
      starCount: 0,
      sliderSum: 0,
      sliderCount: 0,
      questionSums: {} as Record<string, number>,
      questionCounts: {} as Record<string, number>,
      distributions: {} as Record<string, ProcessDistributionCount>,
    };

    cleanResponses.forEach((resp) => {
      localStats = applyResponseToStats(localStats, trainingData, resp);

      if (resp.answers) {
        Object.keys(resp.answers).forEach((qId) => {
          if (qId) answeredIdsSet.add(qId);
        });
      }

      if (resp.type === 'facilitator') {
        const name = (resp.targetName || 'Umum').trim();
        const subject = (resp.targetSubject || 'Umum').trim();
        const sKey = toSessionStatsKey(name, subject);

        if (!sessionDeltas[sKey]) {
          sessionDeltas[sKey] = {
            name,
            subject,
            responseCount: 0,
            starSum: 0,
            starCount: 0,
            sliderSum: 0,
            sliderCount: 0,
            questionSums: {},
            questionCounts: {},
          };
        }
        const sd = sessionDeltas[sKey];
        sd.responseCount += 1;

        if (resp.answers) {
          Object.entries(resp.answers).forEach(([qId, val]) => {
            if (!qId) return;
            if (typeof val === 'number') {
              sd.questionSums[qId] = (sd.questionSums[qId] || 0) + val;
              sd.questionCounts[qId] = (sd.questionCounts[qId] || 0) + 1;
              const qType = inferNumericType(qId, val, trainingData.facilitatorQuestions);
              if (qType === 'star') {
                sd.starSum += val;
                sd.starCount += 1;
              } else {
                sd.sliderSum += val;
                sd.sliderCount += 1;
              }
            }
          });
        }
      } else {
        procDelta.responseCount += 1;
        if (resp.answers) {
          Object.entries(resp.answers).forEach(([qId, val]) => {
            if (!qId) return;
            if (typeof val === 'number') {
              procDelta.questionSums[qId] = (procDelta.questionSums[qId] || 0) + val;
              procDelta.questionCounts[qId] = (procDelta.questionCounts[qId] || 0) + 1;

              const qType = inferNumericType(qId, val, trainingData.processQuestions);
              if (!procDelta.distributions[qId]) {
                procDelta.distributions[qId] = { k: 0, s: 0, b: 0, sb: 0, total: 0 };
              }
              updateDistributionCount(procDelta.distributions[qId], val, qType);

              if (qType === 'star') {
                procDelta.starSum += val;
                procDelta.starCount += 1;
              } else {
                procDelta.sliderSum += val;
                procDelta.sliderCount += 1;
              }
            }
          });
        }
      }
    });

    const statsUpdate: Record<string, unknown> = {
      version: STATS_VERSION,
      updatedAt: Date.now(),
      totalResponses: increment(cleanResponses.length),
      grandAverage: localStats.grandAverage,
    };

    const answeredIds = Array.from(answeredIdsSet);
    if (answeredIds.length > 0) {
      statsUpdate.answeredQuestionIds = arrayUnion(...answeredIds);
    }

    if (Object.keys(sessionDeltas).length > 0) {
      const facSessionsUpdate: Record<string, unknown> = {};
      Object.entries(sessionDeltas).forEach(([sKey, sd]) => {
        const isNewSession = !trainingData.stats?.facilitatorSessions?.[sKey];
        const sessionPayload: Record<string, unknown> = {
          name: sd.name,
          subject: sd.subject,
          responseCount: increment(sd.responseCount),
          starSum: increment(sd.starSum),
          starCount: increment(sd.starCount),
          sliderSum: increment(sd.sliderSum),
          sliderCount: increment(sd.sliderCount),
          overallAverage: localStats.facilitatorSessions[sKey]?.overallAverage || 0,
        };

        if (Object.keys(sd.questionSums).length > 0) {
          const qSumsInc: Record<string, unknown> = {};
          const qCountsInc: Record<string, unknown> = {};
          Object.entries(sd.questionSums).forEach(([qId, sumVal]) => {
            qSumsInc[qId] = increment(sumVal);
            qCountsInc[qId] = increment(sd.questionCounts[qId] || 0);
          });
          sessionPayload.questionSums = qSumsInc;
          sessionPayload.questionCounts = qCountsInc;
        } else if (isNewSession) {
          sessionPayload.questionSums = {};
          sessionPayload.questionCounts = {};
        }

        facSessionsUpdate[sKey] = sessionPayload;
      });
      statsUpdate.facilitatorSessions = facSessionsUpdate;
    }

    if (procDelta.responseCount > 0) {
      const procPayload: Record<string, unknown> = {
        responseCount: increment(procDelta.responseCount),
        starSum: increment(procDelta.starSum),
        starCount: increment(procDelta.starCount),
        sliderSum: increment(procDelta.sliderSum),
        sliderCount: increment(procDelta.sliderCount),
      };

      if (Object.keys(procDelta.questionSums).length > 0) {
        const qSumsInc: Record<string, unknown> = {};
        const qCountsInc: Record<string, unknown> = {};
        Object.entries(procDelta.questionSums).forEach(([qId, sumVal]) => {
          qSumsInc[qId] = increment(sumVal);
          qCountsInc[qId] = increment(procDelta.questionCounts[qId] || 0);
        });
        procPayload.questionSums = qSumsInc;
        procPayload.questionCounts = qCountsInc;
      }

      if (Object.keys(procDelta.distributions).length > 0) {
        const distInc: Record<string, unknown> = {};
        Object.entries(procDelta.distributions).forEach(([qId, d]) => {
          distInc[qId] = {
            k: increment(d.k),
            s: increment(d.s),
            b: increment(d.b),
            sb: increment(d.sb),
            total: increment(d.total),
          };
        });
        procPayload.distributions = distInc;
      }

      statsUpdate.process = procPayload;
    }

    batch.set(trainingRef, { stats: statsUpdate }, { merge: true });
    finalTraining = { ...trainingData, stats: localStats };
  }

  await batch.commit();
  updateLocalTrainingCache(finalTraining);

  return {
    success: true,
    updatedTraining: finalTraining,
  };
};

// Check if participant limit is reached for a specific context
export const checkParticipantLimitReached = async (
  trainingId: string,
  limitVal: number,
  type: 'facilitator' | 'process',
  targetName?: string,
  targetSubject?: string
): Promise<boolean> => {
  const coll = collection(db, 'responses');
  const q =
    type === 'facilitator'
      ? query(
          coll,
          where('trainingId', '==', trainingId),
          where('type', '==', 'facilitator'),
          where('targetName', '==', targetName || ''),
          where('targetSubject', '==', targetSubject || '')
        )
      : query(
          coll,
          where('trainingId', '==', trainingId),
          where('type', '==', 'process')
        );

  try {
    const snapshot = await getCountFromServer(q);
    return snapshot.data().count >= limitVal;
  } catch {
    try {
      const fallbackSnap = await getDocs(query(q, limit(limitVal)));
      return fallbackSnap.size >= limitVal;
    } catch (fallbackErr) {
      console.warn('Participant limit check fallback failed:', fallbackErr);
      return false;
    }
  }
};

export const deleteFacilitatorResponses = async (
  trainingId: string,
  facilitatorName: string
): Promise<void> => {
  try {
    const q = query(
      collection(db, 'responses'),
      where('trainingId', '==', trainingId),
      where('type', '==', 'facilitator')
    );

    const snapshot = await getDocs(q);
    if (!snapshot.empty) {
      const targetLower = facilitatorName.trim().toLowerCase();
      const toDelete = snapshot.docs.filter((d) => {
        const data = d.data() as Response;
        return data.targetName && data.targetName.trim().toLowerCase() === targetLower;
      });

      for (let i = 0; i < toDelete.length; i += 450) {
        const batch = writeBatch(db);
        toDelete.slice(i, i + 450).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    }

    // Keep pre-aggregated stats consistent
    await recalculateTrainingStats(trainingId);
  } catch (error) {
    console.error('Error deleting facilitator responses:', error);
    throw error;
  }
};

export const renameFacilitator = async (
  trainingId: string,
  oldName: string,
  newName: string
): Promise<void> => {
  try {
    const oldNameLower = oldName.trim().toLowerCase();
    const trainingRef = doc(db, 'trainings', trainingId);
    const trainingSnap = await getDoc(trainingRef);

    if (!trainingSnap.exists()) throw new Error('Pelatihan tidak ditemukan');

    const trainingData = trainingSnap.data() as Training;
    const updatedFacilitators = trainingData.facilitators.map((f) =>
      f.name.trim().toLowerCase() === oldNameLower ? { ...f, name: newName } : f
    );

    await updateDoc(trainingRef, { facilitators: sanitizeData(updatedFacilitators) });

    const q = query(
      collection(db, 'responses'),
      where('trainingId', '==', trainingId),
      where('type', '==', 'facilitator')
    );
    const snapshot = await getDocs(q);
    const matchingDocs = snapshot.docs.filter((d) => {
      const data = d.data() as Response;
      return data.targetName && data.targetName.trim().toLowerCase() === oldNameLower;
    });

    for (let i = 0; i < matchingDocs.length; i += 450) {
      const batch = writeBatch(db);
      matchingDocs.slice(i, i + 450).forEach((d) => batch.update(d.ref, { targetName: newName }));
      await batch.commit();
    }

    await recalculateTrainingStats(trainingId);
  } catch (error) {
    console.error('Error renaming facilitator:', error);
    throw error;
  }
};

export const toggleFacilitatorVisibility = async (
  trainingId: string,
  facilitatorName: string,
  isHidden: boolean
): Promise<void> => {
  try {
    const trainingRef = doc(db, 'trainings', trainingId);
    const trainingSnap = await getDoc(trainingRef);

    if (!trainingSnap.exists()) throw new Error('Pelatihan tidak ditemukan');

    const trainingData = trainingSnap.data() as Training;
    const targetLower = facilitatorName.trim().toLowerCase();

    const updatedFacilitators = trainingData.facilitators.map((f) =>
      f.name.trim().toLowerCase() === targetLower ? { ...f, isHidden } : f
    );

    const updatedTraining: Training = { ...trainingData, facilitators: updatedFacilitators };
    if (updatedTraining.stats && updatedTraining.stats.version === STATS_VERSION) {
      updatedTraining.stats.grandAverage = computeGrandAverageFromStats(
        updatedTraining.stats,
        updatedTraining
      );
      updatedTraining.stats.updatedAt = Date.now();
    }

    await setDoc(trainingRef, sanitizeData(updatedTraining));
    updateLocalTrainingCache(updatedTraining);
  } catch (error) {
    console.error('Error toggling visibility:', error);
    throw error;
  }
};

export const hideFacilitatorQuestions = async (
  trainingId: string,
  facilitatorName: string,
  subject: string,
  questionIdsToHide: string[]
): Promise<void> => {
  try {
    const trainingRef = doc(db, 'trainings', trainingId);
    const trainingSnap = await getDoc(trainingRef);
    if (!trainingSnap.exists()) throw new Error('Pelatihan tidak ditemukan');

    const trainingData = trainingSnap.data() as Training;
    const nameLower = facilitatorName.trim().toLowerCase();
    const subjectLower = subject.trim().toLowerCase();

    const updatedFacilitators = trainingData.facilitators.map((f) => {
      if (
        f.name.trim().toLowerCase() === nameLower &&
        f.subject.trim().toLowerCase() === subjectLower
      ) {
        const currentHidden = f.hiddenQuestionIds || [];
        const newHidden = Array.from(new Set([...currentHidden, ...questionIdsToHide]));
        return { ...f, hiddenQuestionIds: newHidden };
      }
      return f;
    });

    const updatedTraining: Training = { ...trainingData, facilitators: updatedFacilitators };
    if (updatedTraining.stats && updatedTraining.stats.version === STATS_VERSION) {
      updatedTraining.stats.grandAverage = computeGrandAverageFromStats(
        updatedTraining.stats,
        updatedTraining
      );
      updatedTraining.stats.updatedAt = Date.now();
    }

    await setDoc(trainingRef, sanitizeData(updatedTraining));
    updateLocalTrainingCache(updatedTraining);
  } catch (error) {
    console.error('Error hiding specific questions:', error);
    throw error;
  }
};

export const updateFacilitatorQuestionLabel = async (
  trainingId: string,
  facilitatorName: string,
  subject: string,
  questionId: string,
  newLabel: string
): Promise<void> => {
  try {
    const trainingRef = doc(db, 'trainings', trainingId);
    const trainingSnap = await getDoc(trainingRef);
    if (!trainingSnap.exists()) throw new Error('Pelatihan tidak ditemukan');

    const trainingData = trainingSnap.data() as Training;
    const nameLower = facilitatorName.trim().toLowerCase();
    const subjectLower = subject.trim().toLowerCase();

    const updatedFacilitators = trainingData.facilitators.map((f) => {
      if (
        f.name.trim().toLowerCase() === nameLower &&
        f.subject.trim().toLowerCase() === subjectLower
      ) {
        const currentLabels = f.customLabels || {};
        const newLabels = { ...currentLabels, [questionId]: newLabel };
        return { ...f, customLabels: newLabels };
      }
      return f;
    });

    const updatedTraining: Training = { ...trainingData, facilitators: updatedFacilitators };
    await setDoc(trainingRef, sanitizeData(updatedTraining));
    updateLocalTrainingCache(updatedTraining);
  } catch (error) {
    console.error('Error updating question label:', error);
    throw error;
  }
};

export const updateFacilitatorSubject = async (
  trainingId: string,
  facilitatorName: string,
  oldSubject: string,
  newSubject: string
): Promise<void> => {
  try {
    if (oldSubject === newSubject) return;
    const nameLower = facilitatorName.trim().toLowerCase();
    const subjectLower = oldSubject.trim().toLowerCase();

    const trainingRef = doc(db, 'trainings', trainingId);
    const trainingSnap = await getDoc(trainingRef);
    if (!trainingSnap.exists()) throw new Error('Pelatihan tidak ditemukan');

    const trainingData = trainingSnap.data() as Training;
    const updatedFacilitators = trainingData.facilitators.map((f) =>
      f.name.trim().toLowerCase() === nameLower && f.subject.trim().toLowerCase() === subjectLower
        ? { ...f, subject: newSubject }
        : f
    );

    await updateDoc(trainingRef, { facilitators: sanitizeData(updatedFacilitators) });

    const q = query(
      collection(db, 'responses'),
      where('trainingId', '==', trainingId),
      where('type', '==', 'facilitator')
    );
    const snapshot = await getDocs(q);
    const matchingDocs = snapshot.docs.filter((d) => {
      const data = d.data() as Response;
      return (
        data.targetName &&
        data.targetName.trim().toLowerCase() === nameLower &&
        data.targetSubject &&
        data.targetSubject.trim().toLowerCase() === subjectLower
      );
    });

    for (let i = 0; i < matchingDocs.length; i += 450) {
      const batch = writeBatch(db);
      matchingDocs
        .slice(i, i + 450)
        .forEach((d) => batch.update(d.ref, { targetSubject: newSubject }));
      await batch.commit();
    }

    await recalculateTrainingStats(trainingId);
  } catch (error) {
    console.error('Error updating subject:', error);
    throw error;
  }
};

export const updateFacilitatorsOrder = async (
  trainingId: string,
  facilitators: Facilitator[]
): Promise<void> => {
  try {
    const trainingRef = doc(db, 'trainings', trainingId);
    await setDoc(trainingRef, { facilitators: sanitizeData(facilitators) }, { merge: true });
    try {
      const cachedStr = localStorage.getItem(CACHE_KEYS.TRAINING_PREFIX + trainingId);
      if (cachedStr) {
        const cached = JSON.parse(cachedStr) as Training;
        cached.facilitators = facilitators;
        updateLocalTrainingCache(cached);
      }
    } catch (e) {}
  } catch (error) {
    console.error('Error updating facilitator order:', error);
    throw error;
  }
};

export const updateResponseMetadata = async (
  trainingId: string,
  oldName: string,
  oldSubject: string,
  newName: string,
  newSubject: string
): Promise<void> => {
  try {
    if (oldName === newName && oldSubject === newSubject) return;

    const q = query(
      collection(db, 'responses'),
      where('trainingId', '==', trainingId),
      where('type', '==', 'facilitator')
    );

    const snapshot = await getDocs(q);
    if (snapshot.empty) return;

    const oldNameLower = oldName.trim().toLowerCase();
    const oldSubjectLower = oldSubject.trim().toLowerCase();

    const matchingDocs = snapshot.docs.filter((d) => {
      const data = d.data() as Response;
      return (
        data.targetName &&
        data.targetName.trim().toLowerCase() === oldNameLower &&
        data.targetSubject &&
        data.targetSubject.trim().toLowerCase() === oldSubjectLower
      );
    });

    for (let i = 0; i < matchingDocs.length; i += 450) {
      const batch = writeBatch(db);
      matchingDocs.slice(i, i + 450).forEach((d) => {
        batch.update(d.ref, {
          targetName: newName,
          targetSubject: newSubject,
        });
      });
      await batch.commit();
    }

    await recalculateTrainingStats(trainingId);
  } catch (error) {
    console.error('Error updating response metadata:', error);
    throw error;
  }
};

export const toggleResponseCommentVisibility = async (
  responseId: string,
  questionId: string,
  isHidden: boolean
): Promise<void> => {
  try {
    const responseRef = doc(db, 'responses', responseId);
    const responseSnap = await getDoc(responseRef);
    if (!responseSnap.exists()) return;

    const data = responseSnap.data() as Response;
    const currentHidden = data.hiddenAnswers || [];

    let newHidden = currentHidden;
    if (isHidden) {
      if (!newHidden.includes(questionId)) newHidden = [...newHidden, questionId];
    } else {
      newHidden = newHidden.filter((id) => id !== questionId);
    }

    await setDoc(responseRef, { hiddenAnswers: newHidden }, { merge: true });
  } catch (error) {
    console.error('Error toggling comment visibility:', error);
    throw error;
  }
};

// --- GLOBAL QUESTIONS ---

export const getGlobalQuestions = async (
  options?: FetchOptions<GlobalQuestion[]>
): Promise<GlobalQuestion[]> => {
  const { forceRefresh = false, onFreshData } = options || {};
  try {
    let cached: GlobalQuestion[] = [];
    if (!forceRefresh) {
      try {
        const cachedStr = localStorage.getItem(CACHE_KEYS.GLOBAL_QUESTIONS);
        if (cachedStr) cached = JSON.parse(cachedStr);
      } catch (e) {}
    }

    const fetchFresh = async (): Promise<GlobalQuestion[]> => {
      const snapshot = await getDocs(collection(db, 'global_questions'));
      const fresh = snapshot.docs.map((d) => d.data() as GlobalQuestion);
      try {
        localStorage.setItem(CACHE_KEYS.GLOBAL_QUESTIONS, JSON.stringify(fresh));
      } catch (e) {}
      if (onFreshData) onFreshData(fresh);
      return fresh;
    };

    if (cached.length > 0 && !forceRefresh) {
      fetchFresh().catch(() => {});
      return cached;
    }

    return await fetchFresh();
  } catch (error) {
    try {
      const cachedStr = localStorage.getItem(CACHE_KEYS.GLOBAL_QUESTIONS);
      if (cachedStr) return JSON.parse(cachedStr);
    } catch (e) {}
    return [];
  }
};

export const saveGlobalQuestion = async (question: GlobalQuestion): Promise<void> => {
  const cleanQuestion = sanitizeData(question);
  await setDoc(doc(db, 'global_questions', question.id), cleanQuestion);
  try {
    const gq = await getGlobalQuestions({ forceRefresh: true });
    localStorage.setItem(CACHE_KEYS.GLOBAL_QUESTIONS, JSON.stringify(gq));
  } catch (e) {}
};

export const deleteGlobalQuestion = async (id: string): Promise<void> => {
  await deleteDoc(doc(db, 'global_questions', id));
  try {
    const cachedStr = localStorage.getItem(CACHE_KEYS.GLOBAL_QUESTIONS);
    if (cachedStr) {
      const gq: GlobalQuestion[] = JSON.parse(cachedStr);
      localStorage.setItem(
        CACHE_KEYS.GLOBAL_QUESTIONS,
        JSON.stringify(gq.filter((q) => q.id !== id))
      );
    }
  } catch (e) {}
};

// --- THEMES ---

export const getThemes = async (
  options?: FetchOptions<TrainingTheme[]>
): Promise<TrainingTheme[]> => {
  const { forceRefresh = false, onFreshData } = options || {};
  try {
    let cached: TrainingTheme[] = [];
    if (!forceRefresh) {
      try {
        const cachedStr = localStorage.getItem(CACHE_KEYS.THEMES);
        if (cachedStr) cached = JSON.parse(cachedStr);
      } catch (e) {}
    }

    const fetchFresh = async (): Promise<TrainingTheme[]> => {
      const snapshot = await getDocs(collection(db, 'themes'));
      const fresh = snapshot.docs.map((d) => d.data() as TrainingTheme);
      try {
        localStorage.setItem(CACHE_KEYS.THEMES, JSON.stringify(fresh));
      } catch (e) {}
      if (onFreshData) onFreshData(fresh);
      return fresh;
    };

    if (cached.length > 0 && !forceRefresh) {
      fetchFresh().catch(() => {});
      return cached;
    }

    return await fetchFresh();
  } catch (error) {
    try {
      const cachedStr = localStorage.getItem(CACHE_KEYS.THEMES);
      if (cachedStr) return JSON.parse(cachedStr);
    } catch (e) {}
    return [];
  }
};

export const saveTheme = async (theme: TrainingTheme): Promise<void> => {
  const cleanTheme = sanitizeData(theme);
  await setDoc(doc(db, 'themes', theme.id), cleanTheme);
  try {
    const cachedStr = localStorage.getItem(CACHE_KEYS.THEMES);
    const themes: TrainingTheme[] = cachedStr ? JSON.parse(cachedStr) : [];
    const idx = themes.findIndex((t) => t.id === theme.id);
    if (idx >= 0) themes[idx] = cleanTheme;
    else themes.push(cleanTheme);
    localStorage.setItem(CACHE_KEYS.THEMES, JSON.stringify(themes));
  } catch (e) {}
};

export const deleteTheme = async (id: string): Promise<void> => {
  await deleteDoc(doc(db, 'themes', id));
  try {
    const cachedStr = localStorage.getItem(CACHE_KEYS.THEMES);
    if (cachedStr) {
      const themes: TrainingTheme[] = JSON.parse(cachedStr);
      localStorage.setItem(CACHE_KEYS.THEMES, JSON.stringify(themes.filter((t) => t.id !== id)));
    }
  } catch (e) {}
};

// --- CONTACTS ---

export const getContacts = async (options?: FetchOptions<Contact[]>): Promise<Contact[]> => {
  const { forceRefresh = false, onFreshData } = options || {};
  try {
    let cached: Contact[] = [];
    if (!forceRefresh) {
      try {
        const cachedStr = localStorage.getItem(CACHE_KEYS.CONTACTS);
        if (cachedStr) cached = JSON.parse(cachedStr);
      } catch (e) {}
    }

    const fetchFresh = async (): Promise<Contact[]> => {
      const q = query(collection(db, 'contacts'), orderBy('name'));
      const snapshot = await getDocs(q);
      const fresh = snapshot.docs.map((d) => d.data() as Contact);
      try {
        localStorage.setItem(CACHE_KEYS.CONTACTS, JSON.stringify(fresh));
      } catch (e) {}
      if (onFreshData) onFreshData(fresh);
      return fresh;
    };

    if (cached.length > 0 && !forceRefresh) {
      fetchFresh().catch(() => {});
      return cached;
    }

    return await fetchFresh();
  } catch (error) {
    try {
      const cachedStr = localStorage.getItem(CACHE_KEYS.CONTACTS);
      if (cachedStr) return JSON.parse(cachedStr);
    } catch (e) {}
    return [];
  }
};

export const saveContact = async (contact: Contact): Promise<void> => {
  const cleanContact = sanitizeData(contact);
  await setDoc(doc(db, 'contacts', contact.id), cleanContact);
  try {
    const cachedStr = localStorage.getItem(CACHE_KEYS.CONTACTS);
    const contacts: Contact[] = cachedStr ? JSON.parse(cachedStr) : [];
    const idx = contacts.findIndex((c) => c.id === contact.id);
    if (idx >= 0) contacts[idx] = cleanContact;
    else contacts.push(cleanContact);
    localStorage.setItem(CACHE_KEYS.CONTACTS, JSON.stringify(contacts));
  } catch (e) {}
};

export const deleteContact = async (id: string): Promise<void> => {
  await deleteDoc(doc(db, 'contacts', id));
  try {
    const cachedStr = localStorage.getItem(CACHE_KEYS.CONTACTS);
    if (cachedStr) {
      const contacts: Contact[] = JSON.parse(cachedStr);
      localStorage.setItem(
        CACHE_KEYS.CONTACTS,
        JSON.stringify(contacts.filter((c) => c.id !== id))
      );
    }
  } catch (e) {}
};

// --- GUEST BOOK ---

export const getGuestEntries = async (
  options?: FetchOptions<GuestEntry[]>
): Promise<GuestEntry[]> => {
  const { forceRefresh = false, onFreshData } = options || {};
  try {
    let cached: GuestEntry[] = [];
    if (!forceRefresh) {
      try {
        const cachedStr = localStorage.getItem(CACHE_KEYS.GUEST_ENTRIES);
        if (cachedStr) cached = JSON.parse(cachedStr);
      } catch (e) {}
    }

    const fetchFresh = async (): Promise<GuestEntry[]> => {
      const q = query(collection(db, 'guest_entries'), orderBy('timestamp', 'desc'), limit(200));
      const snapshot = await getDocs(q);
      const fresh = snapshot.docs.map((d) => d.data() as GuestEntry);
      try {
        localStorage.setItem(CACHE_KEYS.GUEST_ENTRIES, JSON.stringify(fresh));
      } catch (e) {}
      if (onFreshData) onFreshData(fresh);
      return fresh;
    };

    if (cached.length > 0 && !forceRefresh) {
      fetchFresh().catch(() => {});
      return cached;
    }

    return await fetchFresh();
  } catch (error) {
    try {
      const cachedStr = localStorage.getItem(CACHE_KEYS.GUEST_ENTRIES);
      if (cachedStr) return JSON.parse(cachedStr);
    } catch (e) {}
    return [];
  }
};

export const saveGuestEntry = async (entry: GuestEntry): Promise<void> => {
  const cleanEntry = sanitizeData(entry);
  await setDoc(doc(db, 'guest_entries', entry.id), cleanEntry);
  try {
    const cachedStr = localStorage.getItem(CACHE_KEYS.GUEST_ENTRIES);
    const entries: GuestEntry[] = cachedStr ? JSON.parse(cachedStr) : [];
    entries.unshift(cleanEntry);
    localStorage.setItem(CACHE_KEYS.GUEST_ENTRIES, JSON.stringify(entries));
  } catch (e) {}
};

export const clearGuestEntries = async (): Promise<void> => {
  const snapshot = await getDocs(collection(db, 'guest_entries'));
  const docs = snapshot.docs;
  for (let i = 0; i < docs.length; i += 450) {
    const batch = writeBatch(db);
    docs.slice(i, i + 450).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  localStorage.removeItem(CACHE_KEYS.GUEST_ENTRIES);
};

// --- SETTINGS ---

export const getSettings = async (options?: FetchOptions<AppSettings>): Promise<AppSettings> => {
  const { forceRefresh = false, onFreshData } = options || {};
  const defaultAppSettings: AppSettings = {
    waApiKey: 'EK2EfGtaTtnQxdwTnWW7',
    waBaseUrl: 'https://api.fonnte.com/send',
    waHeader: 'SIMEP - Laporan Evaluasi Otomatis --- UPT LATKESMAS MURNAJATI',
    waFooter:
      'Terima kasih telah memberikan yang terbaik !\nSIMEP (Sistem Informasi Monitoring dan Evaluasi Pelatihan).',
    defaultTrainingDescription:
      'Silakan isi evaluasi ini dengan objektif demi peningkatan kualitas pelatihan kami.',
    isGuestBookOpen: false,
    adminPassword: '12345',
    superAdminPassword: 'supersimep',
    deletePassword: 'adm123',
    signatureTitle: 'Kepala Seksi Penyelenggaraan Pelatihan',
    signatureName: 'MUNCUL WIYANA, S.Kep., Ns., M.Kep.',
    signatureNIP: '19710124 199703 1 004',
  };

  const applyDefaults = (data: AppSettings): AppSettings => {
    const result = { ...data };
    if (!result.waApiKey) result.waApiKey = defaultAppSettings.waApiKey;
    if (!result.waHeader || result.waHeader === 'SIMEP Report') {
      result.waHeader = defaultAppSettings.waHeader;
    }
    if (!result.waFooter || result.waFooter === 'Terima Kasih') {
      result.waFooter = defaultAppSettings.waFooter;
    }
    if (
      !result.defaultTrainingDescription ||
      result.defaultTrainingDescription === 'Silakan isi evaluasi.'
    ) {
      result.defaultTrainingDescription = defaultAppSettings.defaultTrainingDescription;
    }
    return result;
  };

  try {
    let cached: AppSettings | undefined = undefined;
    if (!forceRefresh) {
      try {
        const cachedStr = localStorage.getItem(CACHE_KEYS.SETTINGS);
        if (cachedStr) cached = JSON.parse(cachedStr);
      } catch (e) {}
    }

    const fetchFresh = async (): Promise<AppSettings> => {
      const docRef = doc(db, 'settings', 'global');
      const docSnap = await getDoc(docRef);
      const fresh = docSnap.exists()
        ? applyDefaults(docSnap.data() as AppSettings)
        : defaultAppSettings;
      try {
        localStorage.setItem(CACHE_KEYS.SETTINGS, JSON.stringify(fresh));
      } catch (e) {}
      if (onFreshData) onFreshData(fresh);
      return fresh;
    };

    if (cached && !forceRefresh) {
      fetchFresh().catch(() => {});
      return cached;
    }

    return await fetchFresh();
  } catch (error) {
    try {
      const cachedStr = localStorage.getItem(CACHE_KEYS.SETTINGS);
      if (cachedStr) return JSON.parse(cachedStr);
    } catch (e) {}
    return defaultAppSettings;
  }
};

export const saveSettings = async (settings: AppSettings): Promise<void> => {
  const cleanSettings = sanitizeData(settings);
  await setDoc(doc(db, 'settings', 'global'), cleanSettings);
  localStorage.setItem(CACHE_KEYS.SETTINGS, JSON.stringify(cleanSettings));
};

// --- DANGEROUS: RESET ALL ---
export const resetApplicationData = async (): Promise<void> => {
  const collections = ['trainings', 'responses', 'contacts', 'themes', 'guest_entries'];

  for (const colName of collections) {
    const snapshot = await getDocs(collection(db, colName));
    const docs = snapshot.docs;
    for (let i = 0; i < docs.length; i += 450) {
      const batch = writeBatch(db);
      docs.slice(i, i + 450).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  }
  localStorage.removeItem(RESPONDENT_HISTORY_KEY);
  Object.values(CACHE_KEYS).forEach((key) => {
    if (key.endsWith('_')) {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith(key)) localStorage.removeItem(k);
      }
    } else {
      localStorage.removeItem(key);
    }
  });
};

// --- RESPONDENT HISTORY ---

export const getRespondentHistory = (trainingId: string): string[] => {
  try {
    const histStr = localStorage.getItem(RESPONDENT_HISTORY_KEY);
    if (!histStr) return [];
    const hist = JSON.parse(histStr);
    return hist[trainingId] || [];
  } catch (e) {
    return [];
  }
};

export const saveRespondentHistory = (trainingId: string, facilitatorId: string): void => {
  try {
    const histStr = localStorage.getItem(RESPONDENT_HISTORY_KEY);
    const hist = histStr ? JSON.parse(histStr) : {};

    if (!hist[trainingId]) {
      hist[trainingId] = [];
    }

    if (!hist[trainingId].includes(facilitatorId)) {
      hist[trainingId].push(facilitatorId);
      localStorage.setItem(RESPONDENT_HISTORY_KEY, JSON.stringify(hist));
    }
  } catch (e) {
    console.error('Failed to save history locally', e);
  }
};

// --- EXPORT/IMPORT (JSON Backup) ---
export const exportAllData = async (): Promise<string> => {
  const [trainings, responses, globalQuestions, contacts, themes, guestEntries, settings] =
    await Promise.all([
      getTrainings({ forceRefresh: true }),
      getDocs(collection(db, 'responses')).then((s) => s.docs.map((d) => d.data())),
      getGlobalQuestions({ forceRefresh: true }),
      getContacts({ forceRefresh: true }),
      getThemes({ forceRefresh: true }),
      getGuestEntries({ forceRefresh: true }),
      getSettings({ forceRefresh: true }),
    ]);

  const data = {
    trainings,
    responses,
    globalQuestions,
    contacts,
    themes,
    guestEntries,
    settings,
    exportedAt: new Date().toISOString(),
    version: '4.0-firebase',
  };
  return JSON.stringify(data, null, 2);
};

export const importAllData = async (jsonString: string): Promise<boolean> => {
  try {
    const data = JSON.parse(jsonString);
    if (!data.trainings) throw new Error('Format data tidak valid');

    const batchSize = 450;
    let batch = writeBatch(db);
    let count = 0;

    const commitBatch = async () => {
      await batch.commit();
      batch = writeBatch(db);
      count = 0;
    };

    const addToBatch = async (col: string, item: { id: string }) => {
      const cleanItem = sanitizeData(item);
      batch.set(doc(db, col, item.id), cleanItem);
      count++;
      if (count >= batchSize) await commitBatch();
    };

    if (data.trainings) for (const i of data.trainings) await addToBatch('trainings', i);
    if (data.responses) for (const i of data.responses) await addToBatch('responses', i);
    if (data.globalQuestions)
      for (const i of data.globalQuestions) await addToBatch('global_questions', i);
    if (data.contacts) for (const i of data.contacts) await addToBatch('contacts', i);
    if (data.themes) for (const i of data.themes) await addToBatch('themes', i);
    if (data.guestEntries) for (const i of data.guestEntries) await addToBatch('guest_entries', i);
    if (data.settings) batch.set(doc(db, 'settings', 'global'), sanitizeData(data.settings));

    if (count > 0) await commitBatch();

    Object.values(CACHE_KEYS).forEach((key) => localStorage.removeItem(key));

    return true;
  } catch (error) {
    console.error('Import failed:', error);
    return false;
  }
};
