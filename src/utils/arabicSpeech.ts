// Hybrid Mobile-First Cross-Browser Audio Manager for E-LKPD Bahasa Arab
// 1. Primary Engine: Gemini Arabic Fusha TTS via server endpoint (/api/tts & /api/tts/hiwar)
//    with RAM + IndexedDB WAV caching and HTML5 Audio + Web Audio API playback (1-click mobile safe).
// 2. Automatic Silent Fallback: Browser-native Web Speech API (window.speechSynthesis)
//    with async onvoiceschanged voice loading (ar-SA -> ar-XA/ar -> any ar, preferring Google/Microsoft),
//    strict Arabic text sanitization, 300ms natural punctuation pauses, pitch 1.0,
//    Normal (0.85) / Lambat (0.75) speed control, and unconditional cancel() queue reset.
// 3. Zero red error banners: if deployed statically (e.g. Netlify without backend/API key) or server is busy,
//    playback switches seamlessly to browser Web Speech API without showing any failure message.

import { AbilityTier } from '../types/elkpd';

export type AudioPlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'finished' | 'error';
export type AudioPaceMode = 'normal' | 'slow';

const AUDIO_PACE_STORAGE_KEY = 'elkpd_audio_pace_v1';

function readStoredPace(): AudioPaceMode {
  if (typeof window === 'undefined') return 'normal';
  try {
    const val = window.localStorage.getItem(AUDIO_PACE_STORAGE_KEY);
    return val === 'slow' ? 'slow' : 'normal';
  } catch {
    return 'normal';
  }
}

let preferredPace: AudioPaceMode = readStoredPace();
type PaceListener = (pace: AudioPaceMode) => void;
const PACE_LISTENERS = new Set<PaceListener>();

export function getPreferredAudioPace(): AudioPaceMode {
  return preferredPace;
}

export function setPreferredAudioPace(next: AudioPaceMode): void {
  if (preferredPace === next) return;
  preferredPace = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(AUDIO_PACE_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }
  PACE_LISTENERS.forEach((fn) => {
    try {
      fn(next);
    } catch {
      // Ignore listener errors
    }
  });
}

export function subscribeAudioPace(listener: PaceListener): () => void {
  PACE_LISTENERS.add(listener);
  listener(preferredPace);
  return () => {
    PACE_LISTENERS.delete(listener);
  };
}

/**
 * Exact user-selected speed:
 * - Normal: 0.85
 * - Lambat: 0.75
 */
export function resolveBeginnerRate(
  _tier: AbilityTier = 'LOW',
  pace: AudioPaceMode = preferredPace
): number {
  return pace === 'slow' ? 0.75 : 0.85;
}

/**
 * Clean Arabic text before TTS pronunciation so neither Gemini TTS nor browser
 * SpeechSynthesis reads HTML tags, Latin text, digits, or stray punctuation aloud.
 */
