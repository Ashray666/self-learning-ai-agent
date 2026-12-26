// The page: the agent's memory, what the visitor tells it, and where the scroll is. The wax itself is in wax.js.
import { createWax, loadScene } from "./wax.js";

const { LocalMemory, chat, tokenize, shouldStore } = globalThis.AgentMemory;
const $ = (id) => document.getElementById(id), make = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), mix = (a, b, t) => a + (b - a) * t, ease = (t) => t * t * (3 - 2 * t), ramp = (v, a, b) => ease(clamp((v - a) / (b - a)));
const calm = matchMedia("(prefers-reduced-motion: reduce)"), touch = matchMedia("(pointer: coarse)"), wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- The memory: the same code as the Python agent, kept in the browser ---------- */
const USER = "you", KEY = "self-learning-ai-agent.demo";
const SAMPLES = ["My name is Meera", "I live in Delhi", "I prefer tea over coffee", "I use VS Code on Linux", "My goal is running a half marathon", "I study computer science", "Remember that my sister lives in Pune"];
const memory = new LocalMemory({ load() { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } }, save(records) { try { localStorage.setItem(KEY, JSON.stringify(records)); } catch { /* it lasts as long as the page */ } } });
if (!Array.isArray(memory.records)) memory.records = [];
memory.records = memory.records.filter((r) => typeof r?.memory === "string" && shouldStore(r.memory)); // an earlier version also saved some questions
const returning = memory.records.length > 0, seed = () => { memory.records = []; for (const s of SAMPLES) memory.add(s, USER); }; if (!returning) seed();

/* ---------- What the wax says in each part of the page ---------- */
const ROWS = 9, TOP = 0.055, PITCH = (1 - 2 * TOP) / ROWS, row = (text, i) => ({ text, x: 0.06, w: 0.79, y: TOP + (i + 0.5) * PITCH, h: PITCH, size: 0.0705 }), big = (text, y) => ({ text, x: 0.06, w: 0.88, y, h: 0.24, size: 0.155 });
let pinned = null; // a memory that was found but had scrolled off the block
/** The newest memories that fit, with one row left to write in */
function shown() { const all = memory.getAll(USER), last = all.slice(-(ROWS - 1)); if (pinned && !last.some((r) => r.id === pinned) && all.some((r) => r.id === pinned)) last[0] = all.find((r) => r.id === pinned); return last; }
const TOLD = SAMPLES.map((s) => (s === "I live in Delhi" ? "I live in London" : s));
const NAME = { text: "Ashray Kiran", x: 0.05, w: 0.90, y: 0.48, h: 0.5, size: 0.30, middle: true };

let wax = null, scene = "open", shownRows = [];
const plate = $("plate");
function label(items) { plate.replaceChildren(...items.map(({ y, h, node, end }) => { const li = make("li"); li.style.top = `${(y - h / 2) * 100}%`; li.style.height = `${h * 100}%`; if (end !== undefined) li.style.right = `${end}%`; li.append(...node); return li; })); }
/** Puts the visitor's memories on the wax and on the list that lies on it */
function lay(quick, scores = new Map()) {
  shownRows = shown(); if (scene === "open") wax?.write(shownRows.map((r, i) => row(r.memory, i)), { quick });
  label(shownRows.map((r, i) => { const b = make("button", "Forget"); b.type = "button"; b.setAttribute("aria-label", `Forget: ${r.memory}`); b.onclick = () => (touch.matches ? pick(r, i) : forget(r.id)); const s = scores.get(r.id); return { ...row("", i), node: [make("span", r.memory, "sr"), ...(s ? [make("b", s.toFixed(2))] : []), ...(s ? [] : [b])] }; }));
}
/** Fingers are too big for the lines on a phone, so there a line is chosen first, and then there's a proper button */
function pick(r, i) { lay(); shine(i, wax?.all(i) ?? []); clearTimeout(dusk); dusk = setTimeout(() => { day(); say(""); }, 6000); const b = make("button", "Forget it", "act"); b.type = "button"; b.onclick = () => forget(r.id); $("reply").replaceChildren(`${r.memory} `, b); }
function forget(id) { const r = memory.records.find((m) => m.id === id); memory.delete(id, USER); say(`Forgotten: ${r.memory}`); day(); lay(); file(); if (!touch.matches) $("msg").focus({ preventScroll: true }); }

