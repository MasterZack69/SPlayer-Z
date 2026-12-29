# User guide

SPlayer-Z is an offline-first Linux music player. Play files on your device, or connect a media server you own or are authorized to use. Local playback does not require a public music-service account.

## First launch

Setup starts with **Choose your language**, with English selected by default. The selected language applies to the remaining setup and the app. Existing installations keep their saved language preference; change it in **Settings → General**.

Continue through the agreement and remaining setup pages, choose your music folders, and let the library scan finish. Settings skipped during setup can be changed later.

## Home

The greeting is followed by a random selection from your library, up to 50 tracks. **Play now** replaces the queue with that selection, starting with the featured song at the top. **Add to queue** inserts the same featured-first order after the current song. The layout adapts to the available width.

The **Stats** section below the selection contains:

- Song, album, artist, and genre counts, total duration, and library size.
- Listening activity and listening hours.
- **Audio Formats** groups songs by codec. Dolby Atmos tracks appear under **EAC3** (lossy) or **TRUEHD** (lossless).
- Most-played songs, albums, and artists.

Hide this section with **Settings → Other → Miscellaneous → Hide Home Stats**. It is off by default; hiding the section does not stop listening-history recording.

Charts use your local listening history and can be empty until you play some tracks. Older `/stats` links open Home.

## Organize and find music

Press **Alt+Left** to go back or **Alt+Right** to go forward through your page history. You can change both shortcuts in **Settings → Hotkey Settings**.

- **Songs** shows indexed local songs.
- **Artists**, **Albums**, **Genres**, and **Folders** offer different views of that library.
- **Liked Songs** holds locally liked tracks; personal playlists remain available.
- **Media Server** manages your own servers.

Song tables share the same layout, including Genre where applicable. See [Library and metadata](library.md), [Search](search.md), and [Media servers](streaming.md).

Right-click a song or use the three-dot menu on player bar for track actions. Playback and playlist actions
appear directly; **Edit Metadata** for local files, open location, copy file or path, search by
name, and copy details are grouped under **More**.

The X button and system window-close actions such as **Alt+F4** use the same close preference: quit the app, hide it to the tray, or ask when the choice is not remembered. Cancelling the prompt leaves the window open.

## Playback and lyrics

**Play All** replaces the queue with the songs currently shown, in their displayed sort order, and starts with the first song. Active search filters are respected. **Shuffle All** starts a shuffled queue instead.

With only one song in the queue, **Previous** returns to the beginning without changing whether playback is paused. **Next** leaves playback unchanged and displays a notice that there are no other tracks.

Open **Now Playing** for the full player. Use the layout button in its top bar, or **Settings → Appearance → Cover Layout**, to choose the default, fullscreen cover, fullscreen lyrics, or AM-style layout. Lyrics use AMLL; there is no engine selector. Local sidecar files, embedded lyrics, and lyrics supplied by your configured server are supported. See [Lyrics](lyrics.md).

**Settings → Appearance → Show Genre** is on by default. Turn it off to hide the genre row in Now Playing. Genre columns and library browsing stay unchanged.

The **Fluid** background starts initializing during player entry rather than first showing a blurred-cover background. Initial rendering still depends on cover decoding and GPU availability.

Open **Queue** from the player controls to inspect or rearrange upcoming tracks. The compact popover and full Now Playing queue share the same order. See [Queue](queue.md).

### Spatial audio for headphones

Enable **Settings → Player → Spatial Audio → Spatial Audio for Headphones** to play supported local Dolby Atmos tracks through stereo headphones. Changes apply when a track loads. Reload the current track to hear new settings immediately.

Dolby Digital Plus with JOC and Dolby TrueHD with Atmos are supported. The player can open M4A, MKA and raw E-AC-3 or TrueHD files. AC-4 is unsupported. Streaming playback keeps its usual audio path.

Song lists show **Atmos** as text. Now Playing adds the Double-D icon beside it. **Atmos** appears only when the stream profile or decoder confirms it, even if headphone rendering is off. Dolby badges replace bitrate labels such as **HQ**. Dolby TrueHD keeps its **Lossless** or **Hi-Res** label. Select the badge in Now Playing to open **Song Information**. An incremental library scan checks older Dolby Digital Plus and TrueHD entries once.

- **Spatialize Surround Sound** places ordinary multichannel mixes on virtual speakers. It starts on.
- **Spatialize Stereo** places two virtual speakers in front of you. It starts off.
- **HRTF Profile** controls the directional cues sent to each ear. Choose the measured KEMAR profile or a synthetic model. For Dolby Atmos, KEMAR also softens the upper mids and treble. This correction works even when the player equalizer is off.
- **Room Reflections** adds early reflections from nearby surfaces. **Reverb** adds a fading tail. Both start off.

Open **Song Information → Audio Processing** and check **Spatial Audio**. **Dolby Atmos · Binaural** indicates Atmos rendering. **Binaural stereo** indicates channel-based rendering. **Disabled** means the current track plays without spatial processing. Spatial processing changes the samples even when exclusive output is selected.

## Settings

Use Settings for appearance, playback, lyrics, shortcuts, services, media servers, local caches, and application information. Settings search includes section headings, nested controls, and translated descriptions. Selecting a heading scrolls to and highlights that section; selecting a control highlights it, or its nearest visible parent if collapsed.

