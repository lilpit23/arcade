// Games saved in this browser only (ROMs). Each record keeps the ROM and its thumbnail as Blobs in IndexedDB.
// Record: { id, title, type, description, controls, system, fileName, rom: Blob, thumb: Blob, added }
(function () {
  // File extension -> system. Add more here to accept more ROM types in the upload form.
  const SYSTEMS = {
    gba: { name: "GBA", page: "emulator.html", color: "#7b52ff" },
    nds: { name: "NDS", page: "nds.html", color: "#00a8ff" },
  };

  let dbPromise = null;
  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open("lilpit-library", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("roms", { keyPath: "id" });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }
  async function tx(mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction("roms", mode);
      const req = fn(t.objectStore("roms"));
      t.oncomplete = () => resolve(req && req.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }

  const systemOf = (fileName) => SYSTEMS[(String(fileName).split(".").pop() || "").toLowerCase()] ? (String(fileName).split(".").pop() || "").toLowerCase() : "";

  window.Library = {
    SYSTEMS,
    systemOf,
    accept: Object.keys(SYSTEMS).map((e) => "." + e).join(","),
    list: () => tx("readonly", (s) => s.getAll()).then((r) => r || []),
    get: (id) => tx("readonly", (s) => s.get(id)),
    async put(rec) {
      // Ask the browser not to clear these when it's low on space.
      try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch {}
      return tx("readwrite", (s) => s.put(rec));
    },
    remove: (id) => tx("readwrite", (s) => s.delete(id)),
    // Card entry for the Games tab.
    toGame(rec) {
      const sys = SYSTEMS[rec.system] || {};
      return {
        id: rec.id,
        title: rec.title,
        type: rec.type || rec.system,
        description: rec.description || `${sys.name || ""} game saved in this browser.`,
        controls: rec.controls || "",
        path: `${sys.page}?local=${encodeURIComponent(rec.id)}`,
        direct: true,
        thumb: rec.thumb ? URL.createObjectURL(rec.thumb) : "",
        glyph: sys.name,
        color: sys.color,
        tags: [rec.system, "this device"],
        added: rec.added,
        local: true,
      };
    },
  };
})();