/* ---------- The memory file ---------- */
let before = "";
function file(changed) {
  const text = JSON.stringify(memory.records, null, 2); if (text === before) return; before = text; const lines = [];
  $("json").replaceChildren(...(memory.records.length ? ["[", ...memory.records.map((r, i) => { const s = make("span", JSON.stringify(r, null, 2).replace(/^/gm, "  ") + (i < memory.records.length - 1 ? "," : "")); if (r.id === changed) lines.push(s), s.classList.add("fresh"); return s; }), "]"] : ["[]"]));
  requestAnimationFrame(() => requestAnimationFrame(() => lines.forEach((s) => s.classList.remove("fresh"))));
}

/* ---------- The light. Everything glides to where it should be ---------- */
const light = { day: 0, beam: 0, at: 0.2, wide: 0.1, from: -9, to: 9, glow: 0, x: 0, y: 0 }, goal = { ...light, day: 1 }, speed = { day: 3.2, beam: 6, at: 7, wide: 7, from: 9, to: 9, glow: 5, x: 3, y: 3 }; let lit = [];
const day = () => { Object.assign(goal, { day: 1, beam: 0, glow: 0 }); clearTimeout(dusk); }; let dusk = 0;
/** A ray of light falls on one row, and the words that matched light up */
function shine(i, words, y = row("", i).y, h = PITCH) { const from = scene === "open" && innerWidth > innerHeight * 0.9 ? -0.16 : -9, to = scene === "find" ? 0.84 : 9; if (light.beam < 0.05) Object.assign(light, { at: y, from, to }); Object.assign(goal, { day: 1, beam: 1, at: y, wide: h * 0.98, from, to, glow: words.length ? 1 : 0 }); // and not on the words beside it
  lit = words; }

/* ---------- Talking to it ---------- */
const say = (text) => { $("reply").textContent = text; };
let session = false;
function send(text) {
  text = text.trim(); if (!text) return; const result = chat(memory, text, USER), { update, retrieved } = result; clearTimeout(dusk); say(result.reply);
  if (update) { pinned = null; day(); lay(); file(update.record.id); return; }
  pinned = retrieved[0]?.id ?? null; lay(false, new Map(retrieved.map((m) => [m.id, m.score]))); if (!retrieved.length) { day(); return; }
  const asked = new Set(tokenize(text)), i = shownRows.findIndex((r) => r.id === retrieved[0].id), look = () => shine(i, shownRows.flatMap((r, j) => (retrieved.some((m) => m.id === r.id) ? wax?.find(j, asked) ?? [] : []))); look(); setTimeout(look, 900);
  dusk = setTimeout(() => { day(); lay(); }, 5200);
}
$("say").addEventListener("submit", (e) => { e.preventDefault(); const text = $("msg").value; $("msg").value = ""; send(text); if (touch.matches) $("msg").blur(); });
$("msg").addEventListener("input", () => { if (light.beam > 0.2) { day(); lay(); } const i = shownRows.length, text = $("msg").value.trimStart(); if (scene === "open" && i < ROWS) wax?.type(i, text ? row(text, i) : null); });
/** Types for the visitor, one letter at a time */
let typing = 0;
async function typeFor(text) { const me = ++typing; $("msg").value = ""; if (!calm.matches && wax) for (let i = 1; i <= text.length; i++) { if (me !== typing) return; $("msg").value = text.slice(0, i); $("msg").dispatchEvent(new Event("input")); await wait(42); } if (me !== typing) return; $("msg").value = ""; send(text); }
$("tries").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b && b.id !== "off") typeFor(b.textContent); });
$("off").addEventListener("click", async () => { if (session) return; session = true; typing++; $("msg").value = ""; day(); lay(); say("The agent is off."); goal.day = 0; await wait(calm.matches ? 500 : 1700); goal.day = 1; pinned = null; say("A new session. It still has everything you told it."); sign(); session = false; });
$("reset").addEventListener("click", () => { seed(); pinned = null; file(); lay(); say("Back to the seven samples."); });

