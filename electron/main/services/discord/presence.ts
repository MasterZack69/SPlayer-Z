import type { MediaSettings } from "@shared/types/settings";
import { DiscordIpc, type ListeningActivity } from "./ipc";

/**
 * Keep display text within Discord's field limit and exclude paths and resource URLs.
 * @param value - A title or formatted artist credit from the confirmed track.
 * @returns A single line of display text, or an empty string for private locations.
 */
function label(value: string): string {
  const text = value.trim();
  if (/(:\/\/|^(?:\/|~\/|\.\.?\/)|^data:)/i.test(text)) return "";
  return text
    .slice(0, 128)
    .replace(/[\uD800-\uDBFF]$/, "")
    .replace(/\s+/g, " ");
}

/** Retain only display text and timing, independently of the MPRIS artwork and media session. */
class DiscordPresence {
  private enabled = false;
  private client?: DiscordIpc;
  private title = "";
  private artist = "";
  private playing = false;
  private startMs = 0;
  private endMs = 0;

  /**
   * Apply the sharing preference to the currently playing track.
   * @param settings - Persisted media preferences.
   */
  configure(settings: MediaSettings): void {
    const enabled = settings.discordRichPresence === true;
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.publish();
  }

  /**
   * Replace the display fields only after the decoder confirms a track change.
   * @param title - Track title without a source path fallback.
   * @param artist - Artist names formatted for display.
   */
  setTrack(title: string, artist: string): void {
    this.title = label(title);
    this.artist = label(artist);
    this.startMs = 0;
  }

  /**
   * Convert the playback clock to wall time and skip ordinary position ticks.
   * @param playing - Confirmed playback state, or undefined for a position update.
   * @param positionMs - Position within the track or CUE range.
   * @param durationMs - Length of the track or CUE range.
   * @param speed - Playback rate relative to real time.
   * @param seeked - Whether the user explicitly moved the playhead.
   */
  sync(
    playing: boolean | undefined,
    positionMs: number,
    durationMs: number,
    speed: number,
    seeked = false,
  ): void {
    if (playing === undefined && !this.playing) return;
    playing ??= this.playing;
    if (!this.title || !playing) {
      this.playing = false;
      this.publish();
      return;
    }
    const start = Date.now() - positionMs / speed;
    const end = durationMs > 0 ? start + durationMs / speed : 0;
    if (
      this.playing &&
      !seeked &&
      Math.abs(start - this.startMs) < 1500 &&
      Math.abs(end - this.endMs) < 1500
    )
      return;
    this.playing = true;
    this.startMs = start;
    this.endMs = end;
    this.publish();
  }

  /** Forget the previous track so late player events cannot republish it. */
  clear(): void {
    this.title = "";
    this.artist = "";
    this.playing = false;
    this.publish();
  }

  /** Open a local session only while an opted-in listener is actively playing music. */
  private publish(): void {
    if (!this.enabled || !this.playing) {
      this.client?.close();
      this.client = undefined;
      return;
    }
    const timestamps = {
      start: Math.floor(this.startMs / 1000),
      ...(this.endMs > 0 && { end: Math.ceil(this.endMs / 1000) }),
    };
    const activity: ListeningActivity = {
      type: 2,
      details: this.title,
      state: this.artist || undefined,
      timestamps,
    };
    if (this.client) this.client.update(activity);
    else this.client = new DiscordIpc(activity);
  }
}

export const discordPresence = new DiscordPresence();
