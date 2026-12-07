# think-chat

AI chat room supporting both **single-model** and **roundtable discussion** modes, built with React, Vite, Express 5, PostgreSQL (Drizzle ORM), and pnpm workspaces.

## Features

- **Single-Model & Roundtable Modes**: Chat with a single model or run multi-model roundtable discussions.
- **Streaming & Reasoning**: Real-time SSE responses with Markdown and reasoning-content rendering.
- **Conversation Management**: Create, list, and delete conversations persisted in PostgreSQL.

## Workspace Structure

- `artifacts/ai-chat` — React + Vite frontend
- `artifacts/api-server` — Express 5 API backend (`/api`)
- `lib/*` — Shared database schema, API spec, and OpenRouter/Zod packages

## Environment Variables

| Variable | Description |
| --- | --- |
| `PORT` | HTTP listen port for `@workspace/api-server` |
| `DATABASE_URL` | PostgreSQL connection string |
| `AI_INTEGRATIONS_OPENROUTER_BASE_URL` | OpenRouter-compatible API base URL |
| `AI_INTEGRATIONS_OPENROUTER_API_KEY` | API key for upstream requests |

## Local Development

```bash
pnpm install
pnpm run typecheck
pnpm run build
PORT=8080 pnpm --filter @workspace/api-server run dev
```
