// Lists Shortcut stories (yours; your squad's To Do) and creates a story's worktrees in the
// projects you pick, on this machine's Orca or a paired Orca server: the branch Shortcut suggests,
// the folder named after it, the story linked; several at once are grouped under the first.
// Optionally pulls the story (you become an owner, it moves to In Development) once they exist.
//
// The worker runs on this computer, inside Orca. The token stays in the plugin's encrypted
// secrets file here (shortcut.ts makes the API calls, remote.ts drives the orca CLI).
import type { OrcaWorkerApi } from 'orca/worker'
import { createWorktree, openWorktree, remoteState, suggestedKeys, type Remote } from './remote'
import {
  fail,
  memberNames,
  mySquads,
  pullUpdate,
  pushedKeys,
  runningIterations,
  readWorkflows,
  safeBranch,
  branchFor,
  shortcut,
  storyIdFrom,
  type Workflows
} from './shortcut'

type Json = any // eslint-disable-line @typescript-eslint/no-explicit-any
const TOKEN = 'shortcut-token'

async function token(orca: OrcaWorkerApi): Promise<string> {
  const value = await orca.secrets.get(TOKEN)
  if (!value) fail('Sem token do Shortcut: cole um no painel.', 'invalid_request')
  return value
}

function storyRow(s: Json, flows: Workflows, remote: Remote, names: Map<string, string>, me: string) {
  const state = flows.states.get(s.workflow_state_id)
  const branch = typeof s.formatted_vcs_branch_name === 'string' ? s.formatted_vcs_branch_name : `sc-${s.id}/`
  const exact = typeof s.formatted_vcs_branch_name === 'string'
  const owners: string[] = (s.owner_ids ?? []).map(String)
  return {
    id: Number(s.id),
    name: String(s.name),
    url: String(s.app_url),
    state: state?.name ?? '',
    started: state?.type === 'started',
    todo: Boolean(state?.todo),
    mine: owners.includes(me),
    owners: owners.map((id) => names.get(id) ?? '').filter(Boolean),
    suggested: suggestedKeys(s.labels ?? [], remote.projects),
    existing: remote.worktrees
      .filter((w) => !w.main)
      .filter((w) => (exact ? w.branch === branchFor(w.key, branch) : w.branch.startsWith(branchFor(w.key, branch))))
      .map((w) => ({ key: w.key, path: w.path })),
    pushed: exact ? pushedKeys(s, branch, remote.projects.map((p) => p.key)) : []
  }
}

async function context(tok: string) {
  const [member, workflows, members, remote] = await Promise.all([
    shortcut(tok, '/member'),
    shortcut(tok, '/workflows'),
    shortcut(tok, '/members'),
    remoteState()
  ])
  return { me: String(member.id), flows: readWorkflows(workflows), names: memberNames(members), remote }
}

function projectsOut(remote: Remote) {
  const envs = new Set(remote.projects.map((p) => p.env))
  return remote.projects.map((p) => ({ key: p.key, name: envs.size > 1 && p.env ? `${p.name} (${p.env})` : p.name }))
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('token.status', async () => ({
    hasToken: Boolean(await orca.secrets.get(TOKEN)),
    protection: await orca.host
      .call('secrets.protection')
      .then((answer) => answer.status)
      .catch(() => 'unknown')
  }))

  orca.panels.handle('token.set', async ({ token: raw }) => {
    const tok = raw.trim()
    if (!tok) fail('Token vazio.', 'invalid_params')
    const member = await shortcut(tok, '/member')
    await orca.secrets.set(TOKEN, tok)
    return { name: String(member.name ?? member.mention_name ?? 'ok') }
  })

  orca.panels.handle('token.clear', async () => {
    await orca.secrets.delete(TOKEN)
    return { cleared: true as const }
  })

  orca.panels.handle('stories.list', async ({ scope }) => {
    const tok = await token(orca)
    const ctx = await context(tok)
    let team: string | null = null
    let query: Json = { owner_ids: [ctx.me], workflow_state_types: ['unstarted', 'started'] }
    // A team that runs Shortcut iterations (sprints): only the one under way counts.
    let sprint: number[] = []
    if (scope === 'sprint') {
      const squads = mySquads(await shortcut(tok, '/groups'), ctx.me)
      if (!squads.length) return { stories: [], projects: projectsOut(ctx.remote), team: null }
      team = squads.map((g) => g.name).join(', ')
      query = { group_ids: squads.map((g) => g.id), workflow_state_types: ['unstarted'] }
      sprint = runningIterations(await shortcut(tok, '/iterations'), squads.map((g) => g.id))
    }
    const found: Json[] = await shortcut(tok, '/stories/search', 'POST', { ...query, archived: false })
    const stories = found
      .filter((s) => {
        const state = ctx.flows.states.get(s.workflow_state_id)
        // Mine: everything before the merge. Sprint: the squad's To Do, the queue to pull from.
        if (scope !== 'sprint') return !state?.merged
        return Boolean(state?.todo) && (!sprint.length || sprint.includes(Number(s.iteration_id)))
      })
      .map((s) => storyRow(s, ctx.flows, ctx.remote, ctx.names, ctx.me))
      .sort((a, b) => Number(b.started) - Number(a.started) || b.id - a.id)
    return { stories, projects: projectsOut(ctx.remote), team }
  })

  orca.panels.handle('stories.lookup', async ({ ref }) => {
    const id = storyIdFrom(ref)
    if (!id) fail('Use o número da story, sc-<número> ou o link dela.', 'invalid_params')
    const tok = await token(orca)
    const [story, ctx] = await Promise.all([shortcut(tok, `/stories/${id}`), context(tok)])
    return { story: storyRow(story, ctx.flows, ctx.remote, ctx.names, ctx.me), projects: projectsOut(ctx.remote) }
  })

  orca.panels.handle('worktree.open', async ({ path }) => {
    // Only a worktree Orca lists is opened, on the host that holds it.
    const worktree = (await remoteState()).worktrees.find((w) => w.path === path)
    if (!worktree) fail('Essa worktree não existe mais: clique em Atualizar.', 'invalid_params')
    await openWorktree(worktree)
    return { opened: true as const }
  })

  // One creation per story at a time: a second click (or the panel reopened) waits its turn.
  const running = new Set<number>()

  orca.panels.handle('worktree.create', async ({ storyId, keys, openChat, pull }) => {
    if (!keys.length) fail('Escolha ao menos um projeto.', 'invalid_params')
    const id = Number(storyId)
    if (running.has(id)) fail('Já estou criando as worktrees dessa story: espere terminar e clique em Atualizar.', 'conflict')
    running.add(id)
    try {
      return await createFor(await token(orca), id, keys, openChat, pull)
    } finally {
      running.delete(id)
    }
  })
}

