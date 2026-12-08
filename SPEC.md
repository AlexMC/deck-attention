# deck-attention protocol, version 1

Programs on one computer, for one user, say what needs that user's attention. Others show it. Stream Deck plugins are the main readers: a plugin can only draw on its own keys and can only open its own profiles, so each plugin shows the other plugins' items itself, and asks the item's owner to open it.

There is no server. The bus is a folder of JSON files, one per source.

## The folder

| Platform | Folder |
|---|---|
| macOS | `~/Library/Application Support/deck-attention/sources/` |
| Linux | `$XDG_STATE_HOME/deck-attention/sources/` (default `~/.local/state/deck-attention/sources/`) |
| Windows | `%APPDATA%\deck-attention\sources\` |

`DECK_ATTENTION_DIR`, when set, replaces it. Create the folder if it's missing.

## A source file

Each source writes `<source>.json`, where `<source>` is its ID. It writes a new file beside it and renames it into place, so a reader never sees half a file.

```json
{
  "version": 1,
  "source": "me.alexcarvalho.printdeck",
  "name": "Print Deck",
  "updated": "2026-12-08T16:20:05Z",
  "expires": "2026-12-08T16:22:05Z",
  "items": [
    {
      "id": "00M09A123456789",
      "level": "done",
      "title": "P2 X1C",
      "detail": "full_size_hex_spool_plate_1",
      "since": "2026-12-08T16:19:58Z",
      "color": "#a6e3a1",
      "ref": "00M09A123456789"
    }
  ],
  "handles": {
    "me.alexcarvalho.printdeck": "streamdeck://plugins/message/me.alexcarvalho.printdeck/attention/open?ref={ref}&streamdeck=hidden"
  }
}
```

| Field | |
|---|---|
| `version` | `1`. Readers skip versions they don't know. |
| `source` | The source's ID, reverse-domain: a Stream Deck plugin's UUID, or an app's bundle ID such as `com.superlogical.rex`. |
| `name` | Short name for people. |
| `updated` | When the file was written, ISO 8601 UTC. |
| `expires` | Optional. After this, readers ignore the file. A source that runs all the time rewrites the file before then (the reference library: every minute, expiring after two), so a source that crashes drops off by itself. A source that leaves it out is trusted to remove its own file. |
| `items` | What needs attention now. An empty list (Lua writes it as `{}`) means nothing. |
| `handles` | Optional. URL templates by source ID: this source can open those sources' items. A plugin usually handles its own; Rex Deck handles Rex's. |

## Items

| Field | |
|---|---|
| `id` | Unique within the source; stays the same while the item lasts. |
| `level` | `needs-you` (waiting on the user: a question, an approval, a paused print), `failed`, `done` (finished, not looked at yet), or `info`. Readers skip levels they don't know. |
| `title` | What it is, short: a pane, a printer, a job. Plain text; readers may drop characters their font lacks. |
| `detail` | Optional. What happened, short. |
| `since` | Optional. When it started needing attention, ISO 8601. |
| `color` | Optional. `#rrggbb` for readers that colour items. |
| `ref` | Optional. What a handler needs to open it, such as a pane's ID. Defaults to `id`. |
| `open` | Optional. A URL that opens it, used when no source handles this source. |

The source decides when an item ends. A `done` item usually ends when the user has looked at it: the source saw the user open it, or opening it went through the source's handler.

## Reading

1. Read every `*.json` file in the folder. Skip files that aren't valid JSON, aren't version 1, or have expired.
2. Leave out the sources you show in your own way, usually yourself.
3. Order items by level (`needs-you`, `failed`, `done`, `info`), then oldest `since` first.
4. Watch the folder for changes, and read again every so often for expiries.

## Opening

To open an item, find a handler for its source: a `handles` entry for that source ID in any live file. Fill in `{ref}` (the item's `ref`, else its `id`), `{id}` and `{source}`, each URL-encoded, and open the URL with the system (`open` on macOS, `xdg-open`, `start`). Without a handler, open the item's own `open` URL. With neither, the item can't be opened from elsewhere; show it anyway.

For a Stream Deck plugin, the handler is its deep link with `streamdeck=hidden`, so Stream Deck stays in the background (Stream Deck 7.0+):

```
streamdeck://plugins/message/<plugin UUID>/attention/open?ref={ref}&streamdeck=hidden
```

On that message the plugin switches its Stream Deck+ to its own profile, which only it can do, and shows the item. Because the plugin made the switch, Stream Deck's "previous profile" leads back to where the user came from.

## What to show

Showing other sources' items is up to each reader. The two Stream Deck plugins that started this list them after their own in the alerts or Inbox key, show the source's name with each, and open them from there.

## Limits

- One computer, one user. Anything that user runs can write the folder; there's no authentication. Readers open only the URLs they find there, through the system's URL handler.
- Files are small and few; readers reread the whole folder on any change.