export function sanitizeArabicForSpeech(rawText: string): string {
  if (!rawText) return '';
  return rawText
    .replace(/<[^>]*>/g, ' ')
    .replace(/&[a-zA-Z0-9#]+;/g, ' ')
    .replace(/\([^)]*[A-Za-z0-9\u0660-\u0669\u06F0-\u06F9][^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\s*\/\s*/g, '، ')
    .replace(/\.{2,}|…/g, '، ')
    .replace(/[—–\-:]/g, '، ')
    .replace(/\?/g, '؟')
    .replace(/,/g, '،')
    .replace(/\u0640/g, '')
    .replace(/[^\u0621-\u063A\u0641-\u064A\u064B-\u065F\u0670\u0671.،؟؛!\s]/g, ' ')
    .replace(/([.،؟؛!])(?:\s*[.،؟؛!])+/g, '$1')
    .replace(/\s+([.،؟؛!])/g, '$1')
    .replace(/([.،؟؛!])(?=[^\s])/g, '$1 ')
    .replace(/\s+/g, ' ')
    .replace(/^[.،؛!\s]+/, '')
    .trim();
}

export function normalizeArabic(input: string, stripHarakat = true): string {
  let out = input;
  if (stripHarakat) {
    out = out.replace(/[\u064B-\u065F\u0670\u0640]/g, '');
  }
  return out
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[؟،؛.!?,;:"'()\-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeArabicStrictLetters(input: string): string {
  return input
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/[؟،؛.!?,;:"'()\-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function calculatePredicate(score: number): string {
  if (score >= 90) return 'Sangat Baik';
  if (score >= 80) return 'Baik';
  if (score >= 70) return 'Cukup';
  return 'Perlu Bimbingan';
}

export interface AudioPlayCallbacks {
  onLoading?: () => void;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (message: string) => void;
}

export interface PlayArabicOptions {
  rate?: number;
  pace?: AudioPaceMode;
  tier?: AbilityTier;
  style?: string;
  callbacks?: AudioPlayCallbacks;
}

export function base64ToBlob(base64: string, mimeType = 'audio/wav'): Blob {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

// ---------- RAM + IndexedDB Cache for Gemini WAV Clips ----------
const RAM_CLIP_CACHE = new Map<string, Blob>();
const MAX_RAM_CLIPS = 120;
const INFLIGHT_TTS_REQUESTS = new Map<string, Promise<Blob | null>>();

const IDB_NAME = 'elkpd_hybrid_tts_v3';
const IDB_STORE = 'clips';
const MAX_IDB_CLIPS = 200;

// Smart circuit breaker: if /api/tts is unavailable (e.g. static Netlify without server/API key),
// skip repeated failing HTTP requests for 60s so Web Speech fallback triggers instantaneously.
let serverTtsCooldownUntil = 0;
const SERVER_TTS_UNAVAILABLE_COOLDOWN_MS = 60_000;

function setRamClip(key: string, blob: Blob): void {
  if (RAM_CLIP_CACHE.has(key)) {
    RAM_CLIP_CACHE.delete(key);
  } else if (RAM_CLIP_CACHE.size >= MAX_RAM_CLIPS) {
    const oldest = RAM_CLIP_CACHE.keys().next().value;
    if (oldest) RAM_CLIP_CACHE.delete(oldest);
  }
  RAM_CLIP_CACHE.set(key, blob);
}

function openAudioCacheDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          const store = db.createObjectStore(IDB_STORE, { keyPath: 'key' });
          store.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function getCachedClipBlob(key: string): Promise<Blob | null> {
  const ramHit = RAM_CLIP_CACHE.get(key);
  if (ramHit) return ramHit;

  const db = await openAudioCacheDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        const record = req.result as { key: string; blob?: Blob } | undefined;
        if (record?.blob instanceof Blob && record.blob.size > 44) {
          setRamClip(key, record.blob);
          resolve(record.blob);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function putCachedClipBlob(key: string, blob: Blob): Promise<void> {
  setRamClip(key, blob);
  const db = await openAudioCacheDb();
  if (!db) return;

  try {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    store.put({ key, blob, updatedAt: Date.now() });

    const countReq = store.count();
    countReq.onsuccess = () => {
      if (countReq.result > MAX_IDB_CLIPS) {
        const idx = store.index('updatedAt');
        const cursorReq = idx.openCursor();
        let toDelete = countReq.result - MAX_IDB_CLIPS;
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor && toDelete > 0) {
            store.delete(cursor.primaryKey);
            toDelete -= 1;
            cursor.continue();
          }
        };
      }
    };
  } catch {
    // Ignore IDB quota/privacy errors
  }
}

// ---------- Persistent Audio Engine State ----------
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

let sharedAudioEl: HTMLAudioElement | null = null;
let sharedAudioElPrimed = false;
let sharedAudioCtx: AudioContext | null = null;
let audioUnlocked = false;
let currentStatus: AudioPlaybackStatus = 'idle';

let activeObjectUrl: string | null = null;
let activeAbortController: AbortController | null = null;
let activeOnCancelCallback: (() => void) | null = null;
let activePlaybackToken = 0;

// Web Audio fallback state (preserves mobile gesture after async Gemini WAV fetch)
let activeWebSource: AudioBufferSourceNode | null = null;
let activeWebBuffer: AudioBuffer | null = null;
let activeWebPaused = false;
let activeWebStartedAt = 0;
let activeWebOffsetSec = 0;
let activeWebOnComplete: (() => void) | null = null;

// SpeechSynthesis fallback state
let activeUtterance: SpeechSynthesisUtterance | null = null;
let activePauseTimer: number | null = null;
let cachedSpeechVoices: SpeechSynthesisVoice[] = [];

type UnlockListener = (unlocked: boolean, status: AudioPlaybackStatus) => void;
const UNLOCK_LISTENERS = new Set<UnlockListener>();

function notifyStateListeners(): void {
  UNLOCK_LISTENERS.forEach((fn) => {
    try {
      fn(audioUnlocked, currentStatus);
    } catch {
      // Ignore
    }
  });
}

function setGlobalStatus(next: AudioPlaybackStatus): void {
  currentStatus = next;
  notifyStateListeners();
}

export function getAudioPlaybackStatus(): AudioPlaybackStatus {
  return currentStatus;
}

export function isAudioUnlocked(): boolean {
  return audioUnlocked;
}

export function subscribeAudioManagerState(listener: UnlockListener): () => void {
  UNLOCK_LISTENERS.add(listener);
  listener(audioUnlocked, currentStatus);
  return () => {
    UNLOCK_LISTENERS.delete(listener);
  };
}

function getOrCreateSharedAudioEl(): HTMLAudioElement | null {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
  if (!sharedAudioEl) {
    const el = new Audio();
    el.preload = 'auto';
    el.setAttribute('playsinline', '');
    el.setAttribute('webkit-playsinline', '');
    (el as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
    sharedAudioEl = el;
  }
  return sharedAudioEl;
}

function getOrCreateSharedAudioCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new AudioCtx();
  }
  return sharedAudioCtx;
}

// ---------- Browser-Native SpeechSynthesis Async Voice Loader & Priority Picker ----------
function normalizeLangTag(lang?: string): string {
  return (lang || '').trim().toLowerCase().replace(/_/g, '-');
}

function refreshCachedVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return [];
  }
  try {
    const list = window.speechSynthesis.getVoices();
    if (list && list.length > 0) {
      cachedSpeechVoices = list;
    }
  } catch {
    // Ignore browser quirks
  }
  return cachedSpeechVoices;
}

if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  refreshCachedVoices();
  try {
    const onVoicesReady = () => {
      refreshCachedVoices();
    };
    if (typeof window.speechSynthesis.addEventListener === 'function') {
      window.speechSynthesis.addEventListener('voiceschanged', onVoicesReady);
    }
    window.speechSynthesis.onvoiceschanged = onVoicesReady;
  } catch {
    // Ignore
  }
}

function waitForSpeechVoices(timeoutMs = 700): Promise<SpeechSynthesisVoice[]> {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return Promise.resolve([]);
  }

  const immediate = refreshCachedVoices();
  if (immediate.length > 0) {
    return Promise.resolve(immediate);
  }

  return new Promise((resolve) => {
    let settled = false;
    const synth = window.speechSynthesis;

    const cleanup = () => {
      window.clearTimeout(timer);
      window.clearInterval(pollTimer);
      try {
        synth.removeEventListener?.('voiceschanged', onVoicesChanged);
      } catch {
        // Ignore
      }
    };

    const finish = (voices: SpeechSynthesisVoice[]) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(voices);
    };

    const onVoicesChanged = () => {
      const loaded = refreshCachedVoices();
      if (loaded.length > 0) {
        finish(loaded);
      }
    };

    const timer = window.setTimeout(() => {
      finish(refreshCachedVoices());
    }, timeoutMs);

    const pollTimer = window.setInterval(() => {
      const loaded = refreshCachedVoices();
      if (loaded.length > 0) {
        finish(loaded);
      }
    }, 80);

    try {
      if (typeof synth.addEventListener === 'function') {
        synth.addEventListener('voiceschanged', onVoicesChanged);
      }
      const prevHandler = synth.onvoiceschanged;
      synth.onvoiceschanged = (ev) => {
        if (typeof prevHandler === 'function') {
          try {
            prevHandler.call(synth, ev);
          } catch {
            // Ignore
          }
        }
        onVoicesChanged();
      };
    } catch {
      // Ignore
    }
  });
}

