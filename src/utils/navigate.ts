import type { PlaybackOriginType, TrackSource } from "@shared/types/player";
import router from "@/router";

/** 支持应用内详情页跳转的平台资源类型 */
export type NavigableResourceType = Exclude<PlaybackOriginType, "track" | "page">;

/** Library or media server resource that can be opened in the app. */
export interface ResourceNavigationTarget {
  type: NavigableResourceType;
  source?: TrackSource;
  serverId?: string;
  id?: string;
  name?: string;
}

/**
 * Resolve the name or ID used by a resource's detail route.
 * @param target - Library resource to open.
 * @returns The route key, or null when the resource lacks one.
 */
const resolveResourceId = (target: ResourceNavigationTarget): string | null => {
  const source = target.source ?? "local";
  const candidate =
    source === "local" &&
    (target.type === "album" || target.type === "artist" || target.type === "genre")
      ? target.name
      : target.id;
  return candidate?.trim() || null;
};

/**
 * 判断资源是否具备详情页跳转条件
 * @param target - 资源跳转目标
 * @returns 是否可跳转
 */
export const canNavigateToResource = (target: ResourceNavigationTarget): boolean =>
  resolveResourceId(target) !== null;

/**
 * Open an artist or collection while preserving its media server identity.
 * @param target - Library resource to open.
 * @returns Whether navigation started.
 */
export const navigateToResource = (target: ResourceNavigationTarget): boolean => {
  const id = resolveResourceId(target);
  if (!id) return false;
  const source = target.source ?? "local";
  const name = target.name?.trim();
  const query = {
    ...(name && name !== id ? { name } : {}),
    ...(target.serverId ? { serverId: target.serverId } : {}),
  };
  if (target.type === "artist") {
    router.push({
      name: "artist",
      params: { source, id: encodeURIComponent(id) },
      query,
    });
  } else {
    router.push({
      name: "collection",
      params: { source, type: target.type, id: encodeURIComponent(id) },
      query,
    });
  }
  return true;
};

/**
 * 跳转到专辑页
 * @param albumName - 专辑名称
 * @param options.source - 来源
 * @param options.albumId - 真实专辑 ID
 * @returns 是否发起跳转
 */
export const navigateToAlbum = (
  albumName?: string,
  options: { source?: TrackSource; albumId?: string; serverId?: string } = {},
): boolean =>
  navigateToResource({
    type: "album",
    source: options.source,
    serverId: options.serverId,
    id: options.albumId,
    name: albumName,
  });

/**
 * 跳转到歌手页
 * @param artistName - 歌手名称
 * @param options.source - 来源
 * @param options.artistId - 真实歌手 ID
 * @returns 是否发起跳转
 */
export const navigateToArtist = (
  artistName?: string,
  options: { source?: TrackSource; artistId?: string; serverId?: string } = {},
): boolean =>
  navigateToResource({
    type: "artist",
    source: options.source,
    serverId: options.serverId,
    id: options.artistId,
    name: artistName,
  });

/**
 * 跳转到流派页
 * @param genreName - 流派名称
 * @returns 是否发起跳转
 */
export const navigateToGenre = (genreName?: string): boolean =>
  navigateToResource({ type: "genre", source: "local", name: genreName });

/**
 * 跳转到歌单页
 * @param playlistId - 歌单 ID
 * @param options.source - 来源
 * @param options.name - 标题兜底
 * @returns 是否发起跳转
 */
export const navigateToPlaylist = (
  playlistId: string | undefined,
  options: { source?: TrackSource; name?: string; serverId?: string } = {},
): boolean =>
  navigateToResource({
    type: "playlist",
    source: options.source,
    serverId: options.serverId,
    id: playlistId,
    name: options.name,
  });
