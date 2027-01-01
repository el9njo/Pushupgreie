import { firebaseConfig, adminUid } from "./config.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getAuth, connectAuthEmulator, onAuthStateChanged, signInWithEmailAndPassword, signOut,
  createUserWithEmailAndPassword, sendPasswordResetEmail, updatePassword,
  reauthenticateWithCredential, EmailAuthProvider, deleteUser,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  getFirestore, collection, doc, onSnapshot, getDoc, updateDoc, writeBatch, query, where, deleteField, FieldPath, serverTimestamp,
  getDocs, setDoc, arrayUnion, arrayRemove,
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
// Data fra databasen. Se README for hva som ligger hvor, og hvem som kan lese det.
let people = [];     // navn og tilgang for alle deltakere
let myLog = null;    // mine egne pushups og hvem som får se dem
let openLogs = {};   // tallene til dem som viser seg for alle
let sharedLogs = {}; // tallene til dem som har valgt meg
let scores = [];     // totalene til alle, uten navn
let myScoreId = null;
let scoreChecked = false;
let invites = [];     // bare administratoren henter disse to
let privates = {};
let leagueJoin = true; // om ligalenker slipper inn nye brukere
let leagues = [];      // ligaene mine, med medlemmer og totaler
let leagueMembers = {};
let memberListeners = {};
let syncFailed = new Set();
let board = "all";     // "all" eller ID-en til en liga
let nextTab = "today";
let goodbye = "";     // melding på innloggingssiden etter sletting

let today = dayNow();
let selected = clamp(today);
let draft = null; // det som er skrevet i feltet, men ikke lagret
let month = dateOf(selected).getUTCMonth(); // måneden kalenderen viser
let listeners = [];

const me = () => {
  const p = people.find((x) => x.id === user?.uid);
  return p && myLog ? { ...p, ...myLog } : undefined;
};
// Deltakerne jeg får se tallene til, med meg selv.
const visiblePlayers = () => people.filter((p) => p.active)
  .map((p) => ({ ...p, days: p.id === user.uid ? myLog.days : (openLogs[p.id] ?? sharedLogs[p.id])?.days }))
  .filter((p) => p.days);
// Plass blant alle deltakere, også dem jeg ikke ser. Likt antall gir delt plass.
const placeOf = (total) => scores.filter((x) => x.active && x.total > total).length + 1;
const sum = (p) => Object.values(p.days).reduce((a, b) => a + b, 0);

function show(id) {
  for (const s of ["loading", "blocked", "login", "join", "setup", "app"]) $(s).hidden = s !== id;
}
function block(text, signedIn = false, canLogIn = false) {
  $("blocked-text").textContent = text;
  $("blocked-actions").hidden = !signedIn;
  $("blocked-delete").hidden = user?.uid === adminUid;
  $("blocked-login").hidden = !canLogIn;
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
  "auth/email-already-in-use": "E-posten har allerede en bruker. Velg «Jeg har allerede bruker» for å logge inn.",
  "auth/operation-not-allowed": "Innlogging med e-post og passord er ikke slått på i Firebase.",
  "unavailable": "Får ikke kontakt med databasen. Sjekk nettet og last siden på nytt.",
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
  renderToday(mine);
  renderBoard(mine);
  renderMonth(mine);
  if ($("admin").open) {
    renderPeople();
    renderInvite();
  }
  if ($("league").open) renderLeague();
}

function renderToday(mine) {
  const locked = selected > today;
  const count = mine.days[selected];
  const left = selected - (count ?? 0);

  $("date").textContent = fmt(selected, { weekday: "long", day: "numeric", month: "long" });
  $("goal").textContent = selected;
  $("goal-unit").textContent = (selected === 1 ? "pushup" : "pushups") + (selected === today ? " i dag" : "");
  $("prev").disabled = selected <= 1;
  $("next").disabled = selected >= clamp(today);
  $("to-today").hidden = selected === clamp(today);

  $("fill").style.setProperty("--done", Math.min(1, (count ?? 0) / selected));
  $("progress").textContent =
    locked ? "Utfordringen starter 1. januar" :
    count === undefined ? "Ikke ført ennå" :
    left > 0 ? `${nf.format(count)} tatt, ${left} igjen` :
    left === 0 ? "Målet er nådd" : `${nf.format(count)} tatt, ${nf.format(-left)} over målet`;

  const input = $("count");
  const shown = draft ?? String(count ?? "");
  if (input.value !== shown && !input.validity.badInput) input.value = shown;
  input.disabled = locked;
  renderSave(count, locked);
}

// Knappen fører hele dagsmålet, til noen skriver et eget tall. Da lagrer den tallet.
function renderSave(count, locked) {
  const typing = draft !== null;
  const takeAll = !typing && !(count >= selected);
  $("save").textContent = takeAll ? (selected === 1 ? "Tok den" : "Tok alle") : "Lagre";
  $("save").disabled = locked || (!typing && !takeAll);
}

