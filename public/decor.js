// Décor animé de la partie et de la pause : paysage terrestre ou marin, selon l'heure, la météo et l'animal.
// Après une modification, augmenter CACHE dans sw.js.
window.Decor = (() => {
  "use strict";
  const STANDARD = { nom: "", emoji: "", fond: "#2f3d49", ruban: "#e6d3a3", mer: false, svg: "" };   // aucun animal
  const VEILLEURS = ["hibou", "chouette", "herisson", "mite", "moustique"];                         // ne dorment pas la nuit
  const animal = (k) => (window.ANIMAUX || {})[k] || STANDARD;

  const st = document.createElement("style");
  st.textContent = `
@keyframes cq{0%,100%{transform:rotate(-4deg)}50%{transform:rotate(7deg)}}
@keyframes cr{0%,100%{transform:scaleY(1)}50%{transform:scaleY(1.018)}}
@keyframes ct{0%,55%,100%{transform:rotate(0)}62%,78%{transform:rotate(-7deg)}86%,92%{transform:rotate(4deg)}}
@keyframes co{0%,40%,48%,100%{transform:rotate(0)}44%{transform:rotate(-13deg)}}
@keyframes cy{0%,46%,50%,78%,82%,100%{transform:scaleY(1)}48%,80%{transform:scaleY(.08)}}
@keyframes fl{0%,100%{transform:translateY(5px) rotate(-1.5deg)}50%{transform:translateY(-7px) rotate(1.5deg)}}
@keyframes na{0%,100%{transform:rotate(-12deg)}50%{transform:rotate(14deg)}}
@keyframes nb{0%,100%{transform:rotate(5deg)}50%{transform:rotate(-6deg)}}
@keyframes me{0%,100%{transform:scale(1,1)}45%{transform:scale(.92,1.06)}60%{transform:scale(1.04,.96)}}
@keyframes al{0%,100%{transform:skewX(-3.5deg)}50%{transform:skewX(4deg)}}
@keyframes bz{0%,100%{transform:rotate(-9deg)}50%{transform:rotate(9deg)}}
@keyframes pa{0%,100%{transform:scaleX(1)}50%{transform:scaleX(.72)}}
@keyframes tombe{from{transform:translateY(-50%)}to{transform:none}}
.averse{position:absolute; inset:0; overflow:hidden; pointer-events:none}
.averse svg{position:absolute; left:0; top:0; width:100%; height:auto; will-change:transform; animation:tombe 1s linear infinite; animation-play-state:running !important}
@keyframes br{0%,100%{transform:translateX(-22px)}50%{transform:translateX(22px)}}
@keyframes bu{0%{transform:translateY(0);opacity:0}15%{opacity:.8}85%{opacity:.7}to{transform:translateY(-128px);opacity:0}}
@keyframes ry{0%,100%{opacity:.09;transform:skewX(-2deg)}50%{opacity:.2;transform:skewX(3deg)}}
@keyframes bc{from{transform:translateX(420px)}to{transform:translateX(-90px)}}
@keyframes on{0%{transform:scale(.2);opacity:.9}100%{transform:scale(1.5);opacity:0}}
@keyframes sa{0%,100%{transform:translateY(0) scale(1)}15%{transform:translateY(4px) scale(1.05,.92)}45%{transform:translateY(-30px) scale(.97,1.05)}80%{transform:translateY(3px) scale(1.04,.95)}}
.bete .do{display:none}
.bete.dort .do{display:block}
.bete.dort .ey{display:none}
.saute{transform-box:fill-box; transform-origin:50% 100%; animation:sa .7s ease-out 1}`;
  document.head.appendChild(st);

  const mix = (a, b, t) => {
    const h = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)), x = h(a), y = h(b);
    return "#" + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, "0")).join("");
  };
  const al = (i, k) => { const v = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return v - Math.floor(v); };   // hasard fixe
  const suite = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join("");
  const f1 = (v) => v.toFixed(1);

  // Le dessin d'un animal. Les identifiants internes sont rendus uniques : le même animal peut être affiché deux fois.
  let num = 0;
  function dessin(k, dort){
    const n = ++num, a = animal(k);
    return `<g class="bete${dort && !VEILLEURS.includes(k) ? " dort" : ""}">${a.svg.replace(/(id="|url\(#)(k\d+)/g, `$1$2_${n}`)}</g>`;
  }
  const portrait = (k, dort) => animal(k).svg ? `<svg aria-hidden="true" viewBox="0 0 200 200">${dessin(k, dort)}</svg>` : "";

  function sapin(x, y, h){
    const w = h * 0.2; let d = `M${x} ${f1(y - h)}`;
    for (const t of [0.3, 0.55, 0.78, 1]) d += `L${f1(x + w * t)} ${f1(y - h + h * t)}L${f1(x + w * t * 0.55)} ${f1(y - h + h * t - 1)}`;
    d += `L${x} ${y}`;
    for (const t of [1, 0.78, 0.55, 0.3]) d += `L${f1(x - w * t * 0.55)} ${f1(y - h + h * t - 1)}L${f1(x - w * t)} ${f1(y - h + h * t)}`;
    return d + "Z";
  }
  function algue(x, y, h, k){
    let d = ""; const n = Math.round(h / 15), px = (t) => x + Math.sin(t * 5 + k) * h * 0.05;
    for (let i = 0; i < n; i++){
      const t = i / n, yy = y - h * t, xx = px(t), s = i % 2 ? 1 : -1, l = 22 * (1 - t * 0.5), u = px(t + 1 / n);
      d += `M${f1(xx)} ${f1(yy)}C${f1(xx + s * l * 0.4)} ${f1(yy - 4)} ${f1(xx + s * l)} ${f1(yy - 10)} ${f1(xx + s * l * 1.05)} ${f1(yy - 24)}C${f1(xx + s * l * 0.4)} ${f1(yy - 24)} ${f1(xx + s * 2)} ${f1(yy - 14)} ${f1(xx)} ${f1(yy)}Z`;
      d += `M${f1(xx - 2)} ${f1(yy + 3)}L${f1(u - 1.5)} ${f1(yy - h / n)}L${f1(u + 1.5)} ${f1(yy - h / n)}L${f1(xx + 2)} ${f1(yy + 3)}Z`;
    }
    return d;
  }
  // Pluie et neige : deux calques entiers qui glissent d'un bloc. C'est la carte graphique qui les déplace,
  // donc elles ne ralentissent pas le jeu (animer chaque goutte séparément le ralentissait).
  // Le motif se répète tous les 340 : le calque fait deux fois cette hauteur et descend de la moitié.
  // Sur un grand écran (cadre), le motif se répète aussi en largeur, et en hauteur s'il le faut.
  function averse(genre, nuit, sol, cadre){
    const [, y0, L, H] = cadre || [0, 0, 390, 340], nx = Math.ceil(L / 390), ny = Math.ceil(H / 340);
    const pl = genre === "pluie", coul = pl ? (nuit ? "#c5d0e6" : "#6b7f88") : "#fff";
    const calque = (n, k, dur) => {
      const m = suite(n, (i) => {
        const x = Math.round(al(i, 4 + k) * 390), y = Math.round(al(i, 5 + k) * 340), r = f1(1.2 + al(i, 8 + k) * 1.8);
        return suite(nx * ny * 2, (j) => { const X = x + 390 * (j % nx), v = y + 340 * Math.floor(j / nx); return pl ? `<path d="M${X} ${v}l-2 17"/>` : `<circle cx="${X}" cy="${v}" r="${r}"/>`; });
      });
      return `<svg aria-hidden="true" viewBox="0 0 ${f1(L)} ${680 * ny}" style="animation-duration:${dur * ny}s"><g ${pl ? `stroke="${coul}" stroke-width="1.6" stroke-linecap="round" opacity=".6"` : `fill="${coul}" opacity=".9"`}>${m}</g></svg>`;
    };
    return `<div class="averse" style="bottom:${cadre ? f1(sol ? (y0 + H - 290 + sol) / H * 100 : 0) + "%" : `calc(var(--l) / 390 * ${sol})`}">${pl ? calque(26, 0, .85) + calque(22, 20, 1.15) : calque(18, 0, 9) + calque(18, 20, 13)}</div>`;
  }
  const degrade = (id, stops) => `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">${stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join("")}</linearGradient>`;
  const etoiles = (n, x0, w, h) => `<g fill="#f3eeda">` + suite(n, (i) => `<circle cx="${Math.round(x0 + al(i, 1) * w)}" cy="${Math.round(8 + al(i, 2) * h)}" r="${f1(0.7 + al(i, 3))}"/>`) + "</g>";

  // Grand écran : cadre = [x, y, largeur, hauteur] de ce qu'on voit, en unités du dessin (le dessin de base va de 0 à 390).
  // Au-delà, le motif du paysage se répète, une fois sur deux en miroir pour que les collines se raccordent.
  function repete(o, id, motif){
    if (!o.cadre) return motif;
    const [x, , w] = o.cadre, n0 = Math.floor(x / 390), n1 = Math.floor((x + w) / 390 - 0.001);
    let s = "";
    for (let n = n0; n <= n1; n++) if (n) s += `<use href="#${id}" transform="translate(${n % 2 ? (n + 1) * 390 + .6 : n * 390 - .6} 0) scale(${n % 2 ? -1.003 : 1.003} 1)"/>`;
    return s ? `<defs><g id="${id}">${motif}</g></defs>${s}<use href="#${id}"/>` : motif;
  }
  // Le ciel et le sol au-delà du dessin de base
  const bords = (o, ciel, sol) => {
    if (!o.cadre) return "";
    const [x, y, w, h] = o.cadre.map((v) => Math.round(v)), r = (a, b, c) => b > a ? `<rect x="${x - 4}" y="${a}" width="${w + 8}" height="${b - a}" fill="${c}"/>` : "";
    return sol ? r(287, y + h + 4, sol) : r(y - 4, -59, ciel);
  };
  const large = (o) => o.cadre ? `x="${Math.round(o.cadre[0]) - 10}" width="${Math.round(o.cadre[2]) + 20}"` : `x="-10" width="410"`;

  // o : { animal, present, heure, meteo, pause, visible, haut, cadre }   visible = hauteur affichée, en unités du dessin
  // haut = hauteur prise par l'encoche du téléphone. Le bas du dessin est toujours à y = 290 ; le ciel monte plus ou moins haut.
  function scene(o){
    const a = animal(o.animal);
    return a.mer ? mer(o, a) : terre(o, a);
  }
  const toile = (o, x) => {
    if (o.cadre) return `<svg aria-hidden="true" viewBox="${o.cadre.map(f1).join(" ")}" preserveAspectRatio="none">${x}</svg>`;
    const y0 = o.pause ? -44 : -30;
    return `<svg aria-hidden="true" viewBox="0 ${y0} 390 ${290 - y0}" preserveAspectRatio="xMidYMax slice">${x}</svg>`;
  };

  function terre(o, a){
    const { heure, meteo, pause } = o, nuit = heure === "nuit";
    const H = {
      matin: { ciel: ["#eec9b4", "#f9ead3"], astre: "#fff6e2", p: [70, 178, 26], q: [62, 92, 24], encre: "#2e2623", loin: 0.34 },
      jour:  { ciel: ["#a9cbd6", "#e8f0e6"], astre: "#fffbe9", p: [186, 62, 22], q: [62, 62, 20], encre: "#22302f", loin: 0.36 },
      soir:  { ciel: ["#dd9872", "#f6d3a2"], astre: "#fdeac6", p: [150, 150, 34], q: [62, 74, 26], encre: "#33201a", loin: 0.4 },
      nuit:  { ciel: ["#121a33", "#3b4a75"], astre: "#f3eeda", p: [172, 66, 19], q: [50, 66, 19], encre: "#f1ede2", loin: 0.45 },
    }[heure];
    const gris = nuit ? "#2a3044" : "#b9c0c4";
    const couvert = { pluie: 0.6, neige: 0.45, brume: 0.5 }[meteo] || 0;
    const c0 = mix(H.ciel[0], gris, couvert), c1 = mix(H.ciel[1], gris, couvert * 0.7), blanc = meteo === "neige";
    const k1 = mix(c1, a.fond, H.loin), k2 = mix(c1, a.fond, 0.62), k3 = mix(c1, a.fond, 0.84);
    const sol = blanc ? mix(a.fond, "#f4f6f8", nuit ? 0.62 : 0.86) : a.fond;
    const [ax, ay, ar] = pause ? H.q : H.p, id = "g" + ++num, opA = couvert ? 0.35 : 1;
    let s = `<defs>${degrade(id, [[0, c0], [0.78, c1]])}</defs><rect ${large(o)} y="-60" height="350" fill="url(#${id})"/>` + bords(o, c0);
    if (nuit && !couvert) s += repete(o, id + "e", etoiles(26, 200, 186, 128));
    s += nuit ? `<path d="M176 44A20 20 0 1 0 192 78A17 17 0 0 1 176 44Z"${pause ? ' transform="translate(-122 0)"' : ""} fill="#f3eeda" opacity="${opA}"/>`
              : `<circle cx="${ax}" cy="${ay}" r="${ar}" fill="${H.astre}" opacity="${opA}"/>`;
    let m = "";                                                                    // le motif : nuages, collines, sapins
    if (meteo === "pluie" || blanc) m += `<g fill="#fff" opacity=".3" style="animation:br 26s ease-in-out infinite"><path d="M-10 100C10 78 44 84 54 96C70 78 108 84 112 104H-10Z"/><path d="M236 86C254 62 290 66 300 80C320 66 352 76 354 92H236Z"/></g>`;
    m += `<path d="M-1.5 176H0C50 140 96 150 146 172C206 198 262 136 320 146C352 150 376 164 390 172H391.5V290H-1.5Z" fill="${k1}"/>`
      + `<path d="${[28, 52, 84, 112, 318, 346, 372].map((x, i) => sapin(x, 214, 46 + al(i, 7) * 26)).join("")}M-4 212H0C70 184 130 206 200 214C270 222 330 192 390 206H394V290H-4Z" fill="${k2}"/>`;
    if (meteo === "brume") m += `<g fill="#fff" style="animation:br 18s ease-in-out infinite"><rect x="-40" y="150" width="300" height="20" rx="10" opacity=".34"/><rect x="120" y="178" width="330" height="24" rx="12" opacity=".4"/><rect x="-60" y="206" width="290" height="20" rx="10" opacity=".34"/></g>`;
    m += `<path d="${[[-4, 256, 150], [38, 262, 104], [392, 258, 168], [360, 266, 92]].map((t) => sapin(...t)).join("")}" fill="${k3}"/>`
      + `<path d="M-45 262H0C90 236 250 232 390 252H435V291H-45Z" fill="${sol}"/>`;
    if (blanc) m += `<path d="M-1.5 284H0C110 270 270 292 390 274H391.5V291H-1.5Z" fill="${a.fond}"/>`;
    s += repete(o, id + "m", m) + bords(o, "", a.fond);
    if (!pause) s += banderole(o);
    let boite = null;                                                              // place de l'animal, pour sa bulle
    if (o.present && !pause){
      const t = Math.min(196, Math.max(60, (o.visible - (o.haut || 0) - 58) / 0.945));   // plus petit si l'écran est court
      boite = [356 - t, 247 - t * 0.945, t];
      s += `<ellipse cx="${f1(356 - t / 2)}" cy="251" rx="${f1(t * 0.316)}" ry="6" opacity=".16"/>`
        + `<g data-saut><svg x="${f1(356 - t)}" y="${f1(247 - t * 0.945)}" width="${f1(t)}" height="${f1(t)}" viewBox="0 0 200 200" overflow="visible">${dessin(o.animal, nuit)}</svg></g>`;
    }
    return { html: toile(o, s) + (meteo === "pluie" || blanc ? averse(meteo, nuit, 0, o.cadre) : ""), encre: H.encre, ciel: c0, fond: a.fond, ruban: a.ruban, boite, k: pause ? 0 : hautBande(o) };
  }

  // La banderole rose du titre, derrière l'animal. k = distance entre le haut de l'écran et son milieu.
  const hautBande = (o) => Math.max(84, Math.min(134, (o.visible - (o.haut || 0)) * 0.42));
  function banderole(o){
    const k = hautBande(o), y = 290 - o.visible + (o.haut || 0) + k, h = k < 110 ? 34 : 40, t = k < 110 ? 23 : 27;
    const bx = o.cadre ? Math.round(o.cadre[0]) - 30 : -20, bl = o.cadre ? Math.round(o.cadre[2]) + 60 : 430;
    return `<g class="bande"><g transform="rotate(-4 195 ${f1(y)})"><rect x="${bx}" y="${f1(y - h / 2)}" width="${bl}" height="${h}" fill="#e6175d"/>`
      + `<text x="21" y="${f1(y + t * .37)}" font-size="${t}" letter-spacing=".3" fill="#fff" style="font-family:Anton,sans-serif">CHASSE AUX MOTS</text></g>`
      + `<g transform="translate(57.5 ${f1(y + h / 2 + (k < 110 ? 21 : 23.5))}) rotate(8)"><rect x="-37.5" y="${k < 110 ? -10 : -12}" width="75" height="${k < 110 ? 20 : 24}" fill="#191613"/>`      // collée sur le bord du bandeau
      + `<text x="-27.5" y="4.5" font-size="12.5" letter-spacing="1.4" font-weight="700" fill="#fff" style="font-family:'Space Grotesk',sans-serif">LE DÉFI</text></g></g>`;
  }

  const VAGUE = "M-40 108C-20 102 0 102 20 108S60 114 80 108S120 102 140 108S180 114 200 108S240 102 260 108S300 114 320 108S360 102 380 108S420 114 440 108";
  const BANC = [[0, 142, .8], [26, 134, .7], [30, 150, .85], [56, 141, .7], [62, 156, .6]];
  function mer(o, a){
    const { heure, meteo, pause } = o, nuit = heure === "nuit";
    const H = {
      matin: { ciel: ["#eec9b4", "#f9ead3"], astre: "#fff6e2", p: [262, 104, 24], eau: ["#a9cfc8", "#6fa5a9"], encre: "#24343a", podium: "#15323a" },
      jour:  { ciel: ["#a9cbd6", "#e8f0e6"], astre: "#fffbe9", p: pause ? [330, 58, 13] : [256, 40, 19], eau: ["#8fcfd2", "#468f9f"], encre: "#173a44", podium: "#15323a" },
      soir:  { ciel: ["#dd9872", "#f6d3a2"], astre: "#fdeac6", p: [236, 102, 30], eau: ["#c08f8a", "#7a6585"], encre: "#33201f", podium: "#fff3e8" },
      nuit:  { ciel: ["#121a33", "#3b4a75"], astre: "#f3eeda", p: [0, 0, 0], eau: ["#101d3c", "#274a72"], encre: "#f1ede2", podium: "#f1ede2" },
    }[heure];
    const couvert = meteo === "clair" ? 0 : meteo === "brume" ? 0.42 : 0.34, gris = nuit ? "#1c2a40" : "#a9bcc0", gc = nuit ? "#2a3044" : "#b9c0c4";
    const s0 = mix(H.ciel[0], gc, couvert), s1 = mix(H.ciel[1], gc, couvert * 0.7);
    const c0 = mix(H.eau[0], gris, couvert), c1 = mix(H.eau[1], gris, couvert * 0.7);
    const dy = pause ? -80 : 0, surf = 108 + dy;                                  // à la pause, la surface est plus haute
    const id = "g" + ++num, blanc = meteo === "neige", opA = couvert ? 0.35 : 1, [ax, ay, ar] = H.p;
    // le ciel (la pluie et la neige s'arrêtent à la surface : voir averse)
    let ciel = "";
    const etoile = nuit && !couvert ? etoiles(20, 190, 196, 84) : "";
    const astre = nuit ? `<path d="M250 24A19 19 0 1 0 266 56A16 16 0 0 1 250 24Z"${pause ? ' transform="translate(-14 24) scale(.94)"' : ""} fill="#f3eeda" opacity="${opA}"/>`
                 : `<circle cx="${ax}" cy="${ay}" r="${ar}" fill="${H.astre}" opacity="${opA}"/>`;
    ciel += `<path d="M300 112C314 92 330 84 344 88C356 78 372 80 390 92V112Z" fill="${mix(s1, a.fond, 0.4)}"/>`;
    if (meteo === "pluie" || blanc) ciel += `<g fill="${nuit ? "#4a5670" : "#eef1f1"}" opacity=".8" style="animation:br 26s ease-in-out infinite"><path d="M176 46C190 26 220 28 230 40C246 26 278 32 282 50H176Z"/><path d="M290 30C304 12 336 16 346 28C360 18 392 24 396 38H290Z"/></g>`;
    if (meteo === "brume") ciel += `<g fill="#fff" style="animation:br 18s ease-in-out infinite"><rect x="-40" y="62" width="280" height="20" rx="10" opacity=".45"/><rect x="150" y="80" width="300" height="22" rx="11" opacity=".55"/><rect x="180" y="44" width="220" height="16" rx="8" opacity=".35"/></g>`;
    const defs = `<defs>${degrade(id + "c", [[0, s0], [1, s1]])}${degrade(id + "e", [[0, c0], [0.62, c1], [1, mix(c1, a.fond, 0.45)]])}<clipPath id="${id}k"><rect x="0" y="-60" width="390" height="${surf + 62}"/></clipPath><clipPath id="${id}w"><rect x="0" y="-60" width="390" height="350"/></clipPath></defs>`
      + `<rect ${large(o)} y="-60" height="${surf + 64}" fill="url(#${id}c)"/>` + bords(o, s0)
      + repete(o, id + "s", `<g clip-path="url(#${id}k)"><g transform="translate(0 ${dy})">${etoile}</g></g>`)
      + `<g clip-path="url(#${id}k)"><g transform="translate(0 ${dy})">${astre}</g></g>`;
    let s = `<g clip-path="url(#${id}k)"><g transform="translate(0 ${dy})">${ciel}</g></g>`                 // le motif : nuages, eau, algues
      + `<rect x="${o.cadre ? 0 : -10}" y="${surf + 2}" width="${o.cadre ? 390 : 410}" height="${290 - surf}" fill="url(#${id}e)"/>`
      + `<g ${o.cadre ? `clip-path="url(#${id}w)"` : ""}><g transform="translate(0 ${dy})"><g style="animation:br 14s ease-in-out infinite"><path d="${VAGUE}V118H-40Z" fill="${c0}"/><path d="${VAGUE}" fill="none" stroke="#fff" stroke-width="2" opacity=".6"/></g>`;
    if (meteo === "pluie") s += suite(8, (i) => `<ellipse cx="${Math.round(al(i, 9) * 390)}" cy="109" rx="11" ry="2.6" fill="none" stroke="#fff" stroke-width="1.3" style="transform-box:fill-box;transform-origin:50% 50%;animation:on ${(0.9 + al(i, 5) * 0.7).toFixed(2)}s ease-out ${(-al(i, 6) * 1.5).toFixed(2)}s infinite"/>`);
    s += "</g></g>";
    if (!couvert){
      const h = surf + 8;
      s += `<g fill="${nuit ? "#a9c4ff" : "#fff"}"><path d="M150 ${h}H178L128 254H74Z" opacity=".14" style="animation:ry 9s ease-in-out infinite"/><path d="M214 ${h}H232L208 260H172Z" opacity=".14" style="animation:ry 7s ease-in-out -3s infinite"/><path d="M284 ${h}H322L336 250H268Z" opacity=".14" style="animation:ry 11s ease-in-out -5s infinite"/></g>`;
    }
    if (nuit) s += `<g fill="#a8f0dd" opacity=".75">` + suite(30, (i) => `<circle cx="${Math.round(al(i, 1) * 390)}" cy="${Math.round(122 + al(i, 2) * 130)}" r="${f1(0.7 + al(i, 3) * 1.3)}"/>`) + "</g>";
    const ondule = (d, c, t) => `<g style="transform-box:fill-box;transform-origin:50% 100%;animation:al ${t}s ease-in-out infinite"><path d="${d.map((v) => algue(...v)).join("")}" fill="${c}"/></g>`;
    const g2 = mix(c1, a.fond, 0.56), g3 = mix(c1, a.fond, 0.86);
    s += `<g fill="${mix(c1, a.fond, 0.5)}" opacity=".7" style="animation:bc 46s linear -14s infinite">${BANC.map(([x, y, k]) => `<path d="M0 0C6 -5 14 -5 19 0L25 -5V5L19 0C14 5 6 5 0 0Z" transform="translate(${x} ${y}) scale(${k})"/>`).join("")}</g>`
      + `<path d="M-1.5 206H0C34 170 66 176 96 200C140 232 190 214 236 202C290 188 322 158 390 176H391.5V290H-1.5Z" fill="${mix(c1, a.fond, 0.34)}"/>`
      + ondule([[64, 236, 92, 0], [104, 240, 70, 2], [338, 236, 96, 4]], g2, 8)
      + `<path d="M-4 236H0C60 218 116 232 180 238C250 244 320 226 390 222H394V290H-4Z" fill="${mix(c1, a.fond, 0.62)}"/>`
      + ondule([[14, 274, 150, 1], [44, 276, 96, 3]], g3, 7) + ondule([[380, 274, 138, 5], [354, 276, 74, 2]], g3, 9)
      + `<path d="M-45 268H0C80 250 250 246 390 262H435V291H-45Z" fill="${a.fond}"/>`;
    if (blanc) s += `<g transform="translate(0 ${dy})"><g style="animation:br 24s ease-in-out infinite"><path d="M196 102H262L256 112H202ZM316 100H372L368 112H322Z" fill="#f4f9fb"/><path d="M202 112H256L240 128L220 124ZM322 112H368L350 132L334 122Z" fill="#c8dfe6" opacity=".8"/></g></g>`;
    s = defs + repete(o, id + "m", s) + bords(o, "", a.fond);
    if (!pause) s += banderole(o);
    let boite = null;                                                              // place de l'animal, pour sa bulle
    if (o.present && !pause){
      const t = Math.min(150, Math.max(60, o.visible - (o.haut || 0) - 40));
      boite = [247 - t / 2, 264 - t, t];
      s += `<g data-saut><svg x="${f1(247 - t / 2)}" y="${f1(264 - t)}" width="${f1(t)}" height="${f1(t)}" viewBox="0 0 200 200" overflow="visible"><g style="animation:fl 6.5s ease-in-out infinite">${dessin(o.animal, nuit)}</g></svg></g>`;
    }
    s += `<g fill="none" stroke="#fff" stroke-width="1.2">` + suite(11, (i) => `<circle cx="${Math.round(130 + al(i, 1) * 235)}" cy="${Math.round(236 + al(i, 2) * 26)}" r="${f1(1.6 + al(i, 3) * 3)}" style="animation:bu ${f1(6 + al(i, 5) * 6)}s linear ${f1(-al(i, 6) * 11)}s infinite"/>`) + "</g>";
    return { html: toile(o, s) + (meteo === "pluie" || blanc ? averse(meteo, nuit, 290 - surf, o.cadre) : ""), encre: H.encre, ciel: s0, fond: a.fond, ruban: a.ruban, boite, k: pause ? 0 : hautBande(o) };
  }

  return { scene, portrait, animal, mix };
})();