/* ---------- The test: the same facts and questions as tests/eval_recall.py. Each fact is the word that the answer needs ---------- */
const CASES = [
  ["My name is Ashray Kiran.", "What is my full name?", "Ashray"], ["I study Computer Science at Manipal University Jaipur.", "Which university do I study at?", "Manipal"], ["I live in New Delhi during college breaks.", "Which city do I live in during breaks?", "Delhi"],
  ["I prefer C++ and Python for coding interviews.", "What languages do I prefer for coding?", "C++"], ["I use Visual Studio Code with MinGW for C development.", "Which editor and toolchain do I use for C?", "MinGW"], ["My goal is graduating in July 2027 as a backend engineer.", "When am I graduating and what is my goal?", "2027"],
  ["Remember that my compiler project uses a recursive-descent parser in C11.", "What kind of parser does my compiler use?", "recursive-descent"], ["Remember that my database engine uses a B+ Tree with 4KB pages.", "What indexing structure does my database engine use?", "B+ Tree"], ["I use Docker Compose and Valkey for my private search engine.", "What caching tool runs with Docker Compose in my search engine?", "Valkey"],
  ["I am practicing dynamic programming and graphs on LeetCode.", "Which algorithm topics am I practicing on LeetCode?", "dynamic programming"], ["I prefer regular-fit trousers for daily comfort.", "What fit of trousers do I prefer?", "regular-fit"], ["I like swimming and weight training for fitness.", "What workouts do I like for fitness?", "swimming"],
  ["Remember that my brother lives in London.", "Where does my brother live?", "London"], ["I use Brave browser on my Lenovo laptop.", "Which browser do I use on my laptop?", "Brave"], ["I work on automated job pipelines using Python and Playwright.", "What browser automation tool do I use in my job pipeline?", "Playwright"],
];
// Set like a paragraph: two or three words to a line, spread from edge to edge
const CELLS = [[0, 1, 2], [3, 4, 5], [6, 7], [8, 9], [10, 11], [12, 13, 14]].flatMap((line, i) => { const wide = line.map((k) => CASES[k][2].length * 0.0325 + 0.03), gap = (0.89 - wide.reduce((a, b) => a + b)) / (line.length - 1); let x = 0.055; return line.map((k, j) => { const c = { x, w: wide[j], y: 0.125 + i * 0.15, h: 0.15, size: 0.088 }; x += wide[j] + gap; return c; }); }), cell = (i) => CELLS[i];
const test = () => { const m = new LocalMemory(); for (const [fact] of CASES) chat(m, fact, "test"); return CASES.map(([, q, want]) => { const top = m.search(q, "test", 3)[0].memory; return { q, top, ok: top.toLowerCase().includes(want.toLowerCase()), found: CASES.findIndex(([f]) => f === top) }; }); };
let results = test(), asking = -1, asked = 0, next = 0;
function result(i) { const r = results[i]; $("q").textContent = r.q; $("a").textContent = r.ok ? r.top : `It found “${r.top}” first. The right one came second.`; }
function rerun() { speed.day = 3.2; speed.beam = 6; results = test(); asking = 0; asked = 0; next = 0; lit = []; $("again").hidden = true; }
$("again").onclick = rerun;
function runTest(dt) {
  if (asking < 0 || wax?.wiping) return; next -= dt; if (next > 0) return;
  if (asking < results.length) { const r = results[asking], c = cell(r.found); result(asking); asked = asking + 1; if (light.beam < 0.05) light.at = c.y; Object.assign(goal, { day: 1, beam: 1, at: c.y, wide: c.h * 0.8, from: c.x - 0.01, to: c.x + c.w + 0.01, glow: 1 }); lit = results.slice(0, asked).flatMap((q, i) => (q.ok ? wax?.all(i) ?? [] : [])); next = asking === results.length - 1 ? 1.9 : calm.matches ? 0.9 : 0.44; asking++; }
  else { asking = -1; speed.day = 9; speed.beam = 2.2; /* or the room would be bright for a moment */ Object.assign(goal, { beam: 0, day: 0.06, glow: 1 }); $("q").textContent = "Only Playwright stayed dark"; $("a").textContent = "The browser fact shares more words with that question, so it came first and the right one came second."; $("again").hidden = false; }
}

