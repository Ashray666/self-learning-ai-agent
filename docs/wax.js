// A block of wax that keeps what is pressed into it, drawn with WebGL. The block, the stylus and the shavings were
// modelled in Blender, which also worked out how the light goes through the wax (scripts/wax_scene.py and wax_bake.py).
// The words are live: each letter is pressed into a height map, and a correction heals the surface before the next words
// go in. To stay smooth, only the part of the wax that moves is worked out again, and only pixels near a letter look for it.

/* ---------- Shaders ---------- */
const HEAD = `#version 300 es
precision highp float; precision highp sampler2D;
`;
const FULL = HEAD + `out vec2 uv; void main() { uv = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.; gl_Position = vec4(uv * 2. - 1., 0., 1.); }`;

// Two blurs at once: a tight one in red and a wide one in green
const BLUR = HEAD + `in vec2 uv; out vec4 o; uniform sampler2D from; uniform vec2 dir, sigma; uniform bool first;
void main() {
  vec2 sum = vec2(0.), all = vec2(0.);
  for (int i = -9; i <= 9; i++) { float x = float(i) * 2. * sigma.y / 7.; vec2 w = exp(-x * x / (2. * sigma * sigma)), v = textureLod(from, uv + dir * x, 0.).rg; if (first) v = v.rr; sum += w * v; all += w; }
  o = vec4(sum / all, 0., 1.);
}`;

// The wax itself. Pressing is quick. Healing is slow, and it spreads
const PRESS = HEAD + `in vec2 uv; out vec4 o; uniform sampler2D was, words; uniform vec2 px; uniform float dt; uniform int rows; uniform vec4 row[18];
void main() {
  float shown = 0.; for (int i = 0; i < rows; i++) if (uv.y >= row[i].x && uv.y < row[i].y && uv.x >= row[i].z && uv.x < row[i].w) { shown = 1.; break; }
  vec2 w = textureLod(words, uv, 0.).rg * shown;
  float dent = smoothstep(.12, .86, w.r), bank = smoothstep(.02, .55, w.g) * (1. - dent), to = bank * .17 - dent, h = textureLod(was, uv, 0.).r;
  if (to > h + .002 && to < .2) {
    vec2 e = px * 3.; float near = (textureLod(was, uv + vec2(e.x, 0.), 0.).r + textureLod(was, uv - vec2(e.x, 0.), 0.).r + textureLod(was, uv + vec2(0., e.y), 0.).r + textureLod(was, uv - vec2(0., e.y), 0.).r) * .25;
    h = mix(h, near, min(.9, dt * 26.)); h += (to - h) * (1. - exp(-dt * 4.6));
  } else h += (to - h) * (1. - exp(-dt * 24.));
  o = vec4(h, 0., 0., 1.);
}`;

// What everything in the room needs to know about the light
const LIGHT = `
uniform vec3 eye, L, penA, penB, penBy; uniform float day, beam, beamAt, beamWide; uniform vec2 beamX;
const vec3 SUN = vec3(1., .88, .70) * 3.1, SKY = vec3(.60, .55, .66), BOX = vec3(2.2, .3, 1.55);
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
// A ray of light that comes through a slit: where it would land on the top of the block decides if a point is in it
float ray(vec3 p) {
  if (beam < .001) return 1.; vec3 q = p + L * ((BOX.y * 2. - p.y) / L.y); float edge = beamWide * .22;
  float a = smoothstep(beamWide + edge, beamWide - edge, abs(q.z - beamAt)) * smoothstep(beamX.x - .25, beamX.x + .1, q.x) * smoothstep(beamX.y + .25, beamX.y - .1, q.x);
  return mix(1., .045 + a * 1.4, beam);
}
// The lamp is near, so its light gets weaker across the block
float reach(vec3 p, float away) { vec3 l = L * away - p; return away * away * .92 / dot(l, l); }
// The stylus moves, so its shadow is worked out here: how close the way to the sun comes to it
float penShadow(vec3 p) {
  vec2 off = p.xz - penBy.xy; if (dot(off, off) > penBy.z) return 1.; // too far away to be in it
  vec3 ba = penB - penA, oa = p - penA; float baba = dot(ba, ba), bard = dot(ba, L), baoa = dot(ba, oa), rdoa = dot(L, oa), a = baba - bard * bard, y = clamp((baoa * 1. + bard * -rdoa) / max(a, 1e-4), 0., 1.);
  float t = max(0., dot(ba * y - oa, L)); vec3 q = p + L * t; y = clamp(dot(q - penA, ba) / baba, 0., 1.); float d = length(penA + ba * y - q), r = mix(.012, .050, smoothstep(0., .22, y)); r = mix(r, .085, smoothstep(.76, .97, y));
  return t <= 0. ? 1. : smoothstep(-.004, .012 + t * .07, d - r);
}
vec3 finish(vec3 c, vec2 at) {
  c = max(c, 0.) * 1.02; c = c * (1. + c * .16) / (1. + c * .62); // keeps the bright parts from burning out
  c = pow(c, vec3(1. / 2.2)); return c + (hash(at) - .5) / 150.;
}
`;
const PARTS_V = HEAD + `layout(location=0) in vec3 p; layout(location=1) in vec3 n; layout(location=2) in vec3 a; layout(location=3) in vec3 b; uniform mat4 view; uniform vec3 at; uniform mat3 turn; out vec3 P, N, lit, open;
void main() { P = at + turn * (p * 4.); N = turn * n; lit = a * a * 3.; open = b * b; gl_Position = view * vec4(P, 1.); }`;

