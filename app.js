/* =====================================================
   CONFIG
   ===================================================== */
const COUNTRY = "NL";                     // Apple store region (falls back to US)
const SCROLL_TO_IPOD_ON_MOBILE = false;   // true = jump down to the ipod after picking
const ROW_SIZE = 3;                       // albums per shelf

// img = path to the album PNG. appleId = the number at the end of the
// Apple Music album link (music.apple.com/.../album/brat/1739079974).
// If appleId is left out, the album is looked up by artist + title.
const ALBUMS = [
  { title: "Brat",                     artist: "Charli XCX",    img: "albums/1.png",                     appleId: 1739079974 },
  { title: "Sunburn",                  artist: "Dominic Fike",  img: "albums/2.png",                  appleId: 1694067269 },
  { title: "P4",                       artist: "PARTYNEXTDOOR", img: "albums/3.png",                       appleId: 1738702582 },
  { title: "After Hours",              artist: "The Weeknd",    img: "albums/4.png",              appleId: 1499378108 },
  { title: "Not Waving, But Drowning", artist: "Loyle Carner",  img: "albums/5.png",  appleId: 1455373538 },
  { title: "Dangerously in Love",      artist: "Beyoncé",       img: "albums/6.png",      appleId: 201274359  },
];

/* =====================================================
   SETUP
   ===================================================== */
const $ = (s) => document.querySelector(s);
const intro = $("#intro"), main = $("#main"), ipod = $("#ipod");
const scrTitle = $("#scrTitle"), scrArtist = $("#scrArtist");
const btnPlay = $("#btnPlay"), btnPause = $("#btnPause");
const btnNext = $("#btnNext"), btnPrev = $("#btnPrev");

const audio = new Audio();
audio.preload = "auto";
audio.setAttribute("playsinline", "");

let current = null;      // { album, tracks, i }
let token = 0;           // guards against fast album switching
let errorStreak = 0;
let unlocked = false;
const cache = new Map();

/* iOS/Safari only lets audio start after a tap. The first tap (the eq on the
   intro page) quietly "unlocks" this audio element so later plays work. */
const SILENT = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
function unlockAudio() {
  if (unlocked) return;
  unlocked = true;
  audio.src = SILENT;
  audio.play().catch(() => {});
}

/* =====================================================
   INTRO -> MAIN
   ===================================================== */
$("#enter").addEventListener("click", () => {
  unlockAudio();
  intro.classList.add("leaving");
  setTimeout(() => {
    intro.hidden = true;
    main.hidden = false;
    window.scrollTo(0, 0);
  }, 450);
});

/* =====================================================
   SHELVES
   ===================================================== */
const rows = $("#rows");
for (let r = 0; r < ALBUMS.length; r += ROW_SIZE) {
  const row = document.createElement("div");
  row.className = "shelf-row";
  const albums = document.createElement("div");
  albums.className = "albums";

  ALBUMS.slice(r, r + ROW_SIZE).forEach((album, k) => {
    const slot = document.createElement("div");
    slot.className = "slot";

    const cap = document.createElement("div");
    cap.className = "cap";
    cap.textContent = `${album.title}- ${album.artist}`;

    const num = document.createElement("span");
    num.className = "num";
    num.textContent = r + k + 1;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "album crop";
    const art = document.createElement("img");      // full PNG, so its shadow is never cut
    art.className = "album-img";
    art.src = album.img;
    art.alt = "";
    art.draggable = false;
    btn.append(art);
    btn.setAttribute("aria-label", `${album.title} by ${album.artist}`);

    btn.addEventListener("click", () => pick(album, btn));
    // warm up the track list so playback starts faster
    const warm = () => getTracks(album).catch(() => {});
    btn.addEventListener("pointerenter", warm);
    btn.addEventListener("touchstart", warm, { passive: true });

    slot.append(cap, num, btn);
    albums.append(slot);
  });

  const shelf = document.createElement("div");
  shelf.className = "shelf crop";
  shelf.setAttribute("aria-hidden", "true");

  row.append(albums, shelf);
  rows.append(row);
}

function markActive(btn) {
  document.querySelectorAll(".album.active").forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
  btn.classList.remove("hop");
  void btn.offsetWidth;               // restart the bounce animation
  btn.classList.add("hop");
}

/* =====================================================
   MUSIC SOURCE: Apple's iTunes Search API
   (free, no key, works from the browser, 30-second previews)
   ===================================================== */
/* JSONP = a <script> tag, so it works even when the browser blocks
   cross-origin fetch (e.g. when the page is opened straight from a file). */
let jsonpId = 0;
function jsonp(url, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const cb = `__itunes_${Date.now()}_${jsonpId++}`;
    const s = document.createElement("script");
    let t;
    const done = () => { clearTimeout(t); delete window[cb]; s.remove(); };
    t = setTimeout(() => { done(); reject(new Error("timeout")); }, timeout);
    window[cb] = (data) => { done(); resolve(data); };
    s.onerror = () => { done(); reject(new Error("blocked")); };
    s.src = `${url}&callback=${cb}`;
    document.head.append(s);
  });
}
async function itunes(path) {
  const url = `https://itunes.apple.com/${path}`;
  try {
    return await jsonp(url);
  } catch (e) {
    const res = await fetch(url);             // second try: normal fetch
    if (!res.ok) throw new Error("http " + res.status);
    return res.json();
  }
}

