import { firebaseConfig, adminUid } from "./config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getAuth, connectAuthEmulator, onAuthStateChanged, signInWithEmailAndPassword, signOut,
  createUserWithEmailAndPassword, sendPasswordResetEmail, updatePassword,
  reauthenticateWithCredential, EmailAuthProvider,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  getFirestore, collection, doc, onSnapshot, setDoc, updateDoc, deleteField, FieldPath,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";

const YEAR = 2027;
const DAYS = 365;
const DAY_MS = 86400000;
const JAN1 = Date.UTC(YEAR, 0, 1);

const $ = (id) => document.getElementById(id);
const nf = new Intl.NumberFormat("nb-NO");
const plural = (n, one, many) => `${nf.format(n)} ${n === 1 ? one : many}`;
const goalSum = (day) => (day * (day + 1)) / 2; // 1 + 2 + … + day

// ---------- Dato. Dag 1 er 1. januar, og målet for dag n er n pushups. ----------

function dayNow() {
  const iso = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Oslo" }).format(new Date());
  return Math.round((Date.parse(iso) - JAN1) / DAY_MS) + 1;
}
const dateOf = (day) => new Date(JAN1 + (day - 1) * DAY_MS);
const fmt = (day, options) =>
  new Intl.DateTimeFormat("nb-NO", { timeZone: "UTC", ...options }).format(dateOf(day));
const clamp = (day) => Math.min(Math.max(day, 1), DAYS);

// ---------- Tilstand ----------

let auth, db, user;
let players = [];
let today = dayNow();
let selected = clamp(today);
let view = "month";
let stopListening = null;

const me = () => players.find((p) => p.id === user?.uid);
const sum = (p) => Object.values(p.days).reduce((a, b) => a + b, 0);
const goalsMet = (p) => Object.entries(p.days).filter(([day, n]) => n >= Number(day)).length;

function show(id) {
  for (const s of ["loading", "blocked", "login", "setup", "app"]) $(s).hidden = s !== id;
}
function block(text, canLogOut = false) {
  $("blocked-text").textContent = text;
  $("blocked-logout").hidden = !canLogOut;
  show("blocked");
}
function status(form, text, isError = false) {
  const el = form.querySelector(".status");
  el.textContent = text;
  el.classList.toggle("error", isError);
}

const ERRORS = {
  "auth/invalid-credential": "Feil e-post eller passord.",
  "auth/user-not-found": "Feil e-post eller passord.",
  "auth/wrong-password": "Feil e-post eller passord.",
  "auth/invalid-email": "E-postadressen er ikke gyldig.",
  "auth/too-many-requests": "For mange forsøk. Vent noen minutter og prøv igjen.",
  "auth/network-request-failed": "Får ikke kontakt med Firebase. Sjekk nettet og prøv igjen.",
  "auth/weak-password": "Passordet er for svakt. Bruk minst 8 tegn.",
  "auth/password-does-not-meet-requirements": "Passordet er for svakt. Bruk et lengre passord.",
  "auth/email-already-in-use": "E-posten har allerede en konto. Slett kontoen i Firebase under Authentication hvis du vil lage den på nytt.",
  "auth/operation-not-allowed": "Innlogging med e-post og passord er ikke slått på i Firebase.",
  "permission-denied": "Databasen sa nei. Sjekk at reglene er publisert, og at du fortsatt har tilgang.",
};
const errorText = (e) => ERRORS[e.code] ?? `Noe gikk galt (${e.code ?? e.message}).`;

// Kjører en innsending med låst knapp, og viser feilen i skjemaet hvis den ryker.
function onSubmit(form, handler) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector(".primary");
    button.disabled = true;
    status(form, "");
    try {
      await handler(Object.fromEntries(new FormData(form)));
    } catch (e) {
      console.error(e);
      status(form, errorText(e), true);
    } finally {
      button.disabled = false;
    }
  });
}

// ---------- Tegning ----------