const WAX_F = HEAD + `in vec3 P, N, lit, open; out vec4 o; uniform sampler2D wax, soft, skin; uniform vec2 px; uniform float deep; uniform vec4 glows[16]; uniform float glowOn; uniform bool words;
` + LIGHT + `
float lod; float at(vec2 uv) { return textureLod(wax, uv, lod).r; } // the detail level is chosen once, or the edges of the letters fray
vec2 slope(vec2 uv, float e) { return vec2(at(uv + vec2(px.x * e, 0.)) - at(uv - vec2(px.x * e, 0.)), at(uv + vec2(0., px.y * e)) - at(uv - vec2(0., px.y * e))) / (2. * e * px * BOX.xz * 2.); }
vec4 slopes(vec2 uv, float e) { vec4 a = vec4(textureLod(soft, uv + vec2(px.x * e, 0.), 0.).rg - textureLod(soft, uv - vec2(px.x * e, 0.), 0.).rg, textureLod(soft, uv + vec2(0., px.y * e), 0.).rg - textureLod(soft, uv - vec2(0., px.y * e), 0.).rg); return vec4(a.xz, a.yw) / (2. * e * px * BOX.xz * 2.).xyxy; }
vec3 wrap(vec3 d) { return max(vec3(0.), (d + vec3(.30, .14, .03)) / vec3(1.30, 1.14, 1.03)); }
void main() {
  vec3 V = normalize(eye - P), n = normalize(N), p = P, n0 = n, n1 = n, relief = vec3(1.); float top = words ? smoothstep(.93, .995, n.y) * step(BOX.y, P.y) : 0., h = 0., s = 1., pit = 1.;
  vec2 uv = p.xz / (BOX.xz * 2.) + .5, foot = fwidth(uv) / px; vec3 blade = texture(skin, words ? uv : p.xz * .7 + p.y).rgb; float cloud = mix(.45, blade.b, words ? 1. : .4);
  vec3 grain = vec3(blade.r - .5, 0., blade.g - .5) * .30 * top;
  if (top > .001) {
    vec3 n2 = n; bool close = abs(textureLod(wax, uv, 4.6).r) > .0015;
    if (close) {
      // Look down into the dents: walk along the line of sight until it meets the wax
      lod = max(0., log2(max(foot.x, foot.y)) - .75);
      vec2 step_ = -V.xz / V.y * deep / (BOX.xz * 2.); float t = -.2, prev = t, gap = 0.;
      for (int i = 0; i < 13; i++) { gap = -at(uv + step_ * t) - t; if (gap < 0.) break; prev = t; t += .1; }
      float down = t; if (gap < 0.) { float a = prev, b = t; for (int i = 0; i < 5; i++) { down = (a + b) * .5; if (-at(uv + step_ * down) - down < 0.) b = down; else a = down; } }
      uv += step_ * down * top; h = at(uv); p.xz = (uv - .5) * BOX.xz * 2.; p.y += h * deep;
      float e = max(2.4, exp2(lod) * .8); vec2 a = slope(uv, e) * deep * top; vec4 b = slopes(uv, max(e, 3.)) * deep * top;
      n0 = normalize(n + vec3(-a.x, 0., -a.y) - grain); n1 = normalize(n + vec3(-b.x, 0., -b.y) - grain * .5); n2 = normalize(n + vec3(-b.z, 0., -b.w) - grain * .3);
      // The shadow that each edge throws into the dent beside it
      vec2 way = L.xz / L.y * deep / (BOX.xz * 2.); float dark = 0.;
      for (int i = 1; i <= 10; i++) { float r = float(i) / 10. * 1.12; dark = max(dark, (at(uv + way * r) - h - r) / (.13 + r * .30)); }
      float tiny = smoothstep(.1, 1.2, lod); n0 = normalize(mix(n0, n1, tiny * .6));
      s = 1. - clamp(dark, 0., 1.) * top; pit = clamp(1. + (h * .75 + textureLod(soft, uv, 0.).g * .25) * .55 * top, .3, 1.);
    } else { n0 = normalize(n - grain); n1 = normalize(n - grain * .5); n2 = normalize(n - grain * .3); }
    // Blender knows how bright the flat wax is. This is how much brighter or darker the dents are. Light goes into wax and
    // comes out somewhere else, red furthest and blue hardly at all, so each colour gets its own softness
    vec3 d = wrap(vec3(dot(mix(n2, n0, .34), L), dot(mix(n1, n0, .55), L), dot(n0, L))), flat_ = wrap(vec3(dot(n, L))), leak = vec3(mix(.30, 1., s), mix(.09, 1., s), mix(.02, 1., s));
    relief = min(d / flat_ * leak, vec3(mix(2.4, 1.35, close ? smoothstep(.1, 1.2, lod) : 0.))) * mix(vec3(1.), vec3(.74, .55, .5), close ? smoothstep(.1, 1.2, lod) * smoothstep(.15, .7, -h) : 0.);
  } else if (words) { vec2 q = P.xz * 1.7 + P.y * vec2(1.3, 2.1); vec3 r = texture(skin, q).rgb; n0 = n1 = normalize(n + vec3(r.r - .5, r.g - .5, r.g - .5) * .16); relief = vec3(1. + (dot(n0, L) - dot(n, L)) * .9); }
  float pen = penShadow(p), beamed = ray(p) * day * reach(p, 5.4); vec3 sun = SUN * beamed;
  vec3 tint = mix(vec3(.80, .62, .50), vec3(1.10, 1.12, 1.35), cloud) * mix(vec3(.80, .52, .34), vec3(1.), pit * pit), c = tint * (lit * relief * beamed * mix(vec3(.34, .16, .10), vec3(1.), pen) + open * pit * mix(.05, 1., day) * mix(1., .62, beam));

  float thin = 1. - smoothstep(.02, .20, P.y); c += tint * vec3(.62, .235, .016) * thin * (.25 + .75 * beamed) * mix(.05, 1., day);

  // Words that light up from inside
  if (glowOn > .001 && top > .5) { float g = 0.; for (int i = 0; i < 16; i++) { vec4 r = glows[i]; if (r.z <= 0.) break; vec2 a = smoothstep(vec2(-.012, -.010), vec2(.004), uv - r.xy) * smoothstep(vec2(-.012, -.010), vec2(.004), r.zw - uv); g = max(g, a.x * a.y); } if (g > 0.) { float ink = smoothstep(.08, .7, -h), bright = beam * smoothstep(.5, 1.2, ray(p)); c += glowOn * g * (1. - bright) * (vec3(1.9, .92, .22) * smoothstep(.1, .95, -h) + vec3(.95, .24, .015) * smoothstep(0., .8, -textureLod(soft, uv, 0.).g) * .9); c = mix(c, vec3(1.15, .035, .0), glowOn * g * bright * ink * .92); } }

  n0 = normalize(mix(n0, n1, .35)); vec3 half_ = normalize(L + V); float nh = max(0., dot(n0, half_)), a2 = .0119, dd = nh * nh * (a2 - 1.) + 1., f = .04 + .96 * pow(1. - max(0., dot(V, n0)), 5.);
  c += sun * s * pen * max(0., dot(n0, L)) * a2 / (dd * dd) * .021 * (1. + f * 6.);
  float up = reflect(-V, n0).y; c += mix(vec3(.55, .25, .05), vec3(1., .95, .9), smoothstep(-.1, .8, up)) * f * mix(.03, .72, day) * mix(1., .3, beam) * pit;
  o = vec4(finish(c, gl_FragCoord.xy), 1.);
}`;