/* ---------- The name ---------- */
const by = $("by"); { const text = by.textContent; by.replaceChildren(make("span", text, "sr"), ...[...text].map((c, i) => { const e = make("i", c); e.setAttribute("aria-hidden", "true"); e.style.setProperty("--i", i); if (c === " ") e.style.whiteSpace = "pre"; return e; })); by.style.setProperty("--n", text.length); }
/** A ray of light crosses the name at the top */
function sign() { by.classList.remove("ray"); by.style.setProperty("--w", `${by.offsetWidth + 24}px`); void by.offsetWidth; by.classList.add("ray"); }
by.addEventListener("pointerenter", () => { if (!by.getAnimations({ subtree: true }).some((a) => a.playState === "running")) sign(); });
let signing = -1; // seconds since the big one began

/* ---------- Where the scroll is in the story ---------- */
const PLACES = ["open", "keep", "fix", "find", "night", "file", "proof", "modes", "get", "name"]; let stops = [], shots = [], story = 0;
const roomOf = (id) => { const box = $(id).querySelector(".room"); if (!box) return null; const a = box.getBoundingClientRect(), b = (box.closest(".stage") ?? $(id)).getBoundingClientRect(); return { x: a.left, y: a.top - b.top, w: a.width, h: a.height }; };
function measure() {
  const vh = innerHeight, vw = innerWidth, top = (id) => $(id).getBoundingClientRect().top + scrollY, tall = vw / vh < 0.9, low = !tall && vh <= 500;
  stops = []; PLACES.forEach((id, i) => { const a = top(id), b = a + $(id).offsetHeight - vh; stops.push([i ? a - vh * (tall ? 0.10 : 0.06) : 0, i], [Math.max(i ? a + 1 : 1, b + vh * (i === PLACES.length - 1 ? 0 : 0.10)), i]); });
  if (!wax) return; const pad = (r, a, b = a, c = a, d = b) => ({ x: r.x + r.w * a, y: r.y + r.h * b, w: r.w * (1 - a - c), h: r.h * (1 - b - d) }), at = (id) => roomOf(id), wide = (o) => wax.frame(o), out = { x: vw * (tall ? 0 : 0.2), y: vh * 1.22, w: vw * (tall ? 1 : 0.6), h: vh };
  // From where the words end to a little below the screen
  const under = (id, a, b) => { const s = $(id).querySelector(".stage").getBoundingClientRect(), y = $(id).querySelector(".text").getBoundingClientRect().bottom - s.top + vh * 0.035; return { x: vw * a, y, w: vw * (b - a), h: vh * 1.13 - y }; }, line = [0, 0.18, 1, 0.92];
  const below = $("get").querySelector(".row2").getBoundingClientRect().bottom - $("get").getBoundingClientRect().top + 16;
  shots = tall ? [
    wide({ room: pad(at("open"), 0.02, 0.05, 0.02, 0.10), yaw: -5, pitch: 58 }), wide({ room: pad(at("keep"), -0.04, 0.10, -0.04, 0.24), yaw: 6, pitch: 50, area: line, whole: false }), wide({ room: pad(at("fix"), -0.04, 0.10, -0.04, 0.24), yaw: -7, pitch: 50, area: line, whole: false }),
    wide({ room: { x: 0, y: at("find").y + at("find").h + 24, w: vw, h: 10 }, yaw: 0, pitch: 60 }), wide({ room: pad(at("night"), 0, 0.12, 0, 0.2), yaw: 10, pitch: 46 }), wide({ room: out, yaw: 0, pitch: 80 }),
    wide({ room: pad(at("proof"), 0.02, 0.06, 0.02, 0.2), yaw: 0, pitch: 64 }), wide({ room: out, yaw: 0, pitch: 80 }), wide({ room: { x: vw * 0.05, y: Math.max(vh * 0.56, below), w: vw * 0.9, h: Math.max(vh * 0.2, vh * 0.94 - Math.max(vh * 0.56, below)) }, yaw: -14, pitch: 48 }), wide({ room: { x: vw * 0.03, y: vh * 0.24, w: vw * 0.94, h: vh * 0.5 }, yaw: 0, pitch: 62 }),
  ] : [
    wide({ room: pad(at("open"), low ? 0.02 : 0, low ? 0.02 : 0.03, 0.03, low ? 0.14 : 0.17), yaw: -12, pitch: low ? 58 : 54 }), wide({ room: under("keep", 0.19, 0.98), yaw: 8, pitch: 48 }), wide({ room: under("fix", 0.06, 0.86), yaw: -9, pitch: 47 }),
    wide({ room: pad(at("find"), 0.0, 0.06, 0.04, 0.14), yaw: 13, pitch: 54 }), wide({ room: pad(at("night"), -0.02, 0.10, 0.02, 0.16), yaw: -24, pitch: 42 }), wide({ room: out, yaw: -10, pitch: 78 }),
    wide({ room: pad(at("proof"), 0, 0.02, 0.02, 0.12), yaw: -7, pitch: 62 }), wide({ room: out, yaw: -10, pitch: 78 }), wide({ room: pad(at("get"), 0.04, 0.08, 0.02, 0.16), yaw: -20, pitch: 46 }), wide({ room: { x: vw * 0.18, y: vh * 0.18, w: vw * 0.64, h: vh * 0.58 }, yaw: 0, pitch: 58 }),
  ];
  if (tall) shots[3] = wide({ room: tallFind(vw, vh), yaw: 6, pitch: 58 });
}
/** On a phone the block goes under the words, wherever those end */
function tallFind(vw, vh) { const w = $("find").querySelector(".mark").getBoundingClientRect(), s = $("find").querySelector(".stage").getBoundingClientRect(), y = w.bottom - s.top + 18; return { x: vw * 0.02, y, w: vw * 0.96, h: Math.max(140, (vh - y) * 0.86) }; }
function where() { const y = scrollY; let i = 0; while (i < stops.length - 2 && y > stops[i + 1][0]) i++; const [a, s] = stops[i], [b, t] = stops[i + 1]; return s + (t - s) * clamp((y - a) / Math.max(1, b - a)); }
const along = (id, from = 0.03, to = 0.97) => { const e = $(id), r = -e.getBoundingClientRect().top / Math.max(1, e.offsetHeight - innerHeight); return clamp((r - from) / (to - from)); };

