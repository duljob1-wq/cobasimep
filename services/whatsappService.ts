import {
  getTrainingById,
  getResponses,
  getSettings,
  markTargetReported,
  getLatestCommentsForAutoReport,
  toSessionStatsKey,
  STATS_VERSION,
} from './storageService';
import { AppSettings, Question, Response, QuestionType, Training } from '../types';

// Helper untuk format tanggal Indonesia
const formatDateID = (dateStr: string): string => {
  if (!dateStr) return '-';
  return new Date(dateStr).toLocaleDateString('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
};

// Helper untuk label nilai
const getScoreLabel = (val: number, type: 'star' | 'slider'): string => {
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

// HELPER: Format number for WhatsApp API (Strip non-digits, convert 08... to 628...)
export const formatToWAGateway = (phone: string): string => {
  const digits = phone.trim().replace(/[^\d]/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) {
    return '62' + digits.substring(1);
  }
  return digits;
};

interface StatLine {
  label: string;
  value: string;
}

interface OverallStatSummary {
  starAvg: number;
  sliderAvg: number;
  hasStar: boolean;
  hasSlider: boolean;
}

export interface FonnteSendResult {
  ok: boolean;
  reason?: string;
}

export interface FonnteDeviceStatus {
  ok: boolean;
  device?: string;
  name?: string;
  deviceStatus?: string;
  quota?: string;
  expired?: string;
  reason?: string;
}

const calculateStatsFromAggregated = (
  questionSums: Record<string, number>,
  questionCounts: Record<string, number>,
  questions: Question[]
): StatLine[] => {
  return questions.map((q) => {
    if (q.type === 'text') return { label: q.label, value: 'Isian Teks' };
    const count = questionCounts[q.id] || 0;
    const sum = questionSums[q.id] || 0;
    if (count === 0) return { label: q.label, value: '0.0' };
    const avgVal = sum / count;
    const avg = avgVal.toFixed(2);
    const label = getScoreLabel(avgVal, q.type);
    const display = q.type === 'star' ? `${avg}/5.0 (${label})` : `${avg} (${label})`;
    return { label: q.label, value: display };
  });
};

const calculateOverallFromAggregated = (
  agg: { starSum: number; starCount: number; sliderSum: number; sliderCount: number },
  qs: Question[]
): OverallStatSummary => {
  const hasStar = qs.some((q) => q.type === 'star');
  const hasSlider = qs.some((q) => q.type === 'slider');
  const starAvg = agg.starCount > 0 ? Number((agg.starSum / agg.starCount).toFixed(2)) : 0;
  const sliderAvg = agg.sliderCount > 0 ? Number((agg.sliderSum / agg.sliderCount).toFixed(2)) : 0;
  return { starAvg, sliderAvg, hasStar, hasSlider };
};

const calculateStats = (responses: Response[], questions: Question[]): StatLine[] => {
  return questions.map((q) => {
    if (q.type === 'text') return { label: q.label, value: 'Isian Teks' };
    const valid = responses.filter((r) => typeof r.answers[q.id] === 'number');
    if (valid.length === 0) return { label: q.label, value: '0.0' };
    const sum = valid.reduce((a, b) => a + (b.answers[q.id] as number), 0);
    const avgVal = sum / valid.length;
    const avg = avgVal.toFixed(2);
    const label = getScoreLabel(avgVal, q.type as Exclude<QuestionType, 'text'>);
    const display = q.type === 'star' ? `${avg}/5.0 (${label})` : `${avg} (${label})`;
    return { label: q.label, value: display };
  });
};

const calculateOverallStats = (items: Response[], qs: Question[]): OverallStatSummary => {
  const starQs = qs.filter((q) => q.type === 'star');
  let starAvg = 0;
  if (starQs.length > 0) {
    let totalScore = 0;
    let totalCount = 0;
    starQs.forEach((q) => {
      const valid = items.filter((r) => typeof r.answers[q.id] === 'number');
      if (valid.length) {
        totalScore += valid.reduce((a, b) => a + (b.answers[q.id] as number), 0);
        totalCount += valid.length;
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
      const valid = items.filter((r) => typeof r.answers[q.id] === 'number');
      if (valid.length) {
        totalScore += valid.reduce((a, b) => a + (b.answers[q.id] as number), 0);
        totalCount += valid.length;
      }
    });
    sliderAvg = totalCount ? Number((totalScore / totalCount).toFixed(2)) : 0;
  }
  return { starAvg, sliderAvg, hasStar: starQs.length > 0, hasSlider: sliderQs.length > 0 };
};

const extractShortCommentSnippets = (responses: Response[], questions: Question[]): string[] => {
  const textQuestions = questions.filter((q) => q.type === 'text');
  const allComments: string[] = [];
  textQuestions.forEach((q) => {
    responses.forEach((r) => {
      const a = r.answers[q.id];
      if (typeof a === 'string' && a.trim() !== '') {
        allComments.push(a.trim());
      }
    });
  });

  const uniqueComments = Array.from(new Set(allComments));
  const validComments = uniqueComments.filter((c) => c.length >= 2);
  return validComments.sort((a, b) => a.length - b.length).slice(0, 2);
};

const resolveMatchedTarget = (
  configuredTargets: Array<number | string>,
  currentCount: number,
  previousCount?: number,
  reportedTargets?: Record<string, boolean>,
  keyPrefix = ''
): number | null => {
  const numericTargets = configuredTargets
    .map((t) => Number(t))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);

  for (const targetVal of numericTargets) {
    const reportKey = `${keyPrefix}${targetVal}`;
    if (reportedTargets?.[reportKey]) continue;

    if (targetVal === currentCount) {
      return targetVal;
    }
    if (previousCount !== undefined && previousCount < targetVal && currentCount >= targetVal) {
      return targetVal;
    }
  }
  return null;
};

export interface AutoReportOptions {
  trainingSnapshot?: Training;
  previousCount?: number;
}

export const checkAndSendAutoReport = async (
  trainingId: string,
  targetId: string,
  _targetName: string,
  type: 'facilitator' | 'process' = 'facilitator',
  options?: AutoReportOptions
): Promise<FonnteSendResult> => {
  const freshTraining = await getTrainingById(trainingId, { forceRefresh: true });
  const training = freshTraining || options?.trainingSnapshot;
  if (!training) return { ok: false, reason: 'Data pelatihan tidak ditemukan' };

  const hasValidStats = Boolean(training.stats && training.stats.version === STATS_VERSION);

  // --- LOGIC FOR FACILITATOR REPORT ---
  if (type === 'facilitator') {
    if (!training.targets || training.targets.length === 0) {
      return { ok: false, reason: 'Target auto-WA belum diatur' };
    }

    const facilitator = training.facilitators.find((f) => f.id === targetId);
    if (!facilitator || !facilitator.whatsapp) {
      return { ok: false, reason: 'Nomor WhatsApp fasilitator belum diisi' };
    }

    let count = 0;
    let stats: StatLine[] = [];
    let overall: OverallStatSummary = { starAvg: 0, sliderAvg: 0, hasStar: false, hasSlider: false };
    let commentResponses: Response[] = [];

    if (hasValidStats && training.stats) {
      const sKey = toSessionStatsKey(facilitator.name, facilitator.subject);
      const sessionStats = training.stats.facilitatorSessions[sKey];
      count = sessionStats?.responseCount || 0;

      const matchedTarget = resolveMatchedTarget(
        training.targets,
        count,
        options?.previousCount,
        training.reportedTargets,
        `${targetId}_`
      );
      if (matchedTarget === null) {
        return { ok: false, reason: 'Belum mencapai target laporan' };
      }

      if (sessionStats) {
        stats = calculateStatsFromAggregated(
          sessionStats.questionSums,
          sessionStats.questionCounts,
          training.facilitatorQuestions
        );
        overall = calculateOverallFromAggregated(sessionStats, training.facilitatorQuestions);
      }
      commentResponses = await getLatestCommentsForAutoReport(
        trainingId,
        'facilitator',
        facilitator.name,
        facilitator.subject
      );

      const reportKey = `${targetId}_${matchedTarget}`;
      const settings = await getSettings();

      let message = `*${settings.waHeader}*\n`;
      message += `--------------------------\n`;
      message += `Yth. ${facilitator.name}\n`;
      message += `Pelatihan: ${training.title}\n`;
      message += `Materi: ${facilitator.subject}\n`;
      message += `Hari/Tgl: ${formatDateID(facilitator.sessionDate)}\n`;
      message += `Jumlah Responden: ${count} orang\n\n`;

      message += `*Ringkasan Nilai:*\n`;
      stats.forEach((s) => {
        if (s.value !== 'Isian Teks') {
          message += `- ${s.label}: *${s.value}*\n`;
        }
      });

      const shortSnippets = extractShortCommentSnippets(
        commentResponses,
        training.facilitatorQuestions
      );
      if (shortSnippets.length > 0) {
        const joinedSnippets = shortSnippets.map((s) => `"${s}"`).join(', ');
        message += `\n*Cuplikan Pesan Peserta :*\n${joinedSnippets}\n`;
      }

      message += `\n*Rata-rata Keseluruhan:*\n`;
      if (overall.hasStar) {
        const label = getScoreLabel(overall.starAvg, 'star');
        message += `⭐ Bintang: *${overall.starAvg}/5.0 (${label})*\n`;
      }
      if (overall.hasSlider) {
        const label = getScoreLabel(overall.sliderAvg, 'slider');
        message += `📊 Skala: *${overall.sliderAvg} (${label})*\n`;
      }

      const baseUrl = window.location.href.split('#')[0];
      const commentLink = `${baseUrl}#/comments/${trainingId}/${targetId}`;

      message += `\n\n📊 *Hasil Rekap & Pesan Responden:*\n`;
      message += `Lihat rekapitulasi nilai dan baca seluruh pesan secara real time dari responden untuk sesi ini melalui tautan berikut :\n${commentLink}`;
      message += `\n\n${settings.waFooter}`;

      const sendRes = await sendViaFonnte(settings, facilitator.whatsapp, message);
      if (sendRes.ok) {
        await markTargetReported(training.id, reportKey, false);
      }
      return sendRes;
    } else {
      const allResponses = await getResponses(trainingId);
      const facResponses = allResponses.filter(
        (r) =>
          r.type === 'facilitator' &&
          r.targetName === facilitator.name &&
          r.targetSubject === facilitator.subject
      );
      count = facResponses.length;

      const matchedTarget = resolveMatchedTarget(
        training.targets,
        count,
        options?.previousCount,
        training.reportedTargets,
        `${targetId}_`
      );
      if (matchedTarget === null) {
        return { ok: false, reason: 'Belum mencapai target laporan' };
      }

      const reportKey = `${targetId}_${matchedTarget}`;
      stats = calculateStats(facResponses, training.facilitatorQuestions);
      overall = calculateOverallStats(facResponses, training.facilitatorQuestions);
      commentResponses = facResponses;

      const settings = await getSettings();

      let message = `*${settings.waHeader}*\n`;
      message += `--------------------------\n`;
      message += `Yth. ${facilitator.name}\n`;
      message += `Pelatihan: ${training.title}\n`;
      message += `Materi: ${facilitator.subject}\n`;
      message += `Hari/Tgl: ${formatDateID(facilitator.sessionDate)}\n`;
      message += `Jumlah Responden: ${count} orang\n\n`;

      message += `*Ringkasan Nilai:*\n`;
      stats.forEach((s) => {
        if (s.value !== 'Isian Teks') {
          message += `- ${s.label}: *${s.value}*\n`;
        }
      });

      const shortSnippets = extractShortCommentSnippets(
        commentResponses,
        training.facilitatorQuestions
      );
      if (shortSnippets.length > 0) {
        const joinedSnippets = shortSnippets.map((s) => `"${s}"`).join(', ');
        message += `\n*Cuplikan Pesan Peserta :*\n${joinedSnippets}\n`;
      }

      message += `\n*Rata-rata Keseluruhan:*\n`;
      if (overall.hasStar) {
        const label = getScoreLabel(overall.starAvg, 'star');
        message += `⭐ Bintang: *${overall.starAvg}/5.0 (${label})*\n`;
      }
      if (overall.hasSlider) {
        const label = getScoreLabel(overall.sliderAvg, 'slider');
        message += `📊 Skala: *${overall.sliderAvg} (${label})*\n`;
      }

      const baseUrl = window.location.href.split('#')[0];
      const commentLink = `${baseUrl}#/comments/${trainingId}/${targetId}`;

      message += `\n\n📊 *Hasil Rekap & Pesan Responden:*\n`;
      message += `Lihat rekapitulasi nilai dan baca seluruh pesan secara real time dari responden untuk sesi ini melalui tautan berikut :\n${commentLink}`;
      message += `\n\n${settings.waFooter}`;

      const sendRes = await sendViaFonnte(settings, facilitator.whatsapp, message);
      if (sendRes.ok) {
        await markTargetReported(training.id, reportKey, false);
      }
      return sendRes;
    }
  }
  // --- LOGIC FOR PROCESS REPORT ---
  else if (type === 'process') {
    const pTargets =
      training.processTargets || (training.processTarget ? [training.processTarget] : []);

    if (pTargets.length === 0 || !training.processOrganizer || !training.processOrganizer.whatsapp) {
      return { ok: false, reason: 'Target atau WhatsApp penyelenggara belum diatur' };
    }

    let count = 0;
    let stats: StatLine[] = [];
    let overall: OverallStatSummary = { starAvg: 0, sliderAvg: 0, hasStar: false, hasSlider: false };
    let commentResponses: Response[] = [];

    if (hasValidStats && training.stats) {
      count = training.stats.process.responseCount || 0;
      const matchedTarget = resolveMatchedTarget(
        pTargets,
        count,
        options?.previousCount,
        training.reportedTargets,
        'PROCESS_GENERAL_'
      );
      if (matchedTarget === null) {
        return { ok: false, reason: 'Belum mencapai target laporan' };
      }

      const reportKey = `PROCESS_GENERAL_${matchedTarget}`;
      stats = calculateStatsFromAggregated(
        training.stats.process.questionSums,
        training.stats.process.questionCounts,
        training.processQuestions
      );
      overall = calculateOverallFromAggregated(training.stats.process, training.processQuestions);
      commentResponses = await getLatestCommentsForAutoReport(trainingId, 'process');

      const settings = await getSettings();

      let message = `*${settings.waHeader} - PENYELENGGARAAN*\n`;
      message += `--------------------------\n`;
      message += `Yth. ${training.processOrganizer.name}\n`;
      message += `Pelatihan: ${training.title}\n`;
      message += `Periode: ${formatDateID(training.startDate)} s.d ${formatDateID(training.endDate)}\n`;
      message += `Jumlah Responden: ${count} orang\n\n`;

      message += `*Ringkasan Evaluasi Penyelenggaraan:*\n`;
      stats.forEach((s) => {
        if (s.value !== 'Isian Teks') {
          message += `- ${s.label}: *${s.value}*\n`;
        }
      });

      const shortSnippets = extractShortCommentSnippets(commentResponses, training.processQuestions);
      if (shortSnippets.length > 0) {
        const joinedSnippets = shortSnippets.map((s) => `"${s}"`).join(', ');
        message += `\n*Cuplikan Pesan Peserta :*\n${joinedSnippets}\n`;
      }

      message += `\n*Rata-rata Keseluruhan:*\n`;
      if (overall.hasStar) {
        const label = getScoreLabel(overall.starAvg, 'star');
        message += `⭐ Bintang: *${overall.starAvg}/5.0 (${label})*\n`;
      }
      if (overall.hasSlider) {
        const label = getScoreLabel(overall.sliderAvg, 'slider');
        message += `📊 Skala: *${overall.sliderAvg} (${label})*\n`;
      }

      const baseUrl = window.location.href.split('#')[0];
      const commentLink = `${baseUrl}#/comments/${trainingId}/process`;

      message += `\n\n📊 *Hasil Rekap & Pesan Responden:*\n`;
      message += `Lihat rekapitulasi nilai dan baca seluruh pesan secara real time dari responden untuk evaluasi ini melalui tautan berikut :\n${commentLink}`;
      message += `\n\n${settings.waFooter}`;

      const sendRes = await sendViaFonnte(settings, training.processOrganizer.whatsapp, message);
      if (sendRes.ok) {
        await markTargetReported(training.id, reportKey, true);
      }
      return sendRes;
    } else {
      const allResponses = await getResponses(trainingId);
      const procResponses = allResponses.filter((r) => r.type === 'process');
      count = procResponses.length;

      const matchedTarget = resolveMatchedTarget(
        pTargets,
        count,
        options?.previousCount,
        training.reportedTargets,
        'PROCESS_GENERAL_'
      );
      if (matchedTarget === null) {
        return { ok: false, reason: 'Belum mencapai target laporan' };
      }

      const reportKey = `PROCESS_GENERAL_${matchedTarget}`;
      stats = calculateStats(procResponses, training.processQuestions);
      overall = calculateOverallStats(procResponses, training.processQuestions);
      commentResponses = procResponses;

      const settings = await getSettings();

      let message = `*${settings.waHeader} - PENYELENGGARAAN*\n`;
      message += `--------------------------\n`;
      message += `Yth. ${training.processOrganizer.name}\n`;
      message += `Pelatihan: ${training.title}\n`;
      message += `Periode: ${formatDateID(training.startDate)} s.d ${formatDateID(training.endDate)}\n`;
      message += `Jumlah Responden: ${count} orang\n\n`;

      message += `*Ringkasan Evaluasi Penyelenggaraan:*\n`;
      stats.forEach((s) => {
        if (s.value !== 'Isian Teks') {
          message += `- ${s.label}: *${s.value}*\n`;
        }
      });

      const shortSnippets = extractShortCommentSnippets(commentResponses, training.processQuestions);
      if (shortSnippets.length > 0) {
        const joinedSnippets = shortSnippets.map((s) => `"${s}"`).join(', ');
        message += `\n*Cuplikan Pesan Peserta :*\n${joinedSnippets}\n`;
      }

      message += `\n*Rata-rata Keseluruhan:*\n`;
      if (overall.hasStar) {
        const label = getScoreLabel(overall.starAvg, 'star');
        message += `⭐ Bintang: *${overall.starAvg}/5.0 (${label})*\n`;
      }
      if (overall.hasSlider) {
        const label = getScoreLabel(overall.sliderAvg, 'slider');
        message += `📊 Skala: *${overall.sliderAvg} (${label})*\n`;
      }

      const baseUrl = window.location.href.split('#')[0];
      const commentLink = `${baseUrl}#/comments/${trainingId}/process`;

      message += `\n\n📊 *Hasil Rekap & Pesan Responden:*\n`;
      message += `Lihat rekapitulasi nilai dan baca seluruh pesan secara real time dari responden untuk evaluasi ini melalui tautan berikut :\n${commentLink}`;
      message += `\n\n${settings.waFooter}`;

      const sendRes = await sendViaFonnte(settings, training.processOrganizer.whatsapp, message);
      if (sendRes.ok) {
        await markTargetReported(training.id, reportKey, true);
      }
      return sendRes;
    }
  }

  return { ok: false, reason: 'Tipe laporan tidak dikenal' };
};

export const checkFonnteDeviceStatus = async (
  waApiKey: string,
  waBaseUrl = 'https://api.fonnte.com/send'
): Promise<FonnteDeviceStatus> => {
  const token = (waApiKey || '').trim();
  if (!token) {
    return { ok: false, reason: 'API Key Fonnte belum diisi.' };
  }

  try {
    const baseOrigin = new URL(waBaseUrl.trim() || 'https://api.fonnte.com/send').origin;
    const response = await fetch(`${baseOrigin}/device`, {
      method: 'POST',
      headers: { Authorization: token },
    });

    const data = (await response.json()) as {
      status?: boolean;
      device?: string;
      name?: string;
      device_status?: string;
      quota?: string;
      expired?: string;
      reason?: string;
    };

    if (!data.status) {
      return {
        ok: false,
        reason: data.reason || 'Token Fonnte tidak valid atau gagal memeriksa perangkat.',
      };
    }

    return {
      ok: true,
      device: data.device,
      name: data.name,
      deviceStatus: data.device_status,
      quota: data.quota,
      expired: data.expired,
    };
  } catch (error) {
    console.error('Fonnte device check error:', error);
    return {
      ok: false,
      reason: 'Gagal terhubung ke server Fonnte.',
    };
  }
};

export const testSendWhatsApp = async (
  settings: AppSettings,
  targetPhone: string
): Promise<FonnteSendResult> => {
  const testMessage =
    `*${settings.waHeader || 'SIMEP - Uji Koneksi WhatsApp'}*\n` +
    `--------------------------\n` +
    `Pesan ini adalah uji coba pengiriman otomatis dari SIMEP.\n` +
    `Waktu: ${new Date().toLocaleString('id-ID')}`;
  return sendViaFonnte(settings, targetPhone, testMessage);
};

export const sendViaFonnte = async (
  settings: AppSettings,
  target: string,
  message: string
): Promise<FonnteSendResult> => {
  const baseUrl = (settings.waBaseUrl || '').trim();
  const apiKey = (settings.waApiKey || '').trim();
  const formattedTarget = formatToWAGateway(target);

  if (!baseUrl || !apiKey) {
    const reason = 'Konfigurasi URL Gateway atau API Key WhatsApp kosong.';
    console.warn('AutoReport:', reason);
    return { ok: false, reason };
  }

  if (!formattedTarget) {
    const reason = 'Nomor WhatsApp tujuan tidak valid.';
    console.warn('AutoReport:', reason);
    return { ok: false, reason };
  }

  try {
    const formData = new FormData();
    formData.append('target', formattedTarget);
    formData.append('message', message);
    formData.append('countryCode', '62');

    const response = await fetch(baseUrl, {
      method: 'POST',
      headers: { Authorization: apiKey },
      body: formData,
    });

    const result = (await response.json()) as { status?: boolean; reason?: string };
    if (!result.status) {
      const reason = result.reason || 'Gateway WhatsApp menolak pengiriman.';
      console.warn('AutoReport: Fonnte rejected message:', reason);
      return { ok: false, reason };
    }
    return { ok: true };
  } catch (error) {
    console.error('AutoReport: Network Error', error);
    return { ok: false, reason: 'Koneksi jaringan ke gateway WhatsApp gagal.' };
  }
};