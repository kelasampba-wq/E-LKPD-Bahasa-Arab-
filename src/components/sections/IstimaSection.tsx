import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Headphones,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  Users,
  Volume2,
  XCircle,
} from 'lucide-react';
import { AbilityTier, IstimaContent, MaharahActivityResult } from '../../types/elkpd';
import {
  pauseArabicAudio,
  playArabicFusha,
  playFeedbackTone,
  playMultiSpeakerArabicHiwar,
  resumeArabicAudio,
  stopArabicAudio,
} from '../../utils/arabicSpeech';
import { AudioPaceToggle } from '../AudioPaceToggle';
import { ArabicVisualIcon } from '../ArabicVisualIcon';

interface IstimaSectionProps {
  tier: AbilityTier;
  darsImage: string;
  content: IstimaContent;
  existingResult?: MaharahActivityResult;
  onComplete: (result: MaharahActivityResult) => void;
}

export const IstimaSection: React.FC<IstimaSectionProps> = ({
  tier,
  darsImage,
  content,
  existingResult,
  onComplete,
}) => {
  const [mcqAnswers, setMcqAnswers] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState<boolean>(Boolean(existingResult?.completed));
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [audioPaused, setAudioPaused] = useState(false);

  useEffect(() => {
    setSubmitted(Boolean(existingResult?.completed));
    setMcqAnswers({});
    setLoadingId(null);
    setPlayingId(null);
    setAudioPaused(false);
    return () => stopArabicAudio();
  }, [content, existingResult?.completed]);

  const totalCount = content.questions.length;
  const answeredCount = content.questions.filter((q) => Boolean(mcqAnswers[q.id])).length;
  const allAnswered = totalCount > 0 && answeredCount === totalCount;

  const handlePlayQuestionAudio = (qId: string, audioTextAr: string) => {
    setAudioPaused(false);
    void playArabicFusha(audioTextAr, {
      tier,
      callbacks: {
        onLoading: () => {
          setLoadingId(qId);
          setPlayingId(null);
        },
        onStart: () => {
          setLoadingId((cur) => (cur === qId ? null : cur));
          setPlayingId(qId);
        },
        onEnd: () => {
          setLoadingId((cur) => (cur === qId ? null : cur));
          setPlayingId((cur) => (cur === qId ? null : cur));
          setAudioPaused(false);
        },
      },
    });
  };

  const handlePlayHiwar = () => {
    if (!content.hiwar) return;
    setAudioPaused(false);
    void playMultiSpeakerArabicHiwar(
      content.hiwar.turns,
      content.hiwar.speaker1Name,
      content.hiwar.speaker2Name,
      {
        tier,
        callbacks: {
          onLoading: () => {
            setLoadingId('hiwar');
            setPlayingId(null);
          },
          onStart: () => {
            setLoadingId((cur) => (cur === 'hiwar' ? null : cur));
            setPlayingId('hiwar');
          },
          onEnd: () => {
            setLoadingId((cur) => (cur === 'hiwar' ? null : cur));
            setPlayingId((cur) => (cur === 'hiwar' ? null : cur));
            setAudioPaused(false);
          },
        },
      }
    );
  };

  const handleTogglePause = (targetId: string) => {
    if (playingId !== targetId) return;
    if (audioPaused) {
      resumeArabicAudio();
      setAudioPaused(false);
    } else {
      pauseArabicAudio();
      setAudioPaused(true);
    }
  };

  const handleStopAnyAudio = () => {
    stopArabicAudio();
    setLoadingId(null);
    setPlayingId(null);
    setAudioPaused(false);
  };

  const handleCheckAnswers = () => {
    if (!allAnswered) return;
    let correct = 0;
    content.questions.forEach((q) => {
      if (mcqAnswers[q.id] === q.correctOptionId) correct += 1;
    });

    const score = Math.round((correct / Math.max(1, totalCount)) * 100);
    setSubmitted(true);
    playFeedbackTone(score >= 70);
    onComplete({
      completed: true,
      score,
      details: `Benar ${correct} dari ${totalCount} soal menyimak audio (${tier})`,
      completedAt: new Date().toISOString(),
    });
  };

  const handleRetry = () => {
    stopArabicAudio();
    setMcqAnswers({});
    setSubmitted(false);
    setLoadingId(null);
    setPlayingId(null);
    setAudioPaused(false);
  };

  return (
    <div className="space-y-6">
      {/* Objective Header */}
      <div className="bg-sky-50/90 border border-sky-200 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-bold text-sky-700 uppercase tracking-wider">
            Tujuan Maharah Istima&apos; ({tier})
          </p>
          <p
            className="font-arabic text-xl font-bold text-sky-950 text-right sm:text-left"
            dir="rtl"
            lang="ar"
          >
            {content.objectiveAr}
          </p>
          <p className="text-sm text-slate-700">{content.objectiveId}</p>
        </div>
        {existingResult?.completed && (
          <div className="bg-white border border-sky-200 rounded-2xl px-4 py-2.5 text-center shrink-0">
            <p className="text-xs text-slate-500">Nilai Istima&apos;</p>
            <p className="text-2xl font-extrabold text-sky-700 tabular-nums">
              {existingResult.score}
            </p>
          </div>
        )}
      </div>

      {/* Audio Instructions */}
      <div className="bg-white border border-sky-100 rounded-2xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4 min-w-0 flex-1">
          <img
            src={darsImage}
            alt="Ilustrasi tema Dars"
            referrerPolicy="no-referrer"
            className="w-16 h-16 rounded-xl object-cover shrink-0 border border-sky-100"
          />
          <div>
            <h3 className="text-base font-bold text-slate-900">
              Petunjuk Menyimak (الِاسْتِمَاعُ)
            </h3>
            <p className="text-xs sm:text-sm text-slate-600 mt-0.5">{content.instruction}</p>
          </div>
        </div>
        <AudioPaceToggle />
      </div>

      {/* HIGH Tier Optional Dual-Speaker Hiwar Player */}
      {content.hiwar && (
        <div className="bg-indigo-50/70 border border-indigo-200 rounded-3xl p-5 sm:p-6 space-y-4">
          <div className="space-y-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-800">
              <Users className="w-4 h-4" />
              <span>Hiwar 6 Giliran (2 Penutur Berbeda)</span>
            </span>
            <h4
              className="font-arabic text-2xl font-bold text-indigo-950 leading-relaxed"
              dir="rtl"
              lang="ar"
            >
              {content.hiwar.titleAr}
            </h4>
            <p className="text-sm font-semibold text-indigo-900">{content.hiwar.titleId}</p>
          </div>

          <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handlePlayHiwar}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2.5 min-h-[52px] px-6 py-3.5 bg-indigo-600 hover:bg-indigo-700 active:scale-[0.99] text-white rounded-2xl text-sm sm:text-base font-bold cursor-pointer shadow-xs transition-all"
            >
              {loadingId === 'hiwar' ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <Volume2 className="w-5 h-5" />
              )}
              <span>
                {loadingId === 'hiwar'
                  ? 'Menyiapkan Audio Hiwar...'
                  : playingId === 'hiwar'
                    ? 'Putar Ulang Hiwar'
                    : 'Putar Hiwar 6 Giliran'}
              </span>
            </button>

            {playingId === 'hiwar' && (
              <div className="grid grid-cols-2 sm:flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => handleTogglePause('hiwar')}
                  className="inline-flex items-center justify-center gap-2 min-h-[52px] px-5 py-3 bg-white hover:bg-indigo-100 text-indigo-900 border border-indigo-200 rounded-2xl text-sm font-bold cursor-pointer"
                >
                  {audioPaused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
                  <span>{audioPaused ? 'Lanjutkan' : 'Jeda'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleStopAnyAudio}
                  className="inline-flex items-center justify-center gap-2 min-h-[52px] px-5 py-3 bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 rounded-2xl text-sm font-bold cursor-pointer"
                >
                  <Square className="w-4 h-4" />
                  <span>Stop</span>
                </button>
              </div>
            )}
          </div>

          <p className="text-xs sm:text-sm text-indigo-900/90">
            Simak percakapan antara <strong>{content.hiwar.speaker1Name}</strong> dan{' '}
            <strong>{content.hiwar.speaker2Name}</strong> (6 giliran dialog) sebelum menjawab soal
            menyimak di bawah ini.
          </p>
        </div>
      )}

      {/* Audio-First -> Pure Arabic Choices (audio text strictly hidden before submit) */}
      <div className="space-y-4">
        {content.questions.map((q) => {
          const userAnswer = mcqAnswers[q.id];
          const isPlayingThis = playingId === q.id;
          const isLoadingThis = loadingId === q.id;
          const isCorrect = userAnswer === q.correctOptionId;
          const correctOpt = q.optionsAr.find((opt) => opt.id === q.correctOptionId);
          const correctArLabel =
            q.correctOptionId === 'a' ? 'أ' : q.correctOptionId === 'b' ? 'ب' : 'ج';

          return (
            <div
              key={q.id}
              className={`bg-white border rounded-3xl p-4 sm:p-6 space-y-4 transition-colors ${
                submitted
                  ? isCorrect
                    ? 'border-emerald-300 bg-emerald-50/20'
                    : 'border-rose-300 bg-rose-50/20'
                  : 'border-sky-100'
              }`}
            >
              {/* 1. Mobile-Friendly 1-Click Audio Player — ZERO written question before submit */}
              <div className="space-y-3 pb-3.5 border-b border-slate-100">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-sky-100 text-sky-800 flex items-center justify-center font-extrabold text-sm tabular-nums shrink-0">
                    {q.number}
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs sm:text-sm font-bold text-sky-900 uppercase tracking-wider">
                      Soal Menyimak {q.number} / {totalCount}
                    </p>
                    <p className="text-xs text-slate-500">
                      Tekan tombol audio untuk mendengarkan, lalu pilih jawaban أ، ب، atau ج
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => handlePlayQuestionAudio(q.id, q.audioTextAr)}
                    className={`w-full sm:w-auto inline-flex items-center justify-center gap-2.5 min-h-[52px] px-6 py-3 rounded-2xl text-sm sm:text-base font-bold transition-all active:scale-[0.99] cursor-pointer shadow-xs ${
                      isPlayingThis || isLoadingThis
                        ? 'bg-amber-500 text-white'
                        : 'bg-sky-600 hover:bg-sky-700 text-white'
                    }`}
                  >
                    {isLoadingThis ? (
                      <Loader2 className="w-5 h-5 animate-spin" />
                    ) : (
                      <Headphones className="w-5 h-5" />
                    )}
                    <span>
                      {isLoadingThis
                        ? 'Menyiapkan Audio...'
                        : isPlayingThis
                          ? 'Sedang Memutar...'
                          : 'Putar Audio'}
                    </span>
                  </button>

                  {isPlayingThis ? (
                    <div className="grid grid-cols-2 sm:flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => handleTogglePause(q.id)}
                        className="inline-flex items-center justify-center gap-2 min-h-[52px] px-5 py-3 bg-sky-50 hover:bg-sky-100 text-sky-900 border border-sky-200 rounded-2xl text-sm font-bold cursor-pointer"
                      >
                        {audioPaused ? (
                          <Play className="w-4 h-4" />
                        ) : (
                          <Pause className="w-4 h-4" />
                        )}
                        <span>{audioPaused ? 'Lanjut' : 'Jeda'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleStopAnyAudio}
                        className="inline-flex items-center justify-center gap-2 min-h-[52px] px-5 py-3 bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 rounded-2xl text-sm font-bold cursor-pointer"
                      >
                        <Square className="w-4 h-4" />
                        <span>Stop</span>
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handlePlayQuestionAudio(q.id, q.audioTextAr)}
                      className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[52px] px-5 py-3 bg-sky-50 hover:bg-sky-100 text-sky-900 border border-sky-200 rounded-2xl text-sm font-bold cursor-pointer"
                    >
                      <RotateCcw className="w-4 h-4" />
                      <span>Putar Ulang</span>
                    </button>
                  )}
                </div>
              </div>

              {/* 2. Pure Arabic Options with Full Harakat (أ، ب، ج) */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3" dir="rtl">
                {q.optionsAr.map((opt) => {
                  const selected = userAnswer === opt.id;
                  const isCorrectOpt = opt.id === q.correctOptionId;
                  const arLabel = opt.id === 'a' ? 'أ' : opt.id === 'b' ? 'ب' : 'ج';

                  let btnTone =
                    'bg-slate-50/70 hover:bg-sky-50 border-slate-200 text-slate-900';
                  if (submitted) {
                    if (isCorrectOpt) {
                      btnTone = 'bg-emerald-50 border-emerald-500 text-emerald-950 font-bold';
                    } else if (selected) {
                      btnTone = 'bg-rose-50 border-rose-400 text-rose-900';
                    } else {
                      btnTone = 'bg-white border-slate-100 text-slate-400';
                    }
                  } else if (selected) {
                    btnTone = 'bg-sky-50 border-sky-500 text-sky-950 ring-2 ring-sky-100';
                  }

                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={submitted}
                      onClick={() => setMcqAnswers((prev) => ({ ...prev, [q.id]: opt.id }))}
                      className={`text-right min-h-[56px] px-4 py-3.5 rounded-2xl border transition-all flex items-center justify-between gap-3 cursor-pointer disabled:cursor-default ${btnTone}`}
                    >
                      <div className="flex items-center gap-3">
                        <span
                          className={`w-9 h-9 rounded-xl font-arabic text-base font-bold flex items-center justify-center shrink-0 ${
                            selected && !submitted
                              ? 'bg-sky-600 text-white'
                              : submitted && isCorrectOpt
                                ? 'bg-emerald-600 text-white'
                                : 'bg-white border border-sky-200 text-sky-800'
                          }`}
                        >
                          {arLabel}
                        </span>
                        {opt.iconKey && (
                          <span className="w-8 h-8 rounded-lg bg-white border border-sky-100 text-sky-700 flex items-center justify-center shrink-0">
                            <ArabicVisualIcon iconKey={opt.iconKey} className="w-4 h-4" />
                          </span>
                        )}
                        <span
                          className="font-arabic text-xl sm:text-[1.35rem] leading-loose"
                          lang="ar"
                        >
                          {opt.textAr}
                        </span>
                      </div>
                      {submitted && isCorrectOpt && (
                        <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                      )}
                      {submitted && selected && !isCorrectOpt && (
                        <XCircle className="w-5 h-5 text-rose-600 shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>

              {/* 3. Post-Submit Answer Key & Pembahasan (Full Harakat revealed ONLY after submit) */}
              {submitted && (
                <div className="bg-sky-50/80 border border-sky-200/80 rounded-2xl p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 text-xs sm:text-sm font-extrabold ${
                        isCorrect ? 'text-emerald-700' : 'text-rose-700'
                      }`}
                    >
                      {isCorrect ? (
                        <CheckCircle2 className="w-4 h-4" />
                      ) : (
                        <XCircle className="w-4 h-4" />
                      )}
                      <span>{isCorrect ? 'Jawaban Benar!' : 'Belum Tepat'}</span>
                    </span>
                    {correctOpt && (
                      <div className="inline-flex items-center gap-2 bg-white border border-emerald-200 rounded-xl px-3 py-1.5">
                        <span className="text-[11px] font-bold text-emerald-800">
                          Kunci ({correctArLabel}):
                        </span>
                        <span
                          className="font-arabic text-lg font-bold text-emerald-950"
                          dir="rtl"
                          lang="ar"
                        >
                          {correctOpt.textAr}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="bg-white/90 border border-sky-100 rounded-xl p-3 space-y-1">
                    <p className="text-[11px] font-bold text-sky-700 uppercase tracking-wider">
                      Teks Audio Fusha (Pembahasan)
                    </p>
                    <p
                      className="font-arabic text-lg sm:text-xl font-bold text-slate-900 text-right leading-loose"
                      dir="rtl"
                      lang="ar"
                    >
                      {q.audioTextAr}
                    </p>
                  </div>

                  <p className="text-xs sm:text-sm text-slate-700 leading-relaxed">
                    <strong className="text-slate-900">Pembahasan:</strong> {q.explanationId}
                  </p>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
        {!submitted ? (
          <button
            type="button"
            disabled={!allAnswered}
            onClick={handleCheckAnswers}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[52px] px-7 py-3.5 bg-sky-600 hover:bg-sky-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white font-bold text-sm sm:text-base rounded-2xl transition-colors cursor-pointer"
          >
            <Sparkles className="w-4 h-4" />
            <span>
              {allAnswered
                ? "Periksa Jawaban & Simpan Nilai Istima'"
                : `Jawab Semua ${totalCount} Soal Audio (${answeredCount}/${totalCount})`}
            </span>
          </button>
        ) : (
          <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
            <div className="inline-flex items-center gap-2 px-4 py-3 bg-emerald-50 border border-emerald-200 rounded-2xl text-emerald-900 text-sm font-semibold">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>Nilai Istima&apos; tersimpan: {existingResult?.score}</span>
            </div>
            <button
              type="button"
              onClick={handleRetry}
              className="inline-flex items-center justify-center gap-2 min-h-[48px] px-5 py-3 bg-white hover:bg-sky-50 text-sky-800 border border-sky-200 rounded-2xl text-sm font-bold cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Latihan Ulang</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
