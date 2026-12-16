import type { Track } from "@shared/types/player";

/** Track selected from a menu for the analysis page. */
export const analysisTrack = shallowRef<Track | null>(null);

/** Library verdict filters retained while navigating between analysis views. */
export const selectedVerdicts = shallowReactive(new Set<string>());