/** What happens when a part of the page begins */
function enter(id) {
  const from = scene; scene = id; signing = -1; speed.day = 3.2; speed.beam = 6; if (id !== "proof") asking = -1; lit = []; Object.assign(goal, { day: id === "file" || id === "modes" ? 1.3 : 1, beam: 0, glow: 0, from: -9, to: 9 }); if (!wax) return; const say_ = (lines, o) => wax.write(lines, calm.matches ? { quick: true } : o);
  if (id === "open") lay(calm.matches); else label([]);
  if (id === "keep") say_([]); else if (id === "fix") say_([null, null, big("I live in Delhi", 0.56)], { speed: 40 });
  else if (id === "find" || id === "night") say_(TOLD.map(row), { gap: 0.05, speed: 60 }); else if (id === "proof") { say_(CASES.map(([, , word], i) => ({ ...cell(i), text: word })), { gap: 0.035, speed: 60 }); rerun(); next = 1.5; }
  else if (id === "file" || id === "modes" || id === "get") { if (from !== "file" && from !== "modes") say_([]); if (id === "get") say_([]); } else if (id === "name") { say_([]); signing = 0; Object.assign(goal, { day: 0.10 }); }
}
const LINE = [big("I prefer tea over coffee", 0.48), { ...big("Which drink do I prefer?", 0.72), faint: true }]; let scanned = -1, kept = "";
/** What the scroll does inside each part */
function direct(dt) {
  if (scene === "keep") { const a = along("keep"), one = ramp(a, 0.02, 0.30) * 1.02, two = a > 0.74 ? 0 : clamp((a - 0.40) / 0.24) * 1.02; if (!wax.wiping) { wax.put(0, LINE[0], one); if (a > 0.36) wax.put(1, LINE[1], two, a > 0.74 && a < 0.90 ? (a - 0.74) / 0.16 : undefined); } const m = a > 0.84 ? "The question left no mark" : a > 0.31 && a < 0.40 ? "Saved" : ""; if (m !== kept) $("kept").textContent = kept = m; }
  if (scene === "fix" && !wax.wiping) { const a = along("fix"); if (a > 0.24) { const heal = clamp((a - 0.24) / 0.20), one = clamp((a - 0.46) / 0.30) * 1.02; if (a < 0.45) wax.put(2, big("I live in Delhi", 0.56), 0, heal); else wax.put(2, big("I live in London", 0.56), one); } else if (wax.slots[2].text === "I live in London") wax.put(2, big("I live in Delhi", 0.56), 1); }
  if (scene === "find") {
    const a = along("find"), i = a < 0.10 ? -1 : a < 0.62 ? Math.min(TOLD.length - 1, Math.floor((a - 0.10) / 0.52 * TOLD.length)) : 99; if (i === -1) { if (scanned !== -1) { Object.assign(goal, { beam: 0, glow: 0 }); label([]); } }
    else if (i === 99) shine(1, wax.find(1, WORDS)); else { shine(i, []); } if (i !== scanned) { scanned = i; if (i >= 0) label(SCORES.slice(0, i === 99 ? 99 : i + 1).map((s, j) => ({ ...row("", j), end: 5, node: [make("b", s.toFixed(2))] }))); }
  } else scanned = -1;
  if (scene === "night") { const a = along("night"); goal.day = 1 - ramp(a, 0.10, 0.36) * (1 - ramp(a, 0.62, 0.90)); }
  if (scene === "proof") runTest(dt);
  if (scene === "name" && signing >= 0) { // the light writes it
    signing += dt; const t = calm.matches ? 9 : signing, k = ramp(t, 0.9, 3.4); if (!wax.wiping) wax.put(0, NAME, t > 0.9 ? clamp((t - 1.0) / 2.3) * 1.02 : 0); if (t < 3.9) Object.assign(goal, { day: t < 0.8 ? 0.08 : 1, beam: t < 0.8 ? 0 : 1, at: NAME.y, wide: 0.46, from: -9, to: mix(-0.25, 1.35, k) }); else Object.assign(goal, { day: 1, beam: 0 }); if (t < 0.8) light.to = -0.3, light.at = NAME.y, light.wide = 0.46;
  }
}
const WORDS = new Set(tokenize("Where do I live?")), SCORES = (() => { const m = new LocalMemory(); for (const t of TOLD) m.add(t, "x"); const hits = new Map(m.search("Where do I live?", "x", 9).map((h) => [h.memory, h.score])); return TOLD.map((t) => hits.get(t) ?? 0); })();

