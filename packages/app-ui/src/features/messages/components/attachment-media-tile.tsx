import { useEffect, useRef, useState, type CSSProperties } from "react";
import { effectiveAttachmentMime, type AttachmentSnapshot } from "@silverhand/shared";
import { RangeInput } from "@/components/ui/range-input";
import { ExpandIcon, PauseIcon, PlayIcon, ReloadIcon, VolumeIcon, VolumeMutedIcon } from "@/icons";
import { getPlatform } from "@/platform";
import {
  getAttachmentBlobUrl,
  loadAttachmentBlobUrl,
  useAttachmentBlobToken,
} from "@/features/attachments/attachment-blob-cache";
import { t } from "@/lib/i18n";
import { saveAttachmentToDisk } from "../model/save-attachment";
import { AttachmentLabelBadge, formatBytes } from "./attachment-helpers";
import { AttachmentDownloadGlyph } from "./attachment-task-glyph";

type MediaKind = "audio" | "video";
type PlaybackErrorKind = "retryable" | "unsupported" | null;

// Video controls sit on a permanent black scrim regardless of app theme, so
// inline tokens keep the track and thumb legible even under poster theme hooks.
const VIDEO_SCRUBBER_STYLE = {
  "--range-height": "16px",
  "--range-thumb-size": "10px",
  "--range-thumb-bg": "#ffffff",
  "--range-thumb-border": "#ffffff",
  "--range-thumb-active-bg": "#ffffff",
  "--range-track-bg": "rgba(255, 255, 255, 0.35)",
} as CSSProperties;

function classifyMediaError(
  element: HTMLMediaElement,
  contentType: string,
  filename: string,
): "retryable" | "unsupported" {
  const code = element.error?.code;
  // 3 = MEDIA_ERR_DECODE (codec/container decode failure)
  if (code === 3) {
    return "unsupported";
  }
  // 4 = MEDIA_ERR_SRC_NOT_SUPPORTED. Chromium also reports HTTP 401/404/502 as
  // code 4, so treat it as unsupported only when the browser says it cannot
  // play the MIME type at all; otherwise offer Retry.
  if (code === 4) {
    const mime = effectiveAttachmentMime(contentType, filename);
    if (mime && element.canPlayType(mime) === "") {
      return "unsupported";
    }
  }
  return "retryable";
}

// Keep at most one inline media element playing at a time, matching iOS.
let activeMediaElement: HTMLMediaElement | null = null;

function claimActiveMedia(element: HTMLMediaElement): void {
  if (activeMediaElement && activeMediaElement !== element) {
    activeMediaElement.pause();
  }
  activeMediaElement = element;
}

function releaseActiveMedia(element: HTMLMediaElement): void {
  if (activeMediaElement === element) {
    activeMediaElement = null;
  }
}

function formatMediaTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function appendRetryParam(url: string, retryCount: number): string {
  if (retryCount === 0) return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}retry=${retryCount}`;
}

/**
 * Resolves a playable URL for an audio/video attachment:
 * - On hosts with privileged authenticated Range streaming (Desktop
 *   `silverhand-media://`), returns the streaming URL directly so Chromium
 *   seeks and buffers via HTTP `206` without loading large media into RAM.
 * - On non-streaming hosts, defers full-file blob download until the user
 *   explicitly clicks to play.
 */
function useAttachmentMediaUrl(
  attachmentId: string,
  retryCount: number,
): {
  url: string | null;
  isStreaming: boolean;
  loading: boolean;
  failed: boolean;
  loadOnDemand: () => void;
} {
  const token = useAttachmentBlobToken(attachmentId);
  const rawStreamUrl = getPlatform().client.getAttachmentMediaUrl?.(attachmentId, token) ?? null;
  const streamUrl = rawStreamUrl ? appendRetryParam(rawStreamUrl, retryCount) : null;

  const [blobState, setBlobState] = useState<{
    token: string;
    url: string | null;
    loading: boolean;
    failed: boolean;
  }>(() => ({
    token,
    url: streamUrl ? null : (getAttachmentBlobUrl(attachmentId) ?? null),
    loading: false,
    failed: false,
  }));

  useEffect(() => {
    if (streamUrl) return;
    setBlobState((prev) =>
      prev.token === token
        ? prev
        : {
            token,
            url: getAttachmentBlobUrl(attachmentId) ?? null,
            loading: false,
            failed: false,
          },
    );
  }, [attachmentId, streamUrl, token]);

  function loadOnDemand(): void {
    if (streamUrl || blobState.loading) return;
    setBlobState({ token, url: null, loading: true, failed: false });
    void loadAttachmentBlobUrl(attachmentId)
      .then((url) => {
        setBlobState((prev) =>
          prev.token === token ? { token, url, loading: false, failed: false } : prev,
        );
      })
      .catch(() => {
        setBlobState((prev) =>
          prev.token === token ? { token, url: null, loading: false, failed: true } : prev,
        );
      });
  }

  return {
    url: streamUrl ?? blobState.url,
    isStreaming: streamUrl != null,
    loading: !streamUrl && blobState.loading,
    failed: !streamUrl && blobState.failed,
    loadOnDemand,
  };
}