function isPreferredProviderVoice(voice: SpeechSynthesisVoice): boolean {
  const name = (voice.name || '').toLowerCase();
  const uri = (voice.voiceURI || '').toLowerCase();
  return (
    name.includes('google') ||
    name.includes('microsoft') ||
    name.includes('العربية') ||
    uri.includes('google') ||
    uri.includes('microsoft')
  );
}

function scoreArabicVoice(voice: SpeechSynthesisVoice): number {
  const lang = normalizeLangTag(voice.lang);
  if (!lang.includes('ar')) return -1;

  const name = (voice.name || '').toLowerCase();
  let score = 0;

  if (lang === 'ar-sa') {
    score += 300;
  } else if (lang === 'ar-xa' || lang === 'ar-001' || lang === 'ar') {
    score += 200;
  } else {
    score += 100;
  }

  if (isPreferredProviderVoice(voice)) {
    score += 50;
    if (name.includes('google') || name.includes('العربية')) {
      score += 5;
    }
  }

  if (
    name.includes('natural') ||
    name.includes('neural') ||
    name.includes('online') ||
    name.includes('enhanced') ||
    name.includes('wavenet')
  ) {
    score += 15;
  }

  if (name.includes('maged') || name.includes('zariyah') || name.includes('hamed')) {
    score += 5;
  }

  return score;
}

function selectBestArabicVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  if (!voices || voices.length === 0) return null;

  let bestVoice: SpeechSynthesisVoice | null = null;
  let bestScore = -1;

  for (const voice of voices) {
    const score = scoreArabicVoice(voice);
    if (score > bestScore) {
      bestScore = score;
      bestVoice = voice;
    }
  }

  return bestVoice;
}

export async function getVerifiedArabicVoice(): Promise<SpeechSynthesisVoice | null> {
  const voices = await waitForSpeechVoices();
  return selectBestArabicVoice(voices);
}

/**
 * Prime audio engines synchronously inside user click/tap handlers for 1-click mobile playback.
 */
export function unlockAudioPlayback(): void {
  if (typeof window === 'undefined') return;

  refreshCachedVoices();

  try {
    const ctx = getOrCreateSharedAudioCtx();
    if (ctx) {
      if (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted') {
        void ctx.resume().catch(() => {});
      }
      const buffer = ctx.createBuffer(1, 1, 22050);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.start(0);
    }
  } catch {
    // Ignore Web Audio unlock failure
  }

  try {
    const el = getOrCreateSharedAudioEl();
    if (el && !sharedAudioElPrimed && !el.src) {
      sharedAudioElPrimed = true;
      el.src = SILENT_WAV_DATA_URI;
      const p = el.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          if (el.src === SILENT_WAV_DATA_URI) {
            el.pause();
            el.currentTime = 0;
          }
        }).catch(() => {
          sharedAudioElPrimed = false;
        });
      }
    }
  } catch {
    sharedAudioElPrimed = false;
  }

  if (!audioUnlocked) {
    audioUnlocked = true;
    notifyStateListeners();
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const autoUnlockOnce = () => {
    unlockAudioPlayback();
  };
  document.addEventListener('pointerdown', autoUnlockOnce, { passive: true, once: true });
  document.addEventListener('touchstart', autoUnlockOnce, { passive: true, once: true });
  document.addEventListener('keydown', autoUnlockOnce, { passive: true, once: true });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      refreshCachedVoices();
      const ctx = sharedAudioCtx;
      if (ctx && (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted')) {
        void ctx.resume().catch(() => {});
      }
    }
  });
}

function clearPendingSpeechTimer(): void {
  if (activePauseTimer !== null) {
    window.clearTimeout(activePauseTimer);
    activePauseTimer = null;
  }
}

function stopActiveWebAudioSource(): void {
  if (activeWebSource) {
    try {
      activeWebSource.onended = null;
      activeWebSource.stop();
      activeWebSource.disconnect();
    } catch {
      // Ignore
    }
    activeWebSource = null;
  }
  activeWebBuffer = null;
  activeWebPaused = false;
  activeWebStartedAt = 0;
  activeWebOffsetSec = 0;
  activeWebOnComplete = null;
}

