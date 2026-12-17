import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { QueryDocumentSnapshot, DocumentData } from 'firebase/firestore';
import {
  COMMENTS_PAGE_SIZE,
  STATS_VERSION,
  getPaginatedComments,
  getTrainingById,
  getResponses,
  deleteFacilitatorResponses,
  getSettings,
  saveTraining,
  recalculateTrainingStats,
  renameFacilitator,
  toggleFacilitatorVisibility,
  updateFacilitatorSubject,
  updateFacilitatorsOrder,
  hideFacilitatorQuestions,
  updateFacilitatorQuestionLabel,
  toggleResponseCommentVisibility,
  toSessionStatsKey,
} from '../services/storageService';
import {
  Training,
  Response,
  QuestionType,
  Question,
  ProcessDistributionCount,
  FacilitatorSessionStats,
} from '../types';
import {
  ArrowLeft,
  User,
  Layout,
  Quote,
  Calendar,
  Award,
  Trash2,
  Lock,
  UserCheck,
  AlertTriangle,
  RefreshCw,
  Eye,
  EyeOff,
  Save,
  Pencil,
  X,
  ArrowUp,
  ArrowDown,
  Settings2,
  CheckSquare,
  Square,
  Edit2,
  Check,
  ListOrdered,
  ChevronDown,
} from 'lucide-react';

