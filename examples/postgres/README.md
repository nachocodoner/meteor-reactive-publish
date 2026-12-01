# Publish open tasks from PostgreSQL

This demo uses `postgresSource`, the PostgreSQL adapter included in the Reactive Publish v2 beta. Edit a row with SQL and watch the browser's list of the three highest-priority open tasks update in Minimongo.

## Run

Use Meteor 3.6, Node 22 and a local PostgreSQL server. From `examples/postgres`, create a fresh demo database as its owner and load the two sample tasks.

```sh
createdb -h localhost tasks_demo
export DATABASE_URL=postgresql://localhost/tasks_demo
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f schema.sql
```

<details>
<summary>Optional Docker Compose setup</summary>

If you prefer a disposable PostgreSQL server, run these commands from `examples/postgres` in place of the three above. Compose loads `schema.sql` on first startup.

```sh
docker compose -p external-publication-demo up -d
export DATABASE_URL=postgresql://demo:local-demo@127.0.0.1:55432/demo
```

To open a SQL prompt in the container, use `docker compose -p external-publication-demo exec db psql -U demo -d demo`. Stop the database with `docker compose -p external-publication-demo stop`.

</details>

Start Meteor from the terminal where you set `DATABASE_URL`.

```sh
npm ci
npm start
```

Open [the Meteor app](http://127.0.0.1:3000). “Inspect the publication” appears first. The first subscription installs the table trigger automatically. For this step the database user needs `CREATE` on the schema and `TRIGGER` on the table.

## Make a change outside Meteor

Leave the page open. In a second terminal, open `psql -h localhost -d tasks_demo` (or the Compose SQL prompt above) and mark the first task done.

```sql
UPDATE public.tasks SET done = true WHERE id = 'first';
```

“Inspect the publication” disappears when the update commits. Set `done = false` on that row to bring it back. To try the adapter's insert, update, read and remove methods, run `./crud.sh` from `examples/postgres` while Meteor is running. [Server collection](server/main.js) · [CRUD example](crud.sh)