function renderBoard(mine) {
  const total = sum(mine);
  const goal = today < 1 ? 0 : goalSum(clamp(today));
  const league = leagues.find((l) => l.id === board);
  const rows = (league
    ? leagueRows(league, mine)
    : visiblePlayers().map((p) => ({ ...p, total: sum(p) })))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, "nb"));

  $("total").textContent = nf.format(total);
  // I en liga regnes plassen blant medlemmene, ellers blant alle deltakere.
  const place = league ? (x) => rows.filter((r) => r.total > x).length + 1 : placeOf;
  const all = league ? rows.length : scores.filter((x) => x.active).length;
  $("my-place").textContent = all ? `${place(total)}. plass av ${all}${league ? ` i ${league.name}` : ""}` : "";
  renderBoards();
  $("open-league").hidden = !league;
  const ahead = rows.filter((p) => p.total > total).at(-1);
  const behind = rows.find((p) => p.total < total);
  const equal = rows.find((p) => p.total === total && p.id !== user.uid);
  const parts = [
    ahead && `${nf.format(ahead.total - total)} bak ${ahead.name}`,
    equal && `likt med ${equal.name}`,
    behind && `${nf.format(total - behind.total)} foran ${behind.name}`,
  ].filter(Boolean).join(", ");
  const diff = total - goal;
  $("compare").textContent =
    today < 1 ? "Første pushup er 1. januar" :
    parts ? parts[0].toUpperCase() + parts.slice(1) :
    diff === 0 ? "Akkurat i rute" : `${nf.format(Math.abs(diff))} ${diff > 0 ? "foran" : "bak"} målet`;

  $("rows").replaceChildren(...rows.map((p) => {
    const li = document.createElement("li");
    if (p.id === user.uid) li.className = "me";
    const cell = (cls, text) => {
      const span = document.createElement("span");
      span.className = cls;
      span.textContent = text;
      li.append(span);
      return span;
    };
    cell("place", place(p.total));
    cell("name", p.name);
    cell("sum", nf.format(p.total));
    const bar = document.createElement("i");
    bar.style.width = `${goal ? Math.min(100, (p.total / goal) * 100) : 0}%`;
    cell("bar", "").append(bar);
    return li;
  }));
  $("board-note").textContent = goal
    ? `Full strek er målet til og med ${fmt(clamp(today), { day: "numeric", month: "long" })}, ${nf.format(goal)}.`
    : `Hele året blir ${nf.format(goalSum(DAYS))} pushups.`;
}

// Mine egne tall tas fra dagene, så de alltid er ferske.
function leagueRows(league, mine) {
  const others = (leagueMembers[league.id] ?? []).filter((m) => m.id !== user.uid && league.members.includes(m.id));
  return [{ id: user.uid, name: mine.name, total: sum(mine) }, ...others];
}

function renderBoards() {
  const button = (text, pressed, onClick) => {
    const b = document.createElement("button");
    b.textContent = text;
    if (pressed !== null) b.setAttribute("aria-pressed", pressed);
    else b.className = "new";
    b.addEventListener("click", onClick);
    return b;
  };
  const sorted = [...leagues].sort((a, b) => a.name.localeCompare(b.name, "nb"));
  const index = [...$("boards").children].indexOf(document.activeElement);
  const scroll = $("boards").scrollLeft;
  $("boards").replaceChildren(
    button("Alle", !sorted.some((l) => l.id === board), () => selectBoard("all")),
    ...sorted.map((l) => button(l.name, l.id === board, () => selectBoard(l.id))),
    button("+ Ny liga", null, openNewLeague));
  $("boards").scrollLeft = scroll;
  if (index >= 0) $("boards").children[index]?.focus({ preventScroll: true });
}

function selectBoard(id) {
  board = id;
  try { localStorage.setItem("board", id); } catch { /* bare en bekvemmelighet */ }
  render();
}

function renderMonth(mine) {
  const first = (Date.UTC(YEAR, month, 1) - JAN1) / DAY_MS + 1;
  const last = (Date.UTC(YEAR, month + 1, 1) - JAN1) / DAY_MS;
  const name = fmt(first, { month: "long" });
  $("month").textContent = name[0].toUpperCase() + name.slice(1);
  $("prev-month").disabled = month === 0;
  $("next-month").disabled = month === 11;

  let taken = 0, met = 0, passed = 0;
  const cells = [];
  for (let day = first; day <= last; day++) {
    const count = mine.days[day];
    const done = Math.min(1, (count ?? 0) / day);
    taken += count ?? 0;
    if (done === 1) met++;
    // Dagen i dag teller først med når målet er nådd.
    if (day < today || (day === today && done === 1)) passed++;

    const b = document.createElement("button");
    const number = String(day - first + 1);
    b.dataset.day = day;
    b.textContent = number;
    b.disabled = day > today;
    b.classList.toggle("past", day < today);
    b.classList.toggle("now", day === today);
    b.classList.toggle("selected", day === selected);
    b.setAttribute("aria-label", `${number}. ${name}: ${day > today ? `målet er ${day}` : `${count ?? 0} av ${day}`}`);
    if (day === first) b.style.gridColumnStart = ((dateOf(first).getUTCDay() + 6) % 7) + 1;
    if (done > 0) {
      // Et fylt lag med samme tall i hvitt, klippet til hvor mye av målet som er tatt.
      const layer = document.createElement("span");
      layer.textContent = number;
      layer.style.clipPath = `inset(${(1 - done) * 100}% 0 0 0)`;
      b.append(layer);
    }
    cells.push(b);
  }
  const focused = document.activeElement?.dataset?.day;
  $("days").replaceChildren(...cells);
  if (focused) $("days").querySelector(`[data-day="${focused}"]`)?.focus({ preventScroll: true });

  const upcoming = first > today;
  $("month-sum").textContent = nf.format(upcoming ? goalSum(last) - goalSum(first - 1) : taken);
  $("month-sum-label").textContent = upcoming ? `er målet i ${name}` : `pushups i ${name}`;
  $("month-goals").textContent = `${met} av ${passed}`;
  $("month-goals-box").hidden = upcoming;
}