function render() {
  const mine = me();
  if (!mine) return;
  today = dayNow();
  const locked = selected > today;
  const isToday = selected === today;
  const date = fmt(selected, { day: "numeric", month: "long" });

  $("date").textContent = fmt(selected, { weekday: "long", day: "numeric", month: "long" });
  $("goal").textContent = plural(selected, "pushup", "pushups") + (isToday ? " i dag" : "");
  $("prev").disabled = selected <= 1;
  $("next").disabled = selected >= clamp(today);
  $("to-today").hidden = selected === clamp(today);

  const count = mine.days[selected];
  // Ikke overskriv det brukeren holder på å skrive når andre oppdaterer sine tall.
  if (document.activeElement !== $("count")) $("count").value = count ?? "";
  $("count").disabled = locked;
  $("log-form").querySelector(".primary").disabled = locked;
  $("all").textContent = selected === 1 ? "Jeg tok den" : `Jeg tok alle ${selected}`;
  $("all").hidden = locked || count >= selected;
  if (locked) status($("log-form"), `Du kan føre pushups fra ${date}.`);

  const total = sum(mine);
  $("total").textContent = nf.format(total);
  if (today < 1) {
    $("compare").textContent = `Utfordringen starter 1. januar. Hele året blir ${nf.format(goalSum(DAYS))} pushups.`;
  } else {
    const goal = goalSum(clamp(today));
    const diff = total - goal;
    $("compare").textContent = `Målet til og med ${fmt(clamp(today), { day: "numeric", month: "long" })} er ${nf.format(goal)}. ` +
      (diff === 0 ? "Du er akkurat i rute." : `Du ligger ${nf.format(Math.abs(diff))} ${diff > 0 ? "foran" : "bak"}.`);
  }

  renderBoard();
  renderChart(mine);
  if ($("admin").open) renderPeople();
}

function renderBoard() {
  const rows = players.filter((p) => p.active)
    .map((p) => ({ ...p, total: sum(p) }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, "nb"));
  $("board").replaceChildren(...rows.map((p) => {
    const tr = document.createElement("tr");
    if (p.id === user.uid) tr.className = "me";
    const place = rows.findIndex((r) => r.total === p.total) + 1; // likt antall gir delt plass
    for (const text of [place, p.name, goalsMet(p), nf.format(p.total)]) {
      tr.insertCell().textContent = text;
    }
    return tr;
  }));
}

function chartRange() {
  if (view === "year") return [1, DAYS];
  const month = dateOf(selected).getUTCMonth();
  const first = (Date.UTC(YEAR, month, 1) - JAN1) / DAY_MS + 1;
  return [first, (Date.UTC(YEAR, month + 1, 1) - JAN1) / DAY_MS];
}

function renderChart(mine) {
  const svg = $("chart");
  const width = svg.clientWidth, height = svg.clientHeight;
  if (!width) return;
  const [first, last] = chartRange();
  const n = last - first + 1;
  const step = width / n;
  const floor = height - 24;
  let max = last;
  for (let d = first; d <= last; d++) max = Math.max(max, mine.days[d] ?? 0);
  const y = (v) => floor - (v / max) * (floor - 6);
  const gap = view === "month" ? 2 : 0;

  const add = (tag, attrs, text) => {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    if (text !== undefined) el.textContent = text;
    svg.append(el);
  };
  svg.replaceChildren();
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);

  const selectedWidth = Math.max(step, 3);
  add("rect", { class: "selected", x: (selected - first + .5) * step - selectedWidth / 2, y: 0, width: selectedWidth, height: floor });
  let line = `M0 ${y(first)}`;
  for (let d = first; d <= last; d++) {
    const x = (d - first) * step;
    const count = mine.days[d];
    if (count) add("rect", { class: "done", x: x + gap / 2, y: y(count), width: step - gap, height: floor - y(count) });
    line += `V${y(d)}H${x + step}`;
  }
  add("path", { class: "target", d: line });

  if (view === "month") {
    for (let i = 1; i <= n; i += i === 1 ? 4 : 5) add("text", { x: (i - .5) * step, y: height - 5 }, i);
  } else {
    for (let m = 0; m < 12; m++) {
      const mid = (Date.UTC(YEAR, m, 15) - JAN1) / DAY_MS;
      const name = fmt(mid + 1, { month: "long" });
      add("text", { x: mid * step, y: height - 5 }, width < 480 ? name[0].toUpperCase() : name.slice(0, 3));
    }
  }
  const month = fmt(selected, { month: "long" });
  $("chart-title").textContent = view === "year" ? "Hele 2027" : month[0].toUpperCase() + month.slice(1);
}

