// Reproductor de fragmentos de 30 s de Deezer, en una barra fija abajo que no tapa la página.
// Busca el disco por artista y título desde el navegador (misma búsqueda que Bateas): sin claves y sin
// pasar por el servidor, así no suma memoria en Railway. Al cambiar de página guarda en qué tema y segundo
// iba (sessionStorage) y sigue desde ahí.
// Uso: <button data-listen data-artist="..." data-title="..." data-cover="...">▶ Escuchar</button>
(function () {
    if (window.__mpLoaded) return;
    window.__mpLoaded = true;

    const norm = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
        .replace(/\(.*?\)|\[.*?\]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
    // "MURPHY, Peter" -> "Peter Murphy"; "A / B" -> "A"; "X feat Y" -> "X"; "Sui Generis (4)" -> "Sui Generis"
    function cleanArtist(a) {
        a = String(a || "").split(/\s+(?:feat\.?|ft\.?|featuring)\s+/i)[0].split("/")[0].replace(/\(\d+\)/g, "").trim();
        const m = a.match(/^([^,]+),\s*([^,]+)$/);
        return m ? `${m[2]} ${m[1]}` : a;
    }
    const cleanTitle = t => String(t || "").replace(/\(.*?\)|\[.*?\]/g, "").trim();
    // Títulos a probar: entero ("Getz / Gilberto"), cada idioma de los bilingües de Discogs
    // ("Yo Robot = I Robot") y la primera parte de un doble ("Pubis Angelical / Yendo De La Cama...")
    const titleOptions = t => [...new Set([t, ...t.split(" = "), t.split(" = ")[0].split(" / ")[0]].map(x => x.trim()).filter(Boolean))];
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

    // Un disco equivocado es peor que ninguno: artista y título tienen que coincidir
    function matches(artist, title, album) {
        const a = norm(artist), t = norm(title), da = norm(album.artist?.name), dt = norm(album.title);
        if (!a || !t || !da || !dt) return false;
        return (a.includes(da) || da.includes(a)) && (t.includes(dt) || dt.includes(t));
    }

    // Deezer no permite pedidos directos desde otra web: se usa JSONP
    function jsonp(url) {
        return new Promise((resolve, reject) => {
            const cb = "dz" + Math.random().toString(36).slice(2);
            const s = document.createElement("script");
            const done = () => { window[cb] = () => {}; s.remove(); clearTimeout(timer); };
            const timer = setTimeout(() => { done(); reject(new Error("timeout")); }, 8000);
            window[cb] = data => { done(); resolve(data); };
            s.onerror = () => { done(); reject(new Error("network")); };
            s.src = `${url}${url.includes("?") ? "&" : "?"}output=jsonp&callback=${cb}`;
            document.head.append(s);
        });
    }

    async function fetchTracks(rawArtist, rawTitle) {
        const artist = cleanArtist(rawArtist), full = cleanTitle(rawTitle);
        let album = null;
        search:
        for (const title of titleOptions(full)) {
            for (const q of [`artist:"${artist}" album:"${title}"`, `${artist} ${title}`]) {
                const res = await jsonp(`https://api.deezer.com/search/album?limit=8&q=${encodeURIComponent(q)}`);
                if (res.error) throw new Error(res.error.message);
                album = (res.data || []).find(al => matches(artist, title, al));
                if (album) break search;
            }
        }
        if (!album) {
            // La búsqueda de temas encuentra álbumes que la de álbumes se pierde
            const title = full.split(" = ")[0];
            const res = await jsonp(`https://api.deezer.com/search?limit=15&q=${encodeURIComponent(artist + " " + title)}`);
            const track = (res.data || []).find(t => t.album && matches(artist, title, { ...t.album, artist: t.artist }));
            album = track ? track.album : null;
        }
        if (!album) return [];
        const res = await jsonp(`https://api.deezer.com/album/${album.id}/tracks?limit=60`);
        if (res.error) throw new Error(res.error.message);
        // Solo lo necesario, para guardarlo entre páginas
        return (res.data || []).map(t => ({ title: t.title, preview: t.preview, duration: t.duration }));
    }

    // ── Barra ──
    document.head.insertAdjacentHTML("beforeend", `<style>
        #mpBar { position:fixed; left:0; right:0; bottom:0; z-index:45; background:#1b1a17; color:#fff; box-shadow:0 -10px 30px rgba(0,0,0,.25); transform:translateY(110%); transition:transform .35s ease; }
        #mpBar.show { transform:none; }
        body.mp-on { padding-bottom:4.5rem; }
        body.mp-on #chatToggle { bottom:5.5rem; }
        body.mp-on #chatPanel { bottom:10.5rem; }
        #mpBar .prog { position:absolute; left:0; right:0; top:0; height:4px; background:rgba(255,255,255,.12); cursor:pointer; }
        #mpBar .prog span { display:block; height:100%; width:0; background:#fff; }
        #mpBar .row { max-width:72rem; margin:0 auto; padding:.6rem .9rem; display:flex; align-items:center; gap:.75rem; }
        #mpBar img { width:2.75rem; height:2.75rem; border-radius:.5rem; object-fit:cover; background:#333; flex-shrink:0; }
        #mpBar .txt { min-width:0; flex:1; }
        #mpBar .txt b { display:block; font-size:.85rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
        #mpBar .txt span { display:block; font-size:.75rem; color:rgba(255,255,255,.6); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
        #mpBar .btn { width:2.25rem; height:2.25rem; border-radius:999px; display:flex; align-items:center; justify-content:center; color:rgba(255,255,255,.8); font-size:.85rem; flex-shrink:0; }
        #mpBar .btn:hover { background:rgba(255,255,255,.1); color:#fff; }
        #mpBar .btn.main { width:2.6rem; height:2.6rem; background:#f9f3e8; color:#252320; }
        #mpBar .btn.main:hover { background:#fff; }
        #mpBar .hide-sm { display:none; }
        @media (min-width:640px) { #mpBar .hide-sm { display:flex; } }
        #mpList { position:absolute; right:.75rem; bottom:calc(100% + .5rem); width:min(24rem, calc(100vw - 1.5rem)); max-height:55vh; overflow-y:auto; background:#1b1a17; border-radius:1rem; padding:.4rem; box-shadow:0 20px 50px rgba(0,0,0,.4); display:none; }
        #mpList.open { display:block; }
        #mpList button { width:100%; display:grid; grid-template-columns:1.25rem 1fr auto; gap:.6rem; align-items:center; text-align:left; padding:.5rem .65rem; border-radius:.6rem; font-size:.85rem; color:#fff; }
        #mpList button:hover:not(:disabled) { background:rgba(255,255,255,.07); }
        #mpList button.on { background:rgba(255,255,255,.12); }
        #mpList button:disabled { opacity:.35; cursor:default; }
        #mpList .n { font-size:.7rem; color:rgba(255,255,255,.5); text-align:center; }
        #mpList .name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        #mpList .dur { font-size:.7rem; color:rgba(255,255,255,.5); }
        #mpList .foot { display:flex; justify-content:space-between; gap:1rem; padding:.6rem .65rem .3rem; font-size:.7rem; color:rgba(255,255,255,.5); }
        #mpList .foot a { color:#fff; font-weight:600; }
    </style>`);
    document.body.insertAdjacentHTML("beforeend", `
        <div id="mpBar" data-lenis-prevent aria-label="Reproductor">
            <div class="prog" id="mpProg" title="Adelantar"><span id="mpProgFill"></span></div>
            <div id="mpList"></div>
            <div class="row">
                <img id="mpCover" alt="">
                <div class="txt"><b id="mpTrack">—</b><span id="mpInfo"></span></div>
                <button class="btn hide-sm" id="mpPrev" aria-label="Anterior">⏮</button>
                <button class="btn main" id="mpPlay" aria-label="Reproducir">▶</button>
                <button class="btn" id="mpNext" aria-label="Siguiente">⏭</button>
                <button class="btn" id="mpListBtn" aria-label="Lista de temas">☰</button>
                <button class="btn" id="mpClose" aria-label="Cerrar reproductor">✕</button>
            </div>
        </div>`);

    const $ = id => document.getElementById(id);
    const KEY = "mp-state";
    const audio = new Audio();
    audio.preload = "metadata";
    let st = null;          // { artist, title, cover, tracks, index }
    let retried = false;

    const save = () => {
        if (!st) return sessionStorage.removeItem(KEY);
        sessionStorage.setItem(KEY, JSON.stringify({ ...st, time: audio.currentTime || 0, playing: !audio.paused }));
    };

    function renderBar() {
        const t = st.tracks[st.index];
        $("mpCover").src = st.cover || "";
        $("mpTrack").textContent = t ? t.title : "Buscando los temas…";
        $("mpInfo").textContent = `${st.title} · ${st.artist}`;
        $("mpPlay").textContent = audio.paused ? "▶" : "❚❚";
        $("mpPlay").setAttribute("aria-label", audio.paused ? "Reproducir" : "Pausar");
        renderList();
    }

    function renderList() {
        const yt = `https://www.youtube.com/results?search_query=${encodeURIComponent(cleanArtist(st.artist) + " " + cleanTitle(st.title).split(" = ")[0] + " full album")}`;
        $("mpList").innerHTML = st.tracks.map((t, i) => `
            <button class="${i === st.index ? "on" : ""}" data-track="${i}" ${t.preview ? "" : "disabled"}>
                <span class="n">${i === st.index && !audio.paused ? "♪" : i + 1}</span>
                <span class="name">${esc(t.title)}</span><span class="dur">${mmss(t.duration)}</span>
            </button>`).join("") +
            `<div class="foot"><span>Fragmentos de 30 s · Deezer</span><a href="${yt}" target="_blank" rel="noopener">Completo en YouTube ↗</a></div>`;
    }

    function show() { $("mpBar").classList.add("show"); document.body.classList.add("mp-on"); }

    function load(i, { autoplay = true, time = 0 } = {}) {
        st.index = i;
        retried = false;
        audio.src = st.tracks[i].preview;
        if (time) audio.addEventListener("loadedmetadata", () => { audio.currentTime = time; }, { once: true });
        if (autoplay) audio.play().catch(() => renderBar());
        renderBar();
        save();
    }

    const step = dir => {
        if (!st) return;
        const list = st.tracks.map((t, i) => i).filter(i => st.tracks[i].preview);
        const pos = list.indexOf(st.index) + dir;
        if (pos >= 0 && pos < list.length) load(list[pos]);
    };

    async function listen({ artist, title, cover }) {
        if (st && st.artist === artist && st.title === title && st.tracks.length) {   // el mismo disco: play/pausa
            audio.paused ? audio.play() : audio.pause();
            return;
        }
        audio.pause();
        st = { artist, title, cover, tracks: [], index: 0 };
        show();
        renderBar();
        try {
            const tracks = await fetchTracks(artist, title);
            if (!st || st.title !== title) return;                 // se eligió otro disco mientras buscaba
            st.tracks = tracks;
            const first = tracks.findIndex(t => t.preview);
            if (first < 0) throw new Error("sin fragmentos");
            load(first);
        } catch {
            if (!st || st.title !== title) return;
            $("mpTrack").textContent = "Deezer no tiene este disco";
            $("mpInfo").textContent = "Abrí ☰ para escucharlo completo en YouTube";
            renderList();
        }
    }

    function close() {
        audio.pause(); audio.removeAttribute("src"); audio.load();
        st = null; save();
        $("mpBar").classList.remove("show"); $("mpList").classList.remove("open");
        document.body.classList.remove("mp-on");
    }

    // ── Eventos ──
    let lastSave = 0;
    audio.ontimeupdate = () => {
        if (audio.duration) $("mpProgFill").style.width = `${(audio.currentTime / audio.duration) * 100}%`;
        if (Date.now() - lastSave > 1000) { lastSave = Date.now(); save(); }
    };
    audio.onplay = audio.onpause = () => { if (st) { renderBar(); save(); } };
    audio.onended = () => step(1);
    // Los links de Deezer vencen: si uno falla, se piden los temas de nuevo una vez
    audio.onerror = async () => {
        if (!st || retried || !st.tracks.length || !audio.getAttribute("src")) return;
        retried = true;
        try {
            const fresh = await fetchTracks(st.artist, st.title);
            if (st && fresh[st.index]?.preview) { st.tracks = fresh; audio.src = fresh[st.index].preview; audio.play().catch(() => {}); save(); }
        } catch {}
    };

    $("mpPlay").onclick = () => { if (st?.tracks.length) audio.paused ? audio.play() : audio.pause(); };
    $("mpPrev").onclick = () => step(-1);
    $("mpNext").onclick = () => step(1);
    $("mpClose").onclick = close;
    $("mpListBtn").onclick = () => $("mpList").classList.toggle("open");
    $("mpList").onclick = e => { const b = e.target.closest("[data-track]"); if (b) load(+b.dataset.track); };
    $("mpProg").onclick = e => {
        if (!audio.duration) return;
        const r = e.currentTarget.getBoundingClientRect();
        audio.currentTime = ((e.clientX - r.left) / r.width) * audio.duration;
    };
    document.addEventListener("click", e => {
        const b = e.target.closest("[data-listen]");
        if (b) { e.preventDefault(); listen({ artist: b.dataset.artist, title: b.dataset.title, cover: b.dataset.cover }); return; }
        if (!e.target.closest("#mpBar")) $("mpList").classList.remove("open");
    });
    window.addEventListener("pagehide", save);

    // ── Al entrar a otra página: seguir donde iba ──
    try {
        const saved = JSON.parse(sessionStorage.getItem(KEY) || "null");
        if (saved && saved.tracks?.length) {
            st = { artist: saved.artist, title: saved.title, cover: saved.cover, tracks: saved.tracks, index: saved.index };
            show();
            // Si el navegador no deja sonar sin un toque, queda en pausa listo para seguir
            load(saved.index, { autoplay: saved.playing, time: saved.time });
        }
    } catch { sessionStorage.removeItem(KEY); }
})();
