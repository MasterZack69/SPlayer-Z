# Search

## Global search from Home

The top search field on **Home** opens a dedicated search results page. It searches your indexed local library, local playlists and folders, and the active media server's synchronized library. It does not query public music catalogs or every configured server at once.

Results are grouped into **Songs**, **Albums**, **Artists**, **Genres**, **Years**, **Playlists**, and **Folders**. **All** shows previews from the available categories; select a category or **Show all** to inspect its results. A newly added server must finish synchronization before its complete library can appear.

Clearing the field with **X** clears the query and its results. Search remains separate from Home rather than injecting a song list into the greeting area.

## Page-scoped search

On Songs, Artists, Albums, Genres, Folders, Liked Songs, Analysis, and collection pages, the top field filters that page's relevant content. For example, an albums page filters albums, while an album detail page filters its songs.

On **Analysis**, search narrows the songs shown by the selected verdict filters. Clearing the search keeps those filters selected. Opening a song's report and going back restores your place in the list. Verdict counts and **Analyze All** still cover the entire local library.

The extra local Songs search bar has been removed. Clear the top field to restore the unfiltered page. Page filters are represented by the route's `filter` query value, so navigation and the field stay synchronized.

## Commands

Type `/` in the top search field to search settings and section headings, navigation pages, and playback actions. Use the arrow keys and Enter, or select a result with the pointer. Escape closes command mode and restores the previous search or page filter. Commands do not search public catalogs.

## Search playback behavior

**Settings → Player → Search Playback Behavior** controls what double-clicking a song in search results puts into the playback queue:

- **Play Current Track Only** starts that one result.
- **Play All Results** uses the matching song results as the playback list, starting at the selected song.

This setting concerns playback, not which categories search returns.

## Troubleshooting

Wait for local scanning or server synchronization to finish. Check that the intended media server is active. If a server is offline, its synchronized metadata may still be searchable even though a server-backed track cannot play. Report the current page, query, expected category, and whether the missing item is local or server-backed.
