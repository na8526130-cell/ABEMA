import Hls from 'hls.js';
import {
  AlertCircle,
  Copy,
  ExternalLink,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  formatBitrate,
  isValidHttpsUrl,
  parseM3u8Playlist,
} from '../shared/abemaParser';
import type { HlsVariant } from '../shared/types';
import { buildOpaqueStreamUrl } from '../shared/urlToken';
import {
  BUILTIN_RELAY_TARGET,
  buildWorkerProxyUrl,
  getRelayLabel,
  isGasEnvironment,
} from '../shared/workerConfig';
import { ThumbnailImage } from './ThumbnailImage';

type PlaybackEngine = 'auto' | 'hlsjs' | 'native';
type SourceKind = 'preview' | 'vod' | 'main';
type PlayerPhase = 'idle' | 'checking' | 'playing' | 'encrypted' | 'error';

interface QualityLevel {
  index: number;
  label: string;
}

interface DiagnosticState {
  summary: string;
  detail?: string;
  keyMethod?: string;
  keyUri?: string;
  variants?: HlsVariant[];
  isPostAdStall?: boolean;
}

interface HlsPlayerProps {
  url: string;
  previewUrl?: string;
  vodPreviewUrl?: string;
  defaultSource?: SourceKind;
  abemaUrl?: string;
  thumbnailUrl?: string;
  channelName?: string;
  title: string;
  workerBaseUrl?: string;
  autoPlay?: boolean;
  theaterMode?: boolean;
  onToggleTheater?: () => void;
  onInspectUrl?: (url: string) => void;
  onCopy?: (text: string, label: string) => void;
}

const INITIAL_TIMEOUT_MS = 12000;
const STALL_TIMEOUT_MS = 12000;
const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2];

function formatPlaybackTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function isIosOrSafari(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  const isIos = /iPad|iPhone|iPod/.test(ua);
  const isSafari = /Safari/.test(ua) && !/Chrome|CriOS|EdgiOS|FxiOS/.test(ua);
  return isIos || isSafari;
}

function isCustomAbemaLicense(uri?: string): boolean {
  return Boolean(uri && uri.startsWith('abematv-license://'));
}

