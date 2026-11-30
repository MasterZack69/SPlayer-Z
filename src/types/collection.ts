import type { Track, Artist, TrackSource } from "@shared/types/player";

/** 本地与在线内容范围 */
export type ContentScope = "local" | "online";

/** Collection types supported by local libraries and configured media servers. */
export type CollectionType = "album" | "playlist" | "genre" | "radio";

/** 合集信息 */
export interface Collection {
  /** Album year supplied by a media server when track years are unavailable. */
  year?: number;
  id: string;
  type: CollectionType;
  /** 数据来源 */
  source: TrackSource;
  /** 标题 */
  title: string;
  /** 封面 */
  cover?: string;
  /** 描述 */
  description?: string;
  /** 创建者/歌手 */
  creator?: string;
  /** 歌手列表（专辑用） */
  artists?: Artist[];
  /** 歌曲列表 */
  tracks: Track[];
  /** 歌曲数量 */
  trackCount?: number;
  /** 创建时间（Unix ms） */
  createTime?: number;
  /** 更新时间（Unix ms） */
  updateTime?: number;
}