function AudioMediaTile({
  attachment,
  label,
  canExport,
}: {
  attachment: AttachmentSnapshot;
  label?: string;
  canExport: boolean;
}): JSX.Element {
  const [retryCount, setRetryCount] = useState(0);
  const { url, isStreaming, loading, failed, loadOnDemand } = useAttachmentMediaUrl(
    attachment.id,
    retryCount,
  );
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const autoPlayAfterLoadRef = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [hasPlayed, setHasPlayed] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackError, setPlaybackError] = useState<PlaybackErrorKind>(null);

  useEffect(() => {
    setPlaying(false);
    setHasPlayed(false);
    setCurrentTime(0);
    setDuration(0);
    setPlaybackError(null);
  }, [url]);

  useEffect(() => {
    if (url && autoPlayAfterLoadRef.current && audioRef.current) {
      autoPlayAfterLoadRef.current = false;
      claimActiveMedia(audioRef.current);
      void audioRef.current.play().catch(() => {
        setPlaying(false);
      });
    }
  }, [url]);

  useEffect(() => {
    const el = audioRef.current;
    return () => {
      if (el) {
        el.pause();
        releaseActiveMedia(el);
      }
    };
  }, []);

  const errorKind: PlaybackErrorKind = failed ? "retryable" : playbackError;
  const canRetry = errorKind === "retryable";
  const isUnsupported = errorKind === "unsupported";

  function handleRetry(): void {
    setPlaybackError(null);
    autoPlayAfterLoadRef.current = true;
    if (isStreaming) {
      setRetryCount((n) => n + 1);
    } else {
      loadOnDemand();
    }
  }

  function togglePlay(): void {
    if (isUnsupported) return;
    if (canRetry) {
      handleRetry();
      return;
    }
    if (!url) {
      autoPlayAfterLoadRef.current = true;
      loadOnDemand();
      return;
    }
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      claimActiveMedia(el);
      void el.play().catch(() => {
        setPlaying(false);
      });
    } else {
      el.pause();
    }
  }

  function handleSeek(nextSeconds: number): void {
    const el = audioRef.current;
    if (!el || !Number.isFinite(duration) || duration <= 0) return;
    const clamped = Math.min(Math.max(nextSeconds, 0), duration);
    el.currentTime = clamped;
    setCurrentTime(clamped);
    setHasPlayed(true);
  }

  const timeText =
    hasPlayed || playing
      ? duration > 0
        ? `${formatMediaTime(currentTime)} / ${formatMediaTime(duration)}`
        : formatMediaTime(currentTime)
      : duration > 0
        ? formatMediaTime(duration)
        : "";

  return (
    <div data-attachment-media="audio" className="flex w-[min(320px,100%)] min-w-0 flex-col gap-1">
      <div className="flex h-[58px] items-center gap-2.5 overflow-hidden rounded-(--chip-radius) border border-border-subtle bg-bg-floating px-2.5">
        {url && !playbackError ? (
          <audio
            ref={audioRef}
            preload="metadata"
            src={url}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) setDuration(d);
            }}
            onTimeUpdate={(e) => {
              setCurrentTime(e.currentTarget.currentTime);
            }}
            onPlay={(e) => {
              claimActiveMedia(e.currentTarget);
              setPlaying(true);
              setHasPlayed(true);
            }}
            onPause={(e) => {
              releaseActiveMedia(e.currentTarget);
              setPlaying(false);
            }}
            onEnded={(e) => {
              releaseActiveMedia(e.currentTarget);
              setPlaying(false);
              if (duration > 0) setCurrentTime(duration);
            }}
            onError={(e) => {
              setPlaying(false);
              setPlaybackError(
                classifyMediaError(e.currentTarget, attachment.content_type, attachment.filename),
              );
            }}
            className="hidden"
          />
        ) : null}
        <button
          type="button"
          disabled={loading || isUnsupported}
          onClick={togglePlay}
          aria-label={
            canRetry
              ? t("messages.retryMedia")
              : playing
                ? t("messages.pauseAudio")
                : t("messages.playAudio")
          }
          title={
            canRetry
              ? t("messages.retryMedia")
              : playing
                ? t("messages.pauseAudio")
                : t("messages.playAudio")
          }
          className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border-subtle bg-bg-hover text-text-primary hover:bg-bg-active focus-outline disabled:opacity-50"
        >
          {canRetry ? (
            <ReloadIcon className="size-3.5" />
          ) : playing ? (
            <PauseIcon className="size-3.5 fill-current" />
          ) : (
            <PlayIcon className="size-3.5 translate-x-[0.5px] fill-current" />
          )}
        </button>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-center gap-2 text-xs text-text-secondary">
            <span className="min-w-0 flex-1 truncate font-medium text-text-primary">
              {attachment.filename}
            </span>
            <span className="shrink-0 text-(length:--text-badge) text-text-muted">
              {formatBytes(attachment.size)}
            </span>
            {canExport ? (
              <button
                type="button"
                onClick={() => void saveAttachmentToDisk(attachment)}
                className="flex shrink-0 items-center justify-center text-text-muted hover:text-text-primary focus-outline"
                title={t("messages.download")}
                aria-label={t("messages.downloadFile", { file: attachment.filename })}
              >
                <AttachmentDownloadGlyph attachmentId={attachment.id} />
              </button>
            ) : null}
          </div>
          {canRetry ? (
            <button
              type="button"
              onClick={handleRetry}
              className="truncate text-left text-(length:--text-badge) text-text-muted hover:text-text-primary focus-outline"
            >
              {t("messages.mediaLoadFailed")}
            </button>
          ) : isUnsupported ? (
            <span className="truncate text-(length:--text-badge) text-text-muted">
              {t("messages.mediaFormatUnsupported")}
            </span>
          ) : loading ? (
            <span className="text-(length:--text-badge) text-text-muted">
              {t("messages.loading")}
            </span>
          ) : (
            <div className="flex h-4 items-center gap-2">
              <RangeInput
                min={0}
                max={duration > 0 ? duration : 1}
                step={0.1}
                value={duration > 0 ? Math.min(currentTime, duration) : 0}
                disabled={!url || duration <= 0}
                aria-label={t("messages.audioSeek")}
                onChange={(e) => handleSeek(Number(e.currentTarget.value))}
                className="min-w-0 flex-1 [--range-height:16px] [--range-thumb-border:var(--text-primary)] [--range-thumb-size:10px]"
              />
              {timeText ? (
                <span className="shrink-0 font-mono text-(length:--text-badge) tabular-nums text-text-muted">
                  {timeText}
                </span>
              ) : null}
            </div>
          )}
        </div>
      </div>
      {label ? <AttachmentLabelBadge label={label} /> : null}
    </div>
  );
}