export function stopArabicAudio(): void {
  activePlaybackToken += 1;
  clearPendingSpeechTimer();
  activeUtterance = null;

  if (activeAbortController) {
    try {
      activeAbortController.abort();
    } catch {
      // Ignore
    }
    activeAbortController = null;
  }

  if (sharedAudioEl) {
    try {
      sharedAudioEl.onended = null;
      sharedAudioEl.onerror = null;
      sharedAudioEl.onplaying = null;
      sharedAudioEl.pause();
      if (sharedAudioEl.readyState > 0) {
        sharedAudioEl.currentTime = 0;
      }
      sharedAudioEl.removeAttribute('src');
      sharedAudioEl.load();
    } catch {
      // Ignore
    }
  }

  stopActiveWebAudioSource();

  if (activeObjectUrl) {
    try {
      URL.revokeObjectURL(activeObjectUrl);
    } catch {
      // Ignore
    }
    activeObjectUrl = null;
  }

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore
    }
  }

  const prevCancel = activeOnCancelCallback;
  activeOnCancelCallback = null;
  setGlobalStatus('idle');
  if (prevCancel) {
    prevCancel();
  }
}

export function pauseArabicAudio(): void {
  if (sharedAudioEl && sharedAudioEl.src && !sharedAudioEl.paused) {
    sharedAudioEl.pause();
    setGlobalStatus('paused');
    return;
  }

  if (activeWebSource && activeWebBuffer && sharedAudioCtx && !activeWebPaused) {
    const elapsed = Math.max(0, sharedAudioCtx.currentTime - activeWebStartedAt);
    activeWebOffsetSec = Math.min(activeWebBuffer.duration, activeWebOffsetSec + elapsed);
    activeWebPaused = true;
    try {
      activeWebSource.onended = null;
      activeWebSource.stop();
      activeWebSource.disconnect();
    } catch {
      // Ignore
    }
    activeWebSource = null;
    setGlobalStatus('paused');
    return;
  }

  if (typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis.speaking) {
    try {
      window.speechSynthesis.pause();
      setGlobalStatus('paused');
    } catch {
      // Ignore
    }
  }
}

export function resumeArabicAudio(): boolean {
  unlockAudioPlayback();

  if (
    sharedAudioEl &&
    sharedAudioEl.paused &&
    sharedAudioEl.src &&
    sharedAudioEl.src !== SILENT_WAV_DATA_URI
  ) {
    setGlobalStatus('playing');
    void sharedAudioEl.play().catch(() => {
      setGlobalStatus('idle');
    });
    return true;
  }

  if (activeWebPaused && activeWebBuffer && sharedAudioCtx && activeWebOnComplete) {
    const ctx = sharedAudioCtx;
    if (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted') {
      void ctx.resume().catch(() => {});
    }
    const source = ctx.createBufferSource();
    source.buffer = activeWebBuffer;
    source.connect(ctx.destination);
    const completionCb = activeWebOnComplete;
    source.onended = () => {
      if (!activeWebPaused && activeWebSource === source) {
        completionCb();
      }
    };
    activeWebPaused = false;
    activeWebSource = source;
    activeWebStartedAt = ctx.currentTime;
    source.start(0, activeWebOffsetSec);
    setGlobalStatus('playing');
    return true;
  }

  if (typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis.paused) {
    try {
      window.speechSynthesis.resume();
      setGlobalStatus('playing');
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

// ---------- Primary Engine: Server Gemini Fusha TTS Fetcher (Silent Failure -> Fallback) ----------
function combineAbortSignals(external?: AbortSignal, timeoutMs = 6500): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = window.setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort();
  };

  if (external) {
    if (external.aborted) {
      controller.abort();
    } else {
      external.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      window.clearTimeout(timer);
      external?.removeEventListener('abort', onExternalAbort);
    },
  };
}

async function tryFetchGeminiTtsBlob(
  endpoint: '/api/tts' | '/api/tts/hiwar',
  payload: Record<string, unknown>,
  cacheKey: string,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<Blob | null> {
  // 1. Check RAM & IndexedDB cache first (instant replay even offline!)
  const cached = await getCachedClipBlob(cacheKey);
  if (cached) return cached;

  // 2. Skip network call immediately if offline or server TTS circuit breaker is active
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return null;
  }
  if (Date.now() < serverTtsCooldownUntil) {
    return null;
  }

  const inflight = INFLIGHT_TTS_REQUESTS.get(cacheKey);
  if (inflight) return inflight;

  const run = async (): Promise<Blob | null> => {
    if (externalSignal?.aborted) return null;

    const { signal, cleanup } = combineAbortSignals(externalSignal, timeoutMs);
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal,
      });
      cleanup();

      const contentType = resp.headers.get('content-type') || '';
      // Static hosts (e.g. Netlify) return 404 or index.html instead of JSON
      if (!resp.ok || !contentType.includes('application/json')) {
        if (resp.status === 404 || resp.status === 405 || resp.status === 500 || !contentType.includes('application/json')) {
          serverTtsCooldownUntil = Date.now() + SERVER_TTS_UNAVAILABLE_COOLDOWN_MS;
        }
        return null;
      }

      const data = (await resp.json().catch(() => null)) as {
        audioBase64?: string;
        mimeType?: string;
      } | null;

      if (!data?.audioBase64 || data.audioBase64.length < 100) {
        return null;
      }

      const blob = base64ToBlob(data.audioBase64, data.mimeType || 'audio/wav');
      if (blob.size <= 44) return null;

      await putCachedClipBlob(cacheKey, blob);
      return blob;
    } catch {
      cleanup();
      return null;
    }
  };

  const promise = run().finally(() => {
    INFLIGHT_TTS_REQUESTS.delete(cacheKey);
  });
  INFLIGHT_TTS_REQUESTS.set(cacheKey, promise);
  return promise;
}