async function lookupTracks(id, country) {
  const data = await itunes(`lookup?id=${id}&entity=song&country=${country}`);
  return (data.results || [])
    .filter((x) => x.wrapperType === "track" && x.previewUrl)
    .sort((a, b) => (a.discNumber - b.discNumber) || (a.trackNumber - b.trackNumber))
    .map((x) => ({ name: x.trackName, url: x.previewUrl }));
}

async function findAlbumId(album, country) {
  const q = encodeURIComponent(`${album.artist} ${album.title}`);
  const data = await itunes(`search?term=${q}&entity=album&limit=10&country=${country}`);
  const t = album.title.toLowerCase();
  const results = data.results || [];
  const hit = results.find((a) => a.collectionName.toLowerCase().startsWith(t)) || results[0];
  return hit && hit.collectionId;
}

function getTracks(album) {
  if (cache.has(album)) return cache.get(album);
  const p = (async () => {
    let lastErr = null;
    for (const country of [COUNTRY, "US"]) {
      try {
        let list = album.appleId ? await lookupTracks(album.appleId, country) : [];
        if (!list.length) {                       // wrong/missing id -> search by name
          const id = await findAlbumId(album, country);
          if (id && id !== album.appleId) list = await lookupTracks(id, country);
        }
        if (list.length) return list;
      } catch (e) {
        lastErr = e;
        console.error(`[ipod] ${album.title} (${country}):`, e);
      }
    }
    throw lastErr || new Error("no previews");
  })();
  cache.set(album, p);
  p.catch(() => cache.delete(album));
  return p;
}

/* =====================================================
   PLAYER
   ===================================================== */
function setScreen(title, artist) {
  scrTitle.textContent = title;
  scrTitle.classList.toggle("long", title.length > 13);   // smaller text for long names
  scrArtist.textContent = artist;
}

async function pick(album, btn) {
  unlockAudio();
  const my = ++token;
  markActive(btn);
  setScreen(album.title, album.artist);       // the name on the ipod screen changes
  try {
    const tracks = await getTracks(album);
    if (my !== token) return;                 // she already picked another one
    current = { album, tracks, i: 0 };
    errorStreak = 0;
    playIndex(0);
    if (SCROLL_TO_IPOD_ON_MOBILE && matchMedia("(max-width: 899px)").matches) {
      ipod.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  } catch (e) {
    if (my !== token) return;
    audio.pause();
    current = null;
    console.error("[ipod] couldn't load", e);
    const msg = String((e && e.message) || e);
    setScreen("couldn't load", /timeout|blocked|fetch|network|http/i.test(msg) ? "check connection" : "no previews");
    sync();
  }
}

function playIndex(i) {
  const n = current.tracks.length;
  current.i = ((i % n) + n) % n;              // wraps: last song -> first song
  audio.src = current.tracks[current.i].url;
  audio.play().catch(() => sync());
  updateMedia();
}

function sync() {
  const playing = !!current && !audio.paused && !audio.ended;
  ipod.classList.toggle("playing", playing);  // eq shows only while playing
  btnPlay.classList.toggle("on", playing);
  btnPause.classList.toggle("on", !!current && !playing);
}

audio.addEventListener("playing", () => { errorStreak = 0; sync(); });
audio.addEventListener("pause", () => setTimeout(sync, 150));
audio.addEventListener("ended", () => { if (current) playIndex(current.i + 1); });
audio.addEventListener("error", () => {
  if (!current) return;
  if (++errorStreak >= current.tracks.length) { audio.pause(); return; }
  playIndex(current.i + 1);                   // skip a broken track
});

function nudge() {
  const el = $("#shelves");
  el.classList.remove("nudge");
  void el.offsetWidth;
  el.classList.add("nudge");
}

btnPlay.addEventListener("click", () => {
  if (!current) return nudge();
  audio.play().catch(() => {});
});
btnPause.addEventListener("click", () => audio.pause());
btnNext.addEventListener("click", () => (current ? playIndex(current.i + 1) : nudge()));
btnPrev.addEventListener("click", () => (current ? playIndex(current.i - 1) : nudge()));

/* lock-screen / headphone controls on phones */
function updateMedia() {
  if (!("mediaSession" in navigator) || !current) return;
  const { album, tracks, i } = current;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: tracks[i].name,
    artist: album.artist,
    album: album.title,
    artwork: [{ src: new URL(album.img, location.href).href, sizes: "736x736", type: "image/png" }],
  });
}
if ("mediaSession" in navigator) {
  const ms = navigator.mediaSession;
  const set = (a, fn) => { try { ms.setActionHandler(a, fn); } catch (e) {} };
  set("play", () => btnPlay.click());
  set("pause", () => btnPause.click());
  set("nexttrack", () => btnNext.click());
  set("previoustrack", () => btnPrev.click());
}