async function createFor(tok: string, storyId: number, keys: string[], openChat: boolean, pull: boolean) {
  const [story, member, remote] = await Promise.all([shortcut(tok, `/stories/${storyId}`), shortcut(tok, '/member'), remoteState()])
  const branch = safeBranch(story.formatted_vcs_branch_name)
  const projects = keys.map((key) => remote.projects.find((p) => p.key === key) ?? fail(`Projeto desconhecido: ${key}.`, 'invalid_params'))
  const onBranch = (key: string) => remote.worktrees.filter((w) => w.key === key && w.branch === branchFor(key, branch))
  // A main checkout on the branch would make Orca create `<branch>-2`: a second MR later.
  const mains = projects.filter((p) => onBranch(p.key).some((w) => w.main))
  if (mains.length) {
    fail(`O checkout principal de ${mains.map((p) => p.name).join(', ')} está na ${branch}: volte para a main e tente de novo.`, 'conflict')
  }
  const pushed = pushedKeys(story, branch, keys)
  const created: { name: string; path: string; reused: boolean }[] = []
  const warnings: string[] = []
  let parent: { path: string; env: string | null } | null = null
  for (const project of projects) {
    // Already there (an earlier click that timed out, say): keep it, and it can be the parent.
    const have = onBranch(project.key).find((w) => !w.main)
    if (have) {
      created.push({ name: project.name, path: have.path, reused: true })
      parent ??= { path: have.path, env: have.env }
      continue
    }
    try {
      const made = await createWorktree({
        project,
        branch: branchFor(project.key, branch),
        comment: `sc-${story.id}: ${story.name} ${story.app_url}`,
        fromRemote: pushed.includes(project.key),
        parent,
        agent: openChat && !parent ? { prompt: chatPrompt(story, projects.map((p) => p.name)) } : null,
        reveal: !parent
      })
      if (made.branch && made.branch !== branchFor(project.key, branch)) warnings.push(`${project.name} ficou na ${made.branch}: a ${branchFor(project.key, branch)} já estava em uso.`)
      // The children need the parent's path; ask Orca's list if the answer did not carry it.
      const where = made.path || (await remoteState()).worktrees.find((w) => w.key === project.key && w.branch === branchFor(project.key, branch) && !w.main)?.path || ''
      created.push({ name: project.name, path: where, reused: false })
      if (!parent && !where) fail('o Orca criou a worktree mas não disse onde; clique de novo para criar as outras')
      parent ??= { path: where, env: project.env }
    } catch (error) {
      const done = created.length ? ` Já existem: ${created.map((c) => c.name).join(', ')}.` : ''
      fail(`${project.name}: ${error instanceof Error ? error.message : String(error)}.${done} A story não foi alterada.`)
    }
  }
  let pulled = false
  let pullError: string | null = null
  if (pull) {
    try {
      // Read again: creating took a while, and a teammate may have changed owners or state.
      const [fresh, workflows] = await Promise.all([shortcut(tok, `/stories/${story.id}`), shortcut(tok, '/workflows')])
      const update = pullUpdate(fresh, String(member.id), readWorkflows(workflows))
      if (update) await shortcut(tok, `/stories/${story.id}`, 'PUT', update)
      pulled = true
    } catch (error) {
      pullError = error instanceof Error ? error.message : String(error)
    }
  }
  return { branch, created, pulled, pullError, warnings }
}

/** What the chat opens with: the story, for teammates without a story-context hook. */
function chatPrompt(story: Json, projects: string[]): string {
  const where = projects.length > 1 ? ` Worktrees desta story: ${projects.join(', ')}.` : ''
  return `Esta worktree é da story sc-${story.id} do Shortcut, "${story.name}" (${story.app_url}).${where} Leia a story e me diga o plano antes de alterar arquivos.`
}