// ---------- WAV Blob Player (HTML5 <audio> + Web Audio API Fallback) ----------
async function playBlobViaWebAudio(
  blob: Blob,
  token: number,
  callbacks?: AudioPlayCallbacks
): Promise<boolean> {
  const ctx = getOrCreateSharedAudioCtx();
  if (!ctx || token !== activePlaybackToken) return false;

  try {
    if (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted') {
      await ctx.resume();
    }
    if (ctx.state !== 'running') {
      return false;
    }

    const arrayBuf = await blob.arrayBuffer();
    if (token !== activePlaybackToken) return true;

    const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
    if (token !== activePlaybackToken) return true;

    return await new Promise<boolean>((resolve) => {
      let finished = false;
      const finish = (notifyEnd: boolean) => {
        if (finished) return;
        finished = true;
        stopActiveWebAudioSource();
        activeOnCancelCallback = null;
        if (notifyEnd && token === activePlaybackToken) {
          setGlobalStatus('finished');
          callbacks?.onEnd?.();
        }
        resolve(true);
      };

      const source = ctx.createBufferSource();
      source.buffer = decoded;
      source.connect(ctx.destination);
      activeWebBuffer = decoded;
      activeWebSource = source;
      activeWebPaused = false;
      activeWebOffsetSec = 0;
      activeWebStartedAt = ctx.currentTime;
      activeWebOnComplete = () => finish(true);

      activeOnCancelCallback = () => {
        finish(false);
        callbacks?.onEnd?.();
      };

      source.onended = () => {
        if (!activeWebPaused && activeWebSource === source) {
          finish(true);
        }
      };

      setGlobalStatus('playing');
      callbacks?.onStart?.();
      source.start(0, 0);
    });
  } catch {
    return false;
  }
}

async function tryPlayWavBlob(
  blob: Blob,
  token: number,
  callbacks?: AudioPlayCallbacks
): Promise<boolean> {
  if (token !== activePlaybackToken) return true;

  const audio = getOrCreateSharedAudioEl();
  if (!audio) {
    return playBlobViaWebAudio(blob, token, callbacks);
  }

  const objectUrl = URL.createObjectURL(blob);
  activeObjectUrl = objectUrl;

  return new Promise<boolean>((resolve) => {
    let settled = false;
    let started = false;

    const cleanup = (notifyEnd: boolean, ok: boolean) => {
      if (settled) return;
      settled = true;
      audio.onended = null;
      audio.onerror = null;
      audio.onplaying = null;
      if (activeObjectUrl === objectUrl) {
        URL.revokeObjectURL(objectUrl);
        activeObjectUrl = null;
      }
      activeOnCancelCallback = null;
      if (notifyEnd && token === activePlaybackToken) {
        setGlobalStatus('finished');
        callbacks?.onEnd?.();
      }
      resolve(ok);
    };

    activeOnCancelCallback = () => {
      cleanup(false, true);
      callbacks?.onEnd?.();
    };

    audio.onplaying = () => {
      if (!started && token === activePlaybackToken) {
        started = true;
        setGlobalStatus('playing');
        callbacks?.onStart?.();
      }
    };

    audio.onended = () => cleanup(true, true);

    audio.onerror = async () => {
      if (token !== activePlaybackToken) {
        cleanup(false, true);
        return;
      }
      audio.onended = null;
      audio.onerror = null;
      audio.onplaying = null;
      const okWebAudio = await playBlobViaWebAudio(blob, token, callbacks);
      if (activeObjectUrl === objectUrl) {
        URL.revokeObjectURL(objectUrl);
        activeObjectUrl = null;
      }
      settled = true;
      resolve(okWebAudio);
    };

    audio.src = objectUrl;
    audio.load();

    audio
      .play()
      .then(() => {
        if (token !== activePlaybackToken) {
          cleanup(false, true);
          return;
        }
        if (!started) {
          started = true;
          setGlobalStatus('playing');
          callbacks?.onStart?.();
        }
      })
      .catch(async () => {
        if (token !== activePlaybackToken) {
          cleanup(false, true);
          return;
        }
        const okWebAudio = await playBlobViaWebAudio(blob, token, callbacks);
        if (activeObjectUrl === objectUrl) {
          URL.revokeObjectURL(objectUrl);
          activeObjectUrl = null;
        }
        settled = true;
        resolve(okWebAudio);
      });
  });
}

// ---------- Fallback Engine: Web Speech API Queue Runner (Async Voices + 300ms Pauses + Pitch 1.0) ----------
interface SpeechSegmentItem {
  text: string;
  pauseAfterMs: number;
}

function splitArabicSegments(text: string): SpeechSegmentItem[] {
  const rawParts = text.split(/(?<=[.،؟؛!])\s+/);
  const cleaned: string[] = [];

  for (const raw of rawParts) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const isQuestion = trimmed.endsWith('؟');
    const core = trimmed
      .replace(/^[.،؟؛!\s]+/, '')
      .replace(/[.،؛!\s]+$/, '')
      .trim();
    if (!core || !/[\u0621-\u064A]/.test(core)) continue;
    cleaned.push(isQuestion && !core.endsWith('؟') ? `${core}؟` : core);
  }

  if (cleaned.length === 0) {
    const fallback = text.replace(/[.،؛!]+/g, ' ').trim();
    return fallback ? [{ text: fallback, pauseAfterMs: 0 }] : [];
  }

  return cleaned.map((seg, idx) => ({
    text: seg,
    pauseAfterMs: idx < cleaned.length - 1 ? 300 : 0,
  }));
}

