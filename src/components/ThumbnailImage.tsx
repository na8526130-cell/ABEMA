import { Tv } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { buildOpaqueThumbUrl } from '../shared/urlToken';

interface ThumbnailImageProps {
  src?: string;
  alt: string;
  channelName?: string;
  className?: string;
  width?: number;
  height?: number;
  priority?: boolean;
}

// Client-side Base64 Data URI cache so thumbnails never re-fetch or flicker
const clientBase64Cache = new Map<string, string>();
const inflightRequests = new Map<string, Promise<string | null>>();

async function fetchBase64Thumbnail(
  rawUrl: string,
  width: number,
  height: number
): Promise<string | null> {
  const key = `${rawUrl}|${width}x${height}`;
  const cached = clientBase64Cache.get(key);
  if (cached) return cached;

  const existing = inflightRequests.get(key);
  if (existing) return existing;

  const promise = (async () => {
    try {
      const endpoint = buildOpaqueThumbUrl(rawUrl, width, height);
      const res = await fetch(endpoint);
      if (!res.ok) return null;
      const data = (await res.json()) as { ok?: boolean; dataUri?: string };
      if (data.ok && typeof data.dataUri === 'string' && data.dataUri.startsWith('data:image/')) {
        clientBase64Cache.set(key, data.dataUri);
        return data.dataUri;
      }
      return null;
    } catch {
      return null;
    } finally {
      inflightRequests.delete(key);
    }
  })();

  inflightRequests.set(key, promise);
  return promise;
}

export function ThumbnailImage({
  src,
  alt,
  channelName,
  className = '',
  width = 420,
  height = 236,
  priority = false,
}: ThumbnailImageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cacheKey = src ? `${src}|${width}x${height}` : '';
  const initialUri = src?.startsWith('data:image/')
    ? src
    : cacheKey
      ? clientBase64Cache.get(cacheKey) || null
      : null;

  const [dataUri, setDataUri] = useState<string | null>(initialUri);
  const [failed, setFailed] = useState(false);
  const [shouldLoad, setShouldLoad] = useState(priority || Boolean(initialUri));

  useEffect(() => {
    if (!src) {
      setDataUri(null);
      setFailed(true);
      return;
    }
    if (src.startsWith('data:image/')) {
      setDataUri(src);
      setFailed(false);
      return;
    }
    const cached = clientBase64Cache.get(`${src}|${width}x${height}`);
    if (cached) {
      setDataUri(cached);
      setFailed(false);
      setShouldLoad(true);
      return;
    }
    setDataUri(null);
    setFailed(false);
    setShouldLoad(priority);
  }, [src, width, height, priority]);

  // Lazy load via IntersectionObserver so only visible thumbnails request Base64 conversion
  useEffect(() => {
    if (shouldLoad || !src || src.startsWith('data:image/')) return;
    const node = containerRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setShouldLoad(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShouldLoad(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [shouldLoad, src]);

  useEffect(() => {
    if (!shouldLoad || !src || src.startsWith('data:image/') || dataUri || failed) return;
    let cancelled = false;
    void fetchBase64Thumbnail(src, width, height).then((uri) => {
      if (cancelled) return;
      if (uri) {
        setDataUri(uri);
      } else {
        setFailed(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [shouldLoad, src, width, height, dataUri, failed]);

  if (!src || failed) {
    return (
      <div
        ref={containerRef}
        className={`flex flex-col items-center justify-center bg-[#181818] text-[#737373] ${className}`}
        aria-label={alt}
      >
        <Tv className="h-6 w-6 opacity-50 mb-1" aria-hidden="true" />
        {channelName && (
          <span className="max-w-[85%] truncate px-2 text-[11px] font-medium text-[#A3A3A3]">
            {channelName}
          </span>
        )}
      </div>
    );
  }

  if (!dataUri) {
    return (
      <div
        ref={containerRef}
        className={`bg-[#1A1A1A] animate-pulse ${className}`}
        aria-label={alt}
      />
    );
  }

  return (
    <img
      src={dataUri}
      alt={alt}
      onError={() => setFailed(true)}
      className={`object-cover bg-[#181818] ${className}`}
    />
  );
}
