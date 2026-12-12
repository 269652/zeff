# Zeff for a team

Zeff on one server for a small team, over HTTPS, with its data in PostgreSQL (or SQLite).

```
browser ──HTTPS──► caddy ──► zeff ──► db (PostgreSQL)
                   :443      pages, syncs, workers      not reachable from outside
```

## What it needs

- A Linux server with Docker (Compose 2.24 or newer), 4 CPUs, 8 GB of memory, 40 GB of disk.
- The image is built on the server the first time (a few minutes; the build keeps itself to 4 GB). It can also be built on another
  computer and copied over:

  ```
  docker compose build zeff
  docker save zeff-app:local | gzip | ssh <server> 'gunzip | docker load'
  ```
- A name for it whose DNS points to the server, ports 80 and 443 open: the HTTPS certificate then comes by itself. Without a public
  name: your own certificate (`ZEFF_TLS` in `.env`).

## Start it

```
cd docker/team
cp .env.example .env        # set ZEFF_SITE, ZEFF_PASSWORD and ZEFF_DB_PASSWORD
docker compose up -d
```

Open `https://<ZEFF_SITE>` and sign in with `ZEFF_PASSWORD`. While Zeff starts the page says so and opens by itself.

The AI features need a sign-in once, for example for Claude; it is kept in the volume `zeff_home`:

```
docker compose exec zeff claude
```

## Everyday commands

| | |
|---|---|
| Is everything up? | `docker compose ps` (all three running, `zeff` and `db` healthy) |
| What is it doing? | `docker compose logs -f zeff` |
| Where are the data? | `docker compose exec zeff npm run db -- status` |
| New password | `docker compose exec -T zeff node scripts/gate.mjs password` (type it, Enter, Ctrl-D; everybody signs in again) |
| Sign everybody out | `docker compose exec zeff node scripts/gate.mjs logout-all` |
| Stop / start | `docker compose stop` / `docker compose up -d` |
| PostgreSQL restarted (an update of its image, a crash) | nothing to do: Zeff waits for it, a few seconds, and goes on |

Update: make a backup, get the new code (or image), then `docker compose up -d --build`. Zeff updates its tables by itself. (The
build keeps its cache: an update builds in a few minutes.)

## PostgreSQL or SQLite

`ZEFF_DB` in `.env` says which: `postgres` (the default here) or `sqlite`. To change it, change the line and run

```
docker compose up -d
```

Zeff moves the data of all accounts when it starts, compares every row with the original, and only then uses the new database. If
anything differs or fails, nothing is changed and the log says why. It is not reachable during the move (seconds for a few MB); the
page says it is starting.

Nothing is deleted by a move. What the data were moved from is set aside: a file `zeff.before-….db` in the volume `zeff_data`, or a
schema in PostgreSQL. Once you are satisfied you may remove it.

Writes that happened after a move exist only in the database in use. Going back means moving again, not using the old copy.

The knowledge plugin's own index, and secrets kept in a separate file, stay SQLite files in the data volume either way.

## Backups

Two ways; use both for data that matter.

1. **Zeff's own** (Settings → Backups): a ZIP every few hours with the data and the files, encrypted if you set a password there. They lie in
   `zeff_data` under `backups/`; set a folder on another disk, or copy them away. Such a backup can be restored on either database.
2. **The database by itself:**

   ```
   docker compose exec -T db pg_dump -U zeff -Fc zeff > zeff-$(date +%F).dump
   ```

   Back, into an empty database, with Zeff stopped:

   ```
   docker compose stop zeff
   docker compose exec -T db dropdb -U zeff zeff
   docker compose exec -T db createdb -U zeff zeff
   docker compose exec -T db pg_restore -U zeff -d zeff -x < zeff-2026-12-31.dump
   docker compose up -d
   ```

The volumes: `zeff_db` (PostgreSQL), `zeff_data` (files, settings, SQLite), `zeff_home` (the AI sign-ins). They survive updates and
`docker compose down`. **`docker compose down -v` deletes them.**

## Please know before you invite people

- **One password for everybody.** Zeff has no user accounts of its own yet. Whoever has the password sees everything in this Zeff.
  Zeff's "accounts" separate data for one person (work and private); they don't keep people out.
- **One AI sign-in for everybody**, and everybody's workers run as the same user in the container.
- So: a team that may see each other's data. For people who may not, one Zeff each (another folder, another name).
- **Never publish port 9333.** Zeff asks for the password only for what comes through Caddy.

## When something doesn't work

| | |
|---|---|
| `ZEFF_… is missing in .env` | the line is empty; fill it in |
| The page keeps saying "Zeff is starting" | `docker compose logs zeff` — the last lines say what it waits for |
| `password authentication failed` | `ZEFF_DB_PASSWORD` was changed after the first start: PostgreSQL keeps the first one. Put it back, or `docker compose exec db psql -U zeff -c "\password zeff"` |
| `no password is set` in the log | `ZEFF_PASSWORD` has fewer than 12 characters |
| A certificate warning | `ZEFF_SITE=localhost` or `tls internal`: expected, the certificate isn't a public one |
| `holds the data of another Zeff` | two Zeffs use one database, or the data volume was replaced; the message says what to set |