async function runWebSpeechFallback(
  items: SpeechSegmentItem[],
  rate: number,
  token: number,
  callbacks?: AudioPlayCallbacks
): Promise<void> {
  if (
    typeof window === 'undefined' ||
    !('speechSynthesis' in window) ||
    items.length === 0 ||
    token !== activePlaybackToken
  ) {
    if (token === activePlaybackToken) {
      activeOnCancelCallback = null;
      setGlobalStatus('idle');
      callbacks?.onEnd?.();
    }
    return;
  }

  const synth = window.speechSynthesis;
  const wasActive = Boolean(synth.speaking || synth.pending || synth.paused);

  // Always reset speech queue unconditionally before speaking
  try {
    synth.cancel();
  } catch {
    // Ignore
  }

  const voices = await waitForSpeechVoices();
  if (token !== activePlaybackToken) return;

  if (wasActive) {
    await new Promise<void>((r) => {
      activePauseTimer = window.setTimeout(() => {
        activePauseTimer = null;
        r();
      }, 50);
    });
    if (token !== activePlaybackToken) return;
  }

  const chosenVoice = selectBestArabicVoice(voices);
  const clampedRate = Math.min(1.0, Math.max(0.65, rate));

  try {
    if (synth.paused) {
      synth.resume();
    }
  } catch {
    // Ignore
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    let startedNotified = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      clearPendingSpeechTimer();
      activeUtterance = null;
      if (token === activePlaybackToken) {
        activeOnCancelCallback = null;
        setGlobalStatus('finished');
        callbacks?.onEnd?.();
      }
      resolve();
    };

    activeOnCancelCallback = () => {
      if (settled) return;
      settled = true;
      clearPendingSpeechTimer();
      activeUtterance = null;
      callbacks?.onEnd?.();
      resolve();
    };

    const speakIndex = (index: number) => {
      if (settled || token !== activePlaybackToken) {
        resolve();
        return;
      }

      if (index >= items.length) {
        finish();
        return;
      }

      const item = items[index];
      const utterance = new SpeechSynthesisUtterance(item.text);

      if (chosenVoice) {
        utterance.voice = chosenVoice;
        utterance.lang = chosenVoice.lang || 'ar-SA';
      } else {
        utterance.lang = 'ar-SA';
      }

      utterance.rate = clampedRate;
      utterance.pitch = 1.0;
      utterance.volume = 1.0;

      activeUtterance = utterance;

      utterance.onstart = () => {
        if (settled || token !== activePlaybackToken) return;
        if (!startedNotified) {
          startedNotified = true;
          setGlobalStatus('playing');
          callbacks?.onStart?.();
        }
      };

      utterance.onend = () => {
        if (settled || token !== activePlaybackToken) return;
        const nextIndex = index + 1;
        if (nextIndex >= items.length) {
          finish();
          return;
        }
        if (item.pauseAfterMs > 0) {
          clearPendingSpeechTimer();
          activePauseTimer = window.setTimeout(() => {
            activePauseTimer = null;
            speakIndex(nextIndex);
          }, item.pauseAfterMs);
        } else {
          speakIndex(nextIndex);
        }
      };

      utterance.onerror = () => {
        if (settled || token !== activePlaybackToken) return;
        finish();
      };

      if (index === 0 && !startedNotified) {
        startedNotified = true;
        setGlobalStatus('playing');
        callbacks?.onStart?.();
      }

      try {
        synth.speak(utterance);
      } catch {
        finish();
      }
    };

    speakIndex(0);
  });
}

// ---------- Public Hybrid Arabic TTS API (Gemini Primary -> Silent Web Speech ar-SA Fallback) ----------
export async function playArabicFusha(
  text: string,
  options?: PlayArabicOptions
): Promise<void> {
  const sanitized = sanitizeArabicForSpeech(text);
  const cb = options?.callbacks;
  if (!sanitized) {
    cb?.onEnd?.();
    return;
  }

  // Unlock mobile audio & clear any previous speech queue immediately inside the click gesture
  unlockAudioPlayback();
  stopArabicAudio();
  const myToken = activePlaybackToken;

  const tier: AbilityTier = options?.tier || 'LOW';
  const pace: AudioPaceMode = options?.pace || preferredPace;
  const rate =
    typeof options?.rate === 'number'
      ? Math.min(0.85, Math.max(0.75, options.rate))
      : resolveBeginnerRate(tier, pace);

  const cacheKey = `v3:single:${pace}:${rate.toFixed(2)}:${sanitized}`;
  const controller = new AbortController();
  activeAbortController = controller;
  activeOnCancelCallback = () => cb?.onEnd?.();

  // Only show brief loading state when hitting server TTS (not when circuit breaker already knows to use Web Speech)
  const shouldTryServer = Date.now() >= serverTtsCooldownUntil || RAM_CLIP_CACHE.has(cacheKey);
  if (shouldTryServer) {
    setGlobalStatus('loading');
    cb?.onLoading?.();

    const wavBlob = await tryFetchGeminiTtsBlob(
      '/api/tts',
      { textAr: sanitized, tier, rate, pace },
      cacheKey,
      6500,
      controller.signal
    );

    if (myToken !== activePlaybackToken) return;
    activeAbortController = null;

    if (wavBlob) {
      const played = await tryPlayWavBlob(wavBlob, myToken, cb);
      if (played || myToken !== activePlaybackToken) {
        return;
      }
    }
  } else {
    activeAbortController = null;
  }

  if (myToken !== activePlaybackToken) return;

  // Seamless, silent fallback to browser-native Web Speech API (ar-SA)
  const segments = splitArabicSegments(sanitized);
  await runWebSpeechFallback(segments, rate, myToken, cb);
}

