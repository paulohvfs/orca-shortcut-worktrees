// Shortcut REST API v3: the calls the worker makes and the pure helpers that read their answers.
type Json = any // eslint-disable-line @typescript-eslint/no-explicit-any

export const SHORTCUT_API = 'https://api.app.shortcut.com/api/v3'

/** Replaced in tests. */
export const http = {
  fetch: (url: string, init?: RequestInit): Promise<Response> => fetch(url, init)
}

export function fail(message: string, code = 'action_failed'): never {
  throw Object.assign(new Error(message), { code })
}

export async function shortcut(token: string, path: string, method = 'GET', body?: Json): Promise<Json> {
  const res = await http.fetch(`${SHORTCUT_API}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'Shortcut-Token': token },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  if (res.status === 401) fail('O Shortcut recusou o token (401): gere outro e cole no painel.')
  if (res.status === 403) fail('O token não pode alterar stories (403): troque por um de leitura e escrita.')
  if (!res.ok) fail(`Shortcut respondeu ${res.status} em ${method} ${path}.`)
  return res.json()
}

export type StateInfo = {
  name: string
  type: string
  workflowId: number
  /** The merge state and every state after it (Shortcut types them `started`, not done). */
  merged: boolean
  /** The To Do state: the sprint queue a story is pulled from. */
  todo: boolean
}

export type Workflows = { states: Map<number, StateInfo>; firstStarted: Map<number, number> }

export function readWorkflows(workflows: Json[]): Workflows {
  const states = new Map<number, StateInfo>()
  const firstStarted = new Map<number, number>()
  for (const wf of workflows) {
    const list: Json[] = [...(wf.states ?? [])].sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    const mergeAt = list.findIndex((s) => /merged/i.test(String(s.name)))
    const started = list.find((s) => s.type === 'started')
    if (started) firstStarted.set(wf.id, started.id)
    list.forEach((s, i) =>
      states.set(s.id, {
        name: String(s.name),
        type: String(s.type),
        workflowId: wf.id,
        merged: mergeAt >= 0 && i >= mergeAt,
        todo: /^to ?do$/i.test(String(s.name).trim())
      })
    )
  }
  return { states, firstStarted }
}

/** 12345, sc-12345 or a story link -> 12345. */
export function storyIdFrom(ref: string): number | null {
  const text = ref.trim()
  const match = /\/story\/(\d+)/.exec(text) ?? /^(?:sc-)?(\d+)$/i.exec(text)
  return match ? Number(match[1]) : null
}

/** The squads you are in: teams with "Squad" in the name ("Squad Dev Cega", "Webgaming Squad").
 *  None when you are in no squad: the To Do of a company-wide team is not a sprint. */
export function mySquads(groups: Json[], memberId: string): { id: string; name: string }[] {
  const squads = groups.filter((g) => !g.archived && (g.member_ids ?? []).includes(memberId)).filter((g) => /\bsquad\b/i.test(String(g.name)))
  return squads.map((g) => ({ id: String(g.id), name: String(g.name) }))
}

/** Iterations under way for these teams (only teams that use Shortcut iterations have one). */
export function runningIterations(iterations: Json[], teamIds: string[]): number[] {
  return iterations
    .filter((it) => it.status === 'started' && (it.group_ids ?? []).some((g: string) => teamIds.includes(String(g))))
    .map((it) => Number(it.id))
}

export function memberNames(members: Json[]): Map<string, string> {
  return new Map(members.map((m) => [String(m.id), String(m.profile?.name ?? m.profile?.mention_name ?? '')]))
}

/** Git ref names Shortcut produces; anything else never reaches the CLI. */
export function safeBranch(branch: unknown): string {
  if (!branch) fail('O Shortcut não sugeriu nome de branch para essa story.')
  const name = String(branch)
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(name) || name.includes('..')) {
    fail(`Branch inesperada do Shortcut: "${name}".`)
  }
  return name
}

/** Repositories where a branch name becomes a URL, so it cannot have a slash: mdo deploys a Render
 *  preview per branch (`previews:` in its render.yaml), and its AGENTS.md asks for `sc-XXXX-name`.
 *  Everywhere else the team keeps the name Shortcut suggests, `sc-XXXX/name`. */
export const HYPHEN_BRANCH_REPOS = ['gitlab.com/nuuvem/platform/mdo']

/** The story's branch as this repository names it. Shortcut links both forms to the story. */
export function branchFor(key: string, branch: string): string {
  return HYPHEN_BRANCH_REPOS.includes(key.toLowerCase()) ? branch.replace(/\//g, '-') : branch
}

/** Repository keys (`gitlab.com/nuuvem/platform/frontend`) whose branch list on the story has
 *  the story's branch (as that repository names it, `branchFor`), from each branch's URL: the
 *  branch is already in GitLab there. */
export function pushedKeys(story: Json, branch: string, keys: string[]): string[] {
  const live = (story.branches ?? []).filter((b: Json) => !b.deleted)
  return keys.filter((key) =>
    live.some((b: Json) => b.name === branchFor(key, branch) && String(b.url ?? '').toLowerCase().includes(`${key.toLowerCase()}/`))
  )
}

/** The update that pulls a story: you become an owner and, if it is in To Do, it moves to the
 *  workflow's first started state (In Development). Null when there is nothing to change. */
export function pullUpdate(story: Json, memberId: string, flows: Workflows): Json | null {
  const owners: string[] = story.owner_ids ?? []
  const state = flows.states.get(story.workflow_state_id)
  const update: Json = {}
  if (!owners.includes(memberId)) update.owner_ids = [...owners, memberId]
  if (state?.todo) {
    const next = flows.firstStarted.get(state.workflowId)
    if (next) update.workflow_state_id = next
  }
  return Object.keys(update).length ? update : null
}
