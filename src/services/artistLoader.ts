/**
 * Artist page loader dispatching between local and self-hosted streaming sources.
 */

import type { TrackSource } from "@shared/types/player";
import type { ArtistProfile } from "@/types/artist";
import { useLibraryStore } from "@/stores/library";
import { useStreamingStore } from "@/stores/streaming";
import { albumsToCoverItems } from "@/utils/format/coverItem";

export interface LoadArtistOptions {
  serverId?: string;
  /** Fallback display name before streaming metadata arrives. */
  fallbackName?: string;
  /** Callback invoked with the loaded artist profile or null. */
  onUpdate: (artist: ArtistProfile | null) => void;
  /** Cancellation signal for stale route transitions. */
  signal?: AbortSignal;
}

/**
 * Load an artist profile from the local library or active media server.
 * @param source - Track source ("local" or "streaming").
 * @param id - URL-encoded artist identifier from the route.
 * @param options - Server ID, fallback name, callback, and abort signal.
 */
export const loadArtist = async (
  source: TrackSource,
  id: string,
  options: LoadArtistOptions,
): Promise<void> => {
  if (source === "local") {
    await loadLocal(id, options);
    return;
  }
  if (source === "streaming") {
    await loadStreaming(id, options);
    return;
  }
  options.onUpdate(null);
};

/**
 * Load a local artist without public artwork requests.
 * @param id - URL-encoded artist name.
 * @param options - Update callback and cancellation signal.
 */
const loadLocal = async (id: string, options: LoadArtistOptions): Promise<void> => {
  const libraryStore = useLibraryStore();
  const artistName = decodeURIComponent(id);
  const profile = await libraryStore.getArtistProfile(artistName);
  if (options.signal?.aborted) return;
  options.onUpdate(profile);
};

/**
 * Load tracks and albums for a media-server artist.
 * @param id - Server-side artist ID.
 * @param options - Server ID, callback, and cancellation signal.
 */
const loadStreaming = async (id: string, options: LoadArtistOptions): Promise<void> => {
  const streamingStore = useStreamingStore();
  const artistId = decodeURIComponent(id);
  const serverId = options.serverId ?? streamingStore.activeServerId;
  const cached = streamingStore.artists.find(
    (a) => a.id === artistId && (a.serverId ?? streamingStore.activeServerId) === serverId,
  );
  const fallbackName = options.fallbackName ?? artistId;
  const [tracks, albums] = await Promise.all([
    streamingStore.fetchArtistSongs(artistId, serverId),
    streamingStore.fetchArtistAlbums(artistId, serverId),
  ]);
  if (options.signal?.aborted) return;
  options.onUpdate({
    id: artistId,
    name: cached?.name ?? fallbackName,
    avatar: cached?.avatar,
    source: "streaming",
    tracks,
    albums: albumsToCoverItems(albums),
    trackCount: tracks.length,
    albumCount: albums.length,
  });
};