export async function playMultiSpeakerArabicHiwar(
  turns: Array<{ speaker: 1 | 2; nameAr: string; textAr: string }>,
  _speaker1Name: string,
  _speaker2Name: string,
  options?: PlayArabicOptions
): Promise<void> {
  const cb = options?.callbacks;
  if (!Array.isArray(turns) || turns.length === 0) {
    cb?.onEnd?.();
    return;
  }

  unlockAudioPlayback();
  stopArabicAudio();
  const myToken = activePlaybackToken;

  const tier: AbilityTier = options?.tier || 'HIGH';
  const pace: AudioPaceMode = options?.pace || preferredPace;
  const rate =
    typeof options?.rate === 'number'
      ? Math.min(0.85, Math.max(0.75, options.rate))
      : resolveBeginnerRate(tier, pace);

  const cleanTurns = turns
    .map((t) => ({
      ...t,
      textAr: sanitizeArabicForSpeech(t.textAr),
    }))
    .filter((t) => Boolean(t.textAr));

  if (cleanTurns.length === 0) {
    cb?.onEnd?.();
    return;
  }

  const cacheKey = `v3:hiwar:${pace}:${rate.toFixed(2)}:${JSON.stringify(cleanTurns)}`;
  const controller = new AbortController();
  activeAbortController = controller;
  activeOnCancelCallback = () => cb?.onEnd?.();

  const shouldTryServer = Date.now() >= serverTtsCooldownUntil || RAM_CLIP_CACHE.has(cacheKey);
  if (shouldTryServer) {
    setGlobalStatus('loading');
    cb?.onLoading?.();

    const wavBlob = await tryFetchGeminiTtsBlob(
      '/api/tts/hiwar',
      { turns: cleanTurns, tier, rate, pace },
      cacheKey,
      11000,
      controller.signal
    );

    if (myToken !== activePlaybackToken) return;
    activeAbortController = null;

    if (wavBlob) {
      const played = await tryPlayWavBlob(wavBlob, myToken, cb);
      if (played || myToken !== activePlaybackToken) {
        return;
      }
    }
  } else {
    activeAbortController = null;
  }

  if (myToken !== activePlaybackToken) return;

  // Seamless, silent fallback to browser-native Web Speech API (ar-SA)
  const queue: SpeechSegmentItem[] = [];
  cleanTurns.forEach((turn, turnIdx) => {
    const subSegments = splitArabicSegments(turn.textAr);
    if (subSegments.length > 0 && turnIdx < cleanTurns.length - 1) {
      subSegments[subSegments.length - 1].pauseAfterMs = 300;
    }
    queue.push(...subSegments);
  });

  await runWebSpeechFallback(queue, rate, myToken, cb);
}

// ---------- Direct URL Audio Player (Static MP3 Diagnostics & Student Recording Blobs) ----------
export async function playAudioUrl(
  url: string,
  callbacks?: AudioPlayCallbacks
): Promise<void> {
  if (!url) {
    callbacks?.onError?.('Sumber audio tidak ditemukan.');
    callbacks?.onEnd?.();
    return;
  }

  unlockAudioPlayback();
  stopArabicAudio();
  const myToken = activePlaybackToken;

  const audio = getOrCreateSharedAudioEl();
  if (!audio) {
    setGlobalStatus('error');
    callbacks?.onError?.('Pemutar audio HTML5 tidak tersedia di browser ini.');
    callbacks?.onEnd?.();
    return;
  }

  setGlobalStatus('loading');
  callbacks?.onLoading?.();

  await new Promise<void>((resolve) => {
    let settled = false;
    let started = false;

    const cleanup = (notifyEnd: boolean) => {
      if (settled) return;
      settled = true;
      audio.onended = null;
      audio.onerror = null;
      audio.onplaying = null;
      activeOnCancelCallback = null;
      if (notifyEnd && myToken === activePlaybackToken) {
        setGlobalStatus('finished');
        callbacks?.onEnd?.();
      }
      resolve();
    };

    activeOnCancelCallback = () => {
      cleanup(false);
      callbacks?.onEnd?.();
    };

    audio.onplaying = () => {
      if (!started && myToken === activePlaybackToken) {
        started = true;
        setGlobalStatus('playing');
        callbacks?.onStart?.();
      }
    };

    audio.onended = () => cleanup(true);

    audio.onerror = () => {
      if (myToken === activePlaybackToken) {
        setGlobalStatus('error');
        callbacks?.onError?.('File audio gagal dimuat atau format tidak didukung browser ini.');
      }
      cleanup(true);
    };

    audio.src = url;
    audio.load();

    audio
      .play()
      .then(() => {
        if (myToken !== activePlaybackToken) {
          cleanup(false);
          return;
        }
        if (!started) {
          started = true;
          setGlobalStatus('playing');
          callbacks?.onStart?.();
        }
      })
      .catch((err: unknown) => {
        if (myToken !== activePlaybackToken) {
          cleanup(false);
          return;
        }
        const isAutoplayBlocked = err instanceof Error && err.name === 'NotAllowedError';
        setGlobalStatus('error');
        callbacks?.onError?.(
          isAutoplayBlocked
            ? 'Tekan kembali tombol untuk memutar audio.'
            : 'Audio tidak dapat diputar. Silakan coba kembali.'
        );
        cleanup(true);
      });
  });
}

export function playBase64WavAudio(
  base64: string,
  mimeType = 'audio/wav',
  callbacks?: AudioPlayCallbacks
): void {
  try {
    const blob = base64ToBlob(base64, mimeType);
    unlockAudioPlayback();
    stopArabicAudio();
    const myToken = activePlaybackToken;
    void tryPlayWavBlob(blob, myToken, callbacks);
  } catch {
    callbacks?.onEnd?.();
  }
}