function renderPeople() {
  const sorted = [...players].sort((a, b) => a.name.localeCompare(b.name, "nb"));
  $("people").replaceChildren(...sorted.map((p) => {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = p.active ? p.name : `${p.name} (uten tilgang)`;
    name.classList.toggle("off", !p.active);
    li.append(name);

    const action = (label, change) => {
      const b = document.createElement("button");
      b.className = "link";
      b.textContent = label;
      b.addEventListener("click", async () => {
        const data = change();
        if (!data) return;
        $("people-status").textContent = "";
        try {
          await updateDoc(doc(db, "players", p.id), data);
        } catch (e) {
          $("people-status").textContent = errorText(e);
        }
      });
      li.append(b);
    };
    action("Endre navn", () => {
      const next = prompt("Nytt navn", p.name)?.trim().slice(0, 30);
      return next ? { name: next } : null;
    });
    if (p.id !== adminUid) action(p.active ? "Fjern tilgang" : "Gi tilgang", () => ({ active: !p.active }));
    return li;
  }));
}

// ---------- Føring ----------

function select(day) {
  selected = clamp(Math.min(day, Math.max(today, 1)));
  $("count").blur();
  status($("log-form"), "");
  render();
}

async function save(count) {
  const form = $("log-form");
  const day = selected;
  const date = fmt(day, { day: "numeric", month: "long" });
  const say = (text, isError) => { if (selected === day) status(form, text, isError); };
  $("count").blur();
  say("Lagrer …");
  const slow = setTimeout(
    () => say("Får ikke kontakt med databasen. La siden stå åpen til det står at tallet er lagret."), 5000);
  try {
    await updateDoc(doc(db, "players", user.uid),
      new FieldPath("days", String(day)), count ?? deleteField(),
      "lastDay", day);
    say(count === null ? `Fjernet føringen for ${date}.` : `Lagret ${plural(count, "pushup", "pushups")} ${date}.`);
  } catch (e) {
    console.error(e);
    say(errorText(e), true);
  } finally {
    clearTimeout(slow);
  }
}

$("log-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (selected > dayNow()) return;
  const raw = $("count").value;
  save(raw === "" ? null : Number(raw));
});
$("all").addEventListener("click", () => {
  $("count").value = selected;
  save(selected);
});
$("prev").addEventListener("click", () => select(selected - 1));
$("next").addEventListener("click", () => select(selected + 1));
$("to-today").addEventListener("click", () => select(today));
$("chart").addEventListener("click", (event) => {
  const box = $("chart").getBoundingClientRect();
  const [first, last] = chartRange();
  const day = first + Math.floor(((event.clientX - box.left) / box.width) * (last - first + 1));
  if (day <= today) select(Math.min(day, last));
});
for (const button of document.querySelectorAll("[data-view]")) {
  button.addEventListener("click", () => {
    view = button.dataset.view;
    for (const b of document.querySelectorAll("[data-view]")) b.setAttribute("aria-pressed", b === button);
    render();
  });
}
new ResizeObserver(() => me() && renderChart(me())).observe($("chart"));

// Bytter til ny dag hvis siden står åpen over midnatt.
function checkDate() {
  const now = dayNow();
  if (now === today) return;
  const wasToday = selected === clamp(today);
  today = now;
  if (wasToday) select(now); else render();
}
setInterval(checkDate, 30000);
document.addEventListener("visibilitychange", checkDate);

// ---------- Konto ----------

onSubmit($("login-form"), ({ email, password }) => signInWithEmailAndPassword(auth, email.trim(), password));

$("forgot").addEventListener("click", async () => {
  const form = $("login-form");
  if (!form.email.value) return status(form, "Skriv inn e-posten din først.", true);
  try {
    await sendPasswordResetEmail(auth, form.email.value.trim());
    status(form, "Hvis e-posten har en konto, får du en lenke for å velge nytt passord. Sjekk også søppelposten.");
  } catch (e) {
    status(form, errorText(e), true);
  }
});

onSubmit($("setup-form"), ({ name }) =>
  setDoc(doc(db, "players", user.uid), { name: name.trim(), active: true, days: {} }));