/* ---------- Copying ---------- */
$("copy").onclick = async () => { try { await navigator.clipboard.writeText($("cmds").textContent); $("copy").textContent = "Copied"; } catch { getSelection().selectAllChildren($("cmds")); $("copy").textContent = touch.matches ? "Selected, now copy it" : "Selected, press Ctrl+C"; } setTimeout(() => { $("copy").textContent = "Copy commands"; }, 2000); };

/* ---------- Begin. The words work before the wax is there, and without it ---------- */
say(returning ? "A new session. It still has everything you told it." : touch.matches ? "Seven samples. Tap one to forget it." : "These seven are samples. Point at one to make it forget."); file(); lay(true); result(results.findIndex((r) => !r.ok)); measure(); sign();
const flat = (why) => { console.warn(why?.message ?? why); wax = null; document.documentElement.classList.add("flat"); document.body.classList.remove("night"); scene = "open"; lay(true); $("q").textContent = `${results.filter((r) => r.ok).length} of ${results.length} found first`; };
let made = null, tries = 0, loop = 0;
async function start() {
  const canvas = $("wax"); made ??= loadScene(); const [scenery] = await Promise.all([made, document.fonts.load('650 100px "Anek Latin"')]), small = Math.min(screen.width, screen.height) < 700; wax = await createWax(canvas, scenery, small); globalThis.wax = wax;
  // While things move, never more pixels than an ordinary laptop can draw 60 times a second. At rest there's time for many pictures that become one very good one
  const dpr = () => Math.min(devicePixelRatio || 1, 2), most = small ? 1.5e6 : 2.1e6, best = small ? 1.8e6 : 2.6e6, SHOTS = 14; let base = 1, quality = small ? 0.9 : 0.8, slow = 0, quick = 0; const fit = () => { const h = Math.max(innerHeight, canvas.clientHeight), d = dpr(), all = innerWidth * h * d * d, full = Math.min(1, Math.sqrt(best / all)); base = Math.min(1, Math.sqrt(most / all)) / full; wax.resize(innerWidth, h, d, full); measure(); fresh = true; };
  let fresh = true, still = 0, past = 0, seen = "", now = Math.round(where()); scene = ""; story = where(); fit(); enter(PLACES[now]); if (scene === "open") lay(true); wax.update(0.016, calm.matches); for (let i = 0; i < 40; i++) wax.update(0.034, true); light.day = 0; canvas.classList.add("on");
  const me = ++loop; addEventListener("resize", fit); const sizes = new ResizeObserver(() => { measure(); fresh = true; }); sizes.observe(document.body); document.fonts.ready.then(measure);
  addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") { goal.x = e.clientX / innerWidth * 2 - 1; goal.y = e.clientY / innerHeight * 2 - 1; } }, { passive: true });
  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); if (me === loop) loop++; canvas.classList.remove("on"); sizes.disconnect(); removeEventListener("resize", fit); }, { once: true });
  canvas.addEventListener("webglcontextrestored", () => { if (++tries < 4) start().catch(flat); else flat("the graphics card keeps stopping"); }, { once: true });
  const frame = (t) => {
    if (me !== loop) return; requestAnimationFrame(frame); const gap = (t - past) / 1000 || 0.016, dt = Math.min(0.05, gap); past = t; const to = where(); story = calm.matches ? to : story + (to - story) * (1 - Math.exp(-dt * 7)); if (Math.abs(to - story) < 0.0004) story = to;
    const s = Math.round(story); if (PLACES[s] !== scene) enter(PLACES[s]); direct(dt); for (const k in speed) { const v = goal[k] - light[k]; light[k] = Math.abs(v) < 0.0006 ? goal[k] : light[k] + v * (calm.matches ? 1 : 1 - Math.exp(-dt * speed[k])); }
    const moved = wax.update(dt, calm.matches), k = Math.min(PLACES.length - 2, Math.floor(story)), cam = [k, story - k].join(), key = `${cam} ${Object.values(light).map((v) => v.toFixed(4))} ${lit.length}`; const night = light.day * (1 - light.beam * 0.85) < 0.5; if (night !== document.body.classList.contains("night")) document.body.classList.toggle("night", night);
    plate.classList.toggle("on", (scene === "open" || scene === "find") && Math.abs(story - s) < 0.04 && light.day > 0.5);
    const quiet = !moved && !fresh && key === seen; still = quiet ? still + 1 : 0; const nth = (still - 4) / 2; if (quiet && (nth < 1 || nth > SHOTS || nth % 1)) return; seen = key; fresh = false; // as sharp as it gets once nothing moves, and then the picture just stays
    wax.stand(wax.between(shots[k], shots[k + 1], ease(clamp(story - k)))); const x = light.x * 0.10, z = light.y * 0.10; wax.render({ sun: [-0.85 + x, 0.38, -0.42 + z], lean: [-x * 0.35, -z * 0.35], day: light.day, beam: light.beam, at: light.at, wide: light.wide, from: light.from, to: light.to }, { paint: [0.37, 0.27, 0.39], lit, litOn: light.glow, part: nth > 0 ? 1 : Math.min(1, base * quality), nth: Math.max(0, nth) }); plate.style.transform = wax.onTop(1100, 775);
    // While things move, a slower computer gets a softer picture instead of a stutter, and a sharper one again if it keeps up
    if (gap > 0.0215 && gap < 0.25) { slow += 3; quick = 0; } else { slow = Math.max(0, slow - 1); quick++; } if (slow > 12 && quality > 0.45) { quality = Math.max(0.45, quality - 0.08); slow = quick = 0; } else if (quick > 1200 && quality < 0.9) { quality += 0.04; quick = 0; }
  };
  requestAnimationFrame(frame);
}
start().catch(flat);
