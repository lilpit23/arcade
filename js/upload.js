// "+ ADD GAME": commits an uploaded game, its thumbnail and its data/games.json entry
// to the site's GitHub repo with the GitHub REST API, so the game stays for every visitor.
(function () {
  const S = window.SITE;
  const R = S.repo || {};
  const $ = (sel) => document.querySelector(sel);
  const TOKEN_KEY = "arcade.ghToken";
  const PENDING_KEY = "arcade.pending";
  const PENDING_TTL = 15 * 60 * 1000; // GitHub Pages usually rebuilds well within this
  const COLORS = ["#ff2e88", "#00e5ff", "#39ff14", "#ffe600", "#9b59b6", "#e67e22", "#e74c3c", "#2ecc71"];

  // ---------- storage ----------
  const get = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const set = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };
  const token = () => get(TOKEN_KEY) || "";

  function readPending() {
    let p;
    try { p = JSON.parse(get(PENDING_KEY)) || {}; } catch { p = {}; }
    const now = Date.now();
    p.added = (p.added || []).filter((e) => now - e.at < PENDING_TTL);
    p.removed = (p.removed || []).filter((e) => now - e.at < PENDING_TTL);
    return p;
  }
  const writePending = (p) => set(PENDING_KEY, JSON.stringify(p));

  // Shows games saved or removed from this browser until the rebuilt site includes the change.
  function mergePending(list) {
    const p = readPending();
    const removed = new Set(p.removed.map((e) => e.id));
    const out = list.filter((g) => !removed.has(g.id));
    for (const e of p.added) {
      if (!removed.has(e.game.id) && !out.some((g) => g.id === e.game.id)) out.push(e.game);
    }
    // Forget changes the live site already reflects.
    p.added = p.added.filter((e) => !list.some((g) => g.id === e.game.id));
    p.removed = p.removed.filter((e) => list.some((g) => g.id === e.id));
    writePending(p);
    return out;
  }

  // ---------- GitHub API ----------
  async function gh(path, opts = {}) {
    const r = await fetch(`https://api.github.com/repos/${R.owner}/${R.name}${path}`, {
      ...opts,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token()}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(opts.body ? { "Content-Type": "application/json" } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    if (r.status === 404 && opts.allow404) return null;
    if (!r.ok) {
      let msg = "";
      try { msg = (await r.json()).message || ""; } catch {}
      const err = new Error(
        r.status === 401 ? "GitHub didn't accept the token. Check it and try again."
        : r.status === 403 || r.status === 404 ? `The token can't write to ${R.owner}/${R.name}. It needs Contents: Read and write on this repo.`
        : `GitHub error ${r.status}${msg ? ": " + msg : ""}`);
      err.status = r.status;
      throw err;
    }
    return r.status === 204 ? null : r.json();
  }

  function toBase64(buf) {
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  const textToBase64 = (t) => toBase64(new TextEncoder().encode(t));
  const base64ToText = (b) => new TextDecoder().decode(Uint8Array.from(atob(b.replace(/\s/g, "")), (c) => c.charCodeAt(0)));

  async function blob(content64) {
    return (await gh("/git/blobs", { method: "POST", body: { content: content64, encoding: "base64" } })).sha;
  }

  // Reads the branch head and games.json, lets `change` edit both, and commits the result.
  // Retries once if someone else pushed in between.
  async function commit(message, change) {
    for (let attempt = 0; ; attempt++) {
      const ref = await gh(`/git/ref/heads/${encodeURIComponent(R.branch)}`);
      const head = ref.object.sha;
      const baseTree = (await gh(`/git/commits/${head}`)).tree.sha;
      const file = await gh(`/contents/data/games.json?ref=${head}`);
      const games = JSON.parse(base64ToText(file.content));
      const tree = await change(games, { head, baseTree });
      tree.push({ path: "data/games.json", mode: "100644", type: "blob",
        sha: await blob(textToBase64(JSON.stringify(games, null, 2) + "\n")) });
      const newTree = await gh("/git/trees", { method: "POST", body: { base_tree: baseTree, tree } });
      const c = await gh("/git/commits", { method: "POST", body: { message, tree: newTree.sha, parents: [head] } });
      try {
        await gh(`/git/refs/heads/${encodeURIComponent(R.branch)}`, { method: "PATCH", body: { sha: c.sha } });
        return games;
      } catch (e) {
        if (e.status === 422 && attempt === 0) continue;
        throw e;
      }
    }
  }

  // ---------- form ----------
  const form = $("#upload-panel");
  if (!form) return;
  const status = (msg, kind = "") => { $("#up-status").textContent = msg; $("#up-status").className = "up-status " + kind; };
  let gameFiles = []; // [{ path, file }], path relative to the game folder
  let entry = "";
  let thumbFile = null;
  let romFile = null; // a .gba / .nds ROM: saved in this browser (js/library.js), not the repo
  const GAME_HINT = $("#up-game-info").textContent;
  if (window.Library) $("#up-rom").accept = window.Library.accept;

  function showTokenState() {
    const has = !!token();
    $("#up-token-row").hidden = has || !!romFile; // ROMs are saved locally, so no token needed
    $("#up-token-saved").hidden = !has || !!romFile;
  }

  function toggle(open) {
    form.hidden = !open;
    $("#add-game-toggle").setAttribute("aria-expanded", String(open));
    if (open) { showTokenState(); $("#up-title").focus(); }
  }
  $("#add-game-toggle").onclick = () => toggle(form.hidden);
  $("#up-cancel").onclick = () => toggle(false);
  $("#up-forget").onclick = () => { set(TOKEN_KEY, null); showTokenState(); window.Arcade && window.Arcade.render(); };

  $("#up-file").onchange = (e) => {
    const f = e.target.files[0];
    if (!f) return;
    gameFiles = [{ path: "index.html", file: f }];
    entry = "index.html";
    $("#up-folder").value = "";
    $("#up-zip").value = "";
    $("#up-rom").value = "";
    romFile = null;
    showTokenState();
    $("#up-game-info").textContent = `${f.name} (${kb(f.size)})`;
  };

  // Shared by the folder and .zip pickers. `list` is [{ path, file }], path relative to the game folder.
  function setGameFiles(list, what) {
    gameFiles = list.filter((g) => g.path && !/(^|\/)(\.|__MACOSX\/)/.test(g.path));
    const html = gameFiles.map((g) => g.path).filter((p) => /\.html?$/i.test(p))
      .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
    entry = html.find((p) => /^index\.html?$/i.test(p)) || html[0] || "";
    $("#up-file").value = "";
    $("#up-folder").value = "";
    $("#up-zip").value = "";
    $("#up-rom").value = "";
    romFile = null;
    showTokenState();
    const total = gameFiles.reduce((n, g) => n + g.file.size, 0);
    $("#up-game-info").textContent = !gameFiles.length ? `That ${what} is empty.`
      : entry ? `${gameFiles.length} files (${kb(total)}), starts at ${entry}`
      : `That ${what} has no .html file to start the game from.`;
    if (!entry) gameFiles = [];
  }

  $("#up-folder").onchange = (e) => {
    const files = [...e.target.files];
    if (!files.length) return;
    // Drop the picked folder's own name from every path.
    setGameFiles(files.map((f) => ({ path: f.webkitRelativePath.split("/").slice(1).join("/"), file: f })), "folder");
  };

  $("#up-zip").onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    $("#up-game-info").textContent = `Unzipping ${f.name}...`;
    try {
      let list = (await unzip(f)).filter((g) => !/(^|\/)(\.|__MACOSX\/)/.test(g.path));
      // Many zips wrap everything in one folder: drop it, like the folder picker does.
      const tops = new Set(list.map((g) => g.path.split("/")[0]));
      if (tops.size === 1 && list.every((g) => g.path.includes("/"))) {
        list = list.map((g) => ({ ...g, path: g.path.split("/").slice(1).join("/") }));
      }
      setGameFiles(list, "zip");
    } catch (err) {
      gameFiles = []; entry = "";
      e.target.value = "";
      $("#up-game-info").textContent = `Couldn't open ${f.name}: ${err.message}`;
    }
  };

  // Minimal .zip reader: stored and deflated entries, using the browser's own DecompressionStream.
  async function unzip(file) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const dv = new DataView(buf.buffer);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("it isn't a .zip file");
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    if (p === 0xffffffff) throw new Error("zip64 files aren't supported");
    const out = [];
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("the zip is damaged");
      const flags = dv.getUint16(p + 8, true), method = dv.getUint16(p + 10, true);
      const size = dv.getUint32(p + 20, true);
      const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = new TextDecoder(flags & 0x800 ? "utf-8" : "latin1").decode(buf.subarray(p + 46, p + 46 + nameLen)).replace(/\\/g, "/");
      p += 46 + nameLen + extraLen + commentLen;
      if (name.endsWith("/")) continue;
      if (flags & 1) throw new Error("password-protected zips aren't supported");
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      const data = buf.subarray(start, start + size);
      let blob;
      if (method === 0) blob = new Blob([data]);
      else if (method === 8) blob = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).blob();
      else throw new Error(`${name} uses a compression type browsers can't open`);
      out.push({ path: name, file: blob });
    }
    return out;
  }

  $("#up-rom").onchange = (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const system = window.Library && window.Library.systemOf(f.name);
    if (!system) {
      e.target.value = "";
      return status(`Only ${window.Library ? window.Library.accept.replace(/,/g, ", ") : ".gba, .nds"} ROMs can be added.`, "err");
    }
    romFile = f;
    gameFiles = []; entry = "";
    $("#up-file").value = "";
    $("#up-folder").value = "";
    $("#up-zip").value = "";
    $("#up-game-info").textContent = `${f.name} (${kb(f.size)}), ${window.Library.SYSTEMS[system].name} ROM. Saved in this browser only, never uploaded.`;
    status("");
    showTokenState();
  };

  $("#up-thumb").onchange = (e) => {
    thumbFile = e.target.files[0] || null;
    const img = $("#up-thumb-preview");
    if (thumbFile) { img.src = URL.createObjectURL(thumbFile); img.hidden = false; } else img.hidden = true;
  };

  const kb = (n) => n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
  const slug = (t) => t.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "game";

  form.onsubmit = async (e) => {
    e.preventDefault();
    const title = $("#up-title").value.trim();
    if (!title) return status("Give the game a title.", "err");
    if (romFile) return saveRom(title);
    if (!gameFiles.length || !entry) return status("Pick an HTML file, a .zip, a game folder or a ROM.", "err");
    if (!thumbFile) return status("Pick a thumbnail image.", "err");
    const big = gameFiles.find((g) => g.file.size > 95 * 1048576);
    if (big) return status(`${big.path} is over GitHub's 100 MB file limit.`, "err");
    if (!token()) {
      const t = $("#up-token").value.trim();
      if (!t) return status("Paste a GitHub token so the game can be saved to the repo.", "err");
      set(TOKEN_KEY, t);
    }

    const btn = $("#up-save");
    btn.disabled = true;
    try {
      let game;
      await commit(`Add game: ${title}`, async (games, { head }) => {
        // Pick a folder name that isn't taken in games.json or in games/.
        const base = slug(title);
        let id = base;
        for (let n = 2; games.some((g) => g.id === id) || await gh(`/contents/games/${id}?ref=${head}`, { allow404: true }); n++) id = `${base}-${n}`;

        const tree = [];
        for (let i = 0; i < gameFiles.length; i++) {
          status(`Uploading ${i + 1} of ${gameFiles.length}: ${gameFiles[i].path}`);
          tree.push({ path: `games/${id}/${gameFiles[i].path}`, mode: "100644", type: "blob",
            sha: await blob(toBase64(await gameFiles[i].file.arrayBuffer())) });
        }
        status("Uploading thumbnail...");
        const ext = (thumbFile.name.match(/\.(png|jpe?g|gif|webp)$/i) || [, "png"])[1].toLowerCase();
        const thumb = `thumbs/${id}.${ext}`;
        tree.push({ path: thumb, mode: "100644", type: "blob", sha: await blob(toBase64(await thumbFile.arrayBuffer())) });

        game = {
          id, title,
          type: $("#up-type").value.trim().toLowerCase() || "game",
          description: $("#up-desc").value.trim(),
          path: `games/${id}/${entry}`,
          thumb,
          glyph: title.replace(/[^A-Za-z0-9]/g, "").slice(0, 4).toUpperCase() || "GAME",
          color: COLORS[games.length % COLORS.length],
          controls: $("#up-controls").value.trim(),
          tags: [],
          added: new Date().toISOString().slice(0, 10),
          uploaded: true,
        };
        games.push(game);
        status("Saving to the repo...");
        return tree;
      });

      const p = readPending();
      p.added.push({ at: Date.now(), game });
      writePending(p);
      if (window.Arcade) window.Arcade.setGames(mergePending(window.Arcade.games()));
      resetForm();
      status(`Saved "${title}". It'll be playable in about a minute, once GitHub Pages rebuilds.`, "ok");
    } catch (err) {
      if (err.status === 401) { set(TOKEN_KEY, null); showTokenState(); }
      status(err.message, "err");
    } finally {
      btn.disabled = false;
    }
  };

  function resetForm() {
    form.reset();
    gameFiles = []; entry = ""; thumbFile = null; romFile = null;
    $("#up-thumb-preview").hidden = true;
    $("#up-game-info").textContent = GAME_HINT;
    showTokenState();
  }

  // ROMs go to IndexedDB in this browser, not to GitHub.
  async function saveRom(title) {
    if (!thumbFile) return status("Pick a thumbnail image.", "err");
    const btn = $("#up-save");
    btn.disabled = true;
    status("Saving to this browser...");
    try {
      const system = window.Library.systemOf(romFile.name);
      const rec = {
        id: `local-${slug(title)}-${Date.now().toString(36)}`,
        title,
        system,
        type: $("#up-type").value.trim().toLowerCase() || system,
        description: $("#up-desc").value.trim(),
        controls: $("#up-controls").value.trim(),
        fileName: romFile.name,
        rom: new Blob([await romFile.arrayBuffer()], { type: "application/octet-stream" }),
        thumb: new Blob([await thumbFile.arrayBuffer()], { type: thumbFile.type || "image/png" }),
        added: new Date().toISOString().slice(0, 10),
      };
      await window.Library.put(rec);
      if (window.Arcade) window.Arcade.setGames([...window.Arcade.games(), window.Library.toGame(rec)]);
      resetForm();
      status(`Saved "${title}" in this browser. Press PLAY on its card.`, "ok");
    } catch (err) {
      status(err && err.name === "QuotaExceededError"
        ? "This browser is out of storage space. Remove some saved ROMs and try again."
        : "Couldn't save the ROM in this browser: " + (err && err.message || err), "err");
    } finally {
      btn.disabled = false;
    }
  }

  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-remove-local]");
    if (!b) return;
    const id = b.dataset.removeLocal;
    const g = window.Arcade && window.Arcade.games().find((x) => x.id === id);
    if (!g || !confirm(`Remove "${g.title}" from this browser? Your save states for it are kept.`)) return;
    try {
      await window.Library.remove(id);
      window.Arcade.setGames(window.Arcade.games().filter((x) => x.id !== id));
    } catch (err) {
      alert("Couldn't remove it: " + (err && err.message || err));
    }
  });

  // ---------- remove ----------
  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-remove]");
    if (!b) return;
    const id = b.dataset.remove;
    const g = window.Arcade && window.Arcade.games().find((x) => x.id === id);
    if (!g || !confirm(`Remove "${g.title}" from the arcade? This deletes its files from the repo.`)) return;
    b.disabled = true;
    b.textContent = "REMOVING...";
    try {
      await commit(`Remove game: ${g.title}`, async (games, { baseTree }) => {
        const i = games.findIndex((x) => x.id === id);
        const entryNow = games[i];
        if (i >= 0) games.splice(i, 1);
        const all = await gh(`/git/trees/${baseTree}?recursive=1`);
        const thumb = entryNow && entryNow.thumb;
        return all.tree
          .filter((t) => t.type === "blob" && (t.path.startsWith(`games/${id}/`) || (thumb && t.path === thumb)))
          .map((t) => ({ path: t.path, mode: t.mode, type: "blob", sha: null }));
      });
      const p = readPending();
      p.added = p.added.filter((x) => x.game.id !== id);
      p.removed.push({ at: Date.now(), id });
      writePending(p);
      window.Arcade.setGames(window.Arcade.games().filter((x) => x.id !== id));
    } catch (err) {
      alert(err.message);
      b.disabled = false;
      b.textContent = "REMOVE";
    }
  });

  window.Uploader = { mergePending, canEdit: () => !!token() };
})();
