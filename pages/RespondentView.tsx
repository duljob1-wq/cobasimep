import React, { useEffect, useState, useMemo } from 'react';
import { useParams, Link, useLocation } from 'react-router-dom';
import {
  getTrainingById,
  saveTraining,
  getRespondentHistory,
  saveRespondentHistory,
  getResponses,
  submitResponsesWithStats,
  createEmptyTrainingStats,
  toSessionStatsKey,
  STATS_VERSION,
} from '../services/storageService';
import { checkAndSendAutoReport } from '../services/whatsappService';
import { Training, Response, Facilitator } from '../types';
import { StarRating } from '../components/StarRating';
import { SliderRating } from '../components/SliderRating';
import { v4 as uuidv4 } from 'uuid';
import { CheckCircle, AlertOctagon, User, Layout, ChevronRight, Home, ArrowLeft, Lock, Calendar, CheckSquare, ShieldCheck, Clock, AlertCircle, Users, RefreshCw } from 'lucide-react';

type Tab = 'facilitator' | 'process';

// Interface for grouped display
interface FacilitatorGroup {
    key: string;
    subject: string;
    label: string; // Display name
    facilitators: Facilitator[]; // Array of actual facilitator objects
    isTeam: boolean;
    responseCount?: number;
}

export const RespondentView: React.FC = () => {
  const { trainingId } = useParams<{ trainingId: string }>();
  const location = useLocation();
  const [training, setTraining] = useState<Training | undefined>(undefined);
  const [legacyResponses, setLegacyResponses] = useState<Response[]>([]);
  const [loading, setLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>('facilitator');
  const [submitted, setSubmitted] = useState(false);

  // Check Admin/Bypass Mode
  const queryParams = new URLSearchParams(location.search);
  const isAdminMode = queryParams.get('mode') === 'admin';

  // History State
  const [submittedFacilitatorIds, setSubmittedFacilitatorIds] = useState<string[]>([]);

  // Form State
  const [facilitatorMode, setFacilitatorMode] = useState<'select' | 'custom'>('select');
  
  // CHANGED: selectedFacilitatorId -> selectedGroupKey to handle teams
  const [selectedGroupKey, setSelectedGroupKey] = useState(''); 
  
  const [customFacName, setCustomFacName] = useState('');
  const [customFacSubject, setCustomFacSubject] = useState('');
  const [answers, setAnswers] = useState<Record<string, string | number>>({});
  
  // Validation State
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    const loadTraining = async () => {
      if (!trainingId) return;

      // 1. Fetch training metadata + pre-aggregated stats (SWR with fresh sync)
      let data: Training | undefined = await getTrainingById(trainingId, {
        onFreshData: (fresh) => {
          if (mounted && fresh) setTraining(fresh);
        },
      });

      // 2. Data extraction from URL for portability (only save if not already in DB)
      const params = new URLSearchParams(location.search);
      const dataStr = params.get('data');
      if (dataStr && !data) {
        try {
          const decodedJson = decodeURIComponent(escape(atob(dataStr)));
          const decodedTraining = JSON.parse(decodedJson);
          if (decodedTraining.id === trainingId) {
            data = {
              ...(decodedTraining as Training),
              stats: (decodedTraining as Training).stats || createEmptyTrainingStats(),
            };
            await saveTraining(data);
          }
        } catch (e) {
          console.error('Failed to parse training data from token', e);
        }
      }

      if (!mounted) return;
      setTraining(data);

      // Only fallback to reading responses if this is a legacy training WITHOUT stats AND has quota limit
      if (
        data &&
        data.participantLimit &&
        data.participantLimit > 0 &&
        (!data.stats || data.stats.version !== STATS_VERSION)
      ) {
        const fetchedResponses = await getResponses(data.id);
        if (mounted) setLegacyResponses(fetchedResponses);
      }

      // Load History
      if (trainingId) {
        setSubmittedFacilitatorIds(getRespondentHistory(trainingId));
      }

      setLoading(false);
    };

    loadTraining();
    return () => {
      mounted = false;
    };
  }, [trainingId, location.search]);

  // Helper count methods: Read directly from pre-aggregated stats (O(1))
  const getFacilitatorResponseCount = (name: string, subject: string) => {
    if (training?.stats && training.stats.version === STATS_VERSION) {
      const key = toSessionStatsKey(name, subject);
      return training.stats.facilitatorSessions[key]?.responseCount || 0;
    }
    return legacyResponses.filter(
      (r) =>
        r.type === 'facilitator' &&
        r.targetName?.trim().toLowerCase() === name.trim().toLowerCase() &&
        r.targetSubject?.trim().toLowerCase() === subject.trim().toLowerCase()
    ).length;
  };

  const getProcessResponseCount = () => {
    if (training?.stats && training.stats.version === STATS_VERSION) {
      return training.stats.process.responseCount || 0;
    }
    return legacyResponses.filter((r) => r.type === 'process').length;
  };

  const isProcessQuotaFull = !isAdminMode && Boolean(
    training?.participantLimit && 
    training.participantLimit > 0 && 
    getProcessResponseCount() >= training.participantLimit
  );

  // Check if Process Evaluation is available
  const isProcessAvailable = () => {
    if (isAdminMode) return true; // BYPASS ADMIN MODE

    if (!training) return false;
    const targetDateStr = training.processEvaluationDate || training.endDate;
    if (!targetDateStr) return true;

    const today = new Date().toISOString().split('T')[0];
    return today >= targetDateStr;
  };

  const handleTabChange = (tab: Tab) => {
      if (tab === 'process') {
          if (!isProcessAvailable()) {
              alert(`Evaluasi Penyelenggaraan baru dapat diisi mulai tanggal ${new Date(training?.processEvaluationDate || training?.endDate || '').toLocaleDateString('id-ID')}.`);
              return;
          }
      }
      setActiveTab(tab);
      setAnswers({});
      setValidationError(null);
  };

  const handleAnswerChange = (qId: string, val: string | number) => {
    setAnswers(prev => ({ ...prev, [qId]: val }));
    if (validationError) setValidationError(null); // Clear error on interaction
  };

  const resetForm = async () => {
    setAnswers({});
    setValidationError(null);
    setSubmitted(false);
    setSelectedGroupKey(''); // Reset selection
    window.scrollTo({ top: 0, behavior: 'smooth' });

    // Refresh history and latest training stats (single doc read)
    if (training?.id) {
      setSubmittedFacilitatorIds(getRespondentHistory(training.id));
      const freshTraining = await getTrainingById(training.id, { forceRefresh: true });
      if (freshTraining) {
        setTraining(freshTraining);
        if (
          freshTraining.participantLimit &&
          freshTraining.participantLimit > 0 &&
          (!freshTraining.stats || freshTraining.stats.version !== STATS_VERSION)
        ) {
          setLegacyResponses(await getResponses(freshTraining.id));
        }
      }
    }
  };

  // --- LOGIC: Grouping Facilitators (Team Feature & Limit Enforcement) ---
  const { availableGroups, closedGroups } = useMemo(() => {
      if (!training) return { availableGroups: [], closedGroups: [] };

      const today = new Date();

      const availableIndividuals: Facilitator[] = [];
      const closedIndividuals: Facilitator[] = [];

      training.facilitators.forEach(f => {
          if (isAdminMode) {
              availableIndividuals.push(f);
              return;
          }

          // History Check: Only show if NOT submitted yet
          if (submittedFacilitatorIds.includes(f.id)) return;

          // Max Responden (Quota Limit) Check
          if (training.participantLimit && training.participantLimit > 0) {
              const count = getFacilitatorResponseCount(f.name, f.subject);
              if (count >= training.participantLimit) {
                  closedIndividuals.push(f);
                  return; // Closed because quota reached
              }
          }

          // Manual Override
          if (f.isOpen === false) {
              closedIndividuals.push(f);
              return;
          }
          if (f.isOpen === true) {
              availableIndividuals.push(f);
              return;
          }

          // "Otomatis" mode (f.isOpen === undefined) - Date Check
          const [sY, sM, sD] = f.sessionDate.split('-').map(Number);
          const startDateTime = new Date(sY, sM - 1, sD);
          if (f.sessionStartTime) {
              const [hours, minutes] = f.sessionStartTime.split(':').map(Number);
              startDateTime.setHours(hours, minutes, 0, 0);
          } else {
              startDateTime.setHours(0, 0, 0, 0);
          }

          if (today >= startDateTime) {
              availableIndividuals.push(f);
          }
      });

      const buildGroups = (facList: Facilitator[]) => {
          const groups: Record<string, Facilitator[]> = {};
          facList.forEach(f => {
              const key = `${f.subject.trim()}_${f.sessionDate}_${f.sessionStartTime || 'any'}`;
              if (!groups[key]) groups[key] = [];
              groups[key].push(f);
          });

          return Object.entries(groups).map(([key, facilitators]) => {
              const isTeam = facilitators.length > 1;
              const subject = facilitators[0].subject;
              const count = getFacilitatorResponseCount(facilitators[0].name, facilitators[0].subject);
              
              let label = '';
              if (isTeam) {
                  const names = facilitators.map(f => f.name);
                  let joinedNames = '';
                  if (names.length === 2) {
                      joinedNames = `${names[0]} & ${names[1]}`;
                  } else {
                      const last = names[names.length - 1];
                      const others = names.slice(0, names.length - 1).join(', ');
                      joinedNames = `${others} & ${last}`;
                  }
                  label = `${subject} (Tim Fasilitator ${facilitators.length} orang : ${joinedNames})`;
              } else {
                  label = `${facilitators[0].name} - ${subject}`;
              }

              return {
                  key,
                  subject,
                  label,
                  facilitators,
                  isTeam,
                  responseCount: count
              };
          }).sort((a, b) => a.label.localeCompare(b.label));
      };

      return {
          availableGroups: buildGroups(availableIndividuals),
          closedGroups: buildGroups(closedIndividuals)
      };

  }, [training, submittedFacilitatorIds, isAdminMode, legacyResponses]);

  const allFacilitatorsDone = training && training.facilitators.length > 0 && availableGroups.length === 0 && submittedFacilitatorIds.length > 0;
  const allFacilitatorsQuotaFull = training && training.participantLimit && training.participantLimit > 0 && availableGroups.length === 0 && closedGroups.length > 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!training) return;
    setValidationError(null);

    // 1. VALIDATE CONTEXT (Facilitator Selection)
    if (activeTab === 'facilitator') {
      if (facilitatorMode === 'select') {
        if (!selectedGroupKey) {
            alert('Mohon pilih materi / fasilitator terlebih dahulu.');
            return;
        }
      } else {
        if (!customFacName || !customFacSubject) {
            alert('Mohon lengkapi nama dan materi fasilitator.');
            return;
        }
      }
    } else {
        if (isProcessQuotaFull) {
            alert('Evaluasi Penyelenggaraan telah ditutup karena jumlah responden telah mencapai batas maksimal.');
            return;
        }
    }

    // 2. VALIDATE ANSWERS (Strict)
    const questionsToCheck = activeTab === 'facilitator' ? training.facilitatorQuestions : training.processQuestions;
    const missingFields = questionsToCheck.filter(q => {
        const val = answers[q.id];
        if (q.type === 'text') return !val || String(val).trim() === '';
        if (q.type === 'slider') return val === undefined || val === null;
        return !val || val === 0;
    });

    if (missingFields.length > 0) {
        const errorList = missingFields.map(q => {
             const index = questionsToCheck.findIndex(item => item.id === q.id) + 1;
             let reason = "belum diisi";
             if (q.type === 'slider') reason = "belum digeser";
             if (q.type === 'star') reason = "belum diberi bintang";
             if (q.type === 'text') reason = "saran belum ditulis";
             return `• Pertanyaan ${index} (${q.label}) : ${reason}`;
        }).join('\n');
        setValidationError(`Mohon lengkapi bagian berikut sebelum mengirim:\n${errorList}`);
        return;
    }

    // 3. PROCESS SUBMISSION (LOOP FOR TEAMS)
    
    // Determine Targets (Array of Facilitators to save)
    let targetsToSave: { name: string; subject: string; id: string }[] = [];

    if (activeTab === 'facilitator') {
        if (facilitatorMode === 'select') {
            const group = availableGroups.find(g => g.key === selectedGroupKey);
            if (group) {
                // Add EVERY facilitator in the group to the save list
                targetsToSave = group.facilitators.map(f => ({
                    name: f.name,
                    subject: f.subject,
                    id: f.id
                }));
            }
        } else {
            // Custom Manual Input (Single)
            targetsToSave = [{ name: customFacName, subject: customFacSubject, id: uuidv4() }];
        }
    } else {
        // Process Eval (Single)
        targetsToSave = [{ name: "Proses Penyelenggaraan", subject: "Umum", id: "process" }];
    }

    if (targetsToSave.length === 0) {
      setValidationError('Target evaluasi tidak valid. Silakan pilih ulang.');
      return;
    }

    setIsSubmitting(true);
    try {
      const previousCounts: Record<string, number> = {};
      if (activeTab === 'facilitator') {
        targetsToSave.forEach((target) => {
          previousCounts[target.id] = getFacilitatorResponseCount(target.name, target.subject);
        });
      } else {
        previousCounts['process'] = getProcessResponseCount();
      }

      const now = Date.now();
      const responsesToSave: Response[] = targetsToSave.map((target) => ({
        id: uuidv4(),
        trainingId: training.id,
        type: activeTab,
        targetName: target.name,
        targetSubject: activeTab === 'facilitator' ? target.subject : undefined,
        answers,
        timestamp: now,
      }));

      // Atomic batch: check quota + save all responses + update TrainingStats
      const result = await submitResponsesWithStats(training.id, responsesToSave, {
        enforceLimit: !isAdminMode,
      });

      if (!result.success) {
        const targetLabel = result.limitReachedTarget
          ? activeTab === 'facilitator'
            ? `fasilitator/materi "${result.limitReachedTarget.name}${
                result.limitReachedTarget.subject ? ' - ' + result.limitReachedTarget.subject : ''
              }"`
            : 'penyelenggaraan'
          : 'sesi ini';
        setValidationError(
          `Evaluasi untuk ${targetLabel} telah ditutup karena telah mencapai batas maksimal responden (${training.participantLimit} peserta).`
        );
        return;
      }

      if (result.updatedTraining) {
        setTraining(result.updatedTraining);
      }

      // Automation Logic (Per Individual) & Local History
      const autoReportPromises: Promise<unknown>[] = [];
      for (const target of targetsToSave) {
        if (activeTab === 'facilitator' && facilitatorMode === 'select') {
          autoReportPromises.push(
            checkAndSendAutoReport(training.id, target.id, target.name, 'facilitator', {
              trainingSnapshot: result.updatedTraining,
              previousCount: previousCounts[target.id],
            }).catch((err) => console.error('AutoWA facilitator error:', err))
          );
          saveRespondentHistory(training.id, target.id);
        } else if (activeTab === 'process') {
          autoReportPromises.push(
            checkAndSendAutoReport(training.id, '', '', 'process', {
              trainingSnapshot: result.updatedTraining,
              previousCount: previousCounts['process'],
            }).catch((err) => console.error('AutoWA process error:', err))
          );
        }
      }

      if (autoReportPromises.length > 0) {
        await Promise.race([
          Promise.allSettled(autoReportPromises),
          new Promise((resolve) => setTimeout(resolve, 4000)),
        ]);
      }

      setSubmitted(true);
    } catch (error) {
      console.error('Submit evaluation error:', error);
      setValidationError('Terjadi kesalahan saat menyimpan evaluasi. Silakan coba lagi.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (loading) return <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-500">Memuat data...</div>;

  if (!training) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4">
        <div className="text-center max-w-md">
          <AlertOctagon size={48} className="mx-auto text-red-500 mb-4" />
          <h1 className="text-2xl font-bold text-slate-800 mb-2">Data Tidak Ditemukan</h1>
          <p className="text-slate-500 mb-6">Link yang Anda gunakan mungkin tidak lengkap atau kedaluwarsa.</p>
          <Link to="/" className="text-indigo-600 font-medium hover:underline">Kembali ke Beranda</Link>
        </div>
      </div>
    );
  }

  if (submitted) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4 animate-in fade-in duration-500">
        <div className="bg-white rounded-3xl shadow-xl p-8 max-w-md w-full text-center border border-white/50 relative overflow-hidden">
          <div className="absolute top-0 left-0 w-full h-2 bg-gradient-to-r from-indigo-500 to-purple-500"></div>
          
          <div className="mx-auto flex items-center justify-center h-20 w-20 rounded-full bg-green-50 mb-6 shadow-sm">
            <CheckCircle className="h-10 w-10 text-green-500" />
          </div>
          <h2 className="text-3xl font-bold text-slate-800 mb-2">Terima Kasih!</h2>
          <p className="text-slate-500 mb-8 leading-relaxed">
             Masukan Anda telah tersimpan {activeTab === 'facilitator' && facilitatorMode === 'select' ? 'untuk seluruh fasilitator dalam sesi ini' : ''}.
          </p>
          
          <div className="space-y-3">
            <button
              onClick={resetForm}
              className="w-full bg-slate-900 text-white py-4 rounded-xl font-semibold hover:bg-black transition shadow-lg transform hover:-translate-y-1"
            >
              Lanjut Penilaian Lainnya
            </button>
            <Link 
              to="/" 
              className="flex items-center justify-center w-full py-4 rounded-xl font-semibold text-slate-500 hover:bg-slate-50 hover:text-indigo-600 transition"
            >
              <Home size={18} className="mr-2" /> Kembali ke Halaman Depan
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const questions = activeTab === 'facilitator' ? training.facilitatorQuestions : training.processQuestions;
  const processUnlocked = isProcessAvailable();

  return (
    <div className="min-h-screen bg-slate-50 font-sans text-slate-900">
      <div className={`h-64 w-full absolute top-0 left-0 z-0 ${isAdminMode ? 'bg-slate-800' : 'bg-indigo-600'}`}></div>
      
      {/* Top Nav */}
      <nav className="relative z-10 max-w-2xl mx-auto px-4 pt-6 pb-2 flex justify-between items-center">
         <Link to="/" className="flex items-center gap-2 text-indigo-100 hover:text-white transition-colors group">
            <div className="bg-white/10 p-2 rounded-lg backdrop-blur-sm group-hover:bg-white/20 transition">
              <ArrowLeft size={20} />
            </div>
            <span className="text-sm font-medium">Kembali</span>
         </Link>
         <div className="text-white/80 text-xs font-semibold tracking-wide uppercase">
            {isAdminMode ? <span className="flex items-center gap-1 text-yellow-400"><ShieldCheck size={14}/> ADMIN / BYPASS MODE</span> : 'SIMEP - Monitoring & Evaluasi'}
         </div>
      </nav>

      <main className="relative z-10 max-w-2xl mx-auto px-4 py-4">
        {/* Header Card */}
        <div className="bg-white rounded-2xl shadow-lg p-5 mb-5 border border-indigo-50">
           <h1 className="text-xl font-bold text-slate-900 mb-1">{training.title}</h1>
           <p className="text-slate-500 text-xs mb-2">
              {new Date(training.startDate).toLocaleDateString('id-ID', {day: 'numeric', month: 'long', year: 'numeric'})}
           </p>
           {training.participantLimit && training.participantLimit > 0 && (
               <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 text-[11px] font-medium border border-slate-200 mb-2">
                   <Users size={12} className="text-indigo-600" />
                   <span>Max Responden: <strong className="text-slate-900">{training.participantLimit} Peserta</strong></span>
               </div>
           )}
           {training.description && (
               <div className="text-xs text-slate-600 bg-slate-50 p-3 rounded-lg border border-slate-100">
                   {training.description}
               </div>
           )}
           {isAdminMode && (
               <div className="mt-3 bg-yellow-50 border border-yellow-200 p-2 rounded text-[10px] text-yellow-700 font-medium text-center">
                   Mode Admin Aktif: Semua fasilitator dan menu penyelenggaraan dibuka. Validasi riwayat dan batas kuota dinonaktifkan.
               </div>
           )}
        </div>

        {/* Navigation Tabs */}
        <div className="bg-white/90 backdrop-blur-md rounded-2xl shadow-sm p-1.5 mb-5 flex gap-2 sticky top-4 z-20 border border-white/50">
           <button
             onClick={() => handleTabChange('facilitator')}
             className={`flex-1 py-2.5 px-3 rounded-xl text-xs font-semibold transition-all duration-200 flex items-center justify-center gap-2 ${activeTab === 'facilitator' ? 'bg-indigo-600 text-white shadow-md' : 'text-slate-500 hover:bg-indigo-50'}`}
           >
             <User size={16} /> Fasilitator
           </button>
           <button
             onClick={() => handleTabChange('process')}
             className={`flex-1 py-2.5 px-3 rounded-xl text-xs font-semibold transition-all duration-200 flex items-center justify-center gap-2 ${
                activeTab === 'process' 
                  ? 'bg-indigo-600 text-white shadow-md' 
                  : (!processUnlocked || isProcessQuotaFull)
                    ? 'text-slate-400 bg-slate-100 opacity-80' 
                    : 'text-slate-500 hover:bg-indigo-50'
             }`}
           >
             {isProcessQuotaFull ? (
                <span className="flex items-center gap-1 text-amber-600 font-bold"><Lock size={14} /> Penyelenggaraan (Ditutup)</span>
             ) : processUnlocked ? (
                <span className="flex items-center gap-1"><Layout size={16} /> Penyelenggaraan</span>
             ) : (
                <span className="flex items-center gap-1"><Lock size={14} /> Penyelenggaraan</span>
             )}
           </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          
          {/* Context Input */}
          <div className="bg-white rounded-xl shadow-sm p-4 border border-slate-100">
             {activeTab === 'facilitator' ? (
               <div className="space-y-3">
                 <div className="flex gap-2 p-1 bg-slate-100 rounded-lg w-fit">
                    <button type="button" onClick={() => setFacilitatorMode('select')} className={`px-3 py-1.5 rounded-md text-xs font-medium transition ${facilitatorMode === 'select' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500'}`}>Pilih Nama</button>
                    {/* ONLY SHOW MANUAL INPUT BUTTON IF ALLOWED */}
                    {training.allowManualInput && (
                        <button type="button" onClick={() => setFacilitatorMode('custom')} className={`px-3 py-1.5 rounded-md text-xs font-medium transition ${facilitatorMode === 'custom' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500'}`}>Tulis Manual</button>
                    )}
                 </div>

                 {facilitatorMode === 'select' ? (
                   <div>
                     <label className="block text-xs font-bold text-slate-700 mb-1.5">Materi / Fasilitator Sesi Ini</label>
                     <div className="relative">
                        <select
                            value={selectedGroupKey}
                            onChange={(e) => setSelectedGroupKey(e.target.value)}
                            className="w-full appearance-none bg-white border border-slate-300 rounded-xl px-3 py-2.5 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-none text-slate-900 shadow-sm disabled:bg-slate-50 disabled:text-slate-400"
                            disabled={availableGroups.length === 0}
                        >
                            <option value="">
                                {availableGroups.length === 0 && closedGroups.length > 0 
                                    ? `-- Semua Evaluasi Fasilitator Ditutup (Max ${training.participantLimit} Responden) --` 
                                    : '-- Pilih Materi / Fasilitator --'}
                            </option>
                            {availableGroups.map(g => (
                                <option key={g.key} value={g.key}>
                                    {g.label} {training.participantLimit && training.participantLimit > 0 ? `(${g.responseCount}/${training.participantLimit})` : ''}
                                </option>
                            ))}
                            {closedGroups.length > 0 && (
                                <optgroup label="🔒 DITUTUP (Kuota Peserta Penuh / Terkunci)">
                                    {closedGroups.map(g => (
                                        <option key={g.key} value={g.key} disabled className="text-slate-400 bg-slate-100">
                                            🔒 {g.label} {training.participantLimit && training.participantLimit > 0 ? `[Ditutup - Kuota Penuh ${g.responseCount}/${training.participantLimit}]` : '[Ditutup]'}
                                        </option>
                                    ))}
                                </optgroup>
                            )}
                        </select>
                        <ChevronRight className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 rotate-90" size={18}/>
                     </div>
                     
                     {/* Feedback Messages */}
                     {allFacilitatorsQuotaFull ? (
                         <div className="mt-3 bg-amber-50 border border-amber-200 rounded-lg p-3 flex items-start gap-2">
                             <Lock className="text-amber-600 shrink-0 mt-0.5" size={16} />
                             <p className="text-xs text-amber-900 font-medium leading-relaxed">
                                 Evaluasi seluruh fasilitator/materi telah ditutup karena telah mencapai batas maksimal ({training.participantLimit} peserta).
                             </p>
                         </div>
                     ) : allFacilitatorsDone ? (
                         <div className="mt-3 bg-emerald-50 border border-emerald-100 rounded-lg p-3 flex items-start gap-2">
                             <CheckSquare className="text-emerald-600 shrink-0 mt-0.5" size={16} />
                             <p className="text-xs text-emerald-800 font-medium leading-relaxed">
                                 Terima kasih! Anda sudah menilai semua fasilitator yang tersedia untuk hari ini.
                                 <br/>Silakan cek tab <span className="font-bold">Penyelenggaraan</span> jika belum diisi.
                             </p>
                         </div>
                     ) : availableGroups.length === 0 ? (
                        <div className="mt-2 text-xs text-slate-500 space-y-1">
                            <p className="flex items-center gap-1"><Calendar size={12}/> Fasilitator hanya muncul sesuai jadwal.</p>
                            <p className="flex items-center gap-1 italic opacity-80"><Clock size={12}/> Jika jadwal hari ini, pastikan waktu sesi sudah dimulai.</p>
                        </div>
                     ) : (
                         <div className="mt-2 text-[10px] text-slate-400 flex items-center gap-1">
                             <Users size={12} />
                             <span>* Pilihan bertanda (Tim) akan menilai seluruh anggota tim sekaligus dengan nilai yang sama.</span>
                         </div>
                     )}

                   </div>
                 ) : (
                    <div className="grid gap-3">
                        <input type="text" value={customFacName} onChange={(e) => setCustomFacName(e.target.value)} placeholder="Nama Lengkap Fasilitator" className="w-full bg-white border border-slate-300 rounded-xl px-3 py-2.5 text-sm focus:ring-2 focus:ring-indigo-500 outline-none text-slate-900 shadow-sm" />
                        <input type="text" value={customFacSubject} onChange={(e) => setCustomFacSubject(e.target.value)} placeholder="Materi yang diajarkan" className="w-full bg-white border border-slate-300 rounded-xl px-3 py-2.5 text-sm focus:ring-2 focus:ring-indigo-500 outline-none text-slate-900 shadow-sm" />
                    </div>
                 )}
               </div>
             ) : isProcessQuotaFull ? (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-5 text-center my-2 space-y-2">
                    <div className="w-10 h-10 bg-amber-100 text-amber-600 rounded-full flex items-center justify-center mx-auto shadow-sm">
                        <Lock size={20} />
                    </div>
                    <h3 className="font-bold text-slate-800 text-sm">Evaluasi Penyelenggaraan Ditutup</h3>
                    <p className="text-slate-600 text-xs max-w-md mx-auto leading-relaxed">
                        Jumlah responden evaluasi penyelenggaraan telah mencapai batas maksimal (<span className="font-bold text-amber-700">{getProcessResponseCount()} dari {training.participantLimit} peserta</span>).
                    </p>
                </div>
             ) : (
                <div className="text-center py-2">
                    <h3 className="font-bold text-base text-slate-800">Evaluasi Proses</h3>
                    <p className="text-slate-500 text-xs">Berikan penilaian Anda mengenai fasilitas dan layanan.</p>
                </div>
             )}
          </div>

          {/* Questions List */}
          {(activeTab === 'facilitator' || !isProcessQuotaFull) && questions.map((q, idx) => (
            <div key={q.id} className="bg-white rounded-xl shadow-sm p-4 border border-slate-100 transition-shadow hover:shadow-md">
                <div className="mb-2">
                    <span className="text-indigo-600 font-bold text-[10px] uppercase tracking-wider mb-0.5 block">Pertanyaan {idx + 1}</span>
                    <h3 className="text-base font-bold text-slate-800 leading-tight">{q.label}</h3>
                </div>

                <div className="pt-1">
                    {q.type === 'star' && (
                        <StarRating 
                            value={answers[q.id] as number || 0} 
                            onChange={(val) => handleAnswerChange(q.id, val)} 
                        />
                    )}
                    {q.type === 'slider' && (
                        <SliderRating 
                            value={answers[q.id] as number || 0} 
                            onChange={(val) => handleAnswerChange(q.id, val)} 
                        />
                    )}
                    {q.type === 'text' && (
                        <textarea
                            rows={3}
                            value={answers[q.id] || ''}
                            onChange={(e) => handleAnswerChange(q.id, e.target.value)}
                            className="w-full bg-white border border-slate-300 rounded-xl p-3 text-sm focus:ring-2 focus:ring-indigo-500 outline-none text-slate-900 resize-none shadow-sm placeholder:text-slate-400"
                            placeholder="Ketik jawaban Anda disini..."
                        />
                    )}
                </div>
            </div>
          ))}

          <div className="pt-4 pb-12">
            {/* Validation Notice */}
            {validationError && (
                <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-xl text-red-700 text-xs flex items-start gap-3 animate-pulse">
                    <AlertCircle className="shrink-0 mt-0.5 text-red-600" size={16} />
                    <div className="whitespace-pre-wrap font-medium leading-relaxed">
                        {validationError}
                    </div>
                </div>
            )}

            <button
                type="submit"
                disabled={isSubmitting || (activeTab === 'facilitator' && facilitatorMode === 'select' && availableGroups.length === 0) || (activeTab === 'process' && isProcessQuotaFull)}
                className="w-full bg-indigo-600 text-white font-bold text-base py-3.5 rounded-xl shadow-lg shadow-indigo-300 hover:bg-indigo-700 hover:shadow-xl transition-all transform active:scale-95 disabled:bg-slate-300 disabled:shadow-none disabled:transform-none disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
                {isSubmitting ? <><RefreshCw size={18} className="animate-spin" /> Mengirim Evaluasi...</> : 'Kirim Evaluasi'}
            </button>
            <div className="text-center mt-8 pb-4 text-slate-400">
                <p className="text-[10px] font-semibold">SIMEP_Murnajati &copy; {new Date().getFullYear()}</p>
                <p className="text-[9px] font-mono opacity-60">V2.3</p>
            </div>
          </div>

        </form>
      </main>
    </div>
  );
};