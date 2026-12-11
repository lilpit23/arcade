# LILPIT ARCADE

A retro-styled game site for GitHub Pages. It has open-source browser games, a bring-your-own-ROM emulator with a built-in ROM hack patcher, and a section for your own projects.

## Put it online
1. Push this repo to GitHub.
2. Go to **Settings → Pages**, set **Source** to "Deploy from a branch", and pick `main` and `/ (root)`.
3. After a minute it's live at `https://<username>.github.io/<repo>/`.
   If you name the repo `<username>.github.io`, it's served at `https://<username>.github.io/`.

## Settings
Edit `js/config.js` to change the site name, tagline and play counter:
- `counter: "abacus"` gives global play counts shared by every visitor, through the free [Abacus](https://abacus.jasoncameron.dev) API. If that API is down or blocked, the site falls back to counting on each device.
- `counter: "local"` counts plays per device only.

## Add a game
On the Games tab, press **+ ADD GAME**, give it a title, pick the game (a single `.html` file, a `.zip` of the game, or a folder with an `index.html`) and a thumbnail, then press **SAVE TO ARCADE**. The page commits the files to `games/<id>/`, the thumbnail to `thumbs/`, and an entry to `data/games.json`, so the game stays for every visitor. It's playable about a minute later, once GitHub Pages rebuilds.

Saving needs a GitHub fine-grained personal access token with **Contents: Read and write** on this repo. It's stored only in your browser. With a token saved, uploaded games show a **REMOVE** button that deletes them from the repo.

**ROMs (`.gba`, `.nds`)** picked with **PICK ROM** are saved in that browser only (IndexedDB), never uploaded, and need no token. Their cards say "Saved on this device only" and open the Retro Emulator (GBA) or the NDS tab with the ROM already loaded. To accept more ROM types, add them to `SYSTEMS` in `js/library.js`.

The repo and branch it commits to are set in `js/config.js` under `repo`. Use the branch GitHub Pages deploys from.

You can still add a game by hand: put its files in `games/<game-id>/` and add an entry to `data/games.json` with `id`, `title`, `type`, `description`, `path`, and optionally `thumb`, `glyph`, `color`, `controls`, `tags`, `license`, `source` and `added`.

## Add a project
1. Put a static site in `projects/<name>/`, or just link to something hosted elsewhere.
2. Add an entry to `data/projects.json` with `title`, `type`, `description`, `link`, and optionally `repo`, `tags`, `glyph`, `color` and `added`.

## ROM hacks
`data/hacks.json` lists hacks shown on the ROM HACKS tab. Players supply their own base ROM, and `emulator.html` applies IPS, UPS or BPS patches in the browser. An entry with a `patchUrl` loads the creator's version-pinned patch automatically. Use a direct patch file URL that allows browser requests and set `releaseUrl` to the official release page. Players can also select a patch file manually. Don't commit ROM files or patched ROMs to this repo.

## NDS emulator
`nds.html` (the NDS tab) plays the player's own `.nds` file with EmulatorJS (melonDS or DeSmuME). `F1`–`F9` save a state to slot 1–9 and `Shift`+`F1`–`F9` load it. It also autosaves on a timer you can change, and whenever the tab is hidden or closed, then offers to resume from that autosave next time. States are kept per game in the browser's IndexedDB.

## Limits
GitHub Pages allows files up to 100 MB and about 1 GB per site.

## Credits
| Software | License | Source |
|---|---|---|
| EmulatorJS (loaded from CDN) | GPL-3.0 | https://github.com/EmulatorJS/EmulatorJS |

For local development, run `python3 -m http.server 8000 --bind 127.0.0.1` from the repository root.