async function probeEncryptionFromRelay(targetUrl: string): Promise<{
  status: 'ok' | 'encrypted' | 'http_error' | 'network_error';
  httpCode?: number;
  keyMethod?: string;
  keyUri?: string;
  variants?: HlsVariant[];
  hasDiscontinuity?: boolean;
  message?: string;
}> {
  try {
    const masterRes = await fetch(targetUrl, {
      method: 'GET',
      cache: 'no-store',
      signal: AbortSignal.timeout(7000),
    });
    if (!masterRes.ok) {
      return {
        status: 'http_error',
        httpCode: masterRes.status,
        message: `HTTP ${masterRes.status}`,
      };
    }
    const masterText = await masterRes.text();
    const master = parseM3u8Playlist(masterText, masterRes.url || targetUrl);
    if (master.type === 'invalid') {
      return { status: 'network_error', message: 'Invalid M3U8' };
    }

    const masterCustomKey = master.keys.find(
      (k) => k.method.toUpperCase() !== 'NONE' && isCustomAbemaLicense(k.uri)
    );
    if (masterCustomKey) {
      return {
        status: 'encrypted',
        keyMethod: masterCustomKey.method,
        keyUri: masterCustomKey.uri,
        variants: master.variants,
      };
    }

    let hasDiscontinuity = masterText.includes('#EXT-X-DISCONTINUITY');
    if (master.type === 'master' && master.variants.length > 0) {
      const candidate = master.variants[0];
      try {
        const subRes = await fetch(candidate.url, {
          method: 'GET',
          cache: 'no-store',
          signal: AbortSignal.timeout(6000),
        });
        if (subRes.ok) {
          const subText = await subRes.text();
          if (subText.includes('#EXT-X-DISCONTINUITY')) {
            hasDiscontinuity = true;
          }
          const sub = parseM3u8Playlist(subText, subRes.url || candidate.url);
          const customKey = sub.keys.find(
            (k) => k.method.toUpperCase() !== 'NONE' && isCustomAbemaLicense(k.uri)
          );
          if (customKey) {
            return {
              status: 'encrypted',
              keyMethod: customKey.method,
              keyUri: customKey.uri,
              variants: master.variants,
              hasDiscontinuity,
            };
          }
        }
      } catch {
        // Proceed to player attempt even if sub-playlist probe fails
      }
      return { status: 'ok', variants: master.variants, hasDiscontinuity };
    }

    const mediaCustomKey = master.keys.find(
      (k) => k.method.toUpperCase() !== 'NONE' && isCustomAbemaLicense(k.uri)
    );
    if (mediaCustomKey) {
      return {
        status: 'encrypted',
        keyMethod: mediaCustomKey.method,
        keyUri: mediaCustomKey.uri,
        hasDiscontinuity,
      };
    }
    return { status: 'ok', hasDiscontinuity };
  } catch (err) {
    return {
      status: 'network_error',
      message: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export function HlsPlayer({
  url,
  previewUrl,
  vodPreviewUrl,
  defaultSource,
  abemaUrl,
  thumbnailUrl,
  channelName,
  title,
  workerBaseUrl,
  autoPlay = false,
  theaterMode = false,
  onToggleTheater,
  onInspectUrl,
  onCopy,
}: HlsPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const timeoutRef = useRef<number | null>(null);
  const stallIntervalRef = useRef<number | null>(null);
  const lastTimeRef = useRef<number>(-1);
  const lastAdvanceAtRef = useRef<number>(0);
  const hasPlayedFramesRef = useRef<boolean>(false);
  const retryCountRef = useRef<number>(0);

  const hasPreview = Boolean(previewUrl && isValidHttpsUrl(previewUrl));
  const hasVodPreview = Boolean(vodPreviewUrl && isValidHttpsUrl(vodPreviewUrl));

  const resolveInitialSource = useCallback((): SourceKind => {
    if (defaultSource === 'vod' && hasVodPreview) return 'vod';
    if (defaultSource === 'preview' && hasPreview) return 'preview';
    if (defaultSource === 'main') return 'main';
    if (hasVodPreview && !hasPreview) return 'vod';
    if (hasPreview) return 'preview';
    if (hasVodPreview) return 'vod';
    return 'main';
  }, [defaultSource, hasPreview, hasVodPreview]);

  const [sourceKind, setSourceKind] = useState<SourceKind>(() => resolveInitialSource());
  const [engine, setEngine] = useState<PlaybackEngine>('auto');
  const [phase, setPhase] = useState<PlayerPhase>('idle');
  const [videoReady, setVideoReady] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(0.85);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [autoplayMutedNotice, setAutoplayMutedNotice] = useState(false);
  const [diagnostic, setDiagnostic] = useState<DiagnosticState | null>(null);
  const [levels, setLevels] = useState<QualityLevel[]>([]);
  const [selectedLevel, setSelectedLevel] = useState<number>(-1);
  const [activeEngineLabel, setActiveEngineLabel] = useState<string>('');
  const [detectedVariants, setDetectedVariants] = useState<HlsVariant[] | undefined>();
  const [streamHasDiscontinuity, setStreamHasDiscontinuity] = useState(false);
  const [playbackSession, setPlaybackSession] = useState(0);
  const [forceBuiltinFallback, setForceBuiltinFallback] = useState(false);

  const activeUrl = useMemo(() => {
    if (sourceKind === 'vod' && hasVodPreview && vodPreviewUrl) return vodPreviewUrl;
    if (sourceKind === 'preview' && hasPreview && previewUrl) return previewUrl;
    return url;
  }, [sourceKind, hasVodPreview, vodPreviewUrl, hasPreview, previewUrl, url]);

  const effectiveRelayTarget = forceBuiltinFallback ? BUILTIN_RELAY_TARGET : workerBaseUrl;

  const effectiveStreamUrl = useMemo(
    () => buildWorkerProxyUrl(activeUrl, effectiveRelayTarget),
    [activeUrl, effectiveRelayTarget]
  );

  const relayLabel = getRelayLabel(effectiveRelayTarget);
  const isVodMode = sourceKind === 'vod' || (Number.isFinite(duration) && duration > 0 && sourceKind !== 'preview');
  const showSeekBar = sourceKind === 'vod' && Number.isFinite(duration) && duration > 0;

  const canUseNative = useMemo(() => {
    if (typeof document === 'undefined') return false;
    const v = document.createElement('video');
    return Boolean(v.canPlayType('application/vnd.apple.mpegurl'));
  }, []);

  const canUsePip = useMemo(() => {
    if (typeof document === 'undefined') return false;
    return Boolean('pictureInPictureEnabled' in document && document.pictureInPictureEnabled);
  }, []);

  const clearTimers = useCallback(() => {
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (stallIntervalRef.current !== null) {
      window.clearInterval(stallIntervalRef.current);
      stallIntervalRef.current = null;
    }
  }, []);

  const destroyPlayer = useCallback(() => {
    clearTimers();
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.removeAttribute('src');
      videoRef.current.load();
    }
  }, [clearTimers]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Reset source selection & relay fallback when switching channel / episode / relay setting
  useEffect(() => {
    setSourceKind(resolveInitialSource());
    setForceBuiltinFallback(false);
  }, [url, previewUrl, vodPreviewUrl, defaultSource, workerBaseUrl, resolveInitialSource]);

  const startPlayback = useCallback(
    async (
      overrideSource?: SourceKind,
      skipProbe = false,
      overrideEngine?: PlaybackEngine
    ) => {
      const targetSource = overrideSource ?? sourceKind;
      const targetEngine = overrideEngine ?? engine;
      if (overrideSource && overrideSource !== sourceKind) {
        setSourceKind(overrideSource);
      }
      if (overrideEngine && overrideEngine !== engine) {
        setEngine(overrideEngine);
      }

      const rawTarget =
        targetSource === 'vod' && hasVodPreview && vodPreviewUrl
          ? vodPreviewUrl
          : targetSource === 'preview' && hasPreview && previewUrl
            ? previewUrl
            : url;
      const relayTarget = buildWorkerProxyUrl(
        rawTarget,
        forceBuiltinFallback ? BUILTIN_RELAY_TARGET : workerBaseUrl
      );

      destroyPlayer();
      setVideoReady(false);
      setIsPaused(false);
      setAutoplayMutedNotice(false);
      setDiagnostic(null);
      setLevels([]);
      setSelectedLevel(-1);
      setActiveEngineLabel('');
      setCurrentTime(0);
      setDuration(0);
      retryCountRef.current = 0;

      if (targetSource === 'preview' || targetSource === 'vod' || skipProbe) {
        setPlaybackSession((s) => s + 1);
        setPhase('playing');
        return;
      }

      setPhase('checking');
      let probe = await probeEncryptionFromRelay(relayTarget);
      if (
        probe.status === 'network_error' &&
        workerBaseUrl !== BUILTIN_RELAY_TARGET &&
        !forceBuiltinFallback
      ) {
        const fallbackTarget = buildWorkerProxyUrl(rawTarget, BUILTIN_RELAY_TARGET);
        const fallbackProbe = await probeEncryptionFromRelay(fallbackTarget);
        if (fallbackProbe.status !== 'network_error') {
          probe = fallbackProbe;
          setForceBuiltinFallback(true);
        }
      }
      if (probe.variants) setDetectedVariants(probe.variants);
      if (probe.hasDiscontinuity) setStreamHasDiscontinuity(true);

      if (probe.status === 'encrypted') {
        setDiagnostic({
          summary: hasVodPreview
            ? '高画質（本編）ストリームは ABEMA 独自のライセンススキーム（abematv-license://）を使用しているため、汎用Webプレイヤーでは復号できません。「VOD (全編)」または「ライブ」に切り替えてそのままご視聴ください。'
            : '高画質（本編）ストリームは ABEMA 独自のライセンススキーム（abematv-license://）を使用しているため、汎用Webプレイヤーでは復号できません。「ライブ」に切り替えるとそのまま視聴できます。',
          detail: probe.keyUri || probe.keyMethod,
          keyMethod: probe.keyMethod,
          keyUri: probe.keyUri,
          variants: probe.variants,
        });
        setPhase('encrypted');
        return;
      }

      if (probe.status === 'http_error') {
        setDiagnostic({
          summary:
            probe.httpCode === 403 || probe.httpCode === 451
              ? `配信サーバーがアクセスを拒否しました（HTTP ${probe.httpCode}）。`
              : `M3U8の取得に失敗しました（HTTP ${probe.httpCode}）。`,
          detail: probe.message,
        });
        setPhase('error');
        return;
      }

      setPlaybackSession((s) => s + 1);
      setPhase('playing');
    },
    [
      destroyPlayer,
      engine,
      forceBuiltinFallback,
      hasPreview,
      hasVodPreview,
      previewUrl,
      sourceKind,
      url,
      vodPreviewUrl,
      workerBaseUrl,
    ]
  );

  // Auto-start when switching channels/episodes in WatchView
  useEffect(() => {
    destroyPlayer();
    setVideoReady(false);
    setDiagnostic(null);
    setLevels([]);
    setSelectedLevel(-1);
    setActiveEngineLabel('');
    setDetectedVariants(undefined);
    setStreamHasDiscontinuity(false);
    setAutoplayMutedNotice(false);
    setCurrentTime(0);
    setDuration(0);

    const canAutoStart = sourceKind === 'preview' || sourceKind === 'vod' || (!hasPreview && !hasVodPreview);
    if (autoPlay && canAutoStart) {
      const timer = window.setTimeout(() => {
        void startPlayback(sourceKind, sourceKind !== 'main');
      }, 60);
      return () => {
        window.clearTimeout(timer);
        destroyPlayer();
      };
    }

    setPhase('idle');
    return () => destroyPlayer();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeUrl, autoPlay, workerBaseUrl]);

  // Attach HLS.js or native HLS engine
  useEffect(() => {
    if (phase !== 'playing' || !videoRef.current) return;
    const video = videoRef.current;

    video.volume = volume;
    video.muted = isMuted;
    video.playbackRate = playbackRate;

    clearTimers();
    lastTimeRef.current = video.currentTime;
    lastAdvanceAtRef.current = Date.now();
    hasPlayedFramesRef.current = false;

    const tryAutoPlay = () => {
      const playPromise = video.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            setIsPaused(false);
            if (!video.muted) {
              setAutoplayMutedNotice(false);
            }
          })
          .catch(() => {
            video.muted = true;
            setIsMuted(true);
            setAutoplayMutedNotice(true);
            video.play().then(() => setIsPaused(false)).catch(() => {
              setIsPaused(true);
            });
          });
      }
    };

    const gasMode = isGasEnvironment();
    const preferNative =
      !gasMode &&
      (engine === 'native' || (engine === 'auto' && isIosOrSafari() && canUseNative));
    const engineLabel = preferNative && canUseNative ? 'ネイティブHLS' : 'HLS.js';

    timeoutRef.current = window.setTimeout(() => {
      if (!hasPlayedFramesRef.current && video.readyState < 3) {
        destroyPlayer();
        setVideoReady(false);
        setDiagnostic({
          summary:
            sourceKind === 'vod'
              ? 'VOD映像の取得がタイムアウトしました。このエピソードは非公開か、接続が混み合っている可能性があります。'
              : sourceKind === 'preview'
                ? 'ライブ映像の取得がタイムアウトしました。再読み込みするか、別チャンネル・中継設定をお試しください。'
                : '再生開始がタイムアウトしました。「ライブ」または「VOD (全編)」をお試しください。',
          detail: `${engineLabel} / readyState: ${video.readyState}`,
        });
        setPhase('error');
      }
    }, INITIAL_TIMEOUT_MS);

    stallIntervalRef.current = window.setInterval(() => {
      if (video.paused || video.ended) {
        lastAdvanceAtRef.current = Date.now();
        return;
      }
      if (Math.abs(video.currentTime - lastTimeRef.current) > 0.05) {
        lastTimeRef.current = video.currentTime;
        lastAdvanceAtRef.current = Date.now();
        hasPlayedFramesRef.current = true;
        return;
      }
      if (hasPlayedFramesRef.current && Date.now() - lastAdvanceAtRef.current >= STALL_TIMEOUT_MS) {
        if (hlsRef.current && retryCountRef.current < 2) {
          retryCountRef.current += 1;
          lastAdvanceAtRef.current = Date.now();
          hlsRef.current.startLoad();
          return;
        }
        clearTimers();
        destroyPlayer();
        setVideoReady(false);
        setDiagnostic({
          summary: '映像の受信が一時停止しました。再読み込みボタンで再開できます。',
          detail: `${engineLabel} / 受信停止`,
          isPostAdStall: true,
        });
        setPhase('error');
      }
    }, 1000);

    const onPlayEvent = () => setIsPaused(false);
    const onPauseEvent = () => setIsPaused(true);
    const onPlaying = () => {
      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
      hasPlayedFramesRef.current = true;
      retryCountRef.current = 0;
      lastAdvanceAtRef.current = Date.now();
      setVideoReady(true);
      setIsPaused(false);
    };
    const onTimeUpdate = () => setCurrentTime(video.currentTime || 0);
    const onDurationChange = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        setDuration(video.duration);
      }
    };
    const onEnded = () => setIsPaused(true);

    video.addEventListener('play', onPlayEvent);
    video.addEventListener('pause', onPauseEvent);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('durationchange', onDurationChange);
    video.addEventListener('loadedmetadata', onDurationChange);
    video.addEventListener('ended', onEnded);

    const cleanupListeners = () => {
      video.removeEventListener('play', onPlayEvent);
      video.removeEventListener('pause', onPauseEvent);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('durationchange', onDurationChange);
      video.removeEventListener('loadedmetadata', onDurationChange);
      video.removeEventListener('ended', onEnded);
    };

    if (preferNative && canUseNative) {
      setActiveEngineLabel('ネイティブHLS');
      video.src = effectiveStreamUrl;

      const onCanPlay = () => {
        if (timeoutRef.current !== null) {
          window.clearTimeout(timeoutRef.current);
          timeoutRef.current = null;
        }
        setVideoReady(true);
        tryAutoPlay();
      };

      const onNativeErr = () => {
        if (!forceBuiltinFallback && effectiveRelayTarget !== BUILTIN_RELAY_TARGET) {
          clearTimers();
          setForceBuiltinFallback(true);
          setPlaybackSession((s) => s + 1);
          return;
        }
        clearTimers();
        setVideoReady(false);
        const code = video.error?.code;
        setDiagnostic({
          summary: 'ネイティブHLSでの再生に失敗しました。「HLS.jsで切替」または再読み込みをお試しください。',
          detail: code ? `MediaError code: ${code}` : undefined,
        });
        setPhase('error');
      };

      video.addEventListener('canplay', onCanPlay);
      video.addEventListener('error', onNativeErr);
      tryAutoPlay();

      return () => {
        clearTimers();
        cleanupListeners();
        video.removeEventListener('canplay', onCanPlay);
        video.removeEventListener('error', onNativeErr);
        video.pause();
        video.removeAttribute('src');
        video.load();
      };
    }

    if (Hls.isSupported()) {
      setActiveEngineLabel('HLS.js');
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        liveSyncDurationCount: 3,
        liveMaxLatencyDurationCount: 10,
        maxBufferHole: 0.5,
        manifestLoadingMaxRetry: 3,
        levelLoadingMaxRetry: 3,
        fragLoadingMaxRetry: 4,
        xhrSetup: (xhr, reqUrl) => {
          if (reqUrl.startsWith('https://license.p-c3-e.abema-tv.com/abematv-hls-preview')) {
            xhr.open('GET', buildOpaqueStreamUrl(reqUrl), true);
          }
        },
      });
      hlsRef.current = hls;

      hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
        const parsedLevels: QualityLevel[] = data.levels.map((lvl, idx) => {
          const res = lvl.height ? `${lvl.height}p` : '不明';
          const br = formatBitrate(lvl.bitrate);
          return { index: idx, label: `${res} (${br})` };
        });
        setLevels(parsedLevels);
        tryAutoPlay();
      });

      hls.on(Hls.Events.FRAG_BUFFERED, () => {
        if (timeoutRef.current !== null) {
          window.clearTimeout(timeoutRef.current);
          timeoutRef.current = null;
        }
        setVideoReady(true);
      });

      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (!data.fatal) return;

        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          if (
            !forceBuiltinFallback &&
            effectiveRelayTarget !== BUILTIN_RELAY_TARGET &&
            !hasPlayedFramesRef.current
          ) {
            clearTimers();
            hls.destroy();
            hlsRef.current = null;
            setForceBuiltinFallback(true);
            setPlaybackSession((s) => s + 1);
            return;
          }
          if (retryCountRef.current < 2) {
            retryCountRef.current += 1;
            hls.startLoad();
            return;
          }
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && retryCountRef.current < 2) {
          retryCountRef.current += 1;
          hls.recoverMediaError();
          return;
        }

        clearTimers();
        setVideoReady(false);
        const httpCode = data.response?.code;
        const failedUrl = data.url || data.frag?.url || activeUrl;
        const isLicenseScheme =
          typeof failedUrl === 'string' && isCustomAbemaLicense(failedUrl);
        const isKeyError =
          data.details === Hls.ErrorDetails.KEY_LOAD_ERROR ||
          data.details === Hls.ErrorDetails.KEY_LOAD_TIMEOUT ||
          isLicenseScheme;

        const detailParts = [
          data.details,
          httpCode ? `HTTP ${httpCode}` : '',
        ].filter(Boolean);

        setDiagnostic({
          summary: isKeyError
            ? sourceKind === 'main'
              ? '高画質本編は ABEMA 独自の暗号化キー（abematv-license://）で保護されています。「ライブ」または「VOD (全編)」に切り替えてご視聴ください。'
              : '暗号化キーの取得に失敗しました。中継設定を確認して再読み込みしてください。'
            : httpCode === 403 || httpCode === 451
              ? `配信サーバーがアクセスを拒否しました（HTTP ${httpCode}）。この番組はプレミアム限定または非対応の可能性があります。`
              : 'ストリームの読み込みに失敗しました。再読み込みするか中継設定をご確認ください。',
          detail: detailParts.join(' / '),
          isPostAdStall: hasPlayedFramesRef.current,
        });
        setPhase(isLicenseScheme ? 'encrypted' : 'error');
        hls.destroy();
        hlsRef.current = null;
      });

      hls.loadSource(effectiveStreamUrl);
      hls.attachMedia(video);

      return () => {
        clearTimers();
        cleanupListeners();
        hls.destroy();
        hlsRef.current = null;
      };
    }

    clearTimers();
    setDiagnostic({ summary: 'お使いのブラウザはHLS再生に対応していません。' });
    setPhase('error');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, effectiveStreamUrl, engine, canUseNative, playbackSession]);

  const handleTogglePlay = () => {
    const video = videoRef.current;
    if (!video || phase !== 'playing') {
      void startPlayback(sourceKind, sourceKind !== 'main');
      return;
    }
    if (video.paused) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  };

  const handleSeek = (nextSec: number) => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(duration) || duration <= 0) return;
    const clamped = Math.max(0, Math.min(duration, nextSec));
    video.currentTime = clamped;
    setCurrentTime(clamped);
  };

  const handleSkip = (deltaSec: number) => {
    handleSeek((videoRef.current?.currentTime || 0) + deltaSec);
  };

  const handleSpeedChange = (nextRate: number) => {
    setPlaybackRate(nextRate);
    if (videoRef.current) {
      videoRef.current.playbackRate = nextRate;
    }
  };

  const handleToggleMute = () => {
    const video = videoRef.current;
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    setAutoplayMutedNotice(false);
    if (video) {
      video.muted = nextMuted;
      if (!nextMuted && video.volume === 0) {
        video.volume = 0.85;
        setVolume(0.85);
      }
    }
  };

  const handleVolumeChange = (nextVal: number) => {
    setVolume(nextVal);
    const nextMuted = nextVal <= 0.001;
    setIsMuted(nextMuted);
    if (!nextMuted) setAutoplayMutedNotice(false);
    if (videoRef.current) {
      videoRef.current.volume = nextVal;
      videoRef.current.muted = nextMuted;
    }
  };

  const handleLevelChange = (value: number) => {
    setSelectedLevel(value);
    if (hlsRef.current) {
      hlsRef.current.currentLevel = value;
    }
  };

  const handleToggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (containerRef.current?.requestFullscreen) {
        await containerRef.current.requestFullscreen();
      } else if (videoRef.current && 'webkitEnterFullscreen' in videoRef.current) {
        (videoRef.current as HTMLVideoElement & { webkitEnterFullscreen: () => void }).webkitEnterFullscreen();
      }
    } catch {
      // Ignore fullscreen denial
    }
  };

  const handleTogglePip = async () => {
    const video = videoRef.current;
    if (!video || !canUsePip) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await video.requestPictureInPicture();
      }
    } catch {
      // Ignore PiP errors
    }
  };

  const seekProgressPct = showSeekBar ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

  return (
    <div
      ref={containerRef}
      className="overflow-hidden rounded-md border border-[#1F2630] bg-[#0B0F14]"
    >
      <div className="relative aspect-video w-full bg-[#06080B]">
        <video
          ref={videoRef}
          playsInline
          onClick={handleTogglePlay}
          className={`h-full w-full bg-black object-contain cursor-pointer ${
            phase === 'playing' ? 'block' : 'hidden'
          }`}
        />

        {phase === 'playing' && !videoReady && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-[#06080B]/75">
            <Loader2 className="h-7 w-7 animate-spin text-[#00D67D]" aria-hidden="true" />
            <span className="text-xs font-medium text-[#E2E8F0]">
              {sourceKind === 'vod'
                ? 'VODストリームを読み込み中...'
                : relayLabel
                  ? `${relayLabel}でストリーム接続中...`
                  : 'ストリーム接続中...'}
            </span>
          </div>
        )}

        {phase === 'playing' && videoReady && (
          <>
            <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-1.5 rounded bg-black/70 px-2 py-1 text-[11px] font-semibold text-white backdrop-blur-sm">
              {isVodMode ? (
                <>
                  <span className="text-[#00D67D]">VOD</span>
                  <span className="font-normal text-[#CBD5E1]">オンデマンド</span>
                </>
              ) : (
                <>
                  <span className="h-2 w-2 rounded-full bg-[#00D67D] animate-pulse" aria-hidden="true" />
                  <span>LIVE</span>
                </>
              )}
            </div>

            {autoplayMutedNotice && isMuted && (
              <button
                type="button"
                onClick={handleToggleMute}
                className="absolute right-3 top-3 inline-flex items-center gap-1.5 rounded-md bg-black/80 px-3 py-1.5 text-xs font-semibold text-white border border-white/20 hover:bg-black/95 transition-colors cursor-pointer"
              >
                <VolumeX className="h-3.5 w-3.5 text-[#00D67D]" aria-hidden="true" />
                音声をオン
              </button>
            )}
          </>
        )}

        {phase === 'idle' && (
          <>
            <ThumbnailImage
              src={thumbnailUrl}
              alt={title}
              channelName={channelName}
              className="h-full w-full"
            />
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/55 px-4 text-center backdrop-blur-[1px]">
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                {hasVodPreview && (
                  <button
                    type="button"
                    onClick={() => void startPlayback('vod', true)}
                    className="inline-flex items-center gap-2 rounded-md bg-[#00D67D] px-5 py-2.5 text-sm font-semibold text-[#041A10] transition-colors hover:bg-[#00BF6F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00D67D] cursor-pointer"
                  >
                    <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                    VOD（全編）を再生
                  </button>
                )}
                {hasPreview && (
                  <button
                    type="button"
                    onClick={() => void startPlayback('preview', true)}
                    className={`inline-flex items-center gap-2 rounded-md px-5 py-2.5 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00D67D] cursor-pointer ${
                      hasVodPreview
                        ? 'border border-white/25 bg-black/60 text-white hover:bg-black/80'
                        : 'bg-[#00D67D] text-[#041A10] hover:bg-[#00BF6F]'
                    }`}
                  >
                    <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                    ライブ再生
                  </button>
                )}
                {!hasPreview && !hasVodPreview && (
                  <button
                    type="button"
                    onClick={() => void startPlayback('main', false)}
                    className="inline-flex items-center gap-2 rounded-md bg-[#00D67D] px-5 py-2.5 text-sm font-semibold text-[#041A10] transition-colors hover:bg-[#00BF6F] cursor-pointer"
                  >
                    <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                    ストリームを再生
                  </button>
                )}
              </div>
              <p className="max-w-md text-[11px] leading-relaxed text-[#E2E8F0]/90">
                {relayLabel ? `${relayLabel}経由でリアルタイム・VOD視聴できます。` : 'ブラウザから直接再生します。'}
              </p>
            </div>
          </>
        )}

        {phase === 'checking' && (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 bg-[#0A0E14] px-6 text-center">
            <Loader2 className="h-6 w-6 animate-spin text-[#00D67D]" aria-hidden="true" />
            <p className="text-xs font-medium text-[#E2E8F0]">M3U8プレイリストを確認しています...</p>
          </div>
        )}

        {phase === 'encrypted' && diagnostic && (
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 overflow-y-auto bg-[#0A0E14] px-4 py-5 text-center sm:px-6">
            <Lock className="h-6 w-6 text-amber-400 shrink-0" aria-hidden="true" />
            <p className="max-w-lg text-xs leading-relaxed text-[#E2E8F0] sm:text-sm">
              {diagnostic.summary}
            </p>
            {diagnostic.detail && (
              <p className="max-w-full truncate rounded bg-[#141B24] px-2.5 py-1 font-mono text-[10px] text-[#94A3B8]">
                {diagnostic.detail}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {hasVodPreview && (
                <button
                  type="button"
                  onClick={() => void startPlayback('vod', true)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#00D67D] px-3.5 py-2 text-xs font-semibold text-[#041A10] hover:bg-[#00BF6F] cursor-pointer"
                >
                  <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                  VOD（全編）を再生
                </button>
              )}
              {hasPreview && (
                <button
                  type="button"
                  onClick={() => void startPlayback('preview', true)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-semibold cursor-pointer ${
                    hasVodPreview
                      ? 'border border-[#2E3744] bg-[#171D26] text-[#F1F5F9] hover:bg-[#1E2631]'
                      : 'bg-[#00D67D] text-[#041A10] hover:bg-[#00BF6F]'
                  }`}
                >
                  <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                  ライブ再生に戻る
                </button>
              )}
              {onCopy && (
                <button
                  type="button"
                  onClick={() => onCopy(activeUrl, 'HLS URL')}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#2E3744] bg-[#171D26] px-3 py-2 text-xs font-medium text-[#F1F5F9] hover:bg-[#1E2631] cursor-pointer"
                >
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  URLコピー
                </button>
              )}
              {abemaUrl && isValidHttpsUrl(abemaUrl) && (
                <a
                  href={abemaUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#2E3744] bg-[#171D26] px-3 py-2 text-xs font-medium text-[#F1F5F9] hover:bg-[#1E2631]"
                >
                  ABEMA公式
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              )}
            </div>
          </div>
        )}

        {phase === 'error' && diagnostic && (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2.5 overflow-y-auto bg-[#0A0E14] px-4 py-5 text-center sm:px-6">
            <AlertCircle className="h-6 w-6 text-amber-400 shrink-0" aria-hidden="true" />
            <p className="max-w-md text-xs leading-relaxed text-[#E2E8F0] sm:text-sm">
              {diagnostic.summary}
            </p>
            {diagnostic.detail && (
              <p className="max-w-full truncate rounded bg-[#141B24] px-2.5 py-1 font-mono text-[10px] text-[#94A3B8]">
                {diagnostic.detail}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => void startPlayback(sourceKind, sourceKind !== 'main', engine)}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#00D67D] px-3.5 py-2 text-xs font-semibold text-[#041A10] hover:bg-[#00BF6F] cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                再読込
              </button>
              {hasVodPreview && sourceKind !== 'vod' && (
                <button
                  type="button"
                  onClick={() => void startPlayback('vod', true)}
                  className="rounded-md border border-[#2E3744] bg-[#171D26] px-3 py-2 text-xs font-medium text-[#F1F5F9] hover:bg-[#1E2631] cursor-pointer"
                >
                  VOD（全編）
                </button>
              )}
              {hasPreview && sourceKind !== 'preview' && (
                <button
                  type="button"
                  onClick={() => void startPlayback('preview', true)}
                  className="rounded-md border border-[#2E3744] bg-[#171D26] px-3 py-2 text-xs font-medium text-[#F1F5F9] hover:bg-[#1E2631] cursor-pointer"
                >
                  ライブ再生
                </button>
              )}
              {onInspectUrl && (
                <button
                  type="button"
                  onClick={() => onInspectUrl(activeUrl)}
                  className="rounded-md border border-[#2E3744] bg-[#171D26] px-3 py-2 text-xs font-medium text-[#F1F5F9] hover:bg-[#1E2631] cursor-pointer"
                >
                  M3U8を解析
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* VOD Seek Bar */}
      {phase === 'playing' && showSeekBar && (
        <div className="flex items-center gap-3 border-t border-[#1F2630] bg-[#0B0F14] px-3 py-2">
          <span className="w-12 text-right font-mono text-[11px] tabular-nums text-[#CBD5E1]">
            {formatPlaybackTime(currentTime)}
          </span>
          <div className="relative flex-1 flex items-center">
            <input
              type="range"
              min={0}
              max={duration}
              step={1}
              value={Math.min(currentTime, duration)}
              onChange={(e) => handleSeek(Number(e.target.value))}
              aria-label="シークバー"
              className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[#1F2630] accent-[#00D67D]"
              style={{
                background: `linear-gradient(to right, #00D67D ${seekProgressPct}%, #1F2630 ${seekProgressPct}%)`,
              }}
            />
          </div>
          <span className="w-12 font-mono text-[11px] tabular-nums text-[#64748B]">
            {formatPlaybackTime(duration)}
          </span>
        </div>
      )}

      {/* Stream Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1F2630] bg-[#0E1319] px-3 py-2 text-xs text-[#94A3B8]">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleTogglePlay}
            aria-label={phase === 'playing' && !isPaused ? '一時停止' : '再生'}
            className="inline-flex h-7 w-7 items-center justify-center rounded border border-[#2E3744] bg-[#171D26] text-[#F1F5F9] hover:bg-[#222B38] cursor-pointer"
          >
            {phase === 'playing' && !isPaused ? (
              <Pause className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
            )}
          </button>

          {showSeekBar && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => handleSkip(-10)}
                title="10秒戻る"
                aria-label="10秒戻る"
                className="inline-flex h-7 items-center gap-0.5 rounded border border-[#2E3744] bg-[#171D26] px-1.5 font-mono text-[10px] text-[#E2E8F0] hover:bg-[#222B38] cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                10
              </button>
              <button
                type="button"
                onClick={() => handleSkip(10)}
                title="10秒進む"
                aria-label="10秒進む"
                className="inline-flex h-7 items-center gap-0.5 rounded border border-[#2E3744] bg-[#171D26] px-1.5 font-mono text-[10px] text-[#E2E8F0] hover:bg-[#222B38] cursor-pointer"
              >
                10
                <RotateCw className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          )}

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleToggleMute}
              aria-label={isMuted ? 'ミュート解除' : 'ミュート'}
              className="inline-flex h-7 w-7 items-center justify-center rounded border border-[#2E3744] bg-[#171D26] text-[#F1F5F9] hover:bg-[#222B38] cursor-pointer"
            >
              {isMuted || volume <= 0.001 ? (
                <VolumeX className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={isMuted ? 0 : volume}
              onChange={(e) => handleVolumeChange(Number(e.target.value))}
              aria-label="音量"
              className="hidden h-1 w-16 cursor-pointer accent-[#00D67D] sm:block"
            />
          </div>

          {(hasPreview || hasVodPreview) && (
            <div className="inline-flex rounded border border-[#1F2630] bg-[#090C10] p-0.5">
              {hasPreview && (
                <button
                  type="button"
                  onClick={() => void startPlayback('preview', true)}
                  className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    sourceKind === 'preview'
                      ? 'bg-[#00D67D]/20 text-[#00D67D]'
                      : 'text-[#64748B] hover:text-[#CBD5E1]'
                  }`}
                >
                  ライブ
                </button>
              )}
              {hasVodPreview && (
                <button
                  type="button"
                  onClick={() => void startPlayback('vod', true)}
                  className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    sourceKind === 'vod'
                      ? 'bg-[#00D67D]/20 text-[#00D67D]'
                      : 'text-[#64748B] hover:text-[#CBD5E1]'
                  }`}
                >
                  VOD(全編)
                </button>
              )}
              <button
                type="button"
                onClick={() => void startPlayback('main', false)}
                className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  sourceKind === 'main'
                    ? 'bg-[#1E2631] text-[#F1F5F9]'
                    : 'text-[#64748B] hover:text-[#CBD5E1]'
                }`}
              >
                本編HLS
              </button>
            </div>
          )}

          {relayLabel && (
            <span className="hidden text-[11px] text-[#64748B] sm:inline">
              · {relayLabel}
              {phase === 'playing' && activeEngineLabel ? ` · ${activeEngineLabel}` : ''}
              {streamHasDiscontinuity ? ' · 切替あり' : ''}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {showSeekBar && (
            <select
              value={playbackRate}
              onChange={(e) => handleSpeedChange(Number(e.target.value))}
              aria-label="再生速度"
              className="h-7 rounded border border-[#2E3744] bg-[#171D26] px-1.5 font-mono text-[11px] text-[#F1F5F9] focus:border-[#00D67D] focus:outline-none"
            >
              {SPEED_OPTIONS.map((rate) => (
                <option key={rate} value={rate}>
                  {rate}x
                </option>
              ))}
            </select>
          )}

          {phase === 'playing' && levels.length > 0 && (
            <select
              value={selectedLevel}
              onChange={(e) => handleLevelChange(Number(e.target.value))}
              aria-label="再生画質"
              className="h-7 rounded border border-[#2E3744] bg-[#171D26] px-2 text-[11px] text-[#F1F5F9] focus:border-[#00D67D] focus:outline-none"
            >
              <option value={-1}>画質: 自動</option>
              {levels.map((lvl) => (
                <option key={lvl.index} value={lvl.index}>
                  {lvl.label}
                </option>
              ))}
            </select>
          )}

          {phase === 'playing' && (
            <button
              type="button"
              onClick={() => void startPlayback(sourceKind, sourceKind !== 'main', engine)}
              title="再読込"
              aria-label="再読込"
              className="inline-flex h-7 items-center gap-1 rounded border border-[#2E3744] bg-[#171D26] px-2 text-[11px] text-[#E2E8F0] hover:bg-[#222B38] whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              <span className="hidden sm:inline">再読込</span>
            </button>
          )}

          {canUsePip && phase === 'playing' && (
            <button
              type="button"
              onClick={handleTogglePip}
              title="ピクチャーインピクチャー"
              aria-label="ピクチャーインピクチャー"
              className="inline-flex h-7 w-7 items-center justify-center rounded border border-[#2E3744] bg-[#171D26] text-[#E2E8F0] hover:bg-[#222B38] cursor-pointer"
            >
              <PictureInPicture2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}

          {onToggleTheater && (
            <button
              type="button"
              onClick={onToggleTheater}
              title={theaterMode ? '通常表示' : 'シアターモード'}
              aria-label={theaterMode ? '通常表示' : 'シアターモード'}
              className="hidden h-7 items-center rounded border border-[#2E3744] bg-[#171D26] px-2 text-[11px] text-[#E2E8F0] hover:bg-[#222B38] whitespace-nowrap cursor-pointer lg:inline-flex"
            >
              {theaterMode ? '通常' : '拡大'}
            </button>
          )}

          <button
            type="button"
            onClick={handleToggleFullscreen}
            title={isFullscreen ? '全画面解除' : '全画面'}
            aria-label={isFullscreen ? '全画面解除' : '全画面'}
            className="inline-flex h-7 w-7 items-center justify-center rounded border border-[#2E3744] bg-[#171D26] text-[#E2E8F0] hover:bg-[#222B38] cursor-pointer"
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
