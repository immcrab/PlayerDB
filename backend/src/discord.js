const MESSAGES_PER_SUBMISSION = 10;
const TRIES = 4;

export const playerEmbed = ({ user_id, username }) => ({
  title: "New player",
  color: 0x9cc3e6,
  fields: [
    { name: "Username", value: username, inline: true },
    { name: "Player ID", value: `\`${user_id}\``, inline: true },
  ],
});

async function post(webhook, embeds) {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ embeds }),
    });
    if (response.ok) return;
    if (response.status !== 429 || attempt === TRIES) throw new Error(`Discord answered ${response.status}`);
    const seconds = Number(response.headers.get("Retry-After")) || 1;
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  }
}

// shortcut: an alert Discord keeps refusing is logged and lost, add a queue if its limit of about 30 a minute is reached.
export async function announce(env, players) {
  if (!env.DISCORD_WEBHOOK) return;
  // One message per player. Above 10 players they share messages, because the Worker has 30 seconds to finish.
  const perMessage = Math.ceil(players.length / MESSAGES_PER_SUBMISSION);
  for (let start = 0; start < players.length; start += perMessage) {
    try {
      await post(env.DISCORD_WEBHOOK, players.slice(start, start + perMessage).map(playerEmbed));
    } catch (error) {
      console.error("Discord alert failed:", error.message.replace(env.DISCORD_WEBHOOK, "webhook"));
    }
  }
}
