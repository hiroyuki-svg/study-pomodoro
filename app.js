// URL に ?demo を付けると「分」を「秒」として動かす（動作確認用）
const UNIT_MS = new URLSearchParams(location.search).has("demo") ? 1000 : 60 * 1000;
const STORE_KEY = "study-pomodoro";
const APP_NAME = "勉強用ポモドーロタイマー";
const LIMITS = { focus: [1, 180], break: [1, 60] };
const LABELS = { focus: "集中", break: "休憩" };

const $ = id => document.getElementById(id);
const timeEl = $("time"), modeEl = $("mode"), barEl = $("bar"), nextEl = $("next");
const recordEl = $("record"), tallyEl = $("tally"), announceEl = $("announce");
const startBtn = $("start"), stopBtn = $("stop"), resetBtn = $("reset");
const inputs = { focus: $("focus-min"), break: $("break-min") };
const settingsEl = document.querySelector(".settings");
const titleEl = $("title"), nameEl = $("name");
const noteEl = $("settings-note");
const NOTE_DEFAULT = noteEl.textContent;

// ---- 保存（必要最小限：時間の設定と今日の集中記録だけ） ----
// 表示名などの個人情報は保存しない
const today = () => new Date().toLocaleDateString("sv-SE");
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY)) || {};
    return {
      focus: s.focus || 25,
      break: s.break || 5,
      date: s.date === today() ? s.date : today(),
      sessions: s.date === today() ? (s.sessions || 0) : 0,
      minutes: s.date === today() ? (s.minutes || 0) : 0,
    };
  } catch { return { focus: 25, break: 5, date: today(), sessions: 0, minutes: 0 }; }
}
const state = load();
let displayName = "";   // 表示名：メモリの中だけ（保存しない）
function save() {
  const { focus, date, sessions, minutes } = state;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ focus, break: state.break, date, sessions, minutes }));
  } catch {}
}
save();   // 古い形式の保存データ（名前を含むもの）があれば、ここで上書きして消す

// ---- タイマーの状態 ----
let mode = "focus";
let remainingMs = state.focus * UNIT_MS;
let endAt = null;
let tickId = null;
let audioCtx = null;
let wakeLock = null;

const totalMs = () => state[mode] * UNIT_MS;
const running = () => endAt !== null;

// ---- 表示 ----
const TALLY_STROKES = [
  "M5 4.5H19",        // 一画目：上の横線
  "M12 4.5V20.5",     // 二画目：中央の縦線
  "M12 12.5H18",      // 三画目：右の短い横線
  "M6 11.5V20.5",     // 四画目：左の縦線
  "M3 20.5H21",       // 五画目：下の横線
];

function renderTally() {
  const n = state.sessions;
  const shown = Math.min(n, 50);  // 正の字10個まで描く
  let html = "";
  for (let i = 0; i < shown; i += 5) {
    const strokes = TALLY_STROKES.slice(0, Math.min(5, shown - i)).map(d => `<path d="${d}"/>`).join("");
    html += `<svg viewBox="0 0 24 24">${strokes}</svg>`;
  }
  tallyEl.innerHTML = html;

  const h = Math.floor(state.minutes / 60), m = state.minutes % 60;
  const total = state.minutes === 0 ? "" : `（${h ? h + "時間" : ""}${m ? m + "分" : ""}）`;
  recordEl.textContent = `今日の集中 ${n}回${total}`;
}

function digits(str) {
  return [...str].map(ch => `<span class="d">${ch}</span>`).join("");
}

function render() {
  const sec = Math.ceil(remainingMs / 1000);
  const mm = String(Math.floor(sec / 60)).padStart(2, "0");
  const ss = String(sec % 60).padStart(2, "0");
  timeEl.innerHTML = `${digits(mm)}<span class="c">:</span>${digits(ss)}`;
  timeEl.setAttribute("aria-label", `残り ${Math.floor(sec / 60)}分${sec % 60}秒`);

  modeEl.textContent = LABELS[mode];
  const other = mode === "focus" ? "break" : "focus";
  nextEl.textContent = `次は ${state[other]}分${LABELS[other]}`;
  document.body.classList.toggle("is-break", mode === "break");
  barEl.style.transform = `scaleX(${Math.min(1, 1 - remainingMs / totalMs())})`;
  // 画面上の題名にだけ表示名を出す。ブラウザのタブには出さない
  titleEl.textContent = displayName ? `${displayName}${APP_NAME}` : APP_NAME;
  document.title = `${mm}:${ss} ${LABELS[mode]}｜${APP_NAME}`;

  startBtn.disabled = running();
  stopBtn.disabled = !running();
  startBtn.textContent = !running() && remainingMs < totalMs() ? "再開" : "開始";

  // 動いている間は時間の設定を変えられない
  settingsEl.querySelectorAll(".setting button, .setting input").forEach(el => { el.disabled = running(); });
  noteEl.textContent = running() ? "時間を変えるときは、停止してから設定してください" : NOTE_DEFAULT;

  for (const key of ["focus", "break"]) {
    if (document.activeElement !== inputs[key]) inputs[key].value = state[key];
    document.querySelectorAll(`.presets[data-target="${key}"] button`).forEach(b => {
      b.setAttribute("aria-pressed", String(Number(b.dataset.min) === state[key]));
    });
  }
  renderTally();
}

