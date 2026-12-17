import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { QueryDocumentSnapshot, DocumentData } from 'firebase/firestore';
import {
  COMMENTS_PAGE_SIZE,
  STATS_VERSION,
  getPaginatedComments,
  getTrainingById,
  recalculateTrainingStats,
  toSessionStatsKey,
} from '../services/storageService';
import { Training, Response, QuestionType, Question } from '../types';
import {
  MessageSquare,
  Calendar,
  BookOpen,
  ArrowLeft,
  Quote,
  Award,
  BarChart2,
  RefreshCw,
  ChevronDown,
} from 'lucide-react';

export const CommentsView: React.FC = () => {
  const { trainingId, facilitatorId } = useParams<{ trainingId: string; facilitatorId: string }>();
  const [training, setTraining] = useState<Training | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [isSyncingStats, setIsSyncingStats] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Paginated comments state
  const [comments, setComments] = useState<Response[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMoreComments, setHasMoreComments] = useState(false);
  const [cursorDoc, setCursorDoc] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [fallbackOffset, setFallbackOffset] = useState(0);

  const isProcessView = facilitatorId === 'process';

  const targetMeta = useMemo(() => {
    if (!training || !facilitatorId) return null;
    if (isProcessView) {
      return {
        name: 'Evaluasi Penyelenggaraan',
        subject: 'Fasilitas & Layanan',
        date: training.processEvaluationDate || training.endDate,
        questions: training.processQuestions,
        queryName: undefined as string | undefined,
        querySubject: undefined as string | undefined,
      };
    }

    const facilitator = training.facilitators.find((f) => f.id === facilitatorId);
    if (!facilitator) return null;

    return {
      name: facilitator.name,
      subject: facilitator.subject,
      date: facilitator.sessionDate,
      questions: training.facilitatorQuestions,
      queryName: facilitator.name,
      querySubject: facilitator.subject,
    };
  }, [training, facilitatorId, isProcessView]);

  const loadCommentsPage = useCallback(
    async (
      t: Training,
      facId: string,
      reset: boolean,
      currentCursor: QueryDocumentSnapshot<DocumentData> | null,
      currentOffset: number
    ) => {
      const isProc = facId === 'process';
      const fac = isProc ? undefined : t.facilitators.find((f) => f.id === facId);
      if (!isProc && !fac) return;

      if (reset) setCommentsLoading(true);
      else setLoadingMore(true);

      try {
        const res = await getPaginatedComments({
          trainingId: t.id,
          type: isProc ? 'process' : 'facilitator',
          targetName: fac?.name,
          targetSubject: fac?.subject,
          pageSize: COMMENTS_PAGE_SIZE,
          cursorDoc: reset ? null : currentCursor,
          fallbackOffset: reset ? 0 : currentOffset,
        });

        setComments((prev) => (reset ? res.items : [...prev, ...res.items]));
        setCursorDoc(res.lastDoc);
        setFallbackOffset(res.nextFallbackOffset);
        setHasMoreComments(res.hasMore);
      } finally {
        setCommentsLoading(false);
        setLoadingMore(false);
      }
    },
    []
  );

  const loadInitialData = useCallback(
    async (forceRefresh = false) => {
      if (!trainingId || !facilitatorId) return;
      if (forceRefresh) setIsRefreshing(true);

      try {
        let tData = await getTrainingById(trainingId, {
          forceRefresh,
          onFreshData: (fresh) => {
            if (fresh) setTraining(fresh);
          },
        });

        if (tData && (!tData.stats || tData.stats.version !== STATS_VERSION)) {
          setIsSyncingStats(true);
          try {
            const synced = await recalculateTrainingStats(tData.id);
            if (synced) tData = synced;
          } catch (e) {
            console.error('Legacy stats backfill error:', e);
          } finally {
            setIsSyncingStats(false);
          }
        }

        setTraining(tData);
        if (tData) {
          await loadCommentsPage(tData, facilitatorId, true, null, 0);
        }
      } finally {
        setLoading(false);
        setIsRefreshing(false);
      }
    },
    [trainingId, facilitatorId, loadCommentsPage]
  );

  useEffect(() => {
    loadInitialData(false);
  }, [loadInitialData]);

  const handleLoadMore = async () => {
    if (!training || !facilitatorId || loadingMore || !hasMoreComments) return;
    await loadCommentsPage(training, facilitatorId, false, cursorDoc, fallbackOffset);
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-500">
        Memuat Laporan...
      </div>
    );
  }

  if (!training || !facilitatorId || !targetMeta) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-red-500">
        {!training || !facilitatorId ? 'Data tidak ditemukan.' : 'Fasilitator tidak ditemukan.'}
      </div>
    );
  }

  const formatDateID = (dateStr: string) => {
    if (!dateStr) return '-';
    return new Date(dateStr).toLocaleDateString('id-ID', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  };

  const getScoreLabel = (val: number, type: QuestionType) => {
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

  // --- READ PRE-AGGREGATED STATS ---
  const sessionStats = isProcessView
    ? training.stats?.process
    : training.stats?.facilitatorSessions[toSessionStatsKey(targetMeta.name, targetMeta.subject)];

  const respondentCount = sessionStats?.responseCount || 0;

  const targetQuestions: Question[] = targetMeta.questions;

  const variableStats = targetQuestions
    .filter((q) => q.type !== 'text')
    .map((q) => {
      const count = sessionStats?.questionCounts[q.id] || 0;
      const sum = sessionStats?.questionSums[q.id] || 0;
      const avg = count > 0 ? Number((sum / count).toFixed(2)) : 0;
      return { question: q, average: avg, count };
    });

  const calculateDistribution = (qId: string) => {
    const dist = training.stats?.process.distributions[qId];
    if (!dist || dist.total === 0) {
      return { k: '0.0', s: '0.0', b: '0.0', sb: '0.0' };
    }
    return {
      k: ((dist.k / dist.total) * 100).toFixed(1),
      s: ((dist.s / dist.total) * 100).toFixed(1),
      b: ((dist.b / dist.total) * 100).toFixed(1),
      sb: ((dist.sb / dist.total) * 100).toFixed(1),
    };
  };

  let totalSum = 0;
  let totalCount = 0;
  let dominantType: QuestionType = 'slider';

  variableStats.forEach((stat) => {
    dominantType = stat.question.type;
    if (stat.count > 0) {
      totalSum += stat.average;
      totalCount++;
    }
  });

  const overallAvg = totalCount > 0 ? Number((totalSum / totalCount).toFixed(2)) : 0;
  const overallLabel = getScoreLabel(overallAvg, dominantType);
  const overallColor = getLabelColor(overallAvg, dominantType);

  const textQuestions = targetQuestions.filter((q) => q.type === 'text');

  return (
    <div className="min-h-screen bg-slate-50 font-sans">
      <div className="bg-indigo-600 pb-20 pt-10 px-4">
        <div className="max-w-4xl mx-auto text-white">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-2 opacity-80">
              <Link to="/" className="hover:bg-white/20 p-1 rounded transition">
                <ArrowLeft size={20} />
              </Link>
              <span className="text-sm font-medium tracking-wide uppercase">
                Hasil Evaluasi {isProcessView ? 'Penyelenggaraan' : 'Sesi'}
              </span>
            </div>
            <button
              onClick={() => loadInitialData(true)}
              disabled={isRefreshing || isSyncingStats}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-bold transition disabled:opacity-60"
            >
              <RefreshCw size={14} className={isRefreshing || isSyncingStats ? 'animate-spin' : ''} />
              {isSyncingStats ? 'Menyinkronkan...' : isRefreshing ? 'Memuat...' : 'Refresh'}
            </button>
          </div>
          <h1 className="text-2xl md:text-3xl font-bold mb-2">{targetMeta.name}</h1>
          <div className="flex flex-col md:flex-row md:items-center gap-2 md:gap-6 text-indigo-100 text-sm">
            <div className="flex items-center gap-2">
              <BookOpen size={16} /> <span>{targetMeta.subject}</span>
            </div>
            <div className="flex items-center gap-2">
              <Calendar size={16} /> <span>{formatDateID(targetMeta.date)}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="max-w-4xl mx-auto px-4 -mt-10 pb-20 space-y-6">
        {isSyncingStats && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800 font-medium flex items-center gap-2 shadow-sm">
            <RefreshCw size={14} className="animate-spin text-amber-600" />
            Menyinkronkan ringkasan statistik data lama secara otomatis...
          </div>
        )}

        {/* 1. SCORE SUMMARY CARD */}
        <div className="bg-white rounded-2xl shadow-xl border border-indigo-50 p-6 flex flex-col sm:flex-row items-center justify-between gap-6 relative overflow-hidden">
          <div className="absolute top-0 left-0 w-2 h-full bg-indigo-500"></div>
          <div className="flex items-center gap-4 z-10 w-full sm:w-auto">
            <div className="bg-indigo-50 p-4 rounded-full text-indigo-600">
              <Award size={32} />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-800">
                Performa {isProcessView ? 'Penyelenggaraan' : 'Sesi'}
              </h2>
              <p className="text-slate-500 text-xs">Berdasarkan {respondentCount} Responden</p>
            </div>
          </div>
          <div className="flex items-center gap-4 z-10 bg-slate-50 px-6 py-4 rounded-xl border border-slate-100 w-full sm:w-auto justify-between sm:justify-start">
            <div className="text-right">
              <div className="text-3xl font-bold text-slate-900 leading-none">{overallAvg}</div>
              <div className="text-[10px] font-bold text-slate-400 mt-1 uppercase tracking-wider">
                Rata-rata
              </div>
            </div>
            <div
              className={`px-4 py-2 rounded-lg border-2 font-bold text-xs uppercase tracking-wide shadow-sm ${overallColor}`}
            >
              {overallLabel}
            </div>
          </div>
        </div>

        {/* 2. VARIABLE BREAKDOWN (TABLE FOR PROCESS, GRID FOR FACILITATOR) */}
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="p-5 border-b border-slate-100 bg-slate-50/50 flex items-center gap-2">
            <BarChart2 className="text-slate-400" size={20} />
            <h3 className="font-bold text-slate-800">Rincian Nilai Variabel</h3>
          </div>

          {isProcessView ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 font-bold w-10 text-center text-xs">NO</th>
                    <th className="px-4 py-3 font-bold min-w-[200px] text-xs uppercase">
                      Hal-Hal Yang Dievaluasi
                    </th>
                    <th className="px-4 py-3 font-bold text-center w-20 text-xs uppercase">
                      Kurang
                    </th>
                    <th className="px-4 py-3 font-bold text-center w-20 text-xs uppercase">
                      Sedang
                    </th>
                    <th className="px-4 py-3 font-bold text-center w-20 text-xs uppercase">Baik</th>
                    <th className="px-4 py-3 font-bold text-center w-20 text-xs uppercase">
                      Sgt.Baik
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {targetQuestions
                    .filter((q) => q.type !== 'text')
                    .map((q, idx) => {
                      const dist = calculateDistribution(q.id);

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
                        <tr key={q.id} className="hover:bg-slate-50 transition">
                          <td className="px-4 py-3 text-center text-slate-500 font-mono text-xs">
                            {idx + 1}
                          </td>
                          <td className="px-4 py-3 text-slate-800 font-medium text-xs md:text-sm">
                            {q.label}
                          </td>
                          <td className={`px-4 py-3 text-center border-l border-slate-50 text-xs ${getStyle(valK)}`}>
                            {dist.k}%
                          </td>
                          <td className={`px-4 py-3 text-center border-l border-slate-50 text-xs ${getStyle(valS)}`}>
                            {dist.s}%
                          </td>
                          <td className={`px-4 py-3 text-center border-l border-slate-50 text-xs ${getStyle(valB)}`}>
                            {dist.b}%
                          </td>
                          <td className={`px-4 py-3 text-center border-l border-slate-50 text-xs ${getStyle(valSb)}`}>
                            {dist.sb}%
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="p-5 grid gap-3 sm:grid-cols-2">
              {variableStats.length > 0 ? (
                variableStats.map((stat, idx) => (
                  <div
                    key={idx}
                    className="flex justify-between items-center p-3 bg-white border border-slate-100 rounded-xl shadow-sm"
                  >
                    <span
                      className="text-xs font-semibold text-slate-700 line-clamp-2 w-2/3"
                      title={stat.question.label}
                    >
                      {stat.question.label}
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-slate-800">{stat.average}</span>
                      <div
                        className={`w-2 h-2 rounded-full ${
                          stat.average >= (stat.question.type === 'star' ? 3.4 : 76)
                            ? 'bg-emerald-500'
                            : stat.average >= (stat.question.type === 'star' ? 1.8 : 56)
                            ? 'bg-yellow-500'
                            : 'bg-red-500'
                        }`}
                      ></div>
                    </div>
                  </div>
                ))
              ) : (
                <div className="col-span-full text-center text-slate-400 text-sm italic">
                  Tidak ada variabel nilai.
                </div>
              )}
            </div>
          )}
        </div>

        {/* 3. PAGINATED COMMENTS LIST */}
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="p-6 border-b border-slate-100 bg-slate-50/50 flex justify-between items-center gap-2">
            <h2 className="font-bold text-slate-800 flex items-center gap-2">
              <MessageSquare className="text-indigo-600" size={20} />
              Pesan & Masukan
            </h2>
            <span className="bg-indigo-100 text-indigo-700 px-3 py-1 rounded-full text-xs font-bold">
              {comments.length} / {respondentCount} Respon dimuat
            </span>
          </div>

          <div className="divide-y divide-slate-100">
            {textQuestions.length === 0 ? (
              <div className="p-8 text-center text-slate-400 italic">
                Tidak ada pertanyaan isian teks dalam evaluasi ini.
              </div>
            ) : commentsLoading ? (
              <div className="p-8 text-center text-slate-400 text-sm flex items-center justify-center gap-2">
                <RefreshCw size={16} className="animate-spin text-indigo-500" />
                Memuat komentar responden...
              </div>
            ) : (
              textQuestions.map((question) => {
                const answers = comments
                  .filter((r) => !r.hiddenAnswers?.includes(question.id))
                  .map((r) => r.answers[question.id])
                  .filter((a): a is string => typeof a === 'string' && a.trim() !== '');

                return (
                  <div key={question.id} className="p-6">
                    <h3 className="text-sm font-bold text-slate-700 mb-4 uppercase tracking-wide border-l-4 border-indigo-500 pl-3">
                      {question.label}
                    </h3>

                    {answers.length > 0 ? (
                      <div className="space-y-3">
                        {answers.map((ans, idx) => (
                          <div
                            key={idx}
                            className="bg-slate-50 rounded-xl p-4 border border-slate-100 relative group hover:border-indigo-200 transition-colors"
                          >
                            <Quote
                              size={24}
                              className="absolute top-2 left-2 text-slate-200 group-hover:text-indigo-100 transition-colors"
                            />
                            <p className="relative z-10 text-slate-700 text-sm leading-relaxed pl-4 italic">
                              "{ans}"
                            </p>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="text-sm text-slate-400 italic bg-slate-50 p-3 rounded-lg border border-slate-100 text-center">
                        Belum ada pesan pada halaman komentar yang dimuat.
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {hasMoreComments && (
            <div className="px-6 py-4 bg-white border-t border-slate-100 flex justify-center">
              <button
                onClick={handleLoadMore}
                disabled={loadingMore}
                className="flex items-center gap-2 px-5 py-2.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-xl text-xs font-bold transition disabled:opacity-60"
              >
                {loadingMore ? (
                  <RefreshCw size={14} className="animate-spin" />
                ) : (
                  <ChevronDown size={14} />
                )}
                {loadingMore
                  ? 'Memuat...'
                  : `Muat Lebih Banyak (${COMMENTS_PAGE_SIZE} Komentar Berikutnya)`}
              </button>
            </div>
          )}

          <div className="bg-slate-50 p-4 text-center border-t border-slate-100">
            <p className="text-xs text-slate-400">
              Pesan ini bersifat anonim dari responden pelatihan {training.title}.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
