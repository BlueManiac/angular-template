# Angular Full-Stack Template

An Angular full-stack starter using:

- **Analog**: Angular routing and server-side rendering.
- **Vite**: development server and build tool.
- **Bun**: JavaScript runtime and package manager.
- **Drizzle**: database ORM and migrations.
- **Turso**: hosted libSQL database, with local SQLite for development.
- **Vitest**: unit, component, and browser testing.
- **Watchtower**: continuous validation and development service management.

## Get started

Install [Bun](https://bun.sh/), then run from the repository root:

```sh
bun install
bun run --cwd apps/web db:migrate
bun run dev
```

Open [localhost:5173](http://localhost:5173). Press Ctrl+C to stop the services.

On Windows, use the native Bun installer and run the same commands in PowerShell. No WSL or Git Bash is required.
If the installer warns that another Bun command takes precedence, put the native
binary first for your current PowerShell session: `$env:Path = "$HOME\.bun\bin;$env:Path"`.

## Commands

- `bun run check`: validate the app, starting or reusing Watchtower services.
- `bun run stop`: stop the services.
- `bun run build`: build the apps into `dist/`.

Stop development services before building. The production server targets Bun: `bun --cwd apps/web ../../dist/web/analog/server/index.mjs`.

## Database

Development uses `apps/web/local.db` by default. To use Turso, set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in `apps/web/.env`; see the [example environment](apps/web/.env.example).

After changing a schema, run `bun run --cwd apps/web db:generate` and then `bun run --cwd apps/web db:migrate`.

## Layout

- `apps/web/`: Angular application, feature slices, and database migrations.
- `packages/watchtower/`: validation tooling; see the [Watchtower README](packages/watchtower/README.md).