onSubmit($("password-form"), async ({ current, next }) => {
  await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(auth.currentUser.email, current));
  await updatePassword(auth.currentUser, next);
  $("password-form").reset();
  status($("password-form"), "Passordet er byttet.");
});

for (const id of ["logout", "blocked-logout"]) $(id).addEventListener("click", () => signOut(auth));
$("open-password").addEventListener("click", () => $("password").showModal());
$("open-admin").addEventListener("click", () => {
  $("invite").hidden = true;
  if (!$("add-form").password.value) $("add-form").password.value = randomPassword();
  renderPeople();
  $("admin").showModal();
});
for (const b of document.querySelectorAll("[data-close]")) {
  b.addEventListener("click", () => b.closest("dialog").close());
}

// ---------- Legge til deltakere (bare administrator) ----------

function randomPassword() {
  const chars = "abcdefghjkmnpqrstuvwxyz23456789"; // uten tegn som er lette å forveksle
  return Array.from(crypto.getRandomValues(new Uint32Array(10)), (x) => chars[x % chars.length]).join("");
}

function connectAuth(app) {
  const a = getAuth(app);
  if (firebaseConfig.authEmulator) connectAuthEmulator(a, firebaseConfig.authEmulator); // bare for lokal testing
  return a;
}

// Å opprette en konto logger inn som den nye brukeren. Det skjer i en egen
// Firebase-instans, slik at administratoren forblir innlogget her.
let helperAuth;
onSubmit($("add-form"), async (data) => {
  const name = data.name.trim(), email = data.email.trim(), password = data.password;
  $("invite").hidden = true;
  helperAuth ??= connectAuth(initializeApp(firebaseConfig, "ny-deltaker"));
  let created;
  try {
    created = await createUserWithEmailAndPassword(helperAuth, email, password);
  } catch (e) {
    if (e.code !== "auth/email-already-in-use") throw e;
    // Kontoen kan finnes fra et forsøk som stoppet halvveis. Da virker samme passord.
    created = await signInWithEmailAndPassword(helperAuth, email, password).catch(() => { throw e; });
  }
  const uid = created.user.uid;
  await signOut(helperAuth);
  if (players.some((p) => p.id === uid)) return status($("add-form"), "Denne personen er allerede deltaker.", true);
  await setDoc(doc(db, "players", uid), { name, active: true, days: {} });

  $("invite-text").textContent =
    `Pushups 2027: ${location.origin}${location.pathname}\nE-post: ${email}\nPassord: ${password}`;
  $("invite").hidden = false;
  $("add-form").reset();
  $("add-form").password.value = randomPassword();
  status($("add-form"), `${name} er lagt til.`);
});
$("copy").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("invite-text").textContent);
  $("copy").textContent = "Kopiert";
  setTimeout(() => { $("copy").textContent = "Kopier"; }, 2000);
});

// ---------- Oppstart ----------

function start() {
  if (Object.values(firebaseConfig).includes("LIM_INN") || adminUid.startsWith("LIM_INN")) {
    return block("Firebase er ikke koblet til ennå. Følg stegene i README.md og fyll ut config.js.");
  }
  const app = initializeApp(firebaseConfig);
  auth = connectAuth(app);
  db = getFirestore(app);

  onAuthStateChanged(auth, (u) => {
    stopListening?.();
    stopListening = null;
    user = u;
    players = [];
    for (const d of document.querySelectorAll("dialog[open]")) d.close();
    for (const f of document.querySelectorAll("form")) { f.reset(); status(f, ""); }
    if (!u) return show("login");

    show("loading");
    $("open-admin").hidden = u.uid !== adminUid;
    today = dayNow();
    selected = clamp(today);
    stopListening = onSnapshot(collection(db, "players"), (snap) => {
      players = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (!me()) {
        // Et tomt svar fra mellomlageret betyr bare at vi ikke har nett ennå.
        if (!snap.metadata.fromCache) show("setup");
        return;
      }
      show("app");
      render();
    }, (e) => {
      console.error(e);
      block(e.code === "permission-denied"
        ? "Kontoen din har ikke tilgang til telleren. Be den som styrer den om å legge deg til."
        : errorText(e), true);
    });
  });
}
start();