// ---- 音 ----
function tone(freq, start, length, volume) {
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = "sine";
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(volume, start + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  osc.connect(gain).connect(audioCtx.destination);
  osc.start(start);
  osc.stop(start + length + 0.05);
}

// 集中終了：学校のチャイムのような4音
function focusChime() {
  if (!audioCtx) return;
  const t = audioCtx.currentTime;
  [659.3, 523.3, 587.3, 392.0].forEach((f, i) => tone(f, t + i * 0.55, 1.1, 0.35));
}

// 休憩終了：控えめな1音
function breakChime() {
  if (!audioCtx) return;
  tone(784, audioCtx.currentTime, 0.9, 0.25);
}

// ---- 画面が暗くならないようにする（対応ブラウザのみ） ----
async function keepAwake(on) {
  try {
    if (on && "wakeLock" in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {}
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && running()) keepAwake(true);
});

// ---- 動作 ----
function switchMode() {
  if (mode === "focus") {
    if (state.date !== today()) { state.date = today(); state.sessions = 0; state.minutes = 0; }
    state.sessions += 1;
    state.minutes += state.focus;
    save();
    focusChime();
    announceEl.textContent = `集中おつかれさま。${state.break}分休憩です。`;
  } else {
    breakChime();
    announceEl.textContent = `休憩が終わりました。${state.focus}分集中を始めます。`;
  }
  mode = mode === "focus" ? "break" : "focus";
  remainingMs = totalMs();
  endAt = Date.now() + remainingMs;
}

function tick() {
  remainingMs = Math.max(0, endAt - Date.now());
  if (remainingMs === 0) switchMode();
  render();
}

function start() {
  if (running()) return;
  // ブラウザは操作のあとでないと音を出せないため、開始ボタンで音声を準備する
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) audioCtx = new AC();
  }
  if (audioCtx && audioCtx.state === "suspended") audioCtx.resume();

  endAt = Date.now() + remainingMs;
  tickId = setInterval(tick, 250);
  keepAwake(true);
  render();
}

function stop() {
  if (!running()) return;
  remainingMs = Math.max(0, endAt - Date.now());
  endAt = null;
  clearInterval(tickId);
  keepAwake(false);
  render();
}

function reset() {
  endAt = null;
  clearInterval(tickId);
  keepAwake(false);
  mode = "focus";
  remainingMs = totalMs();
  announceEl.textContent = "";
  render();
}

// ---- 時間の設定 ----
function setMinutes(key, value) {
  const [min, max] = LIMITS[key];
  const v = Math.min(max, Math.max(min, Math.round(Number(value)) || state[key]));
  state[key] = v;
  save();
  // 今のモードの時間を変えたら、そのモードを新しい時間で始め直す
  if (!running() && key === mode) remainingMs = totalMs();
  render();
}

settingsEl.querySelectorAll(".stepper").forEach(stepper => {
  const key = stepper.closest(".setting").dataset.mode;
  stepper.querySelectorAll("button").forEach(btn => {
    btn.addEventListener("click", () => setMinutes(key, state[key] + Number(btn.dataset.step)));
  });
});

for (const key of ["focus", "break"]) {
  inputs[key].addEventListener("change", () => setMinutes(key, inputs[key].value));
  inputs[key].addEventListener("keydown", e => { if (e.key === "Enter") inputs[key].blur(); });
}

document.querySelectorAll(".presets").forEach(group => {
  const key = group.dataset.target;
  group.querySelectorAll("button").forEach(btn => {
    btn.addEventListener("click", () => setMinutes(key, btn.dataset.min));
  });
});

// 表示名（保存しない。ページを閉じると消える）
nameEl.addEventListener("input", () => {
  displayName = nameEl.value.trim().slice(0, 20);
  render();
});
nameEl.addEventListener("keydown", e => { if (e.key === "Enter") nameEl.blur(); });

// 押したボタンが無効になるので、キーボード操作のフォーカスをもう一方へ移す
startBtn.addEventListener("click", () => { start(); stopBtn.focus(); });
stopBtn.addEventListener("click", () => { stop(); startBtn.focus(); });
resetBtn.addEventListener("click", reset);

// スペースキーで開始・停止（入力欄やボタンの操作中は除く）
document.addEventListener("keydown", e => {
  if (e.code !== "Space" || e.repeat) return;
  if (e.target.closest("input, button, select, textarea")) return;
  e.preventDefault();
  running() ? stop() : start();
});

render();

// オフラインでも開けるようにする（ホーム画面に追加したとき用）
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  });
}
