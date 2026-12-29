import { isLocalAudioPath } from "@shared/utils/audioFile";
import type { Track, TrackSource } from "@shared/types/player";
import { streamingSourceForTrack } from "@shared/utils/streamingSource";
import { ErrorCode } from "@shared/types/errors";
import { handleError } from "@/utils/errors";

export interface ResolveTrackSourceOptions {
  onError?: (error: string) => void;
  silent?: boolean;
}

/** Local file path or a credential-free media server identifier. */
export interface ResolvedTrackSource {
  source: string;
  provider: TrackSource;
}

/**
 * Report a resolution failure, respecting silent mode.
 * @param err - Error message or code.
 * @param options - Notification preferences and error callback.
 */
const reportLoadError = (err: ErrorCode | string, options: ResolveTrackSourceOptions): void => {
  options.onError?.(err);
  if (!options.silent) handleError(err);
};

/**
 * Resolve local files or direct authenticated media-server sources.
 * @param track - Track to resolve.
 * @param options - Error reporting preferences.
 * @returns Playable source, or null when unavailable.
 */
export const resolveTrackSource = async (
  track: Track,
  options: ResolveTrackSourceOptions = {},
): Promise<ResolvedTrackSource | null> => {
  if (track.source === "local") {
    const localPath = track.cueAudioPath ?? track.path;
    if (!localPath || !isLocalAudioPath(localPath)) {
      reportLoadError(ErrorCode.FILE_NOT_FOUND, options);
      return null;
    }
    return { source: localPath, provider: "local" };
  }
  if (track.source !== "streaming") {
    reportLoadError(ErrorCode.URL_RESOLVE_FAILED, options);
    return null;
  }
  try {
    return { source: streamingSourceForTrack(track), provider: "streaming" };
  } catch (err) {
    reportLoadError(err instanceof Error ? err.message : ErrorCode.URL_RESOLVE_FAILED, options);
    return null;
  }
};