**Media Server** identifies albums and playlists from a server you configured. **Liked Songs** contains local tracks. Server favorites stay with their server.

**Discord Rich Presence** is off by default. To share what you’re playing, open the Discord desktop app and turn on **Discord Rich Presence** under **Settings → Services → Discord**. SPlayer-Z uses its own application ID and sends the title, artists and playback time to Discord over a local Unix socket. Discord needs internet access to show this activity to others. Pausing, stopping, disabling sharing or exiting clears the activity. System Media Controls work independently.

Under **Appearance → Transitions & Animations**, enable **Reduce Motion** for lighter interface effects. The system's reduced-motion preference is also honored, including when the app switch is off. Queue dragging still follows the pointer, but skips animated settling.

**Shared Element Transitions** is off by default. Enable it to animate artwork between a card and its artist/collection detail page, between the player bar and Now Playing, and when switching player layouts. Fullscreen lyrics uses the normal opening transition because it has no cover to match. Reduced motion disables these shared transitions. Unavailable browser support or unloaded artwork falls back to ordinary navigation. Fluid backgrounds continue initializing during player entry.

For installation and build problems, start with [Downloads and installation](download.md) or [Debugging](troubleshooting/debug.md).

## Playback and application information

Enable **Settings → Player → Keep Screen Awake During Playback** to prevent display sleep while music is playing. It is on by default. When disabled, the app never blocks screen sleep or automatic system suspension, including during playback. When enabled, sleep inhibitors are held only for active playback, not while loading or idle, and are released on pause, stop, completion, playback failure, player reset, or exit. The desktop environment controls whether inhibitors are honored.

Local PCM preloading and crossfade remain available without a song cache. Streaming tracks play directly from your server. Manage cover thumbnails, backgrounds and analysis reports under **Local & Cache**.

**Analysis** reuses saved verdicts and spectrograms for unchanged local library songs across restarts. Select **Unchecked** to find songs without a result or **Failed** to find songs that could not be analyzed. Run **Analyze All** to check new or changed songs.

Click **Title** in Analysis to sort by **Mastering Score** or **DR Meter** in either direction.
The score appears as a number out of 100. The DR meter shows the rounded DR reading from the
Levels tab. A dash means the measurement is unavailable. Those songs sort last in both directions.

Open **More** (⋯) beside **Analyze All** to shuffle the filtered list or enter **Batch Manage**. Select songs and choose **Analyze** to check just those songs. Use the progress button to pause or resume the scan.

Clearing **Analysis reports and verdicts** or choosing **Clear All** in **Local & Cache** stops any running or paused analysis and returns all tracks to **Unchecked**. Changing the cache directory keeps saved verdicts. Opening a song with a missing report regenerates its spectrogram.

Click a song row in **Analysis** to open its report. Click an artist’s name to open their page, click the song number to play or pause, or right-click the row for the track menu. In the report, hover over the cover or focus it with the keyboard to play or pause the song.

Select **Dolby Atmos** to find analyzed tracks with a confirmed Atmos stream. Their reports show the codec, spectrogram and level measurements. The verdict identifies the format and leaves the source’s encoding history unjudged. Headphone rendering can stay off during analysis.

About identifies MasterZack69 as maintainer and acknowledges upstream SPlayer-Next contributors. Application updates are installed manually, not checked for in the background.

## Song-list columns

Open **Appearance → Song List Columns → Configure** to hide or reorder the usual song columns.
Use **Appearance → Analysis Song List Columns → Configure** for the separate Analysis layout.
It starts with all eight columns visible, in order of track number, title, verdict, codec,
bit depth, sample rate, mastering score, and DR meter.

Drag a handle, or focus it and use the up/down arrow keys. Title remains visible.
Confirm saves the selected layout across app restarts. Cancel discards changes.
Reset restores the default order and visibility in the editor until confirmed.
Pages may still omit columns that do not apply to their content. There are no custom columns.

Sidebar and column configuration use lifted drag previews that follow the pointer,
slide neighbouring rows aside, and settle into the drop position. Press Escape to
cancel a drag without closing the editor. Sidebar handles also support up/down arrow
keys for reordering groups, navigation entries, and playlists.

## Song-list density

Choose **Appearance → Song List Style → Compact** for smaller song rows and covers.
Comfortable remains the default. Both styles keep the same columns, sorting, year links,
and playback actions. Narrow windows automatically collapse the sidebar and simplify
the player bar without changing your saved sidebar preference. During track transitions,
the seek bar glows briefly to indicate that playback is switching tracks.

### Multi-disc albums

Albums containing more than one disc are grouped by disc number in the default song-list
order. Each section shows its disc number, optional subtitle, and full disc track count.
Tagged track numbers are retained when searching within an album. Choosing another sort
field displays one continuous sorted list instead.

Local disc metadata is read from common disc-number tags, including `DISCNUMBER`, `disc`,
and ID3 `TPOS`; values such as `2/3` use the first number. Disc subtitles use `DISCSUBTITLE`
or ID3 `TSST`. Files without a disc number belong to disc 1. Existing libraries receive a
one-time metadata refresh during scanning. Jellyfin, Emby and Subsonic disc numbers are
also supported; OpenSubsonic disc subtitles are shown when supplied by the server.

The volume slider uses a power curve that approximates perceived loudness; its midpoint is about −10 dB and zero is silent.
Saved actual volume is preserved across upgrades, though its displayed percentage may change.
