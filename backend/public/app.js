const $ = (id) => document.getElementById(id);
const PLACEHOLDERS = { username: "Start of a username", user_id: "Start of a player ID" };

// Same date as terms.html. Changing it asks every visitor to agree again.
const TERMS_DATE = "2026-12-23";

const agreement = $("agreement");
const query = $("query");
const rows = $("rows");
const scroller = $("scroller");
const status = $("status");

let next = "";
let loading = false;
let list = 0;
let total = null;

async function getJson(url) {
  const response = await fetch(url);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

function showStatus() {
  const shown = rows.rows.length;
  const searching = query.value.trim() !== "";
  if (shown === 0) status.textContent = searching ? "No match. This player may not be recorded yet." : "No players yet.";
  else if (next) status.textContent = `${shown.toLocaleString()}${searching || total === null ? "" : ` of ${total.toLocaleString()}`} loaded. Scroll for more.`;
  else status.textContent = `${shown.toLocaleString()} ${shown === 1 ? "player" : "players"}`;
}

const nearEnd = () => scroller.scrollTop + scroller.clientHeight * 2 > scroller.scrollHeight;

async function loadPage() {
  if (loading || next === null) return;
  loading = true;
  const thisList = list;
  try {
    const by = document.querySelector("[name=by]:checked").value;
    const params = new URLSearchParams({ by, q: query.value, after: next });
    const page = await getJson(`/api/players?${params}`);
    if (thisList !== list) return;
    rows.append(...page.players.map((player) => {
      const row = document.createElement("tr");
      row.insertCell().textContent = player.username;
      row.insertCell().textContent = player.user_id;
      return row;
    }));
    next = page.next;
    showStatus();
  } catch (error) {
    if (thisList === list) status.textContent = `${error.message || "Could not load players."} Scroll to try again.`;
    return;
  } finally {
    if (thisList === list) loading = false;
  }
  if (nearEnd()) loadPage();
}

function restart() {
  list++;
  next = "";
  loading = false;
  rows.replaceChildren();
  scroller.scrollTop = 0;
  status.textContent = "Loading…";
  loadPage();
}

async function loadStats() {
  const stats = await getJson("/api/stats");
  total = stats.total;
  $("total").textContent = total.toLocaleString();
  $("contributors").textContent = stats.contributors.toLocaleString();
  $("updated").textContent = stats.updated_at
    ? new Date(stats.updated_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    : "not yet";
}

scroller.addEventListener("scroll", () => { if (nearEnd()) loadPage(); }, { passive: true });

let typing;
query.addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(restart, 250);
});
$("by").addEventListener("change", (event) => {
  query.placeholder = PLACEHOLDERS[event.target.value];
  restart();
});

function enter() {
  document.querySelector("main").hidden = false;
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  loadStats().catch(() => { $("updated").textContent = "unavailable"; });
  restart();
}

function hasAgreed() {
  try {
    return localStorage.getItem("agreedTerms") === TERMS_DATE;
  } catch {
    return false;
  }
}

agreement.addEventListener("submit", () => {
  try {
    localStorage.setItem("agreedTerms", TERMS_DATE);
  } catch {
    // Storage is blocked, so the next visit asks again.
  }
  enter();
});
// Escape closes a dialog without agreeing.
agreement.addEventListener("close", () => {
  if (document.querySelector("main").hidden) agreement.showModal();
});

if (hasAgreed()) enter();
else agreement.showModal();
