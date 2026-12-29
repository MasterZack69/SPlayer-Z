import type { CollectionType } from "./collection";

/** Song-list sorting fields. */
export type SortField =
  | "none"
  | "title"
  | "artist"
  | "album"
  | "year"
  | "path"
  | "duration"
  | "size"
  | "mtime"
  | "ctime"
  | "masteringScore"
  | "drMeter"
  | "track";

/** Song-list sorting direction. */
export type SortOrder = "asc" | "desc";

/** Sorting state shared only by lists in the same page category. */
export interface SongListSortPreference {
  field: SortField;
  order: SortOrder;
}

/** Finite page categories keep persisted preferences bounded. */
export type SongListSortKey =
  | "library"
  | "analysis"
  | "years"
  | "folders"
  | "liked.local"
  | "artist"
  | "history"
  | `collection.${CollectionType}`;

/** Finite collection-browser categories with independent persisted sorting. */
export type BrowseSortKey = "artist" | "album" | "genre";

/** Ordering modes exposed by collection browsers. */
export type BrowseSortMode = "default" | "name" | "trackCount";
