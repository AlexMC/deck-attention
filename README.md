# deck-attention

A tiny local bus for "this needs you". Stream Deck plugins, and anything else on your Mac, publish what's waiting on you; every participating plugin shows all of it, whichever profile you're on, and pressing an item takes you to the plugin that owns it.

Stream Deck has no way for plugins to talk to each other, a plugin can only draw on its own keys, and it can only switch to its own profiles. So each source writes a small JSON file to a shared folder, each plugin shows the other sources' items in its own keys, and opening an item asks its owner, through a Stream Deck deep link, to switch to its profile and show it.

```mermaid
sequenceDiagram
  participant Rex as Rex (rex-attention.lua)
  participant Folder as deck-attention folder
  participant PD as Print Deck
  participant RD as Rex Deck
  Rex->>Folder: com.superlogical.rex.json: "dev · omp needs you"
  RD->>Folder: handles com.superlogical.rex
  Folder-->>PD: watched: one Rex item, opened via Rex Deck
  Note over PD: Alerts: 1 · REX · dev · omp
  PD->>RD: streamdeck://…/me.alexcarvalho.rexdeck/attention/open?ref=…&streamdeck=hidden
  RD->>RD: switch to Rex Deck+, focus the pane
```

The protocol is in [SPEC.md](SPEC.md): one file per source, a list of items with a level (`needs-you`, `failed`, `done`, `info`), an expiry so crashed sources drop off, and URL templates for opening items.

## Who speaks it

| Source | Publishes | Opens |
|---|---|---|
| Rex, through [`publishers/rex`](publishers/rex) | Panes blocked on you, failed, or finished and not looked at | |
| [Rex Deck](https://github.com/AlexMC/rex-deck) | | Rex's panes: switches to Rex Deck+ and focuses the pane |
| [Print Deck](https://github.com/AlexMC/print-deck) | Bambu printers that failed, paused, have an error, or finished | Its printers: switches to Print Deck+ and shows the printer |

Both decks list the other sources' items in their alerts.

## Rex

Rex's config file can't listen for events, so Rex publishes through a Lua script that runs with `rex do --all`. To keep it running in the background:

```sh
sh publishers/rex/install.sh              # a LaunchAgent; log in ~/Library/Logs/deck-attention-rex.log
sh publishers/rex/install.sh --uninstall
```

It publishes a pane when its program reports `blocked` (needs you), `error` (failed), or `done` (finished) through Rex's [Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status). A finished pane stays until you focus it in Rex. The first run counts everything already finished as seen, so only new work shows up; what it has seen is kept in `~/.local/state/deck-attention/rex-seen.json`.

## The library

For Node.js plugins (no dependencies):

```ts
import { AttentionBoard, AttentionPublisher, openItem } from "deck-attention";

// Publish your items, and offer to open them through your plugin's deep link.
const publisher = new AttentionPublisher("com.example.myplugin", "My Plugin", {
  handles: { "com.example.myplugin": "streamdeck://plugins/message/com.example.myplugin/attention/open?ref={ref}&streamdeck=hidden" }
});
publisher.publish([{ id: "job-7", level: "done", title: "Render", detail: "Finished in 4m" }]);

// Show everyone else's.
const board = new AttentionBoard({ exclude: ["com.example.myplugin"] });
board.subscribe(() => render(board.items)); // most urgent first, each with sourceName and openUrl
board.start();

// When the user picks one:
await openItem(board.items[0]);
```

Handle the deep link with `streamDeck.system.onDidReceiveDeepLink`: on `/attention/open`, switch to your profile with `streamDeck.profiles.switchToProfile` and show the item named by `ref`.

Install it from GitHub: `npm install github:AlexMC/deck-attention`.

## Develop

```sh
npm install
npm test
```

## License

MIT, see [LICENSE](LICENSE).