// --- HELPER FUNCTIONS ---
const formatDateID = (dateStr: string) => {
  if (!dateStr) return '';
  return new Date(dateStr).toLocaleDateString('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
};

const getLabel = (val: number, type: QuestionType) => {
  if (type === 'text') return '';
  if (type === 'star') {
    if (val >= 4.2) return 'Sangat Baik';
    if (val >= 3.4) return 'Baik';
    if (val >= 2.6) return 'Cukup';
    if (val >= 1.8) return 'Sedang';
    return 'Kurang';
  } else {
    if (val >= 86) return 'Sangat Baik';
    if (val >= 76) return 'Baik';
    if (val >= 56) return 'Sedang';
    return 'Kurang';
  }
};

const getLabelColor = (val: number, type: QuestionType) => {
  if (type === 'star') {
    if (val >= 4.2) return 'text-emerald-600 bg-emerald-50 border-emerald-200';
    if (val >= 3.4) return 'text-blue-600 bg-blue-50 border-blue-200';
    if (val >= 2.6) return 'text-yellow-600 bg-yellow-50 border-yellow-200';
    if (val >= 1.8) return 'text-orange-600 bg-orange-50 border-orange-200';
    return 'text-red-600 bg-red-50 border-red-200';
  } else {
    if (val >= 86) return 'text-emerald-600 bg-emerald-50 border-emerald-200';
    if (val >= 76) return 'text-blue-600 bg-blue-50 border-blue-200';
    if (val >= 56) return 'text-orange-600 bg-orange-50 border-orange-200';
    return 'text-red-600 bg-red-50 border-red-200';
  }
};

const getCombinedAverageFromStats = (
  questionSums: Record<string, number>,
  questionCounts: Record<string, number>,
  qIds: string[]
) => {
  let totalSum = 0;
  let totalCount = 0;
  qIds.forEach((qId) => {
    const count = questionCounts[qId] || 0;
    const sum = questionSums[qId] || 0;
    if (count > 0) {
      totalSum += sum;
      totalCount += count;
    }
  });
  if (totalCount === 0) return 0;
  return Number((totalSum / totalCount).toFixed(2));
};

const calculateCombinedDistributionFromStats = (
  distributions: Record<string, ProcessDistributionCount> | undefined,
  qIds: string[]
) => {
  const counts = { k: 0, s: 0, b: 0, sb: 0, total: 0 };
  if (distributions) {
    qIds.forEach((qId) => {
      const d = distributions[qId];
      if (d) {
        counts.k += d.k;
        counts.s += d.s;
        counts.b += d.b;
        counts.sb += d.sb;
        counts.total += d.total;
      }
    });
  }

  if (counts.total === 0) return { k: '0.0', s: '0.0', b: '0.0', sb: '0.0', total: 0 };

  return {
    k: ((counts.k / counts.total) * 100).toFixed(1),
    s: ((counts.s / counts.total) * 100).toFixed(1),
    b: ((counts.b / counts.total) * 100).toFixed(1),
    sb: ((counts.sb / counts.total) * 100).toFixed(1),
    total: counts.total,
  };
};

const getCombinedTextAnswers = (
  responses: Response[],
  qIds: string[],
  isSuperAdmin: boolean
) => {
  const texts: { val: string; id: string; qId: string; isHidden: boolean }[] = [];
  responses.forEach((r) => {
    qIds.forEach((qId) => {
      const val = r.answers[qId];
      if (typeof val === 'string' && val.trim() !== '') {
        const isHidden = r.hiddenAnswers?.includes(qId) || false;
        if (isHidden && !isSuperAdmin) return;
        texts.push({ val, id: r.id, qId, isHidden });
      }
    });
  });
  return texts;
};

function calculateOverallFromStats(
  questionSums: Record<string, number>,
  questionCounts: Record<string, number>,
  qs: Question[]
) {
  const starQs = qs.filter((q) => q.type === 'star');
  let starAvg = 0;
  if (starQs.length > 0) {
    let totalScore = 0;
    let totalCount = 0;
    starQs.forEach((q) => {
      const c = questionCounts[q.id] || 0;
      const s = questionSums[q.id] || 0;
      if (c > 0) {
        totalScore += s;
        totalCount += c;
      }
    });
    starAvg = totalCount ? Number((totalScore / totalCount).toFixed(2)) : 0;
  }

  const sliderQs = qs.filter((q) => q.type === 'slider');
  let sliderAvg = 0;
  if (sliderQs.length > 0) {
    let totalScore = 0;
    let totalCount = 0;
    sliderQs.forEach((q) => {
      const c = questionCounts[q.id] || 0;
      const s = questionSums[q.id] || 0;
      if (c > 0) {
        totalScore += s;
        totalCount += c;
      }
    });
    sliderAvg = totalCount ? Number((totalScore / totalCount).toFixed(2)) : 0;
  }

  return { starAvg, sliderAvg, hasStar: starQs.length > 0, hasSlider: sliderQs.length > 0 };
}

interface SessionData {
  statsKey: string;
  name: string;
  subject: string;
  date: string;
  responseCount: number;
  questionSums: Record<string, number>;
  questionCounts: Record<string, number>;
  distributions?: Record<string, ProcessDistributionCount>;
  isHidden?: boolean;
  hiddenQuestionIds?: string[];
  customLabels?: Record<string, string>;
  overall: {
    starAvg: number;
    sliderAvg: number;
    hasStar: boolean;
    hasSlider: boolean;
  };
}

interface SessionCommentsState {
  items: Response[];
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  loadedOnce: boolean;
  cursorDoc: QueryDocumentSnapshot<DocumentData> | null;
  fallbackOffset: number;
}

interface RestoreConfigItem {
  id: string;
  label: string;
  type: QuestionType;
  originalInferredType: QuestionType;
}

export const ResultsView: React.FC = () => {
  const { trainingId } = useParams<{ trainingId: string }>();

  const [training, setTraining] = useState<Training | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [isSyncingStats, setIsSyncingStats] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [activeTab, setActiveTab] = useState<'facilitator' | 'process'>('facilitator');

  // Lazy-loaded full responses ONLY used for orphan preview/restoration
  const [lazyResponses, setLazyResponses] = useState<Response[] | null>(null);
  const [isLoadingLazyResponses, setIsLoadingLazyResponses] = useState(false);

  // Paginated comments per session key
  const [commentsMap, setCommentsMap] = useState<Record<string, SessionCommentsState>>({});
  const commentsInFlightRef = useRef<Set<string>>(new Set());

  const isGuest = sessionStorage.getItem('isGuest') === 'true';
  const isSuperAdmin = sessionStorage.getItem('isSuperAdmin') === 'true';

  // Delete Session State
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [targetToDelete, setTargetToDelete] = useState<string | null>(null);
  const [deletePassword, setDeletePassword] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [sysDeletePass, setSysDeletePass] = useState('adm123');

  // Variable Management State
  const [isManageMode, setIsManageMode] = useState(false);
  const [scopeMode, setScopeMode] = useState<'global' | 'session'>('global');
  const [selectedVarIds, setSelectedVarIds] = useState<Set<string>>(new Set());
  const [isVarDeleteModalOpen, setIsVarDeleteModalOpen] = useState(false);
  const [varDeletePassword, setVarDeletePassword] = useState('');

  // Data Recovery State
  const [showRestoredData, setShowRestoredData] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [isRestoreModalOpen, setIsRestoreModalOpen] = useState(false);
  const [restoreConfigs, setRestoreConfigs] = useState<RestoreConfigItem[]>([]);

  // Rename Facilitator State (Superadmin)
  const [renamingTarget, setRenamingTarget] = useState<string | null>(null);
  const [renameInput, setRenameInput] = useState('');
  const [isSavingName, setIsSavingName] = useState(false);

  // Edit Subject State (Superadmin)
  const [editingSubjectKey, setEditingSubjectKey] = useState<string | null>(null);
  const [subjectInput, setSubjectInput] = useState('');
  const [isSavingSubject, setIsSavingSubject] = useState(false);

  // Reorder Facilitator State
  const [isReorderModalOpen, setIsReorderModalOpen] = useState(false);
  const [reorderList, setReorderList] = useState<{ key: string; name: string; subject: string }[]>([]);
  const [isSavingOrder, setIsSavingOrder] = useState(false);

  // Edit Question Label State (Superadmin)
  const [editingQuestionKey, setEditingQuestionKey] = useState<string | null>(null);
  const [questionLabelInput, setQuestionLabelInput] = useState('');
  const [isSavingLabel, setIsSavingLabel] = useState(false);

  // Fetch training + settings (and auto-backfill legacy trainings without stats)
  const fetchInitialData = useCallback(
    async (forceRefresh = false) => {
      if (!trainingId) return;
      if (forceRefresh) setIsRefreshing(true);

      try {
        const [tData, settingsData] = await Promise.all([
          getTrainingById(trainingId, {
            forceRefresh,
            onFreshData: (fresh) => {
              if (fresh) setTraining(fresh);
            },
          }),
          getSettings({
            forceRefresh,
            onFreshData: (s) => {
              if (s.deletePassword) setSysDeletePass(s.deletePassword);
            },
          }),
        ]);

        if (settingsData.deletePassword) setSysDeletePass(settingsData.deletePassword);

        let finalTraining = tData;
        if (finalTraining && (!finalTraining.stats || finalTraining.stats.version !== STATS_VERSION)) {
          setIsSyncingStats(true);
          try {
            const synced = await recalculateTrainingStats(finalTraining.id);
            if (synced) finalTraining = synced;
          } catch (e) {
            console.error('Auto-backfill stats failed:', e);
          } finally {
            setIsSyncingStats(false);
          }
        }

        setTraining(finalTraining);
      } finally {
        setLoading(false);
        setIsRefreshing(false);
      }
    },
    [trainingId]
  );

  useEffect(() => {
    fetchInitialData(false);
  }, [fetchInitialData]);

  const handleManualRefresh = async () => {
    commentsInFlightRef.current.clear();
    setCommentsMap({});
    setLazyResponses(null);
    await fetchInitialData(true);
  };

  const handleManualSync = async () => {
    if (!trainingId) return;
    setIsSyncingStats(true);
    try {
      const synced = await recalculateTrainingStats(trainingId);
      if (synced) setTraining(synced);
      commentsInFlightRef.current.clear();
      setCommentsMap({});
      setLazyResponses(null);
    } catch (error) {
      console.error('Manual sync failed:', error);
      alert('Gagal menyinkronkan statistik.');
    } finally {
      setIsSyncingStats(false);
    }
  };

  const ensureLazyResponses = useCallback(async (): Promise<Response[]> => {
    if (lazyResponses !== null) return lazyResponses;
    if (!trainingId) return [];
    setIsLoadingLazyResponses(true);
    try {
      const fetched = await getResponses(trainingId);
      setLazyResponses(fetched);
      return fetched;
    } finally {
      setIsLoadingLazyResponses(false);
    }
  }, [lazyResponses, trainingId]);

  const activeQuestions = useMemo(() => {
    if (!training) return [];
    return activeTab === 'facilitator' ? training.facilitatorQuestions : training.processQuestions;
  }, [training, activeTab]);

  // O(Q) Orphan detection directly from training.stats.answeredQuestionIds
  const orphanedQuestionIds = useMemo(() => {
    if (!training || !training.stats) return [];
    const currentFacIds = new Set(training.facilitatorQuestions.map((q) => q.id));
    const currentProcIds = new Set(training.processQuestions.map((q) => q.id));

    // If lazyResponses are loaded, compute exact per-tab orphans
    if (lazyResponses) {
      const currentIds = activeTab === 'facilitator' ? currentFacIds : currentProcIds;
      const orphans = new Set<string>();
      lazyResponses
        .filter((r) => r.type === activeTab)
        .forEach((r) => {
          if (r.answers) {
            Object.keys(r.answers).forEach((qId) => {
              if (!currentIds.has(qId)) orphans.add(qId);
            });
          }
        });
      return Array.from(orphans);
    }

    // Fast path via stats without downloading all responses
    const facilitatorSessionsMap: Record<string, FacilitatorSessionStats> =
      training.stats.facilitatorSessions || {};
    const facNumericIds = new Set<string>();
    (Object.values(facilitatorSessionsMap) as FacilitatorSessionStats[]).forEach((s) => {
      Object.keys(s.questionCounts || {}).forEach((id) => facNumericIds.add(id));
    });
    const procNumericIds = new Set(Object.keys(training.stats.process?.questionCounts || {}));

    const orphans = new Set<string>();
    (training.stats.answeredQuestionIds || []).forEach((qId) => {
      if (activeTab === 'facilitator') {
        if (!currentFacIds.has(qId)) {
          // Exclude IDs clearly belonging only to process
          if (!currentProcIds.has(qId) && !procNumericIds.has(qId)) {
            orphans.add(qId);
          } else if (facNumericIds.has(qId)) {
            orphans.add(qId);
          }
        }
      } else {
        if (!currentProcIds.has(qId)) {
          if (!currentFacIds.has(qId) && !facNumericIds.has(qId)) {
            orphans.add(qId);
          } else if (procNumericIds.has(qId)) {
            orphans.add(qId);
          }
        }
      }
    });
    return Array.from(orphans);
  }, [training, activeTab, lazyResponses]);

  const effectiveQuestions = useMemo(() => {
    if (!showRestoredData || orphanedQuestionIds.length === 0) return activeQuestions;
    const filteredLazy = lazyResponses?.filter((r) => r.type === activeTab) || [];
    const restoredQuestions: Question[] = orphanedQuestionIds.map((id) => {
      let inferredType: QuestionType = 'star';
      const sample = filteredLazy.find((r) => r.answers[id] !== undefined);
      if (sample) {
        const val = sample.answers[id];
        if (typeof val === 'string') inferredType = 'text';
        else if (typeof val === 'number') inferredType = val > 5 ? 'slider' : 'star';
      } else if (training?.stats) {
        // Fallback inference from stats
        if (
          activeTab === 'process' &&
          (training.stats.process.questionCounts[id] || 0) > 0
        ) {
          const avg =
            (training.stats.process.questionSums[id] || 0) /
            training.stats.process.questionCounts[id];
          inferredType = avg > 5 ? 'slider' : 'star';
        } else {
          const facilitatorSessionsList = Object.values(
            training.stats.facilitatorSessions || {}
          ) as FacilitatorSessionStats[];
          const sessWithId = facilitatorSessionsList.find(
            (s) => (s.questionCounts[id] || 0) > 0
          );
          if (sessWithId) {
            const avg =
              (sessWithId.questionSums[id] || 0) / sessWithId.questionCounts[id];
            inferredType = avg > 5 ? 'slider' : 'star';
          }
        }
      }
      return { id, label: `(Data Lama) ID: ${id.substring(0, 4)}...`, type: inferredType };
    });
    return [...activeQuestions, ...restoredQuestions];
  }, [activeQuestions, orphanedQuestionIds, showRestoredData, lazyResponses, activeTab, training]);

  // Build flatSessions from training.stats (zero raw response reads!)
  const flatSessions = useMemo<SessionData[]>(() => {
    if (!training || !training.stats) return [];

    if (activeTab === 'process') {
      const proc = training.stats.process;
      if (!proc || proc.responseCount === 0) return [];
      const overall = calculateOverallFromStats(
        proc.questionSums || {},
        proc.questionCounts || {},
        effectiveQuestions
      );
      return [
        {
          statsKey: 'process',
          name: 'Evaluasi Penyelenggaraan',
          subject: 'Umum',
          date: '',
          responseCount: proc.responseCount,
          questionSums: proc.questionSums || {},
          questionCounts: proc.questionCounts || {},
          distributions: proc.distributions || {},
          isHidden: false,
          hiddenQuestionIds: [],
          customLabels: {},
          overall,
        },
      ];
    }

    const facilitatorSessionsEntries = Object.entries(
      training.stats.facilitatorSessions || {}
    ) as [string, FacilitatorSessionStats][];

    let sessions: SessionData[] = facilitatorSessionsEntries
      .filter(([, sess]) => sess.responseCount > 0)
      .map(([statsKey, sess]) => {
        let name = sess.name.trim();
        let subject = sess.subject.trim();
        let date = '';
        let isHidden = false;
        let hiddenQuestionIds: string[] = [];
        let customLabels: Record<string, string> = {};

        const matchingFacs = training.facilitators.filter(
          (f) =>
            f.name.trim().toLowerCase() === name.toLowerCase() &&
            f.subject.trim().toLowerCase() === subject.toLowerCase()
        );
        const bestMatch = matchingFacs.find((f) => f.sessionDate) || matchingFacs[0];

        if (bestMatch) {
          name = bestMatch.name;
          subject = bestMatch.subject;
          date = bestMatch.sessionDate;
          isHidden = !!bestMatch.isHidden;
          hiddenQuestionIds = bestMatch.hiddenQuestionIds || [];
          customLabels = bestMatch.customLabels || {};
        }

        const overall = calculateOverallFromStats(
          sess.questionSums || {},
          sess.questionCounts || {},
          effectiveQuestions
        );

        return {
          statsKey,
          name,
          subject,
          date,
          responseCount: sess.responseCount,
          questionSums: sess.questionSums || {},
          questionCounts: sess.questionCounts || {},
          isHidden,
          hiddenQuestionIds,
          customLabels,
          overall,
        };
      });

    if (isGuest) {
      sessions = sessions.filter((s) => !s.isHidden);
    }

    sessions.sort((a, b) => {
      const facA = training.facilitators.find(
        (f) =>
          f.name.trim().toLowerCase() === a.name.trim().toLowerCase() &&
          f.subject.trim().toLowerCase() === a.subject.trim().toLowerCase()
      );
      const facB = training.facilitators.find(
        (f) =>
          f.name.trim().toLowerCase() === b.name.trim().toLowerCase() &&
          f.subject.trim().toLowerCase() === b.subject.trim().toLowerCase()
      );
      const orderA = facA?.order || 0;
      const orderB = facB?.order || 0;
      if (orderA !== orderB) return orderA - orderB;
      if (a.date && b.date) {
        if (a.date < b.date) return -1;
        if (a.date > b.date) return 1;
      }
      return 0;
    });

    return sessions;
  }, [training, activeTab, effectiveQuestions, isGuest]);

  // Paginated comment loader for a specific session
  const loadSessionComments = useCallback(
    async (session: SessionData, reset = false) => {
      if (!trainingId) return;
      const cacheKey = `${activeTab}:${session.statsKey}`;

      if (reset && commentsInFlightRef.current.has(cacheKey)) return;
      commentsInFlightRef.current.add(cacheKey);

      const prevState = commentsMap[cacheKey];
      setCommentsMap((prev) => ({
        ...prev,
        [cacheKey]: {
          items: reset ? [] : prev[cacheKey]?.items || [],
          loading: reset,
          loadingMore: !reset,
          hasMore: prev[cacheKey]?.hasMore || false,
          loadedOnce: prev[cacheKey]?.loadedOnce || false,
          cursorDoc: prev[cacheKey]?.cursorDoc || null,
          fallbackOffset: prev[cacheKey]?.fallbackOffset || 0,
        },
      }));

      try {
        const res = await getPaginatedComments({
          trainingId,
          type: activeTab,
          targetName: activeTab === 'facilitator' ? session.name : undefined,
          targetSubject: activeTab === 'facilitator' ? session.subject : undefined,
          pageSize: COMMENTS_PAGE_SIZE,
          cursorDoc: reset ? null : prevState?.cursorDoc || null,
          fallbackOffset: reset ? 0 : prevState?.fallbackOffset || 0,
        });

        setCommentsMap((prev) => ({
          ...prev,
          [cacheKey]: {
            items: reset ? res.items : [...(prev[cacheKey]?.items || []), ...res.items],
            loading: false,
            loadingMore: false,
            hasMore: res.hasMore,
            loadedOnce: true,
            cursorDoc: res.lastDoc,
            fallbackOffset: res.nextFallbackOffset,
          },
        }));
      } finally {
        commentsInFlightRef.current.delete(cacheKey);
      }
    },
    [trainingId, activeTab, commentsMap]
  );

  // Automatically load initial page (15 comments) per visible session ONLY if there are text questions
  const hasTextQuestions = useMemo(
    () => effectiveQuestions.some((q) => q.type === 'text'),
    [effectiveQuestions]
  );

  useEffect(() => {
    if (!hasTextQuestions || flatSessions.length === 0) return;

    flatSessions.forEach((session) => {
      const cacheKey = `${activeTab}:${session.statsKey}`;
      if (!commentsMap[cacheKey]?.loadedOnce && !commentsInFlightRef.current.has(cacheKey)) {
        loadSessionComments(session, true);
      }
    });
  }, [hasTextQuestions, flatSessions, activeTab, commentsMap, loadSessionComments]);

  const grandStats = useMemo(() => {
    let grandAvg = 0;
    let grandAvgLabel = '';
    let grandAvgColor = '';
    if (activeTab === 'facilitator' && flatSessions.length > 0) {
      let totalSessionAvg = 0;
      let sessionCount = 0;
      flatSessions.forEach((session) => {
        if (session.isHidden) return;

        let sessionTotalScore = 0;
        let sessionMetricCount = 0;
        effectiveQuestions.forEach((q) => {
          if (
            q.type !== 'text' &&
            (!session.hiddenQuestionIds || !session.hiddenQuestionIds.includes(q.id))
          ) {
            const count = session.questionCounts[q.id] || 0;
            const sum = session.questionSums[q.id] || 0;
            if (count > 0) {
              sessionTotalScore += sum / count;
              sessionMetricCount++;
            }
          }
        });
        if (sessionMetricCount > 0) {
          totalSessionAvg += sessionTotalScore / sessionMetricCount;
          sessionCount++;
        }
      });
      if (sessionCount > 0) {
        grandAvg = Number((totalSessionAvg / sessionCount).toFixed(2));
        const type: QuestionType = grandAvg > 5 ? 'slider' : 'star';
        grandAvgLabel = getLabel(grandAvg, type);
        grandAvgColor = getLabelColor(grandAvg, type);
      }
    }
    return { grandAvg, grandAvgLabel, grandAvgColor };
  }, [flatSessions, effectiveQuestions, activeTab]);

  const handleToggleComment = async (
    cacheKey: string,
    responseId: string,
    qId: string,
    currentHidden: boolean
  ) => {
    try {
      await toggleResponseCommentVisibility(responseId, qId, !currentHidden);
      setCommentsMap((prev) => {
        const entry = prev[cacheKey];
        if (!entry) return prev;
        return {
          ...prev,
          [cacheKey]: {
            ...entry,
            items: entry.items.map((r) => {
              if (r.id === responseId) {
                const hiddenAnswers = r.hiddenAnswers || [];
                return {
                  ...r,
                  hiddenAnswers: !currentHidden
                    ? [...hiddenAnswers, qId]
                    : hiddenAnswers.filter((id) => id !== qId),
                };
              }
              return r;
            }),
          },
        };
      });
    } catch (error) {
      alert('Gagal menyembunyikan komentar');
    }
  };

  const handleInitiateDelete = (name: string) => {
    setTargetToDelete(name);
    setDeletePassword('');
    setIsDeleteModalOpen(true);
  };

  const handleDeleteConfirm = async () => {
    if (deletePassword !== sysDeletePass) {
      alert('Kata sandi salah!');
      return;
    }
    if (trainingId && targetToDelete) {
      setIsDeleting(true);
      try {
        await deleteFacilitatorResponses(trainingId, targetToDelete);
        const fresh = await getTrainingById(trainingId, { forceRefresh: true });
        if (fresh) setTraining(fresh);
        commentsInFlightRef.current.clear();
        setCommentsMap({});
        setLazyResponses(null);
        setIsDeleteModalOpen(false);
        setTargetToDelete(null);
      } catch (error) {
        alert('Gagal menghapus data.');
      } finally {
        setIsDeleting(false);
      }
    }
  };

  // --- VARIABLE SELECTION LOGIC ---
  const handleToggleSelectVariable = (qIds: string[], sessionKey: string) => {
    const newSet = new Set(selectedVarIds);

    const isGroupSelected = qIds.every((qId) => {
      const key = scopeMode === 'global' ? `GLOBAL:${qId}` : `SESSION:${sessionKey}:${qId}`;
      return newSet.has(key);
    });

    qIds.forEach((qId) => {
      const key =
        scopeMode === 'global' ? `GLOBAL:${qId}` : `SESSION:${sessionKey}:${qId}`;
      if (isGroupSelected) newSet.delete(key);
      else newSet.add(key);
    });

    setSelectedVarIds(newSet);
  };

  const isVariableSelected = (qIds: string[], sessionKey: string) => {
    return qIds.every((qId) => {
      if (scopeMode === 'global') {
        return selectedVarIds.has(`GLOBAL:${qId}`);
      } else {
        return selectedVarIds.has(`SESSION:${sessionKey}:${qId}`);
      }
    });
  };

  // --- DELETE VARIABLES LOGIC ---
  const handleDeleteVariablesConfirm = async () => {
    if (varDeletePassword !== sysDeletePass) {
      alert('Kata sandi salah!');
      return;
    }
    if (!training) return;
    setIsDeleting(true);

    try {
      if (scopeMode === 'global') {
        const idsToDelete = new Set<string>();
        selectedVarIds.forEach((k) => {
          if (k.startsWith('GLOBAL:')) idsToDelete.add(k.split(':')[1]);
        });

        const updatedTraining = { ...training };
        if (activeTab === 'facilitator') {
          updatedTraining.facilitatorQuestions = updatedTraining.facilitatorQuestions.filter(
            (q) => !idsToDelete.has(q.id)
          );
        } else {
          updatedTraining.processQuestions = updatedTraining.processQuestions.filter(
            (q) => !idsToDelete.has(q.id)
          );
        }
        await saveTraining(updatedTraining);
        setTraining(updatedTraining);
      } else {
        const sessionMap: Record<string, string[]> = {};
        selectedVarIds.forEach((k) => {
          if (k.startsWith('SESSION:')) {
            const parts = k.split(':');
            const sessKey = parts[1];
            const qId = parts[2];
            if (!sessionMap[sessKey]) sessionMap[sessKey] = [];
            sessionMap[sessKey].push(qId);
          }
        });

        for (const [sessKey, qIds] of Object.entries(sessionMap)) {
          const [name, subject] = sessKey.split('|');
          await hideFacilitatorQuestions(training.id, name, subject, qIds);
        }

        const refreshedTraining = await getTrainingById(training.id, { forceRefresh: true });
        if (refreshedTraining) setTraining(refreshedTraining);
      }

      setIsVarDeleteModalOpen(false);
      setIsManageMode(false);
      setSelectedVarIds(new Set());
      setVarDeletePassword('');
      setScopeMode('global');
    } catch (error) {
      console.error('Failed to delete variables', error);
      alert('Gagal memproses variabel.');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleToggleShowRestored = async () => {
    if (!showRestoredData) {
      await ensureLazyResponses();
    }
    setShowRestoredData((prev) => !prev);
  };

  const handleInitiateRestore = async () => {
    if (!training || orphanedQuestionIds.length === 0) return;
    const fetched = await ensureLazyResponses();
    const filteredLazy = fetched.filter((r) => r.type === activeTab);

    const configs: RestoreConfigItem[] = orphanedQuestionIds.map((id) => {
      let inferredType: QuestionType = 'star';
      const sample = filteredLazy.find((r) => r.answers[id] !== undefined);
      if (sample) {
        const val = sample.answers[id];
        if (typeof val === 'string') inferredType = 'text';
        else if (typeof val === 'number') inferredType = val > 5 ? 'slider' : 'star';
      }
      return { id, label: '', type: inferredType, originalInferredType: inferredType };
    });
    setRestoreConfigs(configs);
    setIsRestoreModalOpen(true);
  };

  const handleUpdateRestoreConfig = (
    index: number,
    field: keyof RestoreConfigItem,
    value: string
  ) => {
    const newConfigs = [...restoreConfigs];
    newConfigs[index] = { ...newConfigs[index], [field]: value };
    setRestoreConfigs(newConfigs);
  };

  const handleMoveUp = (index: number) => {
    if (index === 0) return;
    const newConfigs = [...restoreConfigs];
    [newConfigs[index - 1], newConfigs[index]] = [newConfigs[index], newConfigs[index - 1]];
    setRestoreConfigs(newConfigs);
  };

  const handleMoveDown = (index: number) => {
    if (index === restoreConfigs.length - 1) return;
    const newConfigs = [...restoreConfigs];
    [newConfigs[index], newConfigs[index + 1]] = [newConfigs[index + 1], newConfigs[index]];
    setRestoreConfigs(newConfigs);
  };

  const handleRemoveRestoreConfig = (index: number) => {
    if (confirm('Hapus variabel ini?')) {
      const newConfigs = [...restoreConfigs];
      newConfigs.splice(index, 1);
      setRestoreConfigs(newConfigs);
    }
  };

  const handleExecuteRestore = async () => {
    if (!training) return;
    const missingLabels = restoreConfigs.some((c) => !c.label.trim());
    if (missingLabels) {
      alert('Isi nama variabel.');
      return;
    }
    setIsRestoring(true);
    try {
      const restoredQuestions: Question[] = restoreConfigs.map((cfg) => ({
        id: cfg.id,
        label: cfg.label,
        type: cfg.type,
      }));
      const updatedTraining = { ...training };
      if (activeTab === 'facilitator') {
        updatedTraining.facilitatorQuestions = [
          ...updatedTraining.facilitatorQuestions,
          ...restoredQuestions,
        ];
      } else {
        updatedTraining.processQuestions = [
          ...updatedTraining.processQuestions,
          ...restoredQuestions,
        ];
      }
      await saveTraining(updatedTraining);
      const synced = await recalculateTrainingStats(updatedTraining.id);
      setTraining(synced || updatedTraining);
      setShowRestoredData(false);
      setIsRestoreModalOpen(false);
      alert('Berhasil.');
    } catch (error) {
      alert('Error.');
    } finally {
      setIsRestoring(false);
    }
  };

  const handleStartRename = (name: string) => {
    setRenamingTarget(name);
    setRenameInput(name);
  };
  const handleCancelRename = () => {
    setRenamingTarget(null);
    setRenameInput('');
  };

  const handleSaveRename = async () => {
    if (!training || !renamingTarget || !renameInput.trim()) return;
    if (renamingTarget === renameInput.trim()) {
      handleCancelRename();
      return;
    }
    setIsSavingName(true);
    try {
      await renameFacilitator(training.id, renamingTarget, renameInput.trim());
      const fresh = await getTrainingById(training.id, { forceRefresh: true });
      if (fresh) setTraining(fresh);
      commentsInFlightRef.current.clear();
      setCommentsMap({});
      setLazyResponses(null);
      handleCancelRename();
    } catch (error) {
      alert('Gagal mengubah nama. Coba lagi.');
      console.error(error);
    } finally {
      setIsSavingName(false);
    }
  };

  const handleStartSubjectRename = (name: string, subject: string) => {
    setEditingSubjectKey(`${name}|${subject}`);
    setSubjectInput(subject);
  };
  const handleCancelSubjectRename = () => {
    setEditingSubjectKey(null);
    setSubjectInput('');
  };

  const handleSaveSubjectRename = async (name: string, oldSubject: string) => {
    if (!training || !subjectInput.trim()) return;
    if (subjectInput.trim() === oldSubject) {
      handleCancelSubjectRename();
      return;
    }
    setIsSavingSubject(true);
    try {
      await updateFacilitatorSubject(training.id, name, oldSubject, subjectInput.trim());
      const fresh = await getTrainingById(training.id, { forceRefresh: true });
      if (fresh) setTraining(fresh);
      commentsInFlightRef.current.clear();
      setCommentsMap({});
      setLazyResponses(null);
      handleCancelSubjectRename();
    } catch (error) {
      alert('Gagal mengubah materi. Coba lagi.');
      console.error(error);
    } finally {
      setIsSavingSubject(false);
    }
  };

  const handleToggleVisibility = async (name: string, currentHidden: boolean) => {
    if (!training) return;
    const confirmMsg = currentHidden
      ? `Tampilkan kembali rekap untuk "${name}"?`
      : `Sembunyikan rekap untuk "${name}" dari Laporan Evaluasi?`;
    if (!confirm(confirmMsg)) return;
    try {
      await toggleFacilitatorVisibility(training.id, name, !currentHidden);
      const fresh = await getTrainingById(training.id, { forceRefresh: true });
      if (fresh) setTraining(fresh);
    } catch (error) {
      alert('Gagal mengubah visibilitas.');
      console.error(error);
    }
  };

  const openReorderModal = () => {
    if (!training) return;
    const list = flatSessions.map((s) => ({
      key: `${s.name}|${s.subject}`,
      name: s.name,
      subject: s.subject,
    }));
    setReorderList(list);
    setIsReorderModalOpen(true);
  };

  const handleMoveFacilitator = (index: number, direction: -1 | 1) => {
    const newList = [...reorderList];
    if (direction === -1 && index === 0) return;
    if (direction === 1 && index === newList.length - 1) return;
    const targetIndex = index + direction;
    [newList[index], newList[targetIndex]] = [newList[targetIndex], newList[index]];
    setReorderList(newList);
  };

  const saveFacilitatorOrder = async () => {
    if (!training) return;
    setIsSavingOrder(true);
    try {
      const updatedFacilitators = [...training.facilitators];
      reorderList.forEach((item, index) => {
        const newOrder = index + 1;
        updatedFacilitators.forEach((f) => {
          if (
            f.name.trim().toLowerCase() === item.name.trim().toLowerCase() &&
            f.subject.trim().toLowerCase() === item.subject.trim().toLowerCase()
          ) {
            f.order = newOrder;
          }
        });
      });
      await updateFacilitatorsOrder(training.id, updatedFacilitators);
      setTraining({ ...training, facilitators: updatedFacilitators });
      setIsReorderModalOpen(false);
    } catch (error) {
      alert('Gagal menyimpan urutan.');
      console.error(error);
    } finally {
      setIsSavingOrder(false);
    }
  };

  const handleStartLabelEdit = (sessionKey: string, qId: string, currentLabel: string) => {
    setEditingQuestionKey(`${sessionKey}|${qId}`);
    setQuestionLabelInput(currentLabel);
  };

  const handleCancelLabelEdit = () => {
    setEditingQuestionKey(null);
    setQuestionLabelInput('');
  };

  const handleSaveLabelEdit = async (
    sessionName: string,
    sessionSubject: string,
    qIds: string[]
  ) => {
    if (!training || !questionLabelInput.trim()) return;
    setIsSavingLabel(true);
    try {
      await Promise.all(
        qIds.map((id) =>
          updateFacilitatorQuestionLabel(
            training.id,
            sessionName,
            sessionSubject,
            id,
            questionLabelInput.trim()
          )
        )
      );

      const updatedTraining = { ...training };
      updatedTraining.facilitators = updatedTraining.facilitators.map((f) => {
        if (f.name === sessionName && f.subject === sessionSubject) {
          const currentLabels = f.customLabels || {};
          const newLabels = { ...currentLabels };
          qIds.forEach((id) => {
            newLabels[id] = questionLabelInput.trim();
          });
          return { ...f, customLabels: newLabels };
        }
        return f;
      });
      setTraining(updatedTraining);
      handleCancelLabelEdit();
    } catch (error) {
      alert('Gagal mengubah label.');
      console.error(error);
    } finally {
      setIsSavingLabel(false);
    }
  };

  if (loading || !training) {
    return <div className="p-8 text-center text-slate-500">Memuat Laporan...</div>;
  }

  return (
    <div className="min-h-screen bg-slate-50 font-sans pb-24">
      {/* Header */}
      <div className="bg-white border-b border-slate-200 sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-4 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <Link
              to={isGuest ? '/guest/dashboard' : '/admin/dashboard'}
              className="p-2 hover:bg-slate-100 rounded-full text-slate-500 transition mt-1"
            >
              <ArrowLeft size={20} />
            </Link>
            <div>
              <h1 className="text-lg font-bold text-slate-800">Laporan Hasil Evaluasi</h1>
              <div className="flex flex-col gap-1 mt-1">
                <span className="text-sm font-bold text-slate-700">{training.title}</span>
                {(training.learningMethod || training.location) && (
                  <span className="text-xs text-slate-500 mt-0.5">
                    {training.learningMethod && `Metode Pembelajaran ${training.learningMethod} `}
                    {training.location &&
                      `Di UPT Pelatihan Kesehatan Masyarakat Kampus ${training.location}`}
                  </span>
                )}
                <span className="text-[10px] text-slate-400 flex items-center gap-1.5 mt-0.5">
                  <Calendar size={10} />
                  Periode: {formatDateID(training.startDate)} s/d {formatDateID(training.endDate)}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start md:self-center">
            <button
              onClick={handleManualRefresh}
              disabled={isRefreshing || isSyncingStats}
              className="px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 bg-white border border-slate-200 text-slate-600 hover:bg-slate-50 shadow-sm disabled:opacity-60"
              title="Muat ulang data terbaru"
            >
              <RefreshCw size={14} className={isRefreshing ? 'animate-spin text-indigo-600' : ''} />
              {isRefreshing ? 'Memuat...' : 'Refresh'}
            </button>

            {!isGuest && (
              <div className="flex items-center gap-2">
                <button
                  onClick={handleManualSync}
                  disabled={isSyncingStats}
                  className="px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 bg-indigo-50 border border-indigo-200 text-indigo-700 hover:bg-indigo-100 shadow-sm disabled:opacity-60"
                  title="Hitung ulang ringkasan statistik langsung dari seluruh dokumen respon"
                >
                  <RefreshCw size={14} className={isSyncingStats ? 'animate-spin' : ''} />
                  {isSyncingStats ? 'Menyinkronkan...' : 'Sinkronkan Ulang'}
                </button>
                {activeTab === 'facilitator' && (
                  <button
                    onClick={openReorderModal}
                    className="px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-2 bg-white border border-slate-200 text-slate-600 hover:bg-slate-50 shadow-sm"
                  >
                    <ListOrdered size={16} />
                    Atur Posisi
                  </button>
                )}
                <button
                  onClick={() => {
                    setIsManageMode(!isManageMode);
                    setSelectedVarIds(new Set());
                    setScopeMode('global');
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-2 border ${
                    isManageMode
                      ? 'bg-red-50 border-red-200 text-red-600'
                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Settings2 size={16} />
                  {isManageMode ? 'Batal Kelola' : 'Kelola Variabel'}
                </button>
              </div>
            )}

            <div className="bg-slate-100 p-1 rounded-lg flex gap-1">
              <button
                onClick={() => {
                  setActiveTab('facilitator');
                  setShowRestoredData(false);
                }}
                className={`px-4 py-1.5 rounded-md text-sm font-semibold transition ${
                  activeTab === 'facilitator'
                    ? 'bg-white text-indigo-600 shadow-sm'
                    : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                Fasilitator
              </button>
              <button
                onClick={() => {
                  setActiveTab('process');
                  setShowRestoredData(false);
                }}
                className={`px-4 py-1.5 rounded-md text-sm font-semibold transition ${
                  activeTab === 'process'
                    ? 'bg-white text-indigo-600 shadow-sm'
                    : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                Penyelenggaraan
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {isSyncingStats && (
          <div className="mb-6 bg-indigo-50 border border-indigo-200 rounded-xl p-4 flex items-center gap-3 text-sm text-indigo-800 font-medium shadow-sm">
            <RefreshCw size={18} className="animate-spin text-indigo-600 shrink-0" />
            <span>Menyinkronkan ringkasan statistik data lama secara otomatis...</span>
          </div>
        )}

        {/* --- RECOVERY BANNER --- */}
        {orphanedQuestionIds.length > 0 && !isGuest && (
          <div className="mb-6 bg-amber-50 border border-amber-200 rounded-xl p-4 flex flex-col sm:flex-row items-center justify-between gap-4 animate-in fade-in slide-in-from-top-4 shadow-sm">
            <div className="flex items-start gap-3">
              <div className="bg-amber-100 p-2 rounded-full text-amber-600 shrink-0">
                <AlertTriangle size={24} />
              </div>
              <div>
                <h3 className="font-bold text-amber-800 text-sm">
                  Terdeteksi Data Lama / Terhapus
                </h3>
                <p className="text-xs text-amber-700 mt-1 leading-relaxed">
                  Sistem mendeteksi data penilaian untuk{' '}
                  <strong>{orphanedQuestionIds.length} variabel</strong> yang telah dihapus.
                </p>
              </div>
            </div>
            <div className="flex gap-2 shrink-0">
              <button
                onClick={handleToggleShowRestored}
                disabled={isLoadingLazyResponses}
                className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-bold transition shadow-sm border disabled:opacity-60 ${
                  showRestoredData
                    ? 'bg-white text-amber-800 border-amber-300'
                    : 'bg-amber-100 border-amber-200 text-amber-800 hover:bg-amber-200'
                }`}
              >
                {isLoadingLazyResponses ? (
                  <RefreshCw size={16} className="animate-spin" />
                ) : showRestoredData ? (
                  <EyeOff size={16} />
                ) : (
                  <Eye size={16} />
                )}{' '}
                {showRestoredData ? 'Sembunyikan' : 'Lihat'}
              </button>
              {showRestoredData && (
                <button
                  onClick={handleInitiateRestore}
                  disabled={isRestoring || isLoadingLazyResponses}
                  className="flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-bold transition shadow-sm bg-emerald-600 text-white hover:bg-emerald-700 border border-emerald-700 disabled:opacity-50"
                >
                  <Pencil size={16} /> Pulihkan
                </button>
              )}
            </div>
          </div>
        )}

        {/* --- GRAND SUMMARY --- */}
        {activeTab === 'facilitator' && grandStats.grandAvg > 0 && (
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 mb-6 flex flex-col md:flex-row items-center justify-between gap-4 relative overflow-hidden">
            <div className="absolute top-0 left-0 w-1.5 h-full bg-indigo-500"></div>
            <div className="flex items-center gap-4 z-10">
              <div className="bg-indigo-50 p-3 rounded-full text-indigo-600">
                <Award size={32} />
              </div>
              <div>
                <h2 className="text-lg font-bold text-slate-800">Rata-rata Keseluruhan</h2>
                <p className="text-slate-500 text-sm">
                  Akumulasi nilai akhir dari seluruh sesi fasilitator.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-6 z-10 bg-slate-50 px-6 py-3 rounded-xl border border-slate-100">
              <div className="text-right">
                <div className="text-3xl font-bold text-slate-900 leading-none">
                  {grandStats.grandAvg}
                </div>
                <div className="text-[10px] font-bold text-slate-400 mt-1 uppercase tracking-wider">
                  Nilai Rata-rata
                </div>
              </div>
              <div
                className={`px-4 py-1.5 rounded-lg border-2 font-bold text-xs uppercase tracking-wide shadow-sm ${grandStats.grandAvgColor}`}
              >
                {grandStats.grandAvgLabel}
              </div>
            </div>
          </div>
        )}

        {flatSessions.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-24 bg-white rounded-2xl border border-dashed border-slate-300">
            <div className="bg-slate-50 p-4 rounded-full mb-3 text-slate-400">
              <Layout size={32} />
            </div>
            <h3 className="text-lg font-semibold text-slate-700">Belum Ada Data</h3>
            <p className="text-slate-500 text-sm">
              Belum ada responden yang mengisi kategori ini.
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {flatSessions.map((session, idx) => {
              const dateStr = session.date ? formatDateID(session.date) : '';
              const isHidden = session.isHidden;
              const sessionKey = `${session.name}|${session.subject}`;
              const commentCacheKey = `${activeTab}:${session.statsKey}`;
              const commentState = commentsMap[commentCacheKey];
              const loadedComments = commentState?.items || [];
              const isEditingSubject = editingSubjectKey === sessionKey;

              const sessionQuestions = effectiveQuestions.map((q) => {
                if (session.customLabels && session.customLabels[q.id]) {
                  return { ...q, label: session.customLabels[q.id] };
                }
                return q;
              });

              const localGroupedQuestions = (() => {
                const groups: Record<string, { ids: string[]; type: QuestionType; label: string }> =
                  {};
                sessionQuestions.forEach((q) => {
                  const key = q.label.trim();
                  if (!groups[key]) {
                    groups[key] = { ids: [], type: q.type, label: q.label };
                  }
                  groups[key].ids.push(q.id);
                });
                return Object.values(groups);
              })();

              return (
                <div
                  key={`${session.name}-${session.subject}-${idx}`}
                  className={`bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden transition-opacity ${
                    isHidden ? 'opacity-70 grayscale-[0.5]' : 'opacity-100'
                  }`}
                >
                  {/* Card Header */}
                  <div className="bg-slate-50/50 px-5 py-3 border-b border-slate-100 flex items-center justify-between">
                    <div className="flex items-center gap-3 w-full">
                      <div
                        className={`p-1.5 rounded-lg shrink-0 ${
                          activeTab === 'facilitator'
                            ? 'bg-indigo-100 text-indigo-600'
                            : 'bg-orange-100 text-orange-600'
                        }`}
                      >
                        {activeTab === 'facilitator' ? <User size={18} /> : <Layout size={18} />}
                      </div>
                      <div className="flex flex-col w-full">
                        <div className="flex items-center gap-2">
                          {renamingTarget === session.name && activeTab === 'facilitator' ? (
                            <div className="flex items-center gap-2 w-full max-w-md animate-in fade-in">
                              <input
                                type="text"
                                value={renameInput}
                                onChange={(e) => setRenameInput(e.target.value)}
                                className="border border-indigo-300 rounded px-2 py-1 text-sm font-bold text-slate-800 w-full focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                autoFocus
                              />
                              <button
                                onClick={handleSaveRename}
                                disabled={isSavingName}
                                className="bg-emerald-600 text-white p-1 rounded hover:bg-emerald-700"
                              >
                                <Check size={16} />
                              </button>
                              <button
                                onClick={handleCancelRename}
                                className="bg-slate-300 text-slate-700 p-1 rounded hover:bg-slate-400"
                              >
                                <X size={16} />
                              </button>
                            </div>
                          ) : (
                            <>
                              <h3 className="font-bold text-slate-800 text-base flex items-center gap-2">
                                {activeTab === 'process'
                                  ? 'Hasil Evaluasi Penyelenggaraan'
                                  : session.name}
                                {isHidden && (
                                  <span className="text-[9px] bg-red-100 text-red-600 px-2 py-0.5 rounded-full border border-red-200 font-bold uppercase tracking-wide">
                                    Disembunyikan
                                  </span>
                                )}
                              </h3>
                              {isSuperAdmin && activeTab === 'facilitator' && (
                                <div className="flex items-center gap-1">
                                  <button
                                    onClick={() => handleStartRename(session.name)}
                                    className="text-slate-300 hover:text-indigo-600 hover:bg-indigo-50 p-1 rounded transition-colors"
                                    title="Edit Nama Fasilitator"
                                  >
                                    <Edit2 size={14} />
                                  </button>
                                  <button
                                    onClick={() => handleToggleVisibility(session.name, !!isHidden)}
                                    className={`p-1 rounded transition-colors ${
                                      isHidden
                                        ? 'text-red-400 hover:text-red-600 hover:bg-red-50'
                                        : 'text-slate-300 hover:text-indigo-600 hover:bg-indigo-50'
                                    }`}
                                    title={isHidden ? 'Tampilkan Rekap Ini' : 'Sembunyikan Rekap Ini'}
                                  >
                                    {isHidden ? <EyeOff size={14} /> : <Eye size={14} />}
                                  </button>
                                </div>
                              )}
                            </>
                          )}
                        </div>
                        <div className="flex items-center gap-2 text-xs text-slate-500 font-medium">
                          {activeTab === 'facilitator' &&
                            (isEditingSubject ? (
                              <div className="flex items-center gap-2 animate-in fade-in">
                                <input
                                  type="text"
                                  value={subjectInput}
                                  onChange={(e) => setSubjectInput(e.target.value)}
                                  className="border border-indigo-300 rounded px-2 py-0.5 text-xs text-slate-800 w-full min-w-[200px] focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                  autoFocus
                                />
                                <button
                                  onClick={() =>
                                    handleSaveSubjectRename(session.name, session.subject)
                                  }
                                  disabled={isSavingSubject}
                                  className="bg-emerald-600 text-white p-0.5 rounded hover:bg-emerald-700"
                                >
                                  <Check size={14} />
                                </button>
                                <button
                                  onClick={handleCancelSubjectRename}
                                  className="bg-slate-300 text-slate-700 p-0.5 rounded hover:bg-slate-400"
                                >
                                  <X size={14} />
                                </button>
                              </div>
                            ) : (
                              <span className="bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded border border-indigo-100 flex items-center gap-1 group/subject">
                                {session.subject}
                                {isSuperAdmin && (
                                  <button
                                    onClick={() =>
                                      handleStartSubjectRename(session.name, session.subject)
                                    }
                                    className="text-indigo-300 hover:text-indigo-800 ml-1 opacity-0 group-hover/subject:opacity-100 transition-opacity"
                                    title="Edit Materi (Superadmin)"
                                  >
                                    <Edit2 size={10} />
                                  </button>
                                )}
                              </span>
                            ))}
                          {dateStr && (
                            <span className="flex items-center gap-1">
                              <Calendar size={12} /> {dateStr}
                            </span>
                          )}
                          {activeTab === 'process' && training.processOrganizer && (
                            <span className="flex items-center gap-1">
                              <UserCheck size={12} /> {training.processOrganizer.name}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    {activeTab === 'facilitator' && !isGuest && (
                      <button
                        onClick={() => handleInitiateDelete(session.name)}
                        className="p-1.5 text-slate-400 hover:text-red-500 bg-white border border-slate-200 hover:bg-red-50 rounded transition-colors"
                        title="Hapus Nilai Fasilitator Ini"
                      >
                        <Trash2 size={16} />
                      </button>
                    )}
                  </div>

                  {/* Session Details */}
                  <div className="p-4">
                    {/* Sub-Header Stats */}
                    <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-4 gap-3 border-b border-slate-50 pb-2">
                      <div className="flex items-center gap-3">
                        <div className="flex gap-2">
                          {session.overall.hasStar && (
                            <div className="px-2 py-0.5 bg-yellow-50 border border-yellow-200 rounded-lg flex items-center gap-1.5">
                              <span className="text-[9px] uppercase font-bold text-yellow-600 tracking-wider">
                                BINTANG
                              </span>
                              <span className="text-xs font-bold text-slate-800">
                                {session.overall.starAvg}
                              </span>
                            </div>
                          )}
                          {session.overall.hasSlider && (
                            <div className="px-2 py-0.5 bg-blue-50 border border-blue-200 rounded-lg flex items-center gap-1.5">
                              <span className="text-[9px] uppercase font-bold text-blue-600 tracking-wider">
                                SKALA
                              </span>
                              <span className="text-xs font-bold text-slate-800">
                                {session.overall.sliderAvg}
                              </span>
                            </div>
                          )}
                        </div>
                        <span className="px-2 py-0.5 bg-slate-100 rounded-full text-[10px] font-bold text-slate-500">
                          {session.responseCount} Responden
                        </span>
                      </div>
                    </div>

                    {/* TABLE VIEW (PROCESS) */}
                    {activeTab === 'process' ? (
                      <div className="overflow-x-auto border border-slate-200 rounded-xl">
                        <table className="w-full text-sm text-left">
                          <thead className="bg-slate-50 text-slate-700 border-b border-slate-200">
                            <tr>
                              <th className="px-4 py-3 font-bold w-12 text-center">NO</th>
                              <th className="px-4 py-3 font-bold">HAL-HAL YANG DIEVALUASI</th>
                              <th className="px-4 py-3 font-bold text-center w-24">KURANG</th>
                              <th className="px-4 py-3 font-bold text-center w-24">SEDANG</th>
                              <th className="px-4 py-3 font-bold text-center w-24">BAIK</th>
                              <th className="px-4 py-3 font-bold text-center w-24">SGT.BAIK</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {localGroupedQuestions
                              .filter((q) => q.type !== 'text')
                              .map((q, qIdx) => {
                                const dist = calculateCombinedDistributionFromStats(
                                  session.distributions,
                                  q.ids
                                );
                                const isRestored = q.label.includes('(Data Lama)');
                                const isSelected = isVariableSelected(q.ids, sessionKey);
                                const valK = parseFloat(dist.k);
                                const valS = parseFloat(dist.s);
                                const valB = parseFloat(dist.b);
                                const valSb = parseFloat(dist.sb);
                                const maxVal = Math.max(valK, valS, valB, valSb);
                                const getStyle = (val: number) =>
                                  val === maxVal && maxVal > 0
                                    ? 'font-extrabold text-slate-900'
                                    : 'text-slate-500';

                                return (
                                  <tr
                                    key={q.label}
                                    className={`hover:bg-slate-50 transition ${
                                      isRestored ? 'bg-amber-50/50' : ''
                                    } ${isSelected ? 'bg-red-50' : ''}`}
                                    onClick={() => {
                                      if (isManageMode && !isRestored)
                                        handleToggleSelectVariable(q.ids, sessionKey);
                                    }}
                                  >
                                    <td className="px-4 py-3 text-center text-slate-500 font-mono text-xs">
                                      {isManageMode && !isRestored ? (
                                        isSelected ? (
                                          <CheckSquare className="mx-auto text-red-500" size={16} />
                                        ) : (
                                          <Square className="mx-auto text-slate-300" size={16} />
                                        )
                                      ) : (
                                        qIdx + 1
                                      )}
                                    </td>
                                    <td className="px-4 py-3 text-slate-800 font-medium">
                                      {q.label}
                                      {isRestored && (
                                        <span className="ml-2 text-[10px] text-amber-600 bg-amber-100 px-1.5 py-0.5 rounded border border-amber-200">
                                          Data Lama
                                        </span>
                                      )}
                                    </td>
                                    <td
                                      className={`px-4 py-3 text-center border-l border-slate-50 ${getStyle(
                                        valK
                                      )}`}
                                    >
                                      {dist.k}%
                                    </td>
                                    <td
                                      className={`px-4 py-3 text-center border-l border-slate-50 ${getStyle(
                                        valS
                                      )}`}
                                    >
                                      {dist.s}%
                                    </td>
                                    <td
                                      className={`px-4 py-3 text-center border-l border-slate-50 ${getStyle(
                                        valB
                                      )}`}
                                    >
                                      {dist.b}%
                                    </td>
                                    <td
                                      className={`px-4 py-3 text-center border-l border-slate-50 ${getStyle(
                                        valSb
                                      )}`}
                                    >
                                      {dist.sb}%
                                    </td>
                                  </tr>
                                );
                              })}
                          </tbody>
                        </table>
                        <div className="mt-6 px-4 pb-4">
                          {localGroupedQuestions
                            .filter((q) => q.type === 'text')
                            .map((q) => {
                              const answers = getCombinedTextAnswers(
                                loadedComments,
                                q.ids,
                                isSuperAdmin
                              );
                              return (
                                <div key={q.label} className="mb-4">
                                  <div className="flex items-center justify-between mb-2">
                                    <h4 className="font-bold text-sm text-slate-700 flex items-center gap-2">
                                      <Quote size={14} className="text-indigo-500" /> {q.label}
                                    </h4>
                                    <span className="text-[10px] text-slate-400 font-medium">
                                      {loadedComments.length} / {session.responseCount} respon dimuat
                                    </span>
                                  </div>
                                  <div className="bg-slate-50 rounded-lg p-3 border border-slate-100 space-y-2 max-h-60 overflow-y-auto custom-scrollbar">
                                    {commentState?.loading ? (
                                      <div className="text-xs text-slate-400 flex items-center gap-2 py-2">
                                        <RefreshCw size={12} className="animate-spin" /> Memuat
                                        komentar...
                                      </div>
                                    ) : answers.length > 0 ? (
                                      answers.map((ans) => (
                                        <div
                                          key={ans.id + ans.qId}
                                          className={`flex items-start justify-between border-b border-slate-200 last:border-0 pb-2 last:pb-0 pt-1 group ${
                                            ans.isHidden ? 'opacity-50' : ''
                                          }`}
                                        >
                                          <p className="text-xs text-slate-600 italic leading-relaxed pr-4 flex-1 print:text-black">
                                            "{ans.val}"
                                          </p>
                                          {isSuperAdmin && (
                                            <button
                                              onClick={() =>
                                                handleToggleComment(
                                                  commentCacheKey,
                                                  ans.id,
                                                  ans.qId,
                                                  ans.isHidden
                                                )
                                              }
                                              className="text-slate-400 hover:text-indigo-600 p-1 shrink-0 bg-white rounded shadow-sm border border-slate-200 print:hidden opacity-0 group-hover:opacity-100 transition-opacity"
                                              title={
                                                ans.isHidden
                                                  ? 'Tampilkan komentar'
                                                  : 'Sembunyikan komentar'
                                              }
                                            >
                                              {ans.isHidden ? (
                                                <EyeOff size={12} />
                                              ) : (
                                                <Eye size={12} />
                                              )}
                                            </button>
                                          )}
                                        </div>
                                      ))
                                    ) : (
                                      <span className="text-xs text-slate-400 italic">
                                        Tidak ada jawaban.
                                      </span>
                                    )}
                                  </div>
                                  {commentState?.hasMore && (
                                    <button
                                      onClick={() => loadSessionComments(session, false)}
                                      disabled={commentState.loadingMore}
                                      className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-lg text-xs font-bold transition disabled:opacity-60"
                                    >
                                      {commentState.loadingMore ? (
                                        <RefreshCw size={12} className="animate-spin" />
                                      ) : (
                                        <ChevronDown size={12} />
                                      )}
                                      {commentState.loadingMore
                                        ? 'Memuat...'
                                        : `Muat Lebih Banyak (${COMMENTS_PAGE_SIZE})`}
                                    </button>
                                  )}
                                </div>
                              );
                            })}
                        </div>
                      </div>
                    ) : (
                      /* GRID VIEW (FACILITATOR) */
                      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                        {localGroupedQuestions.map((q) => {
                          const isVarHidden = q.ids.every((id) =>
                            session.hiddenQuestionIds?.includes(id)
                          );
                          if (!isManageMode && isVarHidden) return null;

                          const avg = getCombinedAverageFromStats(
                            session.questionSums,
                            session.questionCounts,
                            q.ids
                          );
                          const label = getLabel(avg, q.type);
                          const labelColor = getLabelColor(avg, q.type);
                          const isRestored = q.label.includes('(Data Lama)');
                          const isSelected = isVariableSelected(q.ids, sessionKey);
                          const isEditingLabel =
                            editingQuestionKey === `${sessionKey}|${q.ids[0]}`;

                          return (
                            <div
                              key={q.label}
                              className={`bg-white border rounded-lg p-2.5 shadow-sm flex flex-col h-full relative transition-all ${
                                isRestored
                                  ? 'border-amber-300 bg-amber-50 ring-1 ring-amber-100'
                                  : 'border-slate-100'
                              } ${
                                isManageMode && !isRestored
                                  ? 'cursor-pointer hover:border-indigo-300 hover:shadow-md'
                                  : ''
                              } ${
                                isSelected ? 'ring-2 ring-red-500 border-red-500 bg-red-50' : ''
                              } ${isVarHidden && isManageMode ? 'opacity-50 grayscale' : ''}`}
                              onClick={() => {
                                if (isManageMode && !isRestored)
                                  handleToggleSelectVariable(q.ids, sessionKey);
                              }}
                            >
                              {isManageMode && !isRestored && (
                                <div className="absolute top-2 right-2 z-10">
                                  {isSelected ? (
                                    <CheckSquare className="text-red-500 fill-white" size={20} />
                                  ) : (
                                    <Square className="text-slate-300" size={20} />
                                  )}
                                </div>
                              )}
                              {isVarHidden && isManageMode && (
                                <div className="absolute top-2 left-2 z-10 bg-slate-800 text-white text-[9px] px-1.5 py-0.5 rounded">
                                  Disembunyikan
                                </div>
                              )}

                              <div className="flex items-start justify-between mb-1.5 pr-6">
                                {isEditingLabel ? (
                                  <div className="flex items-center gap-1 w-full z-20">
                                    <input
                                      type="text"
                                      value={questionLabelInput}
                                      onChange={(e) => setQuestionLabelInput(e.target.value)}
                                      className="w-full text-[10px] border border-indigo-300 rounded px-1 py-0.5 focus:outline-none focus:ring-1 focus:ring-indigo-500 font-bold text-slate-800"
                                      autoFocus
                                      onClick={(e) => e.stopPropagation()}
                                    />
                                    <button
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleSaveLabelEdit(session.name, session.subject, q.ids);
                                      }}
                                      disabled={isSavingLabel}
                                      className="bg-emerald-600 text-white p-0.5 rounded hover:bg-emerald-700 shrink-0"
                                    >
                                      <Check size={12} />
                                    </button>
                                    <button
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleCancelLabelEdit();
                                      }}
                                      className="bg-slate-300 text-slate-700 p-0.5 rounded hover:bg-slate-400 shrink-0"
                                    >
                                      <X size={12} />
                                    </button>
                                  </div>
                                ) : (
                                  <p
                                    className={`text-[11px] font-bold line-clamp-2 h-[28px] leading-snug flex-1 ${
                                      isRestored ? 'text-amber-800 italic' : 'text-slate-700'
                                    } group/label`}
                                    title={q.label}
                                  >
                                    {q.label}
                                    {isSuperAdmin &&
                                      activeTab === 'facilitator' &&
                                      !isRestored &&
                                      !isManageMode && (
                                        <button
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            handleStartLabelEdit(sessionKey, q.ids[0], q.label);
                                          }}
                                          className="ml-1 opacity-0 group-hover/label:opacity-100 transition-opacity text-slate-300 hover:text-indigo-500 inline-block align-middle"
                                          title="Edit Nama Variabel (Hanya sesi ini)"
                                        >
                                          <Pencil size={10} />
                                        </button>
                                      )}
                                  </p>
                                )}
                                {isRestored && (
                                  <AlertTriangle size={12} className="text-amber-500 shrink-0 ml-1" />
                                )}
                              </div>

                              <div className="mt-auto">
                                {q.type === 'text' ? (
                                  (() => {
                                    const answers = getCombinedTextAnswers(
                                      loadedComments,
                                      q.ids,
                                      isSuperAdmin
                                    );
                                    return (
                                      <div className="space-y-1.5">
                                        <div className="bg-white/50 rounded-lg p-2 max-h-36 overflow-y-auto space-y-2 custom-scrollbar border border-slate-200/50">
                                          {commentState?.loading ? (
                                            <span className="text-[10px] text-slate-400 flex items-center gap-1">
                                              <RefreshCw size={10} className="animate-spin" />{' '}
                                              Memuat komentar...
                                            </span>
                                          ) : answers.length > 0 ? (
                                            answers.map((ans) => (
                                              <div
                                                key={ans.id + ans.qId}
                                                className={`flex items-start justify-between gap-1.5 border-b border-slate-100 last:border-0 pb-2 last:pb-0 pt-1 group ${
                                                  ans.isHidden ? 'opacity-50' : ''
                                                }`}
                                              >
                                                <div className="flex gap-1.5 flex-1">
                                                  <Quote
                                                    size={10}
                                                    className="text-slate-400 min-w-[10px] mt-0.5"
                                                  />
                                                  <p className="text-[10px] text-slate-600 leading-relaxed italic print:text-black">
                                                    {ans.val}
                                                  </p>
                                                </div>
                                                {isSuperAdmin && (
                                                  <button
                                                    onClick={(e) => {
                                                      e.stopPropagation();
                                                      handleToggleComment(
                                                        commentCacheKey,
                                                        ans.id,
                                                        ans.qId,
                                                        ans.isHidden
                                                      );
                                                    }}
                                                    className="text-slate-400 hover:text-indigo-600 p-1 shrink-0 bg-white rounded border border-slate-200 print:hidden opacity-0 group-hover:opacity-100 transition-opacity"
                                                    title={
                                                      ans.isHidden
                                                        ? 'Tampilkan komentar'
                                                        : 'Sembunyikan komentar'
                                                    }
                                                  >
                                                    {ans.isHidden ? (
                                                      <EyeOff size={10} />
                                                    ) : (
                                                      <Eye size={10} />
                                                    )}
                                                  </button>
                                                )}
                                              </div>
                                            ))
                                          ) : (
                                            <span className="text-[10px] text-slate-400">
                                              Tidak ada jawaban
                                            </span>
                                          )}
                                        </div>
                                        {commentState?.hasMore && (
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              loadSessionComments(session, false);
                                            }}
                                            disabled={commentState.loadingMore}
                                            className="w-full py-1 px-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded text-[10px] font-bold flex items-center justify-center gap-1 transition disabled:opacity-60"
                                          >
                                            {commentState.loadingMore ? (
                                              <RefreshCw size={10} className="animate-spin" />
                                            ) : (
                                              <ChevronDown size={10} />
                                            )}
                                            {commentState.loadingMore
                                              ? 'Memuat...'
                                              : `Muat Lebih Banyak (${loadedComments.length}/${session.responseCount})`}
                                          </button>
                                        )}
                                      </div>
                                    );
                                  })()
                                ) : (
                                  <div className="flex flex-col gap-2">
                                    <div className="flex items-center justify-between pt-1">
                                      <span className="text-lg font-bold text-slate-800 tracking-tight">
                                        {avg}
                                      </span>
                                      <span
                                        className={`text-[9px] px-1.5 py-0.5 rounded border font-bold uppercase tracking-wide ${labelColor}`}
                                      >
                                        {label}
                                      </span>
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* FLOATING ACTION BAR FOR DELETE VARIABLES */}
        {isManageMode && !isGuest && (
          <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-white border border-slate-200 shadow-2xl rounded-full px-4 py-2 flex flex-col md:flex-row items-center gap-3 z-40 animate-in slide-in-from-bottom-6 w-11/12 md:w-auto">
            <div className="flex bg-slate-100 p-1 rounded-full">
              <button
                onClick={() => {
                  setScopeMode('global');
                  setSelectedVarIds(new Set());
                }}
                className={`px-3 py-1.5 rounded-full text-xs font-bold transition ${
                  scopeMode === 'global' ? 'bg-white shadow text-slate-800' : 'text-slate-500'
                }`}
              >
                Global (Semua)
              </button>
              {activeTab === 'facilitator' && (
                <button
                  onClick={() => {
                    setScopeMode('session');
                    setSelectedVarIds(new Set());
                  }}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold transition ${
                    scopeMode === 'session' ? 'bg-white shadow text-slate-800' : 'text-slate-500'
                  }`}
                >
                  Per Materi
                </button>
              )}
            </div>
            <div className="flex items-center gap-3">
              <span className="text-sm font-bold text-slate-700 whitespace-nowrap">
                {selectedVarIds.size} Dipilih
              </span>
              <button
                onClick={() => {
                  if (selectedVarIds.size > 0) {
                    setIsVarDeleteModalOpen(true);
                    setVarDeletePassword('');
                  }
                }}
                disabled={selectedVarIds.size === 0}
                className="bg-red-600 text-white px-4 py-1.5 rounded-full text-sm font-bold hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
              >
                <Trash2 size={16} /> {scopeMode === 'global' ? 'Hapus' : 'Sembunyikan'}
              </button>
              <button
                onClick={() => {
                  setIsManageMode(false);
                  setSelectedVarIds(new Set());
                  setScopeMode('global');
                }}
                className="p-2 rounded-full hover:bg-slate-100 text-slate-500"
              >
                <X size={18} />
              </button>
            </div>
          </div>
        )}

        {/* DELETE CONFIRM MODAL */}
        {isVarDeleteModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden animate-in fade-in zoom-in-95">
              <div className="p-6">
                <div className="w-12 h-12 rounded-full bg-red-100 flex items-center justify-center mx-auto mb-4">
                  {scopeMode === 'global' ? (
                    <Trash2 className="text-red-600" size={24} />
                  ) : (
                    <EyeOff className="text-red-600" size={24} />
                  )}
                </div>
                <h3 className="text-center font-bold text-slate-800 text-lg mb-2">
                  {scopeMode === 'global'
                    ? `Hapus ${selectedVarIds.size} Variabel Permanen?`
                    : `Sembunyikan ${selectedVarIds.size} Variabel?`}
                </h3>
                <p className="text-center text-slate-500 text-sm mb-6 leading-relaxed">
                  {scopeMode === 'global'
                    ? 'Variabel akan dihapus dari seluruh materi dan laporan ini secara permanen.'
                    : 'Variabel hanya akan disembunyikan dari materi/sesi yang dipilih, namun tetap ada di database.'}
                </p>
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                      Kode Otorisasi
                    </label>
                    <div className="relative">
                      <Lock
                        size={16}
                        className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                      />
                      <input
                        type="password"
                        value={varDeletePassword}
                        onChange={(e) => setVarDeletePassword(e.target.value)}
                        className="w-full pl-9 pr-4 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-red-500 focus:outline-none"
                        placeholder="Masukkan sandi..."
                        autoFocus
                      />
                    </div>
                  </div>
                  <div className="flex gap-2 pt-2">
                    <button
                      onClick={() => {
                        setIsVarDeleteModalOpen(false);
                        setVarDeletePassword('');
                      }}
                      className="flex-1 py-2.5 bg-slate-100 text-slate-600 font-bold rounded-lg hover:bg-slate-200 transition"
                    >
                      Batal
                    </button>
                    <button
                      onClick={handleDeleteVariablesConfirm}
                      disabled={isDeleting || !varDeletePassword}
                      className="flex-1 py-2.5 bg-red-600 text-white font-bold rounded-lg hover:bg-red-700 transition disabled:opacity-50 flex items-center justify-center gap-2"
                    >
                      {isDeleting ? 'Memproses...' : scopeMode === 'global' ? 'Hapus' : 'Sembunyikan'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* RESTORE MODAL */}
        {isRestoreModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl overflow-hidden animate-in fade-in zoom-in-95 flex flex-col max-h-[90vh]">
              <div className="px-6 py-4 border-b border-slate-100 bg-slate-50 flex justify-between items-center">
                <div className="flex items-center gap-3">
                  <div className="bg-emerald-100 p-2 rounded-full text-emerald-600">
                    <RefreshCw size={20} />
                  </div>
                  <div>
                    <h3 className="font-bold text-slate-800">Pulihkan Variabel Penilaian</h3>
                    <p className="text-xs text-slate-500">
                      Beri nama label yang sesuai dengan data asli sebelum dihapus.
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setIsRestoreModalOpen(false)}
                  className="p-1 hover:bg-slate-200 rounded-full text-slate-400"
                >
                  <X size={20} />
                </button>
              </div>
              <div className="p-6 overflow-y-auto flex-1">
                <div className="space-y-4">
                  <div className="bg-amber-50 border border-amber-200 p-3 rounded-lg flex gap-3 text-xs text-amber-800">
                    <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                    <p>
                      Sistem tidak dapat mengembalikan nama variabel secara otomatis. Mohon ketik
                      nama yang sesuai agar data tersaji dengan benar.
                    </p>
                  </div>
                  <table className="w-full text-left text-sm">
                    <thead className="bg-slate-100 border-b border-slate-200 text-xs font-bold text-slate-500 uppercase">
                      <tr>
                        <th className="px-3 py-2 w-16 text-center">Posisi</th>
                        <th className="px-3 py-2">ID Data</th>
                        <th className="px-3 py-2 w-32">Tipe</th>
                        <th className="px-3 py-2">Nama Asli Variabel (Wajib Diisi)</th>
                        <th className="px-3 py-2 w-10"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {restoreConfigs.map((cfg, idx) => (
                        <tr key={cfg.id} className="hover:bg-slate-50">
                          <td className="px-3 py-3">
                            <div className="flex items-center justify-center gap-1">
                              <button
                                onClick={() => handleMoveUp(idx)}
                                disabled={idx === 0}
                                className="p-1 rounded hover:bg-slate-200 text-slate-500 disabled:opacity-30 disabled:hover:bg-transparent"
                              >
                                <ArrowUp size={14} />
                              </button>
                              <button
                                onClick={() => handleMoveDown(idx)}
                                disabled={idx === restoreConfigs.length - 1}
                                className="p-1 rounded hover:bg-slate-200 text-slate-500 disabled:opacity-30 disabled:hover:bg-transparent"
                              >
                                <ArrowDown size={14} />
                              </button>
                            </div>
                          </td>
                          <td
                            className="px-3 py-3 font-mono text-[10px] text-slate-400 select-all"
                            title={cfg.id}
                          >
                            {cfg.id.substring(0, 8)}...
                          </td>
                          <td className="px-3 py-3">
                            <select
                              value={cfg.type}
                              onChange={(e) =>
                                handleUpdateRestoreConfig(idx, 'type', e.target.value)
                              }
                              className="w-full border border-slate-300 rounded px-2 py-1 text-xs focus:ring-1 focus:ring-indigo-500"
                            >
                              <option value="star">★ Bintang</option>
                              <option value="slider">⸺ Skala</option>
                              <option value="text">¶ Teks</option>
                            </select>
                            {cfg.type !== cfg.originalInferredType && (
                              <div className="text-[10px] text-amber-600 mt-1">
                                Terdeteksi: {cfg.originalInferredType}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-3">
                            <input
                              type="text"
                              value={cfg.label}
                              onChange={(e) =>
                                handleUpdateRestoreConfig(idx, 'label', e.target.value)
                              }
                              className={`w-full border rounded px-3 py-1.5 text-sm focus:outline-none focus:ring-2 ${
                                !cfg.label
                                  ? 'border-red-300 ring-red-100 focus:ring-red-200'
                                  : 'border-slate-300 focus:ring-indigo-200'
                              }`}
                              placeholder="Ketik Pertanyaan/Variabel..."
                              autoFocus={idx === 0}
                            />
                          </td>
                          <td className="px-3 py-3">
                            <button
                              onClick={() => handleRemoveRestoreConfig(idx)}
                              className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors"
                              title="Hapus dari daftar pemulihan (Data tidak akan ditampilkan)"
                            >
                              <Trash2 size={16} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="p-4 border-t border-slate-100 bg-slate-50 flex justify-end gap-3">
                <button
                  onClick={() => setIsRestoreModalOpen(false)}
                  className="px-4 py-2 text-slate-600 hover:bg-slate-200 rounded-lg font-bold text-sm"
                >
                  Batal
                </button>
                <button
                  onClick={handleExecuteRestore}
                  disabled={isRestoring}
                  className="px-6 py-2 bg-emerald-600 text-white rounded-lg font-bold text-sm hover:bg-emerald-700 flex items-center gap-2 disabled:opacity-50"
                >
                  {isRestoring ? (
                    <RefreshCw size={16} className="animate-spin" />
                  ) : (
                    <Save size={16} />
                  )}{' '}
                  Pulihkan & Simpan Permanen
                </button>
              </div>
            </div>
          </div>
        )}

        {/* DELETE SESSION MODAL */}
        {isDeleteModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden animate-in fade-in zoom-in-95">
              <div className="p-6">
                <div className="w-12 h-12 rounded-full bg-red-100 flex items-center justify-center mx-auto mb-4">
                  <Trash2 className="text-red-600" size={24} />
                </div>
                <h3 className="text-center font-bold text-slate-800 text-lg mb-2">
                  Hapus Hasil Penilaian?
                </h3>
                <p className="text-center text-slate-500 text-sm mb-6">
                  Anda akan menghapus seluruh data penilaian untuk fasilitator{' '}
                  <strong>{targetToDelete}</strong> dalam pelatihan ini. Tindakan ini tidak dapat
                  dibatalkan.
                </p>
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 uppercase mb-1">
                      Kode Otorisasi (Sandi)
                    </label>
                    <div className="relative">
                      <Lock
                        size={16}
                        className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                      />
                      <input
                        type="password"
                        value={deletePassword}
                        onChange={(e) => setDeletePassword(e.target.value)}
                        className="w-full pl-9 pr-4 py-2 border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-red-500 focus:outline-none"
                        placeholder="Masukkan sandi..."
                        autoFocus
                      />
                    </div>
                  </div>
                  <div className="flex gap-2 pt-2">
                    <button
                      onClick={() => {
                        setIsDeleteModalOpen(false);
                        setTargetToDelete(null);
                      }}
                      className="flex-1 py-2.5 bg-slate-100 text-slate-600 font-bold rounded-lg hover:bg-slate-200 transition"
                    >
                      Batal
                    </button>
                    <button
                      onClick={handleDeleteConfirm}
                      disabled={isDeleting || !deletePassword}
                      className="flex-1 py-2.5 bg-red-600 text-white font-bold rounded-lg hover:bg-red-700 transition disabled:opacity-50 flex items-center justify-center gap-2"
                    >
                      {isDeleting ? 'Menghapus...' : 'Hapus Data'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* REORDER MODAL */}
        {isReorderModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in zoom-in-95">
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden flex flex-col max-h-[80vh]">
              <div className="px-6 py-4 border-b border-slate-100 bg-slate-50 flex justify-between items-center">
                <div className="flex items-center gap-3">
                  <div className="bg-indigo-100 p-2 rounded-full text-indigo-600">
                    <ListOrdered size={20} />
                  </div>
                  <div>
                    <h3 className="font-bold text-slate-800">Atur Posisi Fasilitator</h3>
                    <p className="text-xs text-slate-500">Urutkan tampilan daftar pada laporan.</p>
                  </div>
                </div>
                <button
                  onClick={() => setIsReorderModalOpen(false)}
                  className="p-1 hover:bg-slate-200 rounded-full text-slate-400"
                >
                  <X size={20} />
                </button>
              </div>
              <div className="p-6 overflow-y-auto flex-1 bg-slate-50/50">
                <div className="space-y-2">
                  {reorderList.length === 0 ? (
                    <p className="text-center text-slate-400 text-sm italic py-4">
                      Tidak ada data fasilitator.
                    </p>
                  ) : (
                    reorderList.map((item, idx) => (
                      <div
                        key={idx}
                        className="bg-white p-3 rounded-xl border border-slate-200 shadow-sm flex items-center justify-between group hover:border-indigo-300 transition-colors"
                      >
                        <div className="flex items-center gap-3 overflow-hidden">
                          <div className="w-6 h-6 rounded bg-slate-100 flex items-center justify-center text-xs font-bold text-slate-500 shrink-0">
                            {idx + 1}
                          </div>
                          <div className="min-w-0">
                            <div className="font-bold text-sm text-slate-800 truncate">
                              {item.name}
                            </div>
                            <div className="text-xs text-slate-500 truncate">{item.subject}</div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            onClick={() => handleMoveFacilitator(idx, -1)}
                            disabled={idx === 0}
                            className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-400 hover:text-indigo-600 disabled:opacity-30 disabled:hover:bg-transparent"
                          >
                            <ArrowUp size={18} />
                          </button>
                          <button
                            onClick={() => handleMoveFacilitator(idx, 1)}
                            disabled={idx === reorderList.length - 1}
                            className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-400 hover:text-indigo-600 disabled:opacity-30 disabled:hover:bg-transparent"
                          >
                            <ArrowDown size={18} />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
              <div className="p-4 border-t border-slate-100 bg-white flex justify-end gap-3">
                <button
                  onClick={() => setIsReorderModalOpen(false)}
                  className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-bold text-sm"
                >
                  Batal
                </button>
                <button
                  onClick={saveFacilitatorOrder}
                  disabled={isSavingOrder}
                  className="px-6 py-2 bg-indigo-600 text-white rounded-lg font-bold text-sm hover:bg-indigo-700 flex items-center gap-2 disabled:opacity-70"
                >
                  {isSavingOrder ? (
                    <RefreshCw size={16} className="animate-spin" />
                  ) : (
                    <Save size={16} />
                  )}{' '}
                  Simpan Urutan
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
