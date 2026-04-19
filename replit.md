# Workspace

## Overview

pnpm workspace monorepo using TypeScript. Each package manages its own dependencies.

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Database**: PostgreSQL + Drizzle ORM
- **Validation**: Zod (`zod/v4`), `drizzle-zod`
- **API codegen**: Orval (from OpenAPI spec)
- **Build**: esbuild (CJS bundle)
- **AI**: OpenRouter via Replit AI Integrations (no user API key required)

## Artifacts

### AI Chat (`artifacts/ai-chat`)
- React + Vite frontend at `/`
- Dark-themed AI chat interface with sidebar
- Two AI models available:
  - `google/gemini-3.1-pro-preview` — Gemini 3.1 Pro
  - `anthropic/claude-opus-4.6` — Claude Opus 4.6 (routed through AWS Bedrock via OpenRouter)
- SSE streaming for real-time AI responses
- Markdown rendering in messages
- Conversation management (create, list, delete)

### API Server (`artifacts/api-server`)
- Express 5 backend at `/api`
- Routes: `/api/openrouter/conversations` (CRUD), `/api/openrouter/conversations/:id/messages` (SSE stream)
- OpenRouter integration via `@workspace/integrations-openrouter-ai`

## Key Commands

- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- `pnpm --filter @workspace/api-server run dev` — run API server locally

## Environment Variables

- `AI_INTEGRATIONS_OPENROUTER_BASE_URL` — auto-set by Replit AI Integrations
- `AI_INTEGRATIONS_OPENROUTER_API_KEY` — auto-set by Replit AI Integrations
- `DATABASE_URL` — auto-set by Replit database

See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details.
