const $ = (id) => document.getElementById(id);
const FIELDS = {
  username: { label: "Username", placeholder: "Start of a username" },
  user_id: { label: "Player ID", placeholder: "Start of a player ID" },
};

const form = $("search-form");
const query = $("query");
const status = $("status");
const results = $("results");
let latestSearch = 0;

async function getJson(url) {
  const response = await fetch(url);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

async function loadStats() {
  const stats = await getJson("/api/stats");
  $("total").textContent = stats.total.toLocaleString();
  $("contributors").textContent = stats.contributors.toLocaleString();
  $("updated").textContent = stats.updated_at
    ? new Date(stats.updated_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    : "Not yet";
}

form.addEventListener("change", (event) => {
  if (event.target.name !== "field") return;
  const field = FIELDS[event.target.value];
  $("query-label").textContent = field.label;
  query.placeholder = field.placeholder;
});

/** Shows players that match `params`, or the first players when it is empty. */
async function showPlayers(params) {
  const listing = !params;
  const thisSearch = ++latestSearch;
  status.textContent = listing ? "Loading…" : "Searching…";
  results.hidden = true;
  try {
    const { players, more } = await getJson(`/api/players?${params ?? ""}`);
    if (thisSearch !== latestSearch) return;

    results.tBodies[0].replaceChildren(...players.map((player) => {
      const row = document.createElement("tr");
      row.insertCell().textContent = player.username;
      row.insertCell().textContent = player.user_id;
      return row;
    }));
    results.hidden = players.length === 0;
    if (listing) {
      if (players.length === 0) status.textContent = "No players yet.";
      else if (more) status.textContent = `First ${players.length} players by name. Search or download to see the rest.`;
      else status.textContent = "All players by name";
    } else if (players.length === 0) status.textContent = "No match. This player may not be recorded yet.";
    else if (more) status.textContent = `First ${players.length} matches. Type more to narrow it down.`;
    else status.textContent = players.length === 1 ? "1 match" : `${players.length} matches`;
  } catch (error) {
    if (thisSearch === latestSearch) status.textContent = error.message || "Search failed. Try again.";
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  showPlayers(new URLSearchParams({ [form.elements.field.value]: query.value }));
});

showPlayers();

loadStats().catch(() => { $("updated").textContent = "Unavailable"; });
