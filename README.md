# PlayerDB

A community database of Gorilla Tag player IDs and usernames. People who install the mod add the
players they meet in public lobbies. It does not contain every Gorilla Tag player.

- **Website and search:** https://playerdb.imcrabfr.workers.dev
- **Live files:** [raw JSON](https://playerdb.imcrabfr.workers.dev/raw/players.json) and [raw CSV](https://playerdb.imcrabfr.workers.dev/raw/players.csv)
- **Copy in this repository:** [`database/players.json`](database/players.json) and [`database/players.csv`](database/players.csv)
- **Total and last update:** the newest `Update database: N players` commit, or the website
- **Mod version:** 1.1.0

Each record holds two fields, and each `user_id` appears once:

```json
{"user_id":"A1B2C3D4E5F60718","username":"MONKE"}
```

## Install the mod

You need Gorilla Tag for PC and [BepInEx 5](https://github.com/BepInEx/BepInEx/releases) (x64). Nothing else.

1. Install BepInEx into the Gorilla Tag folder and start the game once.
2. Download `PlayerDB.zip` from [Releases](https://github.com/immcrab/PlayerDB/releases/latest).
3. Unzip it into the Gorilla Tag folder. You should get `BepInEx/plugins/PlayerDB/PlayerDB.dll`.
4. Start the game and join a lobby. That is all: the mod shares the players you meet from then on.

On the first start a panel on the **desktop window**, not inside the headset, says that contributing is on. Press
**F8** to open it again. It shows the server status, the number of records waiting and sent, and buttons to clear
unsent records or turn PlayerDB off.

If no panel appears, set `HideManagerGameObject = true` in `BepInEx/config/BepInEx.cfg` and check
`BepInEx/LogOutput.log` for a PlayerDB line.

To uninstall, delete `BepInEx/plugins/PlayerDB`, `BepInEx/config/com.playerdb.gorillatag.cfg` and
`BepInEx/config/PlayerDB.pending.json`.

## What is collected

**Installing the mod turns contributing on.** While it is on:

| Data | Where it goes |
| --- | --- |
| Player ID and username of other players in public lobbies | Sent to the server, then published here |
| A random contributor ID made by the mod | Kept on the server to count contributors, never published |
| Your IP address | Kept on the server until the next day for the daily limit, never published |

Your own player ID, lobby codes, times, voice and position are not collected. Private lobbies are skipped. Records
wait in `PlayerDB.pending.json` while you are offline. Turning PlayerDB off deletes the ones that were not sent.

**To have a record removed**, open an issue with the player ID. It is deleted and blocked from being added again.
Older commits still contain it unless the repository history is rewritten.

## How it works

```
mod  ->  POST /api/submissions  ->  Cloudflare Worker + D1  ->  one commit every 15 minutes, only if data changed
```

- `user_id` is the primary key, and each submission is one transaction, so simultaneous submissions cannot create
  duplicates. A new username updates the existing row.
- The server accepts IDs of 8 to 16 hexadecimal digits and reduces names to the game's own format (A-Z, 0-9, 12
  characters). It allows 50 records per submission, 10 submissions per minute and 3,000 records per day per address.
- Only the server holds the GitHub token. If GitHub fails or limits it, the change stays queued for the next run.

### Known limits

- The server cannot prove that a submitted ID is a real player or that a name is current. Limits slow down abuse but
  do not stop a determined person.
- The free Cloudflare plan allows 10 ms of CPU time per run and 100,000 database writes a day. A large database will
  need the paid plan.
- A Gorilla Tag update can change the player list API. The mod then logs an error and collects nothing.

## Run your own server

Needs Node.js 22 or newer and a Cloudflare account.

1. Create a [fine-grained GitHub token](https://github.com/settings/personal-access-tokens/new) limited to this
   repository, with **Contents: Read and write** and nothing else.
2. In `backend/`:

   ```
   npm install
   npx wrangler d1 create playerdb
   ```

   Put the printed `database_id` into `wrangler.jsonc`, and set `GITHUB_REPO` to your repository.
3. Run `npm run deploy`, then `npx wrangler secret put GITHUB_TOKEN` and paste the token.
4. Set `DefaultApiUrl` in `mod/Plugin.cs` to the Worker address and build the mod.

Remove a player:

```
npx wrangler d1 execute playerdb --remote --command "INSERT INTO removed_players VALUES ('PLAYER_ID')"
```

## Build and release the mod

Needs the .NET SDK and a game folder with BepInEx installed. Pass the folder with `-p:GamePath="..."`, or set
`GamePath` in `mod/PlayerDB.csproj.user`. GitHub Actions cannot build it, because the game files may not be
redistributed.

```
mod/package.ps1
gh release create v1.1.0 dist/PlayerDB.zip --title "PlayerDB 1.1.0"
```

Change the version in both `mod/PlayerDB.csproj` and `mod/Plugin.cs`.

## Tests

```
cd backend && npm test
dotnet run --project mod/tests
```

The backend tests run the real Worker and database locally against a fake GitHub. The mod tests cover the queue,
offline handling and uploads. Reading players from a live lobby has to be checked in the game.

## License

[MIT](LICENSE). The website bundles Roboto, Roboto Slab and Roboto Mono from Google Fonts, which keep their own open
licenses. This product is not affiliated with Another Axiom Inc. or its videogames Gorilla Tag and Orion Drift.