function showTab(tab) {
  $("app").dataset.tab = tab;
  for (const b of $("tabs").children) {
    if (b.dataset.tab === tab) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  scrollTo(0, 0);
}

function renderPeople() {
  const sorted = [...people].sort((a, b) => a.name.localeCompare(b.name, "nb"));
  $("people").replaceChildren(...sorted.map((p) => {
    const li = document.createElement("li");
    const name = document.createElement("span");
    const { joined: time, via } = privates[p.id] ?? {};
    const joined = time?.toDate();
    name.textContent = (p.active ? p.name : `${p.name} (uten tilgang)`) +
      (joined ? `, ble med ${new Intl.DateTimeFormat("nb-NO", { day: "numeric", month: "long" }).format(joined)}${via ? ` via ${via}` : ""}` : "");
    name.classList.toggle("off", !p.active);
    li.append(name);

    const action = (label, change, save) => {
      const b = document.createElement("button");
      b.className = "link";
      b.textContent = label;
      b.addEventListener("click", async () => {
        const data = change();
        if (!data) return;
        $("people-status").textContent = "";
        try {
          await save(data);
        } catch (e) {
          $("people-status").textContent = errorText(e);
        }
      });
      li.append(b);
    };
    action("Endre navn", () => {
      const next = prompt("Nytt navn", p.name)?.trim().slice(0, 30);
      return next ? { name: next } : null;
    }, (data) => updateDoc(doc(db, "players", p.id), data));
    if (p.id !== adminUid) {
      action(p.active ? "Fjern tilgang" : "Gi tilgang", () => ({ active: !p.active }), async (data) => {
        if (!data.active) await leaveAllLeagues(p.id);
        const link = await getDoc(doc(db, "private", p.id));
        const batch = writeBatch(db);
        batch.update(doc(db, "players", p.id), data);
        batch.update(doc(db, "scores", link.data().scoreId), data); // teller bare med når man har tilgang
        await batch.commit();
      });
      action("Slett", () => confirm(`Slette ${p.name} og alle pushupsene? Det kan ikke angres.`),
        () => deletePlayerData(p.id));
    }
    return li;
  }));
}

// ---------- Føring ----------

function select(day) {
  selected = clamp(Math.min(day, Math.max(today, 1)));
  month = dateOf(selected).getUTCMonth();
  resetDraft();
  status($("log-form"), "");
  render();
}

function resetDraft() {
  draft = null;
  $("count").value = "";
}

async function save(count) {
  const form = $("log-form");
  const day = selected;
  const date = fmt(day, { day: "numeric", month: "long" });
  const say = (text, isError) => { if (selected === day) status(form, text, isError); };
  $("count").blur();
  resetDraft();
  say("Lagrer …");
  const slow = setTimeout(
    () => say("Får ikke kontakt med databasen. La siden stå åpen til det står at tallet er lagret."), 5000);
  try {
    const total = sum(myLog) - (myLog.days[day] ?? 0) + (count ?? 0);
    const batch = writeBatch(db);
    batch.update(doc(db, "logs", user.uid),
      new FieldPath("days", String(day)), count ?? deleteField(),
      "lastDay", day);
    if (myScoreId) batch.update(doc(db, "scores", myScoreId), { total });
    await batch.commit();
    say(count === null ? `Fjernet føringen for ${date}.` : `Lagret ${plural(count, "pushup", "pushups")} ${date}.`);
  } catch (e) {
    console.error(e);
    say(errorText(e), true);
    // Behold tallet i feltet, så det er lett å prøve igjen.
    if (selected === day && draft === null && count !== null) {
      draft = String(count);
      render();
    }
  } finally {
    clearTimeout(slow);
  }
}

$("count").addEventListener("input", () => {
  const count = me().days[selected];
  const { value, validity } = $("count");
  draft = value === String(count ?? "") && !validity.badInput ? null : value;
  status($("log-form"), "");
  renderSave(count, selected > today);
});
// Enter skal lagre et tall som er skrevet, men aldri føre hele dagsmålet ved et uhell.
$("count").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && draft === null) event.preventDefault();
});
$("log-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (selected > dayNow()) return;
  if (draft === null) save(selected);
  else save(draft === "" ? null : Number(draft));
});
$("prev").addEventListener("click", () => select(selected - 1));
$("next").addEventListener("click", () => select(selected + 1));
$("to-today").addEventListener("click", () => select(today));

for (const b of $("tabs").children) b.addEventListener("click", () => showTab(b.dataset.tab));
$("days").addEventListener("click", (event) => {
  const b = event.target.closest("button");
  if (!b) return;
  select(Number(b.dataset.day));
  showTab("today");
});
for (const [id, step] of [["prev-month", -1], ["next-month", 1]]) {
  $(id).addEventListener("click", () => {
    month += step;
    renderMonth(me());
  });
}

// Menyen lukkes når man velger noe eller trykker utenfor.
document.addEventListener("click", (event) => {
  if (!event.target.closest("#menu summary")) $("menu").open = false;
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") $("menu").open = false;
});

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

onSubmit($("setup-form"), ({ name }) => {
  const batch = writeBatch(db);
  addPlayer(batch, user.uid, name.trim());
  return batch.commit();
});

$("open-name").addEventListener("click", () => {
  const input = $("name-form").elements.name;
  input.value = me().name;
  status($("name-form"), "");
  $("name").showModal();
  input.select();
});
onSubmit($("name-form"), async (data) => {
  const form = $("name-form");
  const name = data.name.trim();
  if (!name) return status(form, "Skriv inn et navn.", true);
  const taken = people.some((p) => p.id !== user.uid && p.name.toLowerCase() === name.toLowerCase());
  if (taken) return status(form, "En annen deltaker bruker allerede dette navnet.", true);
  await updateDoc(doc(db, "players", user.uid), { name });
  status(form, `Lagret. Du heter nå ${name}.`);
});

