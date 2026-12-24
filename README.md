# PlayerDB

A community database of Gorilla Tag player IDs and usernames. People who install the mod add the
players they meet in public lobbies. It does not contain every Gorilla Tag player.

- **Website and search:** https://playerdb.cmods.lol
- **Discord:** https://discord.gg/4BCCN6prY8
- **Live files:** [raw JSON](https://playerdb.cmods.lol/raw/players.json) and [raw CSV](https://playerdb.cmods.lol/raw/players.csv)
- **Copy in this repository:** [`database/players.json`](database/players.json) and [`database/players.csv`](database/players.csv)
- **Total and last update:** the newest `Update database: N players` commit, or the website
- **Mod version:** see the [latest release](https://github.com/immcrab/PlayerDB/releases/latest)

Each record holds two fields, and each `user_id` appears once:

```json
{"user_id":"A1B2C3D4E5F60718","username":"MONKE"}
```

> [!WARNING]
> **Using this mod can get you banned from Gorilla Tag, temporarily or permanently.** Another Axiom has not approved it.
> Their [mod policy](https://www.gorillatagvr.com/fan-content-mod-policy) says mods may not use their own or third-party
> servers, and their [terms](https://gorillatagvr.com/tos/) prohibit collecting other players' personal information
> without permission. You use it at your own risk. By using PlayerDB you agree to the
> [terms and privacy](https://playerdb.cmods.lol/terms).

## Install the mod

You need Gorilla Tag for PC and [BepInEx 5](https://github.com/BepInEx/BepInEx/releases) (x64). Nothing else.

1. Install BepInEx into the Gorilla Tag folder and start the game once.
2. Read the [terms](https://playerdb.cmods.lol/terms). If you agree, download `PlayerDB.zip` from
   [Releases](https://github.com/immcrab/PlayerDB/releases/latest).
3. Unzip it into the Gorilla Tag folder. You should get `BepInEx/plugins/PlayerDB/PlayerDB.dll`.
4. Start the game. A panel opens on the **desktop window**, not inside the headset. Read it and press **I agree** to
   turn PlayerDB on. Until then nothing is collected or sent.
5. Join a public lobby. The mod shares the players you meet from then on.

Press **F8** to open the panel again. It shows the server status, the number of records waiting and sent, and buttons to clear
unsent records or turn PlayerDB off.

If no panel appears, set `HideManagerGameObject = true` in `BepInEx/config/BepInEx.cfg` and check
`BepInEx/LogOutput.log` for a PlayerDB line.

To uninstall, delete `BepInEx/plugins/PlayerDB`, `BepInEx/config/com.playerdb.gorillatag.cfg` and
`BepInEx/config/PlayerDB.pending.json`.

## What is collected

**Nothing is collected until you agree in the mod's panel.** If the terms change in an update, it asks again. Versions
before 1.3.0 start without asking. While contributing is on:

| Data | Where it goes |
| --- | --- |
| Player ID and username of other players in public lobbies | Sent to the server, then published here. New players are also posted to Discord |
| A random contributor ID made by the mod | Kept on the server to count contributors, never published |
| Your IP address | Kept on the server until the next day for the daily limit, never published |

Your own player ID, lobby codes, times, voice and position are not collected. Private lobbies are skipped. Records
wait in `PlayerDB.pending.json` while you are offline. Turning PlayerDB off deletes the ones that were not sent.

**To have a record removed**, open an issue with the player ID. It is deleted and blocked from being added again.
Older commits still contain it unless the repository history is rewritten, and so do Discord alerts until they are deleted.

## API

Free, no key, open to any website. Base address: `https://playerdb.cmods.lol`

| Request | Answer |
| --- | --- |
| `GET /api/players` | 100 players by username, and `next` for the following page |
| `GET /api/players?after=NEXT` | The page after the one that returned `next` |
| `GET /api/players?q=MONKE` | Usernames that start with `MONKE` |
| `GET /api/players?by=user_id&q=A1B2` | Player IDs that start with `A1B2`, sorted by ID |
| `GET /api/players/PLAYER_ID` | One player, or 404 |
| `GET /api/stats` | `total`, `contributors`, `updated_at` (last copy to GitHub) |
| `GET /raw/players.json`, `/raw/players.csv` | The whole database, up to a minute old |

```json
{"players":[{"user_id":"A1B2C3D4E5F60718","username":"MONKE"}],"next":null}
```

Limits per address: 300 requests a minute, 10 whole-file requests a minute. Above that you get status 429.

## How it works

```
mod  ->  POST /api/submissions  ->  Cloudflare Worker + D1  ->  one commit every 15 minutes, only if data changed
```

- `user_id` is the primary key, and each submission is one transaction, so simultaneous submissions cannot create
  duplicates. A new username updates the existing row.
- The server accepts IDs of 8 to 16 hexadecimal digits and reduces names to the game's own format (A-Z, 0-9, 12
  characters).
- One address can send 50 records per submission, 10 submissions a minute, and 1,000 new or renamed players a day. All
  addresses together can change 20,000 records a day. Players the database already knows cost nothing. When a limit is
  hit, the mod keeps its records and tries again later.
- There is no way for a client to delete a record.
- Only the server holds the GitHub token. If GitHub fails or limits it, the change stays queued for the next run.

### Known limits

- The server cannot prove that a submitted ID is a real player or that a name is current. The limits
  cap how much one address can add, but someone with many addresses can still add fakes or use up the shared daily limit.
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

   Put the printed `database_id` into `wrangler.jsonc`, and set `GITHUB_REPO` to your repository
   and `GITHUB_AUTHOR` to the public name and email for the database commits.
3. Run `npm run deploy`, then `npx wrangler secret put GITHUB_TOKEN` and paste the token.
4. Optional: to post new players to a Discord channel, run `npx wrangler secret put DISCORD_WEBHOOK` and paste the
   channel's webhook URL.
5. Change `routes` in `wrangler.jsonc` and `SITE` in `src/index.js` to your domain, set `PlayerDbServer` in
   `mod/Plugin.cs` to the same address, and build the mod.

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
gh release create v1.3.0 dist/PlayerDB.zip --title "PlayerDB 1.3.0"
```

Change the version in both `mod/PlayerDB.csproj` and `mod/Plugin.cs`.

## Tests

```
cd backend && npm test
dotnet run --project mod/tests
```

The backend tests run the real Worker and database locally against a fake GitHub. The mod tests cover the queue,
offline handling and uploads. Add `-- http://localhost:8787` to also send two test records to a local server. Reading players from a live lobby has to be checked in the game.

## License

The code is under the [MIT License](LICENSE). Using the mod, website, API and database is covered by the
[terms and privacy](https://playerdb.cmods.lol/terms), kept in [`backend/public/terms.html`](backend/public/terms.html).

This product is not affiliated with Another Axiom Inc. or its videogames Gorilla Tag and Orion Drift and is not endorsed
or otherwise sponsored by Another Axiom. Portions of the materials contained herein are property of Another Axiom. ©2021
Another Axiom Inc.
