// ===== Site settings: edit these =====
window.SITE = {
  name: "LILPIT ARCADE",
  tagline: "Free & open-source games, right in your browser",

  // Play counter.
  //  "abacus" = global play counts shared by all visitors (free API, no signup)
  //  "local"  = counts only on this device (works offline, no outside requests)
  counter: "abacus",
  counterNamespace: "lilpit23-arcade", // change this if you fork the site, so counts don't mix
  counterBase: "https://abacus.jasoncameron.dev",

  // Where uploaded games are saved (the "+ ADD GAME" button on the Games tab).
  // Use the branch GitHub Pages deploys from.
  repo: { owner: "lilpit23", name: "arcade", branch: "main" },

  // Where EmulatorJS is loaded from
  emulatorDataPath: "https://cdn.emulatorjs.org/stable/data/",
};