function VideoMediaTile({
  attachment,
  label,
  canExport,
}: {
  attachment: AttachmentSnapshot;
  label?: string;
  canExport: boolean;
}): JSX.Element {
  const [retryCount, setRetryCount] = useState(0);
  const { url, isStreaming, loading, failed, loadOnDemand } = useAttachmentMediaUrl(
    attachment.id,
    retryCount,
  );
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const autoPlayAfterLoadRef = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [hasPlayed, setHasPlayed] = useState(false);
  const [muted, setMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackError, setPlaybackError] = useState<PlaybackErrorKind>(null);

  useEffect(() => {
    setPlaying(false);
    setHasPlayed(false);
    setCurrentTime(0);
    setDuration(0);
    setPlaybackError(null);
  }, [url]);

  useEffect(() => {
    if (url && autoPlayAfterLoadRef.current && videoRef.current) {
      autoPlayAfterLoadRef.current = false;
      claimActiveMedia(videoRef.current);
      void videoRef.current.play().catch(() => {
        setPlaying(false);
      });
    }
  }, [url]);

  useEffect(() => {
    const el = videoRef.current;
    return () => {
      if (el) {
        el.pause();
        releaseActiveMedia(el);
      }
    };
  }, []);

  const errorKind: PlaybackErrorKind = failed ? "retryable" : playbackError;
  const canRetry = errorKind === "retryable";
  const isUnsupported = errorKind === "unsupported";

  function handleRetry(): void {
    setPlaybackError(null);
    autoPlayAfterLoadRef.current = true;
    if (isStreaming) {
      setRetryCount((n) => n + 1);
    } else {
      loadOnDemand();
    }
  }

  function togglePlay(): void {
    if (isUnsupported) return;
    if (canRetry) {
      handleRetry();
      return;
    }
    if (!url) {
      autoPlayAfterLoadRef.current = true;
      loadOnDemand();
      return;
    }
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      claimActiveMedia(el);
      void el.play().catch(() => {
        setPlaying(false);
      });
    } else {
      el.pause();
    }
  }

  function handleSeek(nextSeconds: number): void {
    const el = videoRef.current;
    if (!el || !Number.isFinite(duration) || duration <= 0) return;
    const clamped = Math.min(Math.max(nextSeconds, 0), duration);
    el.currentTime = clamped;
    setCurrentTime(clamped);
    setHasPlayed(true);
  }

  function toggleMute(): void {
    const el = videoRef.current;
    if (!el) return;
    el.muted = !el.muted;
    setMuted(el.muted);
  }

  function toggleFullscreen(): void {
    const stage = stageRef.current;
    if (!stage) return;
    if (document.fullscreenElement === stage) {
      void document.exitFullscreen?.();
    } else {
      void stage.requestFullscreen?.();
    }
  }

  const timeText =
    hasPlayed || playing
      ? duration > 0
        ? `${formatMediaTime(currentTime)} / ${formatMediaTime(duration)}`
        : formatMediaTime(currentTime)
      : duration > 0
        ? formatMediaTime(duration)
        : "";

  return (
    <div data-attachment-media="video" className="flex w-[min(360px,100%)] min-w-0 flex-col gap-1">
      <div className="overflow-hidden rounded-(--chip-radius) border border-border-subtle bg-bg-floating">
        <div ref={stageRef} className="group relative aspect-video w-full overflow-hidden bg-black">
          {canRetry ? (
            <button
              type="button"
              onClick={handleRetry}
              aria-label={t("messages.retryMedia")}
              className="flex size-full flex-col items-center justify-center gap-2 bg-bg-floating px-4 text-xs text-text-secondary hover:text-text-primary focus-outline"
            >
              <span className="flex size-10 items-center justify-center rounded-full border border-border-subtle bg-bg-hover text-text-primary">
                <ReloadIcon className="size-4" />
              </span>
              <span>{t("messages.mediaLoadFailed")}</span>
            </button>
          ) : isUnsupported ? (
            <div className="flex size-full items-center justify-center bg-bg-floating px-4 text-center text-xs text-text-muted">
              {t("messages.mediaFormatUnsupported")}
            </div>
          ) : url ? (
            <>
              <video
                ref={videoRef}
                playsInline
                preload="metadata"
                src={url}
                onClick={togglePlay}
                onLoadedMetadata={(e) => {
                  const d = e.currentTarget.duration;
                  if (Number.isFinite(d) && d > 0) setDuration(d);
                }}
                onTimeUpdate={(e) => {
                  setCurrentTime(e.currentTarget.currentTime);
                }}
                onPlay={(e) => {
                  claimActiveMedia(e.currentTarget);
                  setPlaying(true);
                  setHasPlayed(true);
                }}
                onPause={(e) => {
                  releaseActiveMedia(e.currentTarget);
                  setPlaying(false);
                }}
                onEnded={(e) => {
                  releaseActiveMedia(e.currentTarget);
                  setPlaying(false);
                  if (duration > 0) setCurrentTime(duration);
                }}
                onError={(e) => {
                  setPlaying(false);
                  setPlaybackError(
                    classifyMediaError(
                      e.currentTarget,
                      attachment.content_type,
                      attachment.filename,
                    ),
                  );
                }}
                className="size-full cursor-pointer object-contain"
              />
              {!playing ? (
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={t("messages.playVideo")}
                  className="absolute inset-0 m-auto flex size-11 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-xs transition hover:bg-black/70 focus-outline"
                >
                  <PlayIcon className="size-4 translate-x-[0.5px] fill-current" />
                </button>
              ) : null}
              <div
                className={`absolute inset-x-0 bottom-0 flex items-center gap-2 bg-gradient-to-t from-black/80 via-black/45 to-transparent px-2.5 pt-5 pb-2 text-white transition-opacity ${
                  playing
                    ? "opacity-0 group-hover:opacity-100 focus-within:opacity-100"
                    : "opacity-100"
                }`}
              >
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={playing ? t("messages.pauseVideo") : t("messages.playVideo")}
                  className="flex size-6 shrink-0 items-center justify-center rounded-full text-white/90 hover:text-white focus-outline"
                >
                  {playing ? (
                    <PauseIcon className="size-3.5 fill-current" />
                  ) : (
                    <PlayIcon className="size-3.5 translate-x-[0.5px] fill-current" />
                  )}
                </button>
                <RangeInput
                  min={0}
                  max={duration > 0 ? duration : 1}
                  step={0.1}
                  value={duration > 0 ? Math.min(currentTime, duration) : 0}
                  disabled={duration <= 0}
                  aria-label={t("messages.videoSeek")}
                  onChange={(e) => handleSeek(Number(e.currentTarget.value))}
                  style={VIDEO_SCRUBBER_STYLE}
                  className="min-w-0 flex-1"
                />
                {timeText ? (
                  <span className="shrink-0 font-mono text-(length:--text-badge) tabular-nums text-white/85">
                    {timeText}
                  </span>
                ) : null}
                <button
                  type="button"
                  onClick={toggleMute}
                  aria-label={muted ? t("messages.unmuteMedia") : t("messages.muteMedia")}
                  className="flex size-6 shrink-0 items-center justify-center rounded text-white/85 hover:text-white focus-outline"
                >
                  {muted ? (
                    <VolumeMutedIcon className="size-3.5" />
                  ) : (
                    <VolumeIcon className="size-3.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={toggleFullscreen}
                  aria-label={t("messages.fullscreenVideo")}
                  className="flex size-6 shrink-0 items-center justify-center rounded text-white/85 hover:text-white focus-outline"
                >
                  <ExpandIcon className="size-3.5" />
                </button>
              </div>
            </>
          ) : (
            <button
              type="button"
              disabled={loading}
              onClick={togglePlay}
              aria-label={t("messages.playVideo")}
              className="flex size-full flex-col items-center justify-center gap-2 bg-black/85 px-4 text-xs text-white/85 hover:bg-black/75 focus-outline disabled:opacity-60"
            >
              <span className="flex size-10 items-center justify-center rounded-full bg-white/15 text-white">
                <PlayIcon className="size-4 translate-x-[0.5px] fill-current" />
              </span>
              <span>{loading ? t("messages.loading") : t("messages.playVideo")}</span>
            </button>
          )}
        </div>
        <div className="flex items-center gap-2 border-t border-border-subtle px-2.5 py-1.5 text-xs text-text-secondary">
          <span className="min-w-0 flex-1 truncate">{attachment.filename}</span>
          <span className="shrink-0 text-(length:--text-badge) text-text-muted">
            {formatBytes(attachment.size)}
          </span>
          {canExport ? (
            <button
              type="button"
              onClick={() => void saveAttachmentToDisk(attachment)}
              className="flex shrink-0 items-center justify-center text-text-muted hover:text-text-primary focus-outline"
              title={t("messages.download")}
              aria-label={t("messages.downloadFile", { file: attachment.filename })}
            >
              <AttachmentDownloadGlyph attachmentId={attachment.id} />
            </button>
          ) : null}
        </div>
      </div>
      {label ? <AttachmentLabelBadge label={label} /> : null}
    </div>
  );
}

export function AttachmentMediaTile({
  attachment,
  kind,
  label,
  canExport = true,
}: {
  attachment: AttachmentSnapshot;
  kind: MediaKind;
  label?: string;
  canExport?: boolean;
}): JSX.Element {
  if (kind === "audio") {
    return <AudioMediaTile attachment={attachment} label={label} canExport={canExport} />;
  }
  return <VideoMediaTile attachment={attachment} label={label} canExport={canExport} />;
}