const BRONZE_F = HEAD + `in vec3 P, N, lit, open; out vec4 o; uniform sampler2D room, skin;
` + LIGHT + `
vec3 seen(vec3 d, float blur) { vec3 v = textureLod(room, vec2(.5 + atan(d.x, -d.z) / 6.2831853, acos(clamp(d.y, -1., 1.)) / 3.1415927), blur).rgb; v *= v; return v / max(vec3(.03), 1. - v); }
void main() {
  vec3 V = normalize(eye - P), n = normalize(N); vec2 worn = texture(skin, P.xz * .9 + P.y * .7).rg - .5; float old = texture(skin, P.zx * .55 + P.y).b; n = normalize(n + vec3(worn.x, worn.y, worn.x) * .12);
  vec3 R = reflect(-V, n), metal = mix(vec3(.60, .25, .07), vec3(1.05, .58, .19), smoothstep(.25, .7, old)); float f = pow(1. - max(0., dot(V, n)), 5.), beamed = ray(P) * day, low = smoothstep(.0, .22, P.y);
  vec3 F = mix(metal, vec3(1.), f), e = seen(R, .6 + (1. - old) * 2.), c = (e * .55 + e * e * .9) * F * mix(.025, 1., day) * mix(1., .22, beam) * mix(.55, 1., low);
  vec3 half_ = normalize(L + V); float nh = max(0., dot(n, half_)), a2 = .0045, dd = nh * nh * (a2 - 1.) + 1.;
  c += SUN * beamed * F * max(0., dot(n, L)) * (a2 / (dd * dd) * .06 + .07);
  o = vec4(finish(c * .82, gl_FragCoord.xy), 1.);
}`;

const FLOOR_V = HEAD + `uniform mat4 view; out vec3 P; void main() { P = vec3((vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.) * 60., 0.).xzy; gl_Position = view * vec4(P, 1.); }`;
const FLOOR_F = HEAD + `in vec3 P; out vec4 o; uniform vec3 paint; uniform sampler2D bySun, bySky, skin; uniform vec4 part; uniform vec2 lean;
` + LIGHT + `
void main() {
  vec2 uv = vec2((P.x - part.x) / part.z, (part.y + part.w + P.z) / part.w); vec3 a = texture(bySun, uv + lean * smoothstep(0., .5, length(max(abs(P.xz) - BOX.xz, 0.)))).rgb, b = texture(bySky, uv).rgb;
  if (uv.x < 0. || uv.y < 0. || uv.x > 1. || uv.y > 1.) { a = vec3(.8165); b = vec3(.8944); }
  vec3 plaster = texture(skin, P.xz * .13).rgb, close = texture(skin, P.zx * .47 + .3).rgb; float mottle = (plaster.b - .5) * .09 + (close.r - .5) * .10 + (close.g - .5) * .06;
  vec3 sun = SUN * day * ray(P) * L.y * mix(1., reach(P, 7.4), .62) * a * a * 1.5 * mix(vec3(.30, .26, .30), vec3(1.), penShadow(P)), c = paint * (1. + mottle) * (sun + SKY * b * b * 1.25 * mix(.02, .86, day) * mix(1., .24, beam));
  c *= mix(1., .80, smoothstep(6., 22., length(P.xz - eye.xz)));
  o = vec4(finish(c, gl_FragCoord.xy), 1.);
}`;

// Smooths the edges. The browser can do that too, but it takes twice as long on a laptop
const LAST = HEAD + `in vec2 uv; out vec4 o; uniform sampler2D from; uniform vec2 px, part; uniform bool plain;
vec4 get(vec2 p) { return textureLod(from, min(p * part, part - px * .5), 0.); }
float bright(vec3 c) { return dot(c, vec3(.299, .587, .114)); }
void main() {
  if (plain) { o = get(uv); return; }
  vec2 e = px / part; vec3 m = get(uv).rgb; float nw = bright(get(uv + e * vec2(-1., -1.)).rgb), ne = bright(get(uv + e * vec2(1., -1.)).rgb), sw = bright(get(uv + e * vec2(-1., 1.)).rgb), se = bright(get(uv + e).rgb), c = bright(m), lo = min(c, min(min(nw, ne), min(sw, se))), hi = max(c, max(max(nw, ne), max(sw, se)));
  if (hi - lo < .035) { o = vec4(m, 1.); return; }
  vec2 d = vec2(sw + se - nw - ne, nw + sw - ne - se); float less = max((nw + ne + sw + se) * .03125, .0078125); d = clamp(d / (min(abs(d.x), abs(d.y)) + less), -8., 8.) * e;
  vec3 a = .5 * (get(uv + d * (1. / 3. - .5)).rgb + get(uv + d * (2. / 3. - .5)).rgb), b = a * .5 + .25 * (get(uv - d * .5).rgb + get(uv + d * .5).rgb); float l = bright(b); o = vec4(l < lo || l > hi ? a : b, 1.);
}`;

