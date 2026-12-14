# Story Writer (agent id `story`)

Writes branching stories for the text-based game (`cognition/apps/text-based-game`) the way a professional writer works,
and saves them as **drafts** in Story Studio (Game Admin). A person still adds rooms and prices, translates and publishes.

**Where it runs:** Story Studio (Game Admin, `http://localhost:4001/admin/stories`).

- **Write with AI agent** opens Cognition Panel's own chat (`@kushex/chat`, the same component cognition embeds) pinned to
  this agent. The chat passes `configuration.storySessionId`; each message runs ONE stage and stops with the result and a question:
  title and theme → bible → scene graph → pages → editor's read → saved draft. A short "yes" (English or Bulgarian) moves on,
  anything else is a note and the same stage runs again with it (`src/session/stages.ts`, `chatTurn` in `agent.ts`).
  The stage and the draft live in Game Admin (`GET/PUT /api/story-agent/sessions/:id`, a docker volume), not in the agent.
- **Languages:** the new-story page asks for the story's language (English or Bulgarian) and, optionally, a second language
  before the first message. The agent writes the whole story in the first one (`configuration.language`, kept in the session);
  with a second one chosen there is a last stage, **Translation**, after the editor: the writer model translates every
  player-facing text (`src/Translator.ts`, `src/session/translate.ts`), keys, prices and buttons stay the original's, and the author
  approves it like any other stage. Any later change to the story's texts drops the translation, so it is always made last.
- **Improve with AI agent** / **Editor's review** on a story start one-shot `/revise` / `/review` runs (`services/game_admin/src/storyAgent.ts`).
- The manifest sets `"chat": false`: the agent is not offered in project chats; a host that pins it (`agentName`) can still use it.
- Game Admin proxies `/api/cognition/*` to the panel's backend (`http://backend:3000` on the panel's docker network), keeping the
  browser's Host and Origin; `http://localhost:4001` and `http://backend:3000` are in `KUSHEX_ALLOWED_ORIGINS` (`cognition-panel/.env`).

| Command | What it does | Writes? |
|---|---|---|
| `/new <idea>` | Concept → story bible → branch-and-merge graph → every page → an editor's read → rewrite of the weak scenes → save | new draft |
| `/revise <story> [notes]` | Loads a saved story, critiques it, rewrites the weak scenes (and the graph if asked), saves it back | same story |
| `/review <story>` | The editor's read only: score, structure, the two key fixes per weak scene | nothing |

Without a command, one kushibot `DecisionUnit` call on the fast model picks the capability (fallback: `/new`).

## How it works

- **kushibot `Agent`**: one workflow step per message (`src/StoryAgent.ts`), a tool session on the writer model.
- **The draft lives in memory** (`src/StoryDraft.ts`) while the writer builds it with tools; nothing is stored until `save_story`.
- **The graph is checked locally** with the same rules as Story Studio's Save (`src/graph.ts` is a copy of
  `world_core_service/src/domain/storyGraph.rules.ts`; keep them in step), plus writer rules: at least two different routes, every
  path at least three scenes, at least two endings.
- **The editor is a different model** (`src/Editor.ts`): it reads the finished story path by path and scores each scene 1-10 against the
  craft rules (`src/craft.ts`). The writer must rewrite every scene below 7. Its tokens are added to the run's usage.
- **Save** first calls `POST /api/story-templates/validate` (Story Studio's own rules, nothing stored), then creates or updates the draft.
  A refusal goes back to the model as an error to fix. Revising keeps rooms, prices, flags and offsets; an old translation is dropped
  (it follows the texts by position) and the answer says so.

## Tools

| Tool | Story Studio API | Limit per run |
|---|---|---|
| `craft_guide` | — | — |
| `list_stories`, `load_story` | `GET /api/story-templates`, `GET /api/story-templates/:id` | — |
| `set_concept`, `set_bible`, `set_graph`, `write_scene`, `show_draft` | — (the in-memory draft) | — |
| `critique` | — (the editor model) | 3 |
| `save_story` | `POST …/validate`, then `POST /api/story-templates` or `PUT …/:id` | 4 |

## Configuration

- **World lore:** every run reads `GET /world-lore` (Game Admin → World Lore) and puts the rendered block in front of the pitcher, every capability or stage and the editor. Translation and saving skip it. If it cannot be read, the story is written without it and the progress line says so.
- **API:** `configuration.storyStudioApiUrl` → `STORY_STUDIO_API_URL` → `http://host.docker.internal:4001/api` (Game Admin adds the admin key).
- **Links in the answer:** `configuration.storyStudioUrl` → `STORY_STUDIO_URL` → `http://localhost:4001/admin`.
- **Key:** the OpenRouter key saved in the panel (`story` is in `AGENTS_WITH_PROVIDER_CREDENTIALS`), else `OPENROUTER_API_KEY`.

## Models (OpenRouter, Zero Data Retention), in `src/OpenRouterModel.ts`

| Role | Constant | Model |
|---|---|---|
| writer | `MAIN_MODEL` | `deepseek/deepseek-v4.1-flash` for testing; `moonshotai/kimi-k3.1-pro` for quality (Claude drifts into its own tool-call markup under JSON mode) |
| editor | `EDITOR_MODEL` | `deepseek/deepseek-v4.1-flash` for testing; `deepseek/deepseek-v4-pro-0813` for a sharper read |
| routing | `FAST_MODEL` | `deepseek/deepseek-v4.1-flash` |

A full write-critique-rewrite run with Kimi, measured on 2026-12-10: 41 model calls, 339k input (216k cached) and 46k output tokens, about $0.45.

## Tests

```sh
npm test        # no network: graph rules, scene rules, critique gate, save/validate flow, revise keeps rooms and prices
```

Restart Cognition Panel after changing the manifest.