// ---------- Hvem som ser tallene mine ----------

const sharingMode = (p) => p.open ? "all" : p.listed === false ? "leagues" : "some";

function renderSharing() {
  const mode = $("sharing-form").who.value;
  $("viewers-box").hidden = mode !== "some";
  $("sharing-help").textContent = {
    all: "Alle deltakere ser navnet og pushupsene dine.",
    leagues: "Andre deltakere ser verken navnet eller tallene dine. Medlemmene i ligaene dine ser navnet og totalen.",
    some: "De du velger, ser tallene dine. Andre deltakere ser bare navnet. Medlemmene i ligaene dine ser navnet og totalen.",
  }[mode];
}

$("open-sharing").addEventListener("click", () => {
  const form = $("sharing-form");
  const mine = me();
  form.who.value = sharingMode(mine);
  const others = people.filter((p) => p.active && p.listed !== false && p.id !== user.uid)
    .sort((a, b) => a.name.localeCompare(b.name, "nb"));
  $("viewers").replaceChildren(...others.map((p) => {
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.name = "viewer";
    box.value = p.id;
    box.checked = mine.viewers.includes(p.id);
    label.append(box, p.name);
    return label;
  }));
  $("no-viewers").hidden = others.length > 0;
  renderSharing();
  status(form, "");
  $("sharing").showModal();
});
$("sharing-form").addEventListener("change", () => {
  renderSharing();
  status($("sharing-form"), "");
});
onSubmit($("sharing-form"), async () => {
  const form = $("sharing-form");
  const mode = form.who.value;
  const open = mode === "all";
  const viewers = mode === "leagues" ? [] :
    [...form.querySelectorAll("[name=viewer]:checked")].map((box) => box.value);
  const batch = writeBatch(db);
  batch.update(doc(db, "logs", user.uid), { open, viewers });
  batch.update(doc(db, "players", user.uid), { listed: mode !== "leagues" });
  await batch.commit();
  status(form, open ? "Lagret. Alle deltakere ser tallene dine." :
    mode === "leagues" ? "Lagret. Bare ligaene dine ser deg." :
    viewers.length ? `Lagret. ${plural(viewers.length, "deltaker", "deltakere")} ser tallene dine.` :
    "Lagret. Bare du og ligaene dine ser tallene dine.");
});

onSubmit($("password-form"), async ({ current, next }) => {
  await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(auth.currentUser.email, current));
  await updatePassword(auth.currentUser, next);
  $("password-form").reset();
  status($("password-form"), "Passordet er byttet.");
});

for (const id of ["logout", "blocked-logout"]) $(id).addEventListener("click", () => signOut(auth));
$("blocked-login").addEventListener("click", () => show("login"));
$("open-password").addEventListener("click", () => $("password").showModal());
$("open-admin").addEventListener("click", () => {
  $("people-status").textContent = $("invite-status").textContent = "";
  renderPeople();
  renderInvite();
  $("admin").showModal();
});
for (const b of document.querySelectorAll("[data-close]")) {
  b.addEventListener("click", () => b.closest("dialog").close());
}

// ---------- Nye deltakere ----------

function connectAuth(app) {
  const a = getAuth(app);
  if (firebaseConfig.authEmulator) connectAuthEmulator(a, firebaseConfig.authEmulator); // bare for lokal testing
  return a;
}

// En deltaker består av fire dokumenter. Totalen ligger for seg selv under en tilfeldig ID,
// slik at alle kan regne ut plassen sin uten å se hvem totalen tilhører.
function addPlayer(batch, uid, name, { invite, via } = {}) {
  // Den som kommer inn gjennom en liga, vises bare der til de velger noe annet.
  const open = !via;
  const score = doc(collection(db, "scores"));
  batch.set(doc(db, "players", uid), { name, active: true, listed: open });
  batch.set(doc(db, "logs", uid), { days: {}, open, viewers: [] });
  // Reglene bruker invitasjonskoden til å sjekke at personen har en gyldig lenke.
  batch.set(doc(db, "private", uid), { scoreId: score.id, ...(invite && { invite, joined: serverTimestamp() }), ...(via && { via }) });
  batch.set(score, { total: 0, active: true });
}