/* ---------- Small helpers ---------- */
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), mix = (a, b, t) => a + (b - a) * t;
const sub = (a, b) => a.map((v, i) => v - b[i]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); };
const times = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
const PARTS = 18, SIZE = [4.4, 0.6, 3.1], FONT = (size) => `${size < 140 ? 600 : 650} ${size}px "Anek Latin", system-ui, sans-serif`;

/** Everything that Blender made */
export async function loadScene(base = "scene/") {
  // A connection can drop at any time, so each file gets a few chances before the page does without the wax
  const get = async (f, as, tries = 4) => {
    for (let i = 1; ; i++) try { const r = await fetch(base + f, i > 1 ? { cache: "reload" } : {}); if (!r.ok) throw new Error(`${f}: ${r.status}`); return await r[as](); } catch (e) { if (i === tries) throw e; await new Promise((r) => setTimeout(r, 250 * 2 ** i)); }
  };
  const picture = async (f) => createImageBitmap(await get(f, "blob"), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  const model = async () => { const data = await new Response(new Blob([await get("wax.mesh", "arrayBuffer")]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer(), n = new DataView(data).getUint32(0, true); return { ...JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, n))), data, from: 4 + n }; };
  const [m, bySun, bySky, room, skin] = await Promise.all([model(), ...["floor-sun.webp", "floor-sky.webp", "room.webp", "skin.webp"].map(picture)]); return { model: m, bySun, bySky, room, skin };
}

