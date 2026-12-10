// NDS page: boot the player's own DS ROM in EmulatorJS, with autosave and 9 save-state slots.
// F1-F9 saves to slot 1-9, Shift+F1-F9 loads that slot. States live in IndexedDB, per game.
(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pref = (k, v) => {
    try {
      if (v === undefined) return localStorage.getItem(k);
      localStorage.setItem(k, v);
    } catch { return null; }
  };

  const SLOTS = 9;
  const AUTO = 0;
  let rom = null;         // { name, bytes, key, label }
  let gm = null;          // EmulatorJS gameManager once the game runs
  let ready = false;      // true once resume (if any) is done, so autosave can't clobber it early
  let autosaveTimer = null;
  let busy = false;

  const status = (msg, kind = "") => { const el = $("#status"); el.className = "status " + kind; el.innerHTML = msg; };
  let toastTimer = null;
  function toast(msg, err = false) {
    const el = $("#toast");
    el.textContent = msg;
    el.className = "toast" + (err ? " err" : "");
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), 1800);
  }

  // ---------- storage (IndexedDB: states can be several MB) ----------
  let dbPromise = null;
  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open("lilpit-nds", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("states");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }
  async function tx(mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction("states", mode);
      const req = fn(t.objectStore("states"));
      t.oncomplete = () => resolve(req && req.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }
  // A save state only loads in the core that made it, so each state records its core and each core
  // keeps its own autosave. Loading another core's state silently fails, then the next autosave would
  // overwrite the good one. States from before this change have no core and use the old "#0" autosave key.
  const CORE_NAMES = { melonds: "melonDS", desmume2015: "DeSmuME" };
  const coreName = (c) => CORE_NAMES[c] || c;
  const curCore = () => $("#core").value;
  const LEGACY_AUTO = () => `${rom.key}#0`;
  const autoKey = (core) => `${rom.key}#auto-${core}`;
  const slotKey = (slot) => (slot === AUTO ? autoKey(curCore()) : `${rom.key}#${slot}`);
  const putState = (slot, state) => tx("readwrite", (s) => s.put({ state, time: Date.now(), core: curCore() }, slotKey(slot)));
  async function getState(slot) {
    const v = await tx("readonly", (s) => s.get(slotKey(slot)));
    if (v || slot !== AUTO) return v;
    const old = await tx("readonly", (s) => s.get(LEGACY_AUTO()));
    return old && (!old.core || old.core === curCore()) ? old : undefined;
  }
  // { [slot]: { time, core } } for this core's view, plus autosaves other cores made.
  async function slotInfo() {
    const keys = await tx("readonly", (s) => s.getAllKeys(IDBKeyRange.bound(`${rom.key}#`, `${rom.key}#\uffff`)));
    const info = {}, otherAutos = {};
    await Promise.all((keys || []).map(async (k) => {
      const v = await tx("readonly", (s) => s.get(k));
      if (!v) return;
      const tail = k.slice(k.lastIndexOf("#") + 1);
      const auto = /^auto-(.+)$/.exec(tail);
      if (auto) {
        if (auto[1] === curCore()) info[AUTO] = { time: v.time, core: auto[1] };
        else otherAutos[auto[1]] = v.time;
      } else if (tail === "0") {
        if (!info[AUTO] && (!v.core || v.core === curCore())) info[AUTO] = { time: v.time, core: v.core, legacy: true };
      } else {
        info[Number(tail)] = { time: v.time, core: v.core };
      }
    }));
    return { info, otherAutos };
  }

  // ---------- identify the game ----------
  // DS header: 12-byte title + 4-byte game code. Falls back to the file name for archives.
  function identify(name, bytes) {
    const ascii = (a, b) => String.fromCharCode(...bytes.subarray(a, b)).replace(/[^\x20-\x7e]/g, "").trim();
    if (/\.nds$/i.test(name) && bytes.length > 0x200) {
      const title = ascii(0, 12), code = ascii(12, 16);
      if (code.length === 4) return { key: `${code}-${title}-${bytes.length}`, label: title || code };
    }
    const base = name.replace(/\.[^.]+$/, "");
    return { key: `${base}-${bytes.length}`, label: base };
  }

  // ---------- setup ----------
  $("#core").value = pref("nds.core") || "melonds";
  $("#autosave-every").value = pref("nds.autosave") || "60";
  $("#resume").checked = pref("nds.resume") !== "0";
  $("#core").onchange = () => { pref("nds.core", $("#core").value); describeReady(); };
  $("#autosave-every").onchange = () => { pref("nds.autosave", $("#autosave-every").value); scheduleAutosave(); };
  $("#resume").onchange = () => pref("nds.resume", $("#resume").checked ? "1" : "0");

  const drop = $("#rom-drop"), input = $("#rom-file");
  input.addEventListener("change", () => input.files[0] && pick(input.files[0]));
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("drag"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("drag"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault(); drop.classList.remove("drag");
    if (e.dataTransfer.files[0]) pick(e.dataTransfer.files[0]);
  });

  let selection = 0;
  async function pick(file) {
    const mine = ++selection;
    rom = null;
    $("#start").disabled = true;
    $("#rom-name").textContent = file.name;
    if (!/\.(nds|zip|7z)$/i.test(file.name)) { status("Pick a .nds file (or a .zip / .7z with one inside).", "err"); return; }
    status("Reading…");
    let bytes;
    try { bytes = new Uint8Array(await file.arrayBuffer()); }
    catch { if (mine === selection) status("Couldn’t read that file. Choose it again.", "err"); return; }
    if (mine !== selection) return;
    rom = { name: file.name, bytes, ...identify(file.name, bytes) };
    $("#rom-name").textContent = `${file.name} (${(file.size / 1048576).toFixed(1)} MB)`;
    if (mine !== selection) return;
    await describeReady();
    if (mine !== selection) return;
    $("#start").disabled = false;
  }

  async function describeReady() {
    if (!rom) return;
    let auto = null, others = {};
    try { auto = await getState(AUTO); others = (await slotInfo()).otherAutos; } catch {}
    const other = Object.keys(others).sort((a, b) => others[b] - others[a])[0];
    let msg = `Ready: ${esc(rom.label)}.`;
    if (auto) msg += ` ${esc(coreName(curCore()))} autosave from ${esc(when(auto.time))} found.`;
    else if (other) msg += ` There's an autosave from ${esc(coreName(other))} (${esc(when(others[other]))}). Switch CORE to ${esc(coreName(other))} to resume it.`;
    status(msg + (auto ? " Press START to resume or START FRESH to skip it." : " Press START."), "ok");
    $("#start-fresh").hidden = !auto;
  }

  // Opened from a ROM saved on the Games tab (nds.html?local=<id>): load it from the browser library.
  const localId = new URLSearchParams(location.search).get("local");
  if (localId && window.Library) {
    window.Library.get(localId).then((rec) => {
      if (!rec) { status("That saved game isn't in this browser any more. Pick the .nds file below.", "err"); return; }
      document.title = `${rec.title} | ${window.SITE.name}`;
      $("#setup .panel h2").textContent = rec.title.toUpperCase();
      pick(new File([rec.rom], rec.fileName));
    }).catch(() => status("Couldn't open the saved game. Pick the .nds file below.", "err"));
  }

  function when(t) {
    const d = new Date(t), now = new Date();
    const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return d.toDateString() === now.toDateString() ? `today ${time}` : `${d.toLocaleDateString()} ${time}`;
  }

  // ---------- start ----------
  let skipResume = false;
  $("#start-fresh").onclick = () => { skipResume = true; $("#start").onclick(); };
  $("#start").onclick = () => {
    if (!rom) return;
    window.EJS_player = "#game";
    window.EJS_core = $("#core").value;
    window.EJS_gameName = "NDS-" + rom.key; // keeps in-game (battery) saves separate per game
    window.EJS_gameUrl = URL.createObjectURL(new Blob([rom.bytes], { type: "application/octet-stream" }));
    window.EJS_pathtodata = window.SITE.emulatorDataPath;
    window.EJS_startOnLoaded = true;
    window.EJS_color = "#ff2e88";
    // Flush the game's own battery save to browser storage every 30s too.
    window.EJS_defaultOptions = { "save-save-interval": "30" };
    window.EJS_onGameStart = onGameStart;

    $("#setup").hidden = true;
    $("#play").hidden = false;
    renderSlots();

    const s = document.createElement("script");
    s.src = window.SITE.emulatorDataPath + "loader.js";
    s.onerror = () => {
      $("#game").innerHTML = `<div class="empty">COULDN'T LOAD THE EMULATOR<br>CHECK YOUR CONNECTION, OR THE NETWORK MAY BLOCK cdn.emulatorjs.org</div>`;
    };
    document.body.appendChild(s);
    window.Counter.hit("nds");
  };

  function onGameStart() {
    gm = window.EJS_emulator && window.EJS_emulator.gameManager;
    if (!gm) return;
    // Let fast forward run as fast as the device allows (EmulatorJS caps it at 3x by default).
    try { gm.functions.setFastForwardRatio(0); } catch (e) { console.warn("Couldn't uncap fast forward", e); }
    const finish = () => { ready = true; scheduleAutosave(); };
    if (!$("#resume").checked || skipResume) return finish();
    getState(AUTO).then((auto) => {
      if (!auto) return finish();
      // Give the core a moment to settle before restoring.
      setTimeout(() => {
        try { gm.loadState(auto.state); toast("RESUMED AUTOSAVE"); }
        catch (e) { console.warn("Resume failed", e); toast("COULDN'T RESUME AUTOSAVE", true); }
        finish();
      }, 600);
    }).catch(finish);
  }

  // ---------- save / load ----------
  function capture() {
    if (!gm) throw new Error("Game isn't running yet");
    return gm.getState();
  }

  async function save(slot, quiet = false) {
    if (!gm || busy) return;
    busy = true;
    try {
      await putState(slot, capture());
      if (!quiet) toast(slot === AUTO ? "AUTOSAVED" : `SAVED SLOT ${slot}`);
      flash(slot);
      renderSlots();
    } catch (e) {
      console.warn("Save failed", e);
      if (!quiet) toast(e && e.name === "QuotaExceededError" ? "BROWSER STORAGE IS FULL" : "SAVE FAILED", true);
    } finally { busy = false; }
  }

  async function load(slot) {
    if (!gm) return;
    try {
      const v = await getState(slot);
      if (!v) { toast(slot === AUTO ? "NO AUTOSAVE YET" : `SLOT ${slot} IS EMPTY`, true); return; }
      if (v.core && v.core !== curCore()) {
        toast(`SLOT ${slot} IS FROM ${coreName(v.core).toUpperCase()}: SWITCH CORE TO LOAD IT`, true);
        return;
      }
      gm.loadState(v.state);
      ready = true;
      toast(slot === AUTO ? "LOADED AUTOSAVE" : `LOADED SLOT ${slot}`);
      flash(slot);
    } catch (e) {
      console.warn("Load failed", e);
      toast("LOAD FAILED", true);
    }
  }

  async function clearSlot(slot) {
    if (!confirm(`Delete ${slot === AUTO ? "the autosave" : "slot " + slot}?`)) return;
    try {
      await tx("readwrite", (s) => s.delete(slotKey(slot)));
      if (slot === AUTO) await tx("readwrite", (s) => s.delete(LEGACY_AUTO()));
    } catch {}
    renderSlots();
  }

  // ---------- autosave ----------
  function scheduleAutosave() {
    clearInterval(autosaveTimer);
    autosaveTimer = null;
    const secs = Number($("#autosave-every").value);
    if (!gm || !secs) return;
    autosaveTimer = setInterval(() => { if (ready) save(AUTO, true); }, secs * 1000);
  }
  // Also autosave when the tab is hidden or closed, so progress isn't lost between intervals.
  const autosaveNow = () => {
    if (gm && ready && Number($("#autosave-every").value)) save(AUTO, true);
  };
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") autosaveNow(); });
  window.addEventListener("pagehide", autosaveNow);

  // ---------- hotkeys ----------
  // Capture phase on window so the browser (F1 help, F5 reload, ...) and EmulatorJS never see them.
  function fSlot(e) {
    const m = /^F([1-9])$/.exec(e.key) || /^F([1-9])$/.exec(e.code);
    return m ? Number(m[1]) : 0;
  }
  window.addEventListener("keydown", (e) => {
    const slot = fSlot(e);
    if (!slot || !gm || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat) return;
    if (e.shiftKey) load(slot); else save(slot);
  }, true);
  window.addEventListener("keyup", (e) => {
    if (fSlot(e) && gm && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);

  // ---------- controls ----------
  // Fixed keyboard layout, sent straight to the core so old EmulatorJS control settings can't override it.
  // Uses physical key codes, so the numpad works with Num Lock on or off.
  // EmulatorJS input ids: 0 B, 1 Y, 2 Select, 3 Start, 4 Up, 5 Down, 6 Left, 7 Right, 8 A, 9 X, 10 L, 11 R, 27 fast forward.
  const KEYS = {
    KeyW: 4, KeyS: 5, KeyA: 6, KeyD: 7,
    KeyQ: 10, KeyE: 11,
    KeyZ: 2, KeyC: 3,
    Numpad4: 8, Numpad6: 0, Numpad8: 9, Numpad2: 1,
    Space: "ff", // fast forward while held
  };
  const held = new Set();
  function emuMenuOpen() {
    const ejs = window.EJS_emulator;
    if (!ejs) return false;
    if (ejs.settingsMenu && ejs.settingsMenu.style.display !== "none") return true;
    return typeof ejs.isPopupOpen === "function" && ejs.isPopupOpen();
  }
  function press(id, down) {
    if (id === "ff") return fastForward(down);
    try { gm.simulateInput(0, id, down ? 1 : 0); } catch (err) { console.warn("Input failed", err); }
  }

  // Fast forward is switched on directly rather than through EmulatorJS's input id 27, which
  // flips relative to its own menu setting. DS emulation leaves little spare CPU, so DeSmuME also
  // skips drawing frames while it's held to get more speed out of it.
  function fastForward(on) {
    const ejs = window.EJS_emulator;
    const keepOn = !on && ejs && ejs.isFastForward; // fast forward switched on in the emulator's own menu
    try {
      if (gm.functions && gm.functions.toggleFastForward) gm.functions.toggleFastForward(on || keepOn ? 1 : 0);
      else gm.simulateInput(0, 27, on ? 1 : 0);
    } catch (err) { console.warn("Fast forward failed", err); }
    if (window.EJS_core === "desmume2015") {
      // 9 (the most DeSmuME allows) measured about 40% faster than 3 in 3D-heavy scenes.
      try { gm.functions.setVariable("desmume_frameskip", on ? "9" : "0"); } catch {}
    }
    showSpeed(on);
  }

  // While fast forward is held, show the real speed reached (emulated frames per second vs the DS's ~60),
  // so it's clear whether the device has any spare power to go faster.
  let speedTimer = null;
  function frameCount() {
    try { return gm.functions.getFrameNum(); } catch { return null; }
  }
  function showSpeed(on) {
    const badge = $("#ff-badge");
    clearInterval(speedTimer);
    speedTimer = null;
    badge.hidden = !on;
    badge.textContent = "▶▶ FAST FORWARD";
    if (!on || frameCount() === null) return;
    let lastFrame = frameCount(), lastTime = performance.now();
    speedTimer = setInterval(() => {
      const frame = frameCount(), now = performance.now();
      const speed = (frame - lastFrame) / ((now - lastTime) / 1000) / 60;
      lastFrame = frame;
      lastTime = now;
      badge.textContent = `▶▶ FAST FORWARD ${speed.toFixed(1)}x` +
        (speed < 1.15 ? " · NO SPARE POWER ON THIS DEVICE" : "");
    }, 1000);
  }
  function onControlKey(e) {
    const id = KEYS[e.code];
    if (id === undefined || !gm || e.ctrlKey || e.altKey || e.metaKey) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName))) return;
    const down = e.type === "keydown";
    if (down && emuMenuOpen()) return; // let EmulatorJS menus (e.g. its control remapper) see the key
    e.preventDefault();
    e.stopImmediatePropagation();
    if (down) {
      if (e.repeat || held.has(e.code)) return;
      held.add(e.code);
    } else {
      if (!held.delete(e.code)) return;
    }
    press(id, down);
  }
  window.addEventListener("keydown", onControlKey, true);
  window.addEventListener("keyup", onControlKey, true);
  // Release everything if the window loses focus mid-press, so buttons and fast forward don't stick.
  const releaseAll = () => {
    if (!gm) return held.clear();
    held.forEach((code) => press(KEYS[code], false));
    held.clear();
  };
  window.addEventListener("blur", releaseAll);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") releaseAll(); });

  // ---------- slot panel ----------
  function flash(slot) {
    const el = document.querySelector(`.slot[data-slot="${slot}"]`);
    if (!el) return;
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 700);
  }

  async function renderSlots() {
    if (!rom) return;
    let info = {};
    try { info = (await slotInfo()).info; } catch {}
    const cell = (slot) => {
      const v = info[slot];
      const other = v && v.core && v.core !== curCore();
      const t = v && v.time;
      const name = slot === AUTO ? "AUTO" : `SLOT ${slot}`;
      const hint = slot === AUTO ? "" : `<kbd>F${slot}</kbd>`;
      return `<div class="slot${t ? " filled" : ""}" data-slot="${slot}">
        <div class="slot-name">${name}${hint}</div>
        <div class="slot-time">${t ? esc(when(t)) + (other ? ` &middot; ${esc(coreName(v.core))}` : "") : "empty"}</div>
        <div class="btn-row">
          ${slot === AUTO ? "" : `<button class="btn" type="button" data-act="save">SAVE</button>`}
          <button class="btn alt" type="button" data-act="load"${t && !other ? "" : " disabled"}${other ? ` title="Made with ${esc(coreName(v.core))}. Switch CORE to load it."` : ""}>LOAD</button>
          ${t ? `<button class="btn ghost" type="button" data-act="del" title="Delete">&times;</button>` : ""}
        </div>
      </div>`;
    };
    $("#slots").innerHTML = [AUTO, ...Array.from({ length: SLOTS }, (_, i) => i + 1)].map(cell).join("");
  }

  $("#slots").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    const slot = Number(btn.closest(".slot").dataset.slot);
    if (btn.dataset.act === "save") save(slot);
    else if (btn.dataset.act === "load") load(slot);
    else if (btn.dataset.act === "del") clearSlot(slot);
    // Hand keyboard focus back to the game so its controls keep working.
    const parent = window.EJS_emulator && window.EJS_emulator.elements && window.EJS_emulator.elements.parent;
    if (parent) parent.focus(); else btn.blur();
  });
})();