export function playFeedbackTone(isSuccess: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    const ctx = getOrCreateSharedAudioCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted') {
      void ctx.resume().catch(() => {});
    }
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = isSuccess ? 'sine' : 'triangle';
    const now = ctx.currentTime;
    if (isSuccess) {
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.setValueAtTime(659.25, now + 0.08);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
      osc.start(now);
      osc.stop(now + 0.25);
    } else {
      osc.frequency.setValueAtTime(280, now);
      osc.frequency.setValueAtTime(220, now + 0.1);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
      osc.start(now);
      osc.stop(now + 0.25);
    }
  } catch {
    // Ignore
  }
}

// ---------- Cross-Browser Diagnostics Snapshot (for Teacher Audio Test Page) ----------
export interface AudioEnvironmentReport {
  browserName: string;
  osName: string;
  isMobile: boolean;
  userAgent: string;
  html5AudioSupported: boolean;
  webAudioSupported: boolean;
  audioContextState: string;
  audioUnlocked: boolean;
  speechSynthesisSupported: boolean;
  arabicVoicesCount: number;
  arabicVoiceLabels: string[];
  mediaRecorderSupported: boolean;
  supportedPlayFormats: Array<{ label: string; mime: string; support: string }>;
  supportedRecordFormats: Array<{ mime: string; supported: boolean }>;
  micPermissionState: 'granted' | 'denied' | 'prompt' | 'unknown';
}

export async function getAudioEnvironmentReport(): Promise<AudioEnvironmentReport> {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const platform = typeof navigator !== 'undefined' ? navigator.platform : '';

  let osName = 'Tidak Diketahui';
  if (/Android/i.test(ua)) osName = 'Android';
  else if (
    /iPhone|iPad|iPod/i.test(ua) ||
    (/Mac/i.test(platform) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1)
  ) {
    osName = /iPad/i.test(ua) ? 'iPadOS (iOS)' : 'iPhone / iOS';
  } else if (/CrOS/i.test(ua)) osName = 'ChromeOS (Chromebook)';
  else if (/Windows/i.test(ua)) osName = 'Windows';
  else if (/Mac/i.test(ua)) osName = 'macOS';
  else if (/Linux/i.test(ua)) osName = 'Linux';

  let browserName = 'Browser Lainnya';
  if (/Edg\//i.test(ua) || /EdgiOS/i.test(ua) || /EdgA/i.test(ua)) browserName = 'Microsoft Edge';
  else if (/SamsungBrowser/i.test(ua)) browserName = 'Samsung Internet (Android)';
  else if (/Firefox|FxiOS/i.test(ua)) browserName = 'Mozilla Firefox';
  else if (/CriOS/i.test(ua)) browserName = 'Google Chrome (iOS)';
  else if (/Chrome/i.test(ua) && !/Edg/i.test(ua)) browserName = 'Google Chrome';
  else if (/Safari/i.test(ua) && !/Chrome|CriOS|Android/i.test(ua)) browserName = 'Safari';
  else if (/Android/i.test(ua)) browserName = 'Browser Bawaan Android';

  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || osName.includes('iOS');

  const testEl = typeof Audio !== 'undefined' ? new Audio() : null;
  const playChecks = [
    { label: 'MP3', mime: 'audio/mpeg' },
    { label: 'M4A / AAC', mime: 'audio/mp4; codecs="mp4a.40.2"' },
    { label: 'WAV', mime: 'audio/wav; codecs="1"' },
    { label: 'OGG Vorbis', mime: 'audio/ogg; codecs="vorbis"' },
  ].map((item) => ({
    ...item,
    support: testEl ? testEl.canPlayType(item.mime) || 'tidak' : 'tidak didukung',
  }));

  const recordCandidates = [
    'audio/mp4',
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
  ];
  const mrSupported = typeof MediaRecorder !== 'undefined';
  const supportedRecordFormats = recordCandidates.map((mime) => ({
    mime,
    supported:
      mrSupported &&
      (typeof MediaRecorder.isTypeSupported === 'function'
        ? MediaRecorder.isTypeSupported(mime)
        : false),
  }));

  const loadedVoices = await waitForSpeechVoices();
  const allArabicVoices = loadedVoices
    .filter((v) => normalizeLangTag(v.lang).includes('ar'))
    .sort((a, b) => scoreArabicVoice(b) - scoreArabicVoice(a));

  let micPermissionState: AudioEnvironmentReport['micPermissionState'] = 'unknown';
  try {
    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      const perm = await navigator.permissions.query({ name: 'microphone' as PermissionName });
      if (perm.state === 'granted' || perm.state === 'denied' || perm.state === 'prompt') {
        micPermissionState = perm.state;
      }
    }
  } catch {
    micPermissionState = 'unknown';
  }

  return {
    browserName,
    osName,
    isMobile,
    userAgent: ua,
    html5AudioSupported: Boolean(testEl),
    webAudioSupported: Boolean(
      typeof window !== 'undefined' &&
        (window.AudioContext || (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext)
    ),
    audioContextState: sharedAudioCtx?.state || 'belum aktif',
    audioUnlocked,
    speechSynthesisSupported: typeof window !== 'undefined' && 'speechSynthesis' in window,
    arabicVoicesCount: allArabicVoices.length,
    arabicVoiceLabels: allArabicVoices.map((v) => `${v.name} (${v.lang})`),
    mediaRecorderSupported: mrSupported,
    supportedPlayFormats: playChecks,
    supportedRecordFormats,
    micPermissionState,
  };
}