/** `small`: a phone gets a smaller height map */
export async function createWax(canvas, scene, small) {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: "high-performance" });
  if (!gl) throw new Error("no WebGL"); if (!gl.getExtension("EXT_color_buffer_float") && !gl.getExtension("EXT_color_buffer_half_float")) throw new Error("no float textures");
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); const later = gl.getExtension("KHR_parallel_shader_compile"), sharp = gl.getExtension("EXT_texture_filter_anisotropic");

  /* All the shaders compile at the same time, and the page stays free while they do */
  const program = (vs, fs) => { const p = gl.createProgram(), parts = [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].map(([type, src]) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s); return s; }); gl.linkProgram(p); return { p, parts, at: {} }; };
  const blur = program(FULL, BLUR), press = program(FULL, PRESS), waxed = program(PARTS_V, WAX_F), bronze = program(PARTS_V, BRONZE_F), floor = program(FLOOR_V, FLOOR_F), last = program(FULL, LAST);
  for (const q of [blur, press, waxed, bronze, floor, last]) {
    while (later && !gl.isContextLost() && !gl.getProgramParameter(q.p, later.COMPLETION_STATUS_KHR)) await new Promise((r) => setTimeout(r, 12));
    if (!gl.getProgramParameter(q.p, gl.LINK_STATUS)) throw new Error(q.parts.map((s) => gl.getShaderInfoLog(s)).join("") || gl.getProgramInfoLog(q.p) || "shaders");
    for (let i = 0; i < gl.getProgramParameter(q.p, gl.ACTIVE_UNIFORMS); i++) { const n = gl.getActiveUniform(q.p, i).name.replace("[0]", ""); q.at[n] = gl.getUniformLocation(q.p, n); }
  }

  /* ---------- What Blender made ---------- */
  const empty = gl.createVertexArray(), points = gl.createBuffer(), { data, from, parts } = scene.model; gl.bindBuffer(gl.ARRAY_BUFFER, points); gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(data, from), gl.STATIC_DRAW);
  const thing = ({ points: [at], faces: [first, count] }) => { const v = gl.createVertexArray(), f = gl.createBuffer(); gl.bindVertexArray(v); gl.bindBuffer(gl.ARRAY_BUFFER, points); [[3, gl.SHORT, 0], [3, gl.BYTE, 8], [3, gl.UNSIGNED_BYTE, 12], [3, gl.UNSIGNED_BYTE, 16]].forEach(([n, type, off], i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, type, true, 20, at + off); }); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, f); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint8Array(data, from + first, count * 2), gl.STATIC_DRAW); gl.bindVertexArray(null); return { v, count }; };
  const block = thing(parts.block), litter = thing(parts.litter), stylus = thing(parts.stylus);
  const look = (t, filter, wrapS, wrapT) => { gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapS); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrapT); };
  const picture = (image, wrapS = gl.CLAMP_TO_EDGE, wrapT = wrapS, fine = false) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image); gl.generateMipmap(gl.TEXTURE_2D); look(t, gl.LINEAR_MIPMAP_LINEAR, wrapS, wrapT); if (fine && sharp) gl.texParameterf(gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 4); return { t }; };
  const bySun = picture(scene.bySun), bySky = picture(scene.bySky), room = picture(scene.room, gl.REPEAT, gl.CLAMP_TO_EDGE), skin = picture(scene.skin, gl.MIRRORED_REPEAT, gl.MIRRORED_REPEAT, true);

  /* ---------- The height map ---------- */
  const TW = small ? 1280 : 2048, TH = Math.round(TW * SIZE[2] / SIZE[0]), HW = TW >> 1, HH = TH >> 1;
  const texture = (w, h, inner, mip) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, mip ? 7 : 1, inner, w, h); look(t, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR, gl.CLAMP_TO_EDGE, gl.CLAMP_TO_EDGE); const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); return { t, w, h, f }; };
  const words = texture(TW, TH, gl.R8), wordsA = texture(TW, TH, gl.RG16F), wordsB = texture(TW, TH, gl.RG16F), high = [texture(TW, TH, gl.R16F, true), texture(TW, TH, gl.R16F, true)], softA = texture(HW, HH, gl.RG16F), softB = texture(HW, HH, gl.RG16F);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("no float targets"); for (const t of high) { gl.bindTexture(gl.TEXTURE_2D, t.t); gl.generateMipmap(gl.TEXTURE_2D); }

  /* ---------- The words. A line is {text, x, y, w, h, size, middle}. x and w are parts of the block's width, y (its middle), h and size of its height ---------- */
  const pen = document.createElement("canvas"), ink = pen.getContext("2d", { willReadFrequently: true }), slots = Array.from({ length: PARTS }, () => ({ text: "", key: "", y0: 0, y1: 0, x0: 0, x1: 0, line: null, start: 0, font: 100, edges: [0], shown: 0, todo: null, until: 0 }));
  let owed = 0, now = 0, wipe = 0, after = null, flip = 0, nib = null; const fresh = new Set();
  const stir = (s, secs = 1.7) => { s.until = Math.max(s.until, now + secs); };
  const keyOf = (l) => `${l.x} ${l.y} ${l.w} ${l.h} ${l.size}`, meet = (a, b) => Math.abs(a.y - b.y) < (a.h + b.h) / 2 - 0.001 && a.x < b.x + b.w - 0.001 && b.x < a.x + a.w - 0.001;
  let ghosts = []; // where words used to be. The wax there still has to heal
  function draw(s, line) {
    if (s.line && keyOf(s.line) !== (line ? keyOf(line) : "")) ghosts.push({ x0: s.x0, x1: s.x1, y0: s.y0, y1: s.y1, until: now + 2.6 });
    s.text = line?.text ?? ""; if (!line) { s.edges = [0]; s.line = null; s.key = ""; return; } s.line = line; s.key = keyOf(line);
    const y0 = Math.max(0, Math.round((line.y - line.h / 2) * TH)), y1 = Math.min(TH, Math.round((line.y + line.h / 2) * TH)), x0 = Math.max(0, Math.round((line.x - 0.012) * TW)), x1 = Math.min(TW, Math.round((line.x + line.w + 0.012) * TW)), w = x1 - x0, h = y1 - y0; Object.assign(s, { y0, y1, x0, x1 });
    if (pen.width !== w || pen.height !== h) { pen.width = w; pen.height = h; } ink.fillStyle = "#000"; ink.fillRect(0, 0, w, h);
    let font = line.size * TH; ink.letterSpacing = `${(line.size < 0.1 ? font * 0.022 : 0).toFixed(1)}px`; const room = line.w * TW; ink.font = FONT(font); const wide = width(s.text); if (wide > room) { font *= room / wide; ink.font = FONT(font); }
    const start = line.middle ? (w - width(s.text)) / 2 : line.x * TW - x0; s.start = (x0 + start) / TW; s.font = font; ink.fillStyle = line.faint ? "#6a6a6a" : "#fff"; ink.textBaseline = "alphabetic"; ink.fillText(s.text, start, h / 2 + font * 0.31);
    s.edges = [0]; for (let i = 1; i <= s.text.length; i++) s.edges.push((x0 + start + width(s.text.slice(0, i))) / TW + 0.002);
    gl.bindTexture(gl.TEXTURE_2D, words.t); gl.texSubImage2D(gl.TEXTURE_2D, 0, x0, y0, gl.RED, gl.UNSIGNED_BYTE, pen); fresh.add(s);
  }
  const widths = new Map(), width = (text) => { const k = ink.font + ink.letterSpacing + text; let w = widths.get(k); if (w === undefined) { if (widths.size > 6000) widths.clear(); widths.set(k, w = ink.measureText(text).width); } return w; };
  const clear = () => { gl.disable(gl.SCISSOR_TEST); gl.bindFramebuffer(gl.FRAMEBUFFER, words.f); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); };
  /** Changes what the block says. Lines that stay the same aren't touched. `quick`: all at once */
  function write(lines, { quick = false, gap = 0.09, speed = 30 } = {}) {
    const moved = lines.some((l, i) => l && slots.some((s, j) => s.text && (i === j ? s.key !== keyOf(l) : meet(l, s.line) && !(lines[j] && keyOf(lines[j]) === s.key))));
    if (moved && !quick) { wipe = 0.42; after = () => write(lines, { gap, speed }); for (const s of slots) { s.todo = null; if (s.line) stir(s, 2.4); } return; }
    after = null; wipe = 0; if (moved) { clear(); for (const s of slots) { if (s.line) stir(s); draw(s, null); } } let n = 0;
    slots.forEach((s, i) => {
      const line = lines[i] || null; if ((line?.text ?? "") === (s.todo ? s.todo.line?.text ?? "" : s.text)) { if (quick && line) s.shown = s.edges.length; return; }
      if (quick) { if (s.line) stir(s); draw(s, line); s.shown = line ? s.edges.length : 0; s.todo = null; stir(s); return; }
      const heal = s.text && s.shown > 0 ? 0.55 : 0; if (heal) { s.shown = 0; stir(s, 2.4); } s.todo = { line, wait: heal + n++ * gap, heal, speed };
    });
  }
  /** The line that's being typed. Every letter goes in as its key goes down */
  function type(i, line) { const s = slots[i]; if (!s) return; s.todo = null; stir(s, 2.2); draw(s, line); s.shown = s.edges.length; if (line?.text) { stir(s, 2.2); nib = { u: s.edges.at(-1), v: line.y, at: now, how: "write" }; } }
  /** Puts a line in and shows only its first part, for when the scroll does the pressing */
  function put(i, line, part, heals) {
    const s = slots[i]; if (wipe > 0) return; if (s.text !== line.text || s.key !== keyOf(line)) { s.todo = null; if (s.line) stir(s, 2.4); draw(s, line); s.shown = 0; stir(s, 2.4); }
    const to = part >= 1 ? s.edges.length : Math.floor(clamp(part) * s.text.length); if (heals !== undefined) nib = { u: mix(s.start, s.start + 0.5, heals), v: line.y, at: now, how: "smooth" };
    if (s.todo || s.shown === to) return; if (heals === undefined) nib = { u: s.edges[Math.min(to, s.text.length)] || s.start, v: line.y, at: now, how: "write" }; s.shown = to; stir(s, 1.8);
  }
  /** Where some words are on the block, for the glow: [left, top, right, bottom] */
  function find(i, set) { const s = slots[i]; if (!s?.text) return []; const out = []; for (const m of s.text.matchAll(/[\p{L}\p{M}\p{N}+#]+/gu)) if (set.has(m[0].normalize("NFKC").toLowerCase())) out.push([m.index ? s.edges[m.index] : s.start, s.y0 / TH + 0.004, s.edges[m.index + m[0].length], s.y1 / TH - 0.004]); return out; }
  /** The whole of a line, for the glow */
  const all = (i) => { const s = slots[i]; return s.text ? [[s.start, s.y0 / TH + 0.004, s.edges.at(-1), s.y1 / TH - 0.004]] : []; };

  const bind = (i, t, at) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t.t); gl.uniform1i(at, i); gl.activeTexture(gl.TEXTURE0); };
  // box: the part of the picture to work out again, in pixels of the height map
  const pass = (prog, to, box, set) => { gl.useProgram(prog.p); gl.bindFramebuffer(gl.FRAMEBUFFER, to.f); gl.viewport(0, 0, to.w, to.h); const k = to.w / TW, x = Math.max(0, Math.floor(box[0] * k)), y = Math.max(0, Math.floor(box[1] * k)); gl.scissor(x, y, Math.max(1, Math.ceil(box[2] * k) - x), Math.max(1, Math.ceil(box[3] * k) - y)); set(prog.at); gl.bindVertexArray(empty); gl.drawArrays(gl.TRIANGLES, 0, 3); };
  const smear = (src, mid, to, sigma, box) => { const tall = [box[0], box[1] - 40, box[2], box[3] + 40]; pass(blur, mid, tall, (u) => { bind(0, src, u.from); gl.uniform2f(u.dir, 1 / mid.w, 0); gl.uniform2f(u.sigma, ...sigma); gl.uniform1i(u.first, 1); }); pass(blur, to, box, (u) => { bind(0, mid, u.from); gl.uniform2f(u.dir, 0, 1 / to.h); gl.uniform2f(u.sigma, ...sigma); gl.uniform1i(u.first, 0); }); };
  const around = (list, by) => list.reduce((b, s) => [Math.min(b[0], s.x0 - by), Math.min(b[1], s.y0 - by), Math.max(b[2], s.x1 + by), Math.max(b[3], s.y1 + by)], [9e9, 9e9, -9e9, -9e9]);
  function settle(dt) {
    if (wipe > 0) { wipe -= dt; if (wipe <= 0 && after) { clear(); for (const s of slots) { draw(s, null); s.shown = 0; } const go = after; after = null; go(); } }
    for (const s of slots) {
      const d = s.todo; if (!d) continue; d.wait -= dt; if (d.wait > 0) { if (d.heal && s.line && d.wait < d.heal) nib = { u: mix(s.start, Math.min(0.9, s.edges.at(-1)), 1 - d.wait / d.heal), v: s.line.y, at: now, how: "smooth" }; continue; }
      if (!d.on) { draw(s, d.line); d.on = true; d.t = 0; s.shown = 0; } d.t += dt; const to = Math.floor(d.t * d.speed); if (to >= s.text.length) { s.shown = s.edges.length; s.todo = null; } else s.shown = to; stir(s, 1.8);
      if (s.text) nib = { u: s.edges[Math.min(s.shown, s.text.length)] || s.start, v: s.line.y, at: now, how: "write" };
    }
    ghosts = ghosts.filter((g) => g.until > now); const moving = [...slots.filter((s) => s.until > now && s.x1), ...ghosts]; if (!moving.length) return false; gl.enable(gl.SCISSOR_TEST); gl.disable(gl.DEPTH_TEST);
    // Small letters need crisper edges
    const k = TW / 2304; if (fresh.size) { const f = Math.min(...[...fresh].map((s) => s.font)); smear(words, wordsA, wordsB, [Math.min(4.6 * k, f * 0.021), Math.min(13 * k, f * 0.075)], around([...fresh], 34)); fresh.clear(); }
    const box = around(moving, 36), rows = slots.filter((s) => s.text), list = new Float32Array(PARTS * 4); rows.forEach((s, i) => list.set([s.y0 / TH, s.y1 / TH, s.x0 / TW, wipe > 0 ? 0 : s.shown >= s.edges.length ? s.x1 / TW : s.shown ? s.edges[s.shown] : 0], i * 4));
    const was = high[flip], to = high[1 - flip]; flip = 1 - flip; pass(press, to, box, (u) => { bind(0, was, u.was); bind(1, wordsB, u.words); gl.uniform2f(u.px, 1 / TW, 1 / TH); gl.uniform1f(u.dt, dt); gl.uniform1i(u.rows, rows.length); gl.uniform4fv(u.row, list); });
    gl.bindTexture(gl.TEXTURE_2D, to.t); gl.generateMipmap(gl.TEXTURE_2D); smear(to, softA, softB, [3.2 * k, 9 * k], box); gl.disable(gl.SCISSOR_TEST); return true;
  }

  /* ---------- The stylus. It lies in front of the block until there's something to write ---------- */
  const REST = { at: [-2.55, 0.066, 2.30], way: [Math.cos(0.05), 0, -Math.sin(0.05)], roll: 0 }, hand = { at: [...REST.at], way: [...REST.way], roll: REST.roll, v: [0, 0, 0] }; let away = null, busyPen = 0;
  function movePen(dt, calm) {
    const live = nib && now - nib.at < (nib.how === "smooth" ? 0.12 : 0.75), k = 1 - Math.exp(-dt * (live ? 13 : 5)); let to = REST, lift = 0;
    if (live) { const x = (nib.u - 0.5) * SIZE[0], z = (nib.v - 0.5) * SIZE[2], up = nib.how === "smooth", bob = Math.sin(now * 31) * 0.018, way = unit(up ? [0.66, 0.44, 0.44] : [0.50, 0.74, 0.22]); to = up ? { at: [x + way[0] * 2.72, SIZE[1] + 0.012 + 2.72 * way[1], z + 2.72 * way[2]], way: way.map((v) => -v), roll: -0.25 } : { at: [x + 0.02, SIZE[1] - 0.03 + Math.max(0, bob), z + Math.sin(now * 23) * 0.035], way, roll: 0.9 }; }
    if (away) to = away; if (calm) { to = away || REST; } const far = Math.hypot(...sub(to.at, hand.at)); if (!live && !away) lift = Math.min(0.7, far * 0.35);
    const before = [...hand.at, ...hand.way]; hand.at = hand.at.map((v, i) => v + (to.at[i] + (i === 1 ? lift : 0) - v) * (calm ? 1 : k)); hand.way = unit(hand.way.map((v, i) => v + (to.way[i] - v) * (calm ? 1 : k * 0.9) + (far > 1.2 && i === 1 ? 0.02 : 0))); hand.roll += (to.roll - hand.roll) * k; busyPen = Math.max(...[...hand.at, ...hand.way].map((v, i) => Math.abs(v - before[i]))); return busyPen > 0.0004;
  }

  /* ---------- Where to stand. A shot says which part of the block should fill which part of the screen ---------- */
  let W = 1, H = 1, view = new Float32Array(16), cam = null;
  const basis = (c) => { const z = unit(sub(c.eye, c.look)), x = unit(cross([0, 1, 0], z)); return [x, cross(z, x), z]; };
  /** room: {x, y, w, h} in pixels. area: [left, far, right, near] as parts of the block. yaw and pitch in degrees */
  function frame({ room, area = [0, 0, 1, 1], yaw = 0, pitch = 50, lens = 26, whole = true, cover = false }) {
    const [w, t, d] = SIZE, a = yaw * Math.PI / 180, b = pitch * Math.PI / 180, dir = [Math.sin(a) * Math.cos(b), Math.sin(b), Math.cos(a) * Math.cos(b)], X = [area[0], area[2]].map((v) => (v - 0.5) * w), Z = [area[1], area[3]].map((v) => (v - 0.5) * d), look = [(X[0] + X[1]) / 2, whole ? t / 2 : t, (Z[0] + Z[1]) / 2];
    const pts = X.flatMap((x) => Z.flatMap((z) => (whole ? [0, t] : [t]).map((y) => [x, y, z]))), f = 1 / Math.tan(lens * Math.PI / 360), asp = W / H, bounds = (r) => { const c = { eye: look.map((v, i) => v + dir[i] * r), look }, [x, y, z] = basis(c); let box = [9e9, 9e9, -9e9, -9e9]; for (const p of pts) { const q = sub(p, c.eye), k = -dot(q, z); if (k < 0.05) return null; const u = f / asp * dot(q, x) / k, v = f * dot(q, y) / k; box = [Math.min(box[0], u), Math.min(box[1], v), Math.max(box[2], u), Math.max(box[3], v)]; } return box; };
    const rw = 2 * room.w / W, rh = 2 * room.h / H; let lo = 0.4, hi = 90; for (let i = 0; i < 34; i++) { const r = (lo + hi) / 2, q = bounds(r); if (!q || (cover ? q[2] - q[0] > rw && q[3] - q[1] > rh : q[2] - q[0] > rw || q[3] - q[1] > rh)) lo = r; else hi = r; }
    const q = bounds(hi); return { eye: look.map((v, i) => v + dir[i] * hi), look, lens, shift: [(room.x + room.w / 2) / W * 2 - 1 - (q[0] + q[2]) / 2, 1 - (room.y + room.h / 2) / H * 2 - (q[1] + q[3]) / 2] };
  }
  const between = (a, b, t) => ({ eye: a.eye.map((v, i) => mix(v, b.eye[i], t)), look: a.look.map((v, i) => mix(v, b.look[i], t)), lens: mix(a.lens, b.lens, t), shift: a.shift.map((v, i) => mix(v, b.shift[i], t)) });
  function stand(c) { cam = c; const [x, y, z] = basis(c), f = 1 / Math.tan(c.lens * Math.PI / 360), n = 0.1, far = 110, p = new Float32Array([f / (W / H), 0, 0, 0, 0, f, 0, 0, -c.shift[0], -c.shift[1], (far + n) / (n - far), -1, 0, 0, 2 * far * n / (n - far), 0]); view = times(p, new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, c.eye), -dot(y, c.eye), -dot(z, c.eye), 1])); }
  /** A CSS transform that lays an element of this size exactly on top of the block */
  function onTop(w, h) { const [sw, t, sd] = SIZE, col = (x, y, z, k) => [0, 1, 2, 3].map((r) => view[r] * x + view[4 + r] * y + view[8 + r] * z + view[12 + r] * k), px = ([x, y, , k]) => [(x + k) * W / 2, (k - y) * H / 2, 0, k]; return `matrix3d(${[...px(col(sw / w, 0, 0, 0)), ...px(col(0, 0, sd / h, 0)), 0, 0, 1, 0, ...px(col(-sw / 2, t, -sd / 2, 1))].map((v) => v.toFixed(6)).join()})`; }

  // The room is drawn on the side, at its own size, so that a slower computer can get fewer pixels without the page noticing
  let stage = null, depth = null, sum = null, SW = 0, SH = 0;
  function resize(w, h, dpr, quality = 1) {
    W = w; H = h; const pw = Math.max(1, Math.round(w * dpr)), ph = Math.max(1, Math.round(h * dpr)), sw = Math.max(1, Math.round(pw * quality)), sh = Math.max(1, Math.round(ph * quality)); if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    if (SW === sw && SH === sh) return; SW = sw; SH = sh; if (stage) { gl.deleteTexture(stage.t); gl.deleteFramebuffer(stage.f); gl.deleteRenderbuffer(depth); gl.deleteTexture(sum.t); gl.deleteFramebuffer(sum.f); }
    sum = texture(sw, sh, gl.RGBA16F); stage = texture(sw, sh, gl.RGBA8); depth = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, depth); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, sw, sh); gl.bindFramebuffer(gl.FRAMEBUFFER, stage.f); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
  }
  const NONE = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  /** light: {sun: [x, y, z], day, beam, at, wide, from, to}, with at, wide, from and to as parts of the block */
  const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r - 0.5; };
  /** part: how much of the full size to draw at, from 0 to 1. nth: 0 while things move. At rest it counts up, each picture is
      moved by less than a dot, and what shows is all of them together, so that no edge has steps */
  function render(light, { paint, lit = [], litOn = 0, part = 1, nth = 0 }) {
    const straight = view; if (nth) { view = view.slice(); const x = halton(nth, 2) * 2 / SW, y = halton(nth, 3) * 2 / SH; for (let c = 0; c < 4; c++) { view[c * 4] += x * view[c * 4 + 3]; view[c * 4 + 1] += y * view[c * 4 + 3]; } }
    const pw = Math.max(1, Math.round(SW * part)), ph = Math.max(1, Math.round(SH * part)); gl.bindFramebuffer(gl.FRAMEBUFFER, stage.f); gl.viewport(0, 0, pw, ph); gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE); const far = (0.12 + 0.88 * light.day) * (1 - 0.65 * light.beam); gl.clearColor(0.60 * far, 0.50 * far, 0.60 * far, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); const sun = unit(light.sun), [w, , d] = SIZE, tail = hand.at.map((v, i) => v + hand.way[i] * 2.72), fall = [hand.at, tail].flatMap((p) => [[p[0], p[2]], [p[0] - sun[0] / sun[1] * p[1], p[2] - sun[2] / sun[1] * p[1]]]), mid = [0, 1].map((i) => (Math.min(...fall.map((q) => q[i])) + Math.max(...fall.map((q) => q[i]))) / 2), near = [...mid, (Math.max(...fall.map((q) => Math.hypot(q[0] - mid[0], q[1] - mid[1]))) + 0.55) ** 2];
    const common = (u) => { gl.uniformMatrix4fv(u.view, false, view); gl.uniform3f(u.eye, ...cam.eye); gl.uniform3f(u.L, ...sun); gl.uniform1f(u.day, light.day); gl.uniform1f(u.beam, light.beam); gl.uniform1f(u.beamAt, (light.at - 0.5) * d); gl.uniform1f(u.beamWide, light.wide * d / 2); gl.uniform2f(u.beamX, (light.from - 0.5) * w, (light.to - 0.5) * w); gl.uniform3f(u.penA, ...hand.at); gl.uniform3f(u.penB, ...tail); gl.uniform3f(u.penBy, ...near); if (u.at) gl.uniform3f(u.at, 0, 0, 0); if (u.turn) gl.uniformMatrix3fv(u.turn, false, NONE); };
    const show = (t) => { gl.bindVertexArray(t.v); gl.drawElements(gl.TRIANGLES, t.count, gl.UNSIGNED_SHORT, 0); };
    // The stylus first: whatever is behind it doesn't have to be drawn
    gl.useProgram(bronze.p); common(bronze.at); const X = hand.way, Z0 = unit(cross(X, Math.abs(X[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0])), Y0 = cross(Z0, X), c = Math.cos(hand.roll), s = Math.sin(hand.roll), Y = Y0.map((v, i) => v * c + Z0[i] * s), Z = cross(X, Y); gl.uniform3f(bronze.at.at, ...hand.at); gl.uniformMatrix3fv(bronze.at.turn, false, new Float32Array([...X, ...Y, ...Z])); bind(0, room, bronze.at.room); bind(1, skin, bronze.at.skin); show(stylus);
    const u = waxed.at; gl.useProgram(waxed.p); common(u); bind(0, high[flip], u.wax); bind(1, softB, u.soft); bind(2, skin, u.skin); gl.uniform2f(u.px, 1 / TW, 1 / TH); gl.uniform1f(u.deep, 0.046); const g = new Float32Array(64); if (litOn > 0.001) lit.slice(0, 16).forEach((r, i) => g.set(r, i * 4)); gl.uniform4fv(u.glows, g); gl.uniform1f(u.glowOn, litOn); gl.uniform1i(u.words, 1); show(block); gl.uniform1i(u.words, 0); show(litter);
    gl.disable(gl.CULL_FACE); gl.useProgram(floor.p); common(floor.at); bind(0, bySun, floor.at.bySun); bind(1, bySky, floor.at.bySky); bind(2, skin, floor.at.skin); gl.uniform4f(floor.at.part, ...scene.model.floor); gl.uniform2f(floor.at.lean, (light.lean?.[0] ?? 0) / scene.model.floor[2], (light.lean?.[1] ?? 0) / scene.model.floor[3]); gl.uniform3f(floor.at.paint, ...paint); gl.bindVertexArray(empty); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.disable(gl.DEPTH_TEST);
    gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]); view = straight; gl.useProgram(last.p); gl.uniform2f(last.at.part, 1, 1);
    if (nth) { gl.bindFramebuffer(gl.FRAMEBUFFER, sum.f); gl.viewport(0, 0, SW, SH); bind(0, stage, last.at.from); gl.uniform1i(last.at.plain, 1); gl.uniform2f(last.at.px, 1 / SW, 1 / SH); gl.enable(gl.BLEND); gl.blendColor(0, 0, 0, 1 / nth); gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.disable(gl.BLEND); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height); bind(0, nth ? sum : stage, last.at.from); gl.uniform1i(last.at.plain, nth ? 1 : 0); gl.uniform2f(last.at.px, 1 / SW, 1 / SH); gl.uniform2f(last.at.part, pw / SW, ph / SH); gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  const lose = gl.getExtension("WEBGL_lose_context");
  return { write, type, put, find, all, frame, between, stand, onTop, resize, render, slots, gl, lose, get wiping() { return wipe > 0; }, set pen(v) { away = v; },
    /** Lets the wax and the stylus move. Returns false when nothing did */
    update(dt, calm) { now += dt; const busy = wipe > 0 || ghosts.length > 0 || slots.some((s) => s.todo || s.until > now), a = busy && (owed += dt) >= 0.03 && (settle(Math.min(owed, 0.05)), owed = 0, true), b = movePen(Math.min(dt, 0.05), calm); return a || b || busy; } };
}