// Koden står etter # i lenken. Den delen sender nettleseren aldri til serveren.
const readInvite = () => location.hash.match(/^#bli-med=([a-z0-9]{24})$/)?.[1] ?? null;
let inviteCode = readInvite();
let joining = false;
addEventListener("hashchange", () => { if (readInvite()) location.reload(); });

function forgetInvite() {
  inviteCode = null;
  history.replaceState(null, "", location.pathname);
}

let invite = null;   // innholdet i lenken: utløp, og eventuelt hvilken liga
let isNewPlayer = true;

// Viser skjemaet for den som åpner en lenke. Har man bruker fra før, gjelder det bare ligaen.
async function showJoin(playerExists = false) {
  const snap = await getDoc(doc(db, "invites", inviteCode));
  invite = snap.data();
  if (!invite || invite.expires.toDate() <= new Date()) {
    forgetInvite();
    return block("Invitasjonslenken har gått ut eller er stoppet. Be om en ny.", Boolean(user), !user);
  }
  isNewPlayer = !playerExists;
  renderJoin();
  show("join");
}

function renderJoin() {
  const { leagueName } = invite;
  $("join-title").textContent = `Bli med ${leagueName ? `i ${leagueName}` : "på Pushups 2027"}`;
  $("join-intro").textContent = (leagueName ? "En liga i Pushups 2027. " : "") +
    "Én mer for hver dag. 1 den 1. januar, 365 på nyttårsaften.";
  $("join-sharing").textContent = !leagueName
    ? "De andre deltakerne ser navnet og pushupsene dine. Hvem som ser tallene, kan du endre etterpå."
    : "Medlemmene i ligaen ser navnet og totalen din." +
      (isNewPlayer ? " Andre deltakere ser deg ikke, med mindre du velger det etterpå." : "");
  $("join-name").hidden = $("join-name").disabled = !isNewPlayer;
  $("join-account").hidden = $("join-account").disabled = Boolean(user);
  $("join-login").textContent = !user ? "Jeg har allerede bruker" : isNewPlayer ? "Bruk en annen konto" : "Ikke nå";
}

$("join-login").addEventListener("click", () => {
  if (!user) return show("login");
  if (isNewPlayer) return signOut(auth);
  forgetInvite();
  startSession(user);
});
onSubmit($("join-form"), async (data) => {
  const form = $("join-form");
  const name = data.name?.trim();
  if (isNewPlayer && !name) return status(form, "Skriv inn et navn.", true);
  joining = true; // ikke la innloggingen åpne siden før deltakeren er lagret
  try {
    if (!user) user = await createAccount(data.email.trim(), data.password);
    const existing = await getDoc(doc(db, "players", user.uid));
    isNewPlayer = !existing.exists();
    if (isNewPlayer) {
      const batch = writeBatch(db);
      addPlayer(batch, user.uid, name, { invite: inviteCode, via: invite.leagueName });
      await batch.commit();
      isNewPlayer = false;
    }
    if (invite.league) await joinLeague(existing.data()?.name ?? name);
  } catch (e) {
    // Kontoen kan være laget selv om resten stoppet. Da gjenstår bare det siste.
    renderJoin();
    if (e.code === "permission-denied") {
      return status(form, !invite.league ? "Invitasjonslenken virker ikke lenger. Be om en ny." :
        isNewPlayer ? "Lenken virker ikke for nye brukere nå. Be den som styrer pushupsiden om en invitasjon." :
        `Du kom ikke inn i ligaen. Den kan være full (maks ${LEAGUE_MAX}), eller lenken er stoppet.`, true);
    }
    throw e;
  } finally {
    joining = false;
  }
  forgetInvite();
  startSession(user);
});

async function createAccount(email, password) {
  try {
    return (await createUserWithEmailAndPassword(auth, email, password)).user;
  } catch (e) {
    if (e.code !== "auth/email-already-in-use") throw e;
    // Har personen skrevet riktig passord til en konto som finnes, logger vi bare inn.
    return (await signInWithEmailAndPassword(auth, email, password).catch(() => { throw e; })).user;
  }
}

// ---------- Invitasjonslenke (bare administrator) ----------

const INVITE_DAYS = 7;
const inviteUrl = (code) => `${location.origin}${location.pathname}#bli-med=${code}`;
const inviteExpiry = () => new Date(Date.now() + INVITE_DAYS * DAY_MS);
const fmtExpiry = (time) => new Intl.DateTimeFormat("nb-NO",
  { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(time.toDate());

async function copyText(button, text) {
  await navigator.clipboard.writeText(text);
  button.textContent = "Kopiert";
  setTimeout(() => { button.textContent = "Kopier lenken"; }, 2000);
}

function randomCode() {
  const chars = "abcdefghijklmnopqrstuvwxyz012345"; // 32 tegn, så alle er like sannsynlige
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), (x) => chars[x % 32]).join("");
}

function renderInvite() {
  const current = invites[0];
  const active = current && current.expires.toDate() > new Date();
  $("invite-info").textContent = active
    ? `Alle med lenken kan bli med, til og med ${fmtExpiry(current.expires)}.`
    : `Lag en lenke du kan dele. Den virker i ${INVITE_DAYS} dager, og alle som har den, kan lage sin egen bruker.`;
  $("invite-link").hidden = $("copy").hidden = $("stop-invite").hidden = !active;
  $("invite-link").textContent = active ? inviteUrl(current.id) : "";
  $("new-invite").textContent = active ? "Bytt til ny lenke" : "Lag lenke";
  $("league-join").checked = leagueJoin;
}

// Det finnes bare én slik lenke om gangen, så en ny lenke stopper den gamle.
async function replaceInvite(create) {
  const batch = writeBatch(db);
  for (const old of invites) batch.delete(doc(db, "invites", old.id));
  if (create) batch.set(doc(db, "invites", randomCode()), { expires: inviteExpiry() });
  await tell("invite-status", batch.commit(), create ? "Ny lenke er klar." : "Lenken er stoppet.");
}

// Viser hvordan det gikk. Gir true hvis det gikk bra.
async function tell(id, work, done) {
  $(id).textContent = "";
  try {
    await work;
    $(id).textContent = done;
    return true;
  } catch (e) {
    console.error(e);
    $(id).textContent = errorText(e);
    return false;
  }
}
$("new-invite").addEventListener("click", () => replaceInvite(true));
$("stop-invite").addEventListener("click", () => replaceInvite(false));
$("copy").addEventListener("click", () => copyText($("copy"), inviteUrl(invites[0].id)));
$("league-join").addEventListener("change", () => {
  const on = $("league-join").checked;
  tell("invite-status", setDoc(doc(db, "settings", "app"), { leagueJoin: on }),
    on ? "Ligalenker slipper inn nye brukere." : "Ligalenker virker bare for dem som har bruker.");
});

// ---------- Ligaer ----------

const LEAGUE_MAX = 15; // samme tall står i firestore.rules
const memberDoc = (league, uid) => doc(db, "leagues", league, "members", uid);
const openLeague = () => leagues.find((l) => l.id === board);

function openNewLeague() {
  $("new-league-form").reset();
  status($("new-league-form"), "");
  $("new-league").showModal();
}
onSubmit($("new-league-form"), async (data) => {
  const name = data.name.trim();
  if (!name) return status($("new-league-form"), "Skriv inn et navn.", true);
  const league = doc(collection(db, "leagues"));
  const code = randomCode(), expires = inviteExpiry();
  const batch = writeBatch(db);
  batch.set(league, { name, owner: user.uid, members: [user.uid], invite: code, expires });
  batch.set(memberDoc(league.id, user.uid), { name: me().name, total: sum(myLog), code });
  batch.set(doc(db, "invites", code), { expires, league: league.id, leagueName: name });
  await batch.commit();
  $("new-league").close();
  selectBoard(league.id);
  showLeague();
});

async function joinLeague(name) {
  const log = await getDoc(doc(db, "logs", user.uid));
  const batch = writeBatch(db);
  batch.update(doc(db, "leagues", invite.league), { members: arrayUnion(user.uid) });
  // Reglene sammenligner koden med den som gjelder for ligaen.
  batch.set(memberDoc(invite.league, user.uid), { name, total: sum(log.data()), code: inviteCode });
  try {
    await batch.commit();
  } catch (e) {
    // Avslag kan bety at man alt er medlem.
    const mine = await getDocs(query(collection(db, "leagues"), where("members", "array-contains", user.uid)));
    if (!mine.docs.some((d) => d.id === invite.league)) throw e;
  }
  try { localStorage.setItem("board", invite.league); } catch { /* bare en bekvemmelighet */ }
  nextTab = "board";
}

function showLeague() {
  $("league-status").textContent = "";
  renderLeague();
  $("league").showModal();
}
$("open-league").addEventListener("click", showLeague);

function renderLeague() {
  const league = openLeague();
  if (!league) return $("league").close();
  const owner = league.owner === user.uid;
  const active = league.invite && league.expires.toDate() > new Date();
  const full = league.members.length >= LEAGUE_MAX;
  $("league-title").textContent = league.name;
  $("league-info").textContent =
    full ? "Ligaen er full." :
    active ? `Alle med lenken kan bli med, til og med ${fmtExpiry(league.expires)}.` :
    owner ? `Lag en lenke du kan dele. Den virker i ${INVITE_DAYS} dager.` :
    "Invitasjonslenken har gått ut. Den som styrer ligaen, kan lage en ny.";
  const showLink = active && !full;
  $("league-link").hidden = $("league-copy").hidden = !showLink;
  $("league-link").textContent = showLink ? inviteUrl(league.invite) : "";
  $("league-new-link").hidden = !owner || full;
  $("league-new-link").textContent = active ? "Bytt til ny lenke" : "Lag lenke";
  $("league-stop-link").hidden = !owner || !active;
  $("league-rename").hidden = $("league-delete").hidden = !owner;
  $("league-leave").hidden = league.members.length === 1;
  $("league-count").textContent = `${league.members.length} av ${LEAGUE_MAX} medlemmer`;

  const rows = leagueRows(league, me()).sort((a, b) => a.name.localeCompare(b.name, "nb"));
  $("league-members").replaceChildren(...rows.map((m) => {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = m.name + (m.id === league.owner ? " (styrer ligaen)" : "");
    li.append(name);
    if (owner && m.id !== user.uid) {
      const b = document.createElement("button");
      b.className = "link";
      b.textContent = "Fjern fra ligaen";
      b.addEventListener("click", () => {
        if (!confirm(`Fjerne ${m.name} fra ${league.name}?`)) return;
        // Ny lenke samtidig, ellers kan personen bare bli med igjen.
        const batch = writeBatch(db);
        takeOut(batch, league, m.id);
        tell("league-status", batch.commit().then(() => league.invite && replaceLeagueInvite(league, true)),
          `${m.name} er fjernet, og ligaen har fått ny lenke.`);
      });
      li.append(b);
    }
    return li;
  }));
}

function replaceLeagueInvite(league, create) {
  const batch = writeBatch(db);
  const code = create ? randomCode() : "", expires = inviteExpiry();
  batch.update(doc(db, "leagues", league.id), { invite: code, expires });
  if (league.invite) batch.delete(doc(db, "invites", league.invite));
  if (create) batch.set(doc(db, "invites", code), { expires, league: league.id, leagueName: league.name });
  return batch.commit();
}

// Tar én person ut av ligaen. Styrer personen ligaen, overtar den som har vært med lengst.
// Er personen den siste, slettes ligaen.
function takeOut(batch, league, uid) {
  const rest = league.members.filter((id) => id !== uid);
  batch.delete(memberDoc(league.id, uid));
  if (rest.length) {
    batch.update(doc(db, "leagues", league.id),
      { members: arrayRemove(uid), ...(league.owner === uid && { owner: rest[0] }) });
  } else {
    batch.delete(doc(db, "leagues", league.id));
    if (league.invite) batch.delete(doc(db, "invites", league.invite));
  }
}

async function leaveAllLeagues(uid) {
  const snap = await getDocs(query(collection(db, "leagues"), where("members", "array-contains", uid)));
  for (const d of snap.docs) {
    const batch = writeBatch(db);
    takeOut(batch, { id: d.id, ...d.data() }, uid);
    await batch.commit();
  }
}

$("league-copy").addEventListener("click", () => copyText($("league-copy"), inviteUrl(openLeague().invite)));
$("league-new-link").addEventListener("click", () =>
  tell("league-status", replaceLeagueInvite(openLeague(), true), "Ny lenke er klar."));
$("league-stop-link").addEventListener("click", () =>
  tell("league-status", replaceLeagueInvite(openLeague(), false), "Lenken er stoppet."));
$("league-rename").addEventListener("click", () => {
  const league = openLeague();
  const name = prompt("Nytt navn på ligaen", league.name)?.trim().slice(0, 30);
  if (!name) return;
  const batch = writeBatch(db);
  batch.update(doc(db, "leagues", league.id), { name });
  if (league.invite) batch.update(doc(db, "invites", league.invite), { leagueName: name });
  tell("league-status", batch.commit(), "Navnet er endret.");
});
$("league-leave").addEventListener("click", async () => {
  const league = openLeague();
  if (!confirm(`Melde deg ut av ${league.name}?`)) return;
  const batch = writeBatch(db);
  takeOut(batch, league, user.uid);
  if (await tell("league-status", batch.commit(), "")) $("league").close();
});
$("league-delete").addEventListener("click", async () => {
  const league = openLeague();
  if (!confirm(`Slette ${league.name} for alle medlemmene? Pushupsene deres blir ikke slettet.`)) return;
  const batch = writeBatch(db);
  for (const uid of league.members) batch.delete(memberDoc(league.id, uid));
  batch.delete(doc(db, "leagues", league.id));
  if (league.invite) batch.delete(doc(db, "invites", league.invite));
  if (await tell("league-status", batch.commit(), "")) $("league").close();
});

function listenToLeagues() {
  listen(query(collection(db, "leagues"), where("members", "array-contains", user.uid)), (snap) => {
    leagues = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    for (const id of Object.keys(memberListeners)) {
      if (leagues.some((l) => l.id === id)) continue;
      memberListeners[id]();
      delete memberListeners[id];
      delete leagueMembers[id];
    }
    for (const d of snap.docs) {
      // Reglene slipper meg først til medlemmene når ligaen er lagret i databasen.
      if (memberListeners[d.id] || d.metadata.hasPendingWrites) continue;
      memberListeners[d.id] = onSnapshot(collection(db, "leagues", d.id, "members"), (members) => {
        leagueMembers[d.id] = members.docs.map((m) => ({ id: m.id, ...m.data() }));
        update();
      }, (e) => {
        console.error(e); // skjer når man blir tatt ut av ligaen
        delete memberListeners[d.id];
      });
    }
    update();
  }, { includeMetadataChanges: true });
}

// Holder navnet og totalen min oppdatert i hver liga.
function syncLeagues() {
  const mine = me();
  const now = { name: mine.name, total: sum(mine) };
  for (const league of leagues) {
    const saved = leagueMembers[league.id]?.find((m) => m.id === user.uid);
    if (!saved || syncFailed.has(league.id)) continue;
    if (saved.name === now.name && saved.total === now.total) continue;
    Object.assign(saved, now); // så samme endring ikke sendes flere ganger
    updateDoc(memberDoc(league.id, user.uid), now).catch((e) => {
      console.error(e);
      syncFailed.add(league.id);
    });
  }
}

// ---------- Sletting ----------

async function deletePlayerData(uid) {
  await leaveAllLeagues(uid);
  const link = await getDoc(doc(db, "private", uid));
  const batch = writeBatch(db);
  if (link.exists()) batch.delete(doc(db, "scores", link.data().scoreId));
  for (const name of ["logs", "private", "players"]) batch.delete(doc(db, name, uid));
  await batch.commit();
}

for (const id of ["open-delete", "blocked-delete"]) {
  $(id).addEventListener("click", () => {
    $("delete-form").reset();
    status($("delete-form"), "");
    $("delete").showModal();
  });
}
onSubmit($("delete-form"), async ({ password }) => {
  const account = auth.currentUser;
  await reauthenticateWithCredential(account, EmailAuthProvider.credential(account.email, password));
  stopListening();
  try {
    await deletePlayerData(account.uid);
    goodbye = "Kontoen din og alt som var lagret om deg, er slettet.";
    await deleteUser(account);
  } catch (e) {
    goodbye = "";
    console.error(e);
    block("Noe stoppet slettingen før den var ferdig. Prøv igjen.", true);
  }
});

// ---------- Oppstart ----------

function start() {
  if (Object.values(firebaseConfig).includes("LIM_INN") || adminUid.startsWith("LIM_INN")) {
    return block("Firebase er ikke koblet til ennå. Følg stegene i README.md og fyll ut config.js.");
  }
  const app = initializeApp(firebaseConfig);
  auth = connectAuth(app);
  db = getFirestore(app);

  onAuthStateChanged(auth, (u) => { if (!joining) startSession(u); });
}

async function startSession(u) {
  stopListening();
  user = u;
  people = [];
  myLog = null;
  openLogs = {};
  sharedLogs = {};
  scores = [];
  myScoreId = null;
  scoreChecked = false;
  invites = [];
  privates = {};
  leagues = [];
  leagueMembers = {};
  syncFailed = new Set();
  for (const d of document.querySelectorAll("dialog[open]")) d.close();
  for (const f of document.querySelectorAll("form")) { f.reset(); status(f, ""); }
  show("loading");

  try {
    if (!u) {
      if (inviteCode && !goodbye) return await showJoin();
      show("login");
      status($("login-form"), goodbye);
      goodbye = "";
      return;
    }
    const isAdmin = u.uid === adminUid;
    if (!isAdmin) {
      const player = await getDoc(doc(db, "players", u.uid));
      if (user !== u) return; // logget ut i mellomtiden
      if (!player.exists()) {
        if (inviteCode) return await showJoin();
        return block("Kontoen din er ikke med i konkurransen. Åpne en invitasjonslenke for å bli med.", true);
      }
      if (!player.data().active) return block("Du har ikke lenger tilgang til telleren. Snakk med den som styrer den.", true);
    }
    if (inviteCode) {
      // Den som har bruker, kan bare bruke lenken til å bli med i en liga.
      const snap = await getDoc(doc(db, "invites", inviteCode));
      if (snap.data()?.league) return await showJoin(true);
      forgetInvite();
    }

    $("open-admin").hidden = !isAdmin;
    $("open-delete").hidden = isAdmin; // uten administrator kan ingen styre telleren
    today = dayNow();
    selected = clamp(today);
    month = dateOf(selected).getUTCMonth();
    draft = null;
    try { board = localStorage.getItem("board") ?? "all"; } catch { board = "all"; }
    showTab(nextTab);
    nextTab = "today";
    listenToPeople();
  } catch (e) {
    console.error(e);
    block(errorText(e), Boolean(u));
  }
}

function stopListening() {
  for (const stop of [...listeners, ...Object.values(memberListeners)]) stop();
  listeners = [];
  memberListeners = {};
}

function listen(source, onData, options = {}) {
  listeners.push(onSnapshot(source, options, onData, (e) => {
    console.error(e);
    stopListening();
    for (const d of document.querySelectorAll("dialog[open]")) d.close();
    block(e.code !== "permission-denied" ? errorText(e) :
      user.uid === adminUid ? "Databasen sa nei. Publiser den nyeste firestore.rules i Firebase, og last siden på nytt." :
      "Du har ikke lenger tilgang til telleren. Snakk med den som styrer den.", true);
  }));
}

function listenToPeople() {
  const isAdmin = user.uid === adminUid;
  let mine = null, others = [], started = false;
  const merge = () => {
    people = [mine, ...others.filter((p) => p.id !== user.uid)];
    update();
  };
  listen(doc(db, "players", user.uid), (snap) => {
    if (!snap.exists()) {
      // Et tomt svar fra mellomlageret betyr bare at vi ikke har nett ennå.
      if (snap.metadata.fromCache) return;
      if (isAdmin) return show("setup");
      stopListening();
      return block("Kontoen din er ikke lenger med i konkurransen.", true);
    }
    mine = { id: snap.id, ...snap.data() };
    // Reglene slipper meg først til resten når deltakeren min er lagret i databasen.
    if (!started && !snap.metadata.hasPendingWrites) {
      started = true;
      const all = collection(db, "players");
      // Den som bare vises i ligaene sine, ligger ikke i listen til de andre.
      listen(isAdmin ? all : query(all, where("listed", "==", true)), (list) => {
        others = list.docs.map((d) => ({ id: d.id, ...d.data() }));
        if (isAdmin) markListed(others);
        merge();
      });
      listenToNumbers();
      listenToLeagues();
    }
    merge();
  }, { includeMetadataChanges: true });
}

// Deltakere fra før ligaene kom, mangler feltet som sier at navnet vises for alle.
function markListed(all) {
  const old = all.filter((p) => p.listed === undefined);
  if (!old.length) return;
  const batch = writeBatch(db);
  for (const p of old) batch.update(doc(db, "players", p.id), { listed: true });
  batch.commit().catch(console.error);
}

function listenToNumbers() {
  const logs = collection(db, "logs");
  const byId = (snap) => Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]));
  listen(doc(db, "logs", user.uid), (snap) => {
    myLog = snap.exists() ? snap.data() : null;
    if (!myLog && !snap.metadata.fromCache && user.uid !== adminUid) {
      block("Telleren er oppdatert. Den som styrer den, må logge inn én gang før du kan bruke den.", true);
    }
    update();
  });
  listen(query(logs, where("open", "==", true)), (snap) => { openLogs = byId(snap); update(); });
  listen(query(logs, where("viewers", "array-contains", user.uid)), (snap) => { sharedLogs = byId(snap); update(); });
  listen(collection(db, "scores"), (snap) => {
    scores = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    update();
  });
  if (user.uid === adminUid) {
    listen(collection(db, "invites"), (snap) => {
      invites = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((i) => !i.league);
      update();
    });
    listen(doc(db, "settings", "app"), (snap) => {
      leagueJoin = snap.data()?.leagueJoin ?? true;
      update();
    });
    listen(collection(db, "private"), (snap) => {
      privates = byId(snap);
      update();
    });
  }
  listen(doc(db, "private", user.uid), (snap) => {
    myScoreId = snap.data()?.scoreId ?? null;
    update();
  });
}

function update() {
  if (!me()) return;
  show("app");
  render();
  checkScore();
  syncLeagues();
}

// Retter totalen én gang per innlogging, hvis den ikke stemmer med dagene.
function checkScore() {
  const mine = scores.find((x) => x.id === myScoreId);
  if (scoreChecked || !mine) return;
  scoreChecked = true;
  const total = sum(myLog);
  if (mine.total !== total) updateDoc(doc(db, "scores", myScoreId), { total }).catch(console.error);
}

start();
