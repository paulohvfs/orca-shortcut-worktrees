// The Orca side: projects and worktrees on this machine's Orca and on every paired Orca server,
// read and created through the `orca` CLI (it reaches paired servers with `--environment` and
// takes `--branch`, which the host API's workspace.create does not). The CLI runs through
// execFile: no shell, so no value is interpreted.
import { fail } from './shortcut'

type Json = any // eslint-disable-line @typescript-eslint/no-explicit-any

/** The orca CLI: $ORCA_CLI when set; on macOS the one inside the running Orca.app (or the usual
 *  installs), then `orca` on the PATH; on Linux `orca-ide` on the PATH (a plain `orca` there is
 *  often the GNOME screen reader). */
export async function cliPath(): Promise<string> {
  if (process.platform === 'win32') {
    fail('No Windows este plugin ainda não funciona: ele depende do comando orca, que não foi testado lá.')
  }
  const { existsSync } = await import('node:fs')
  const { delimiter, join } = await import('node:path')
  const { homedir } = await import('node:os')
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const onPath = (name: string) => dirs.map((d) => join(d, name))
  const app = process.execPath.includes('.app/') ? `${process.execPath.split('.app/')[0]}.app/Contents/Resources/bin/orca` : ''
  const candidates =
    process.platform === 'darwin'
      ? [app, '/Applications/Orca.app/Contents/Resources/bin/orca', join(homedir(), 'Applications/Orca.app/Contents/Resources/bin/orca'), ...onPath('orca')]
      : onPath('orca-ide')
  return (
    [process.env.ORCA_CLI ?? '', ...candidates].find((p) => p && existsSync(p)) ??
    fail('Não achei o comando do Orca: instale o CLI dele (orca-ide no Linux) no PATH, ou defina ORCA_CLI com o caminho, e reabra o Orca.')
  )
}

/** Replaced in tests. */
export const cli = {
  ready: async (): Promise<void> => void (await cliPath()),
  run: async (args: string[], timeoutMs = 120_000): Promise<string> => {
    const { execFile } = await import('node:child_process')
    const bin = await cliPath()
    return new Promise((resolve, reject) => {
      execFile(bin, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
        // --json answers on stdout even when the command fails; keep it to report the reason.
        if (err && !stdout) reject(new Error((stderr || err.message).trim().slice(0, 400)))
        else resolve(stdout)
      })
    })
  }
}

/** `env` is the paired server's name, or null for this machine's own Orca. */
async function orcaJson(args: string[], env: string | null, timeoutMs?: number): Promise<Json> {
  const out = await cli.run([...args, ...(env ? ['--environment', env] : []), '--json'], timeoutMs)
  let answer: Json
  try {
    answer = JSON.parse(out)
  } catch {
    fail(`Resposta inesperada do orca: ${out.slice(0, 200)}`)
  }
  if (!answer.ok) fail(`orca ${args.slice(0, 2).join(' ')}: ${answer.error?.message ?? 'falhou'}`)
  return answer.result
}

/** Reading lists: an unreachable paired server is skipped instead of holding the panel. */
const LIST_TIMEOUT = 15_000

export type Project = { key: string; name: string; env: string | null; repoId: string }
/** `main`: the project's own checkout, not a worktree Orca made. */
export type Worktree = { key: string; branch: string; path: string; env: string | null; main: boolean }
export type Remote = { projects: Project[]; worktrees: Worktree[] }

/** Every git project Orca reaches, keyed by its remote (`gitlab.com/nuuvem/platform/frontend`),
 *  so a label matches it whatever folder name each person gave it; and their worktrees. */
export async function remoteState(): Promise<Remote> {
  await cli.ready() // a missing CLI is an error, not an empty list of projects
  const envList = await orcaJson(['environment', 'list'], null, LIST_TIMEOUT).catch(() => ({ environments: [] }))
  const envs: (string | null)[] = [null, ...(envList.environments ?? []).map((e: Json) => String(e.name))]
  const per = await Promise.all(
    envs.map(async (env) => {
      const [repos, worktrees] = await Promise.all([
        orcaJson(['repo', 'list'], env, LIST_TIMEOUT).catch(() => ({ repos: [] })),
        orcaJson(['worktree', 'list'], env, LIST_TIMEOUT).catch(() => ({ worktrees: [] }))
      ])
      return { env, repos: repos.repos ?? [], worktrees: worktrees.worktrees ?? [] }
    })
  )
  const projects: Project[] = []
  const worktrees: Worktree[] = []
  for (const { env, repos, worktrees: wts } of per) {
    const keyOf = new Map<string, string>()
    for (const r of repos) {
      const key = String(r.gitRemoteIdentity?.canonicalKey ?? '')
      // Hidden from the sidebar = not one you work on.
      if (r.kind !== 'git' || r.hiddenAt || !key) continue
      keyOf.set(r.id, key)
      // The same remote on this machine and on a server: offered once (the first), but the
      // worktrees of both count.
      if (!projects.some((p) => p.key === key)) projects.push({ key, name: String(r.displayName), env, repoId: String(r.id) })
    }
    for (const w of wts) {
      const key = keyOf.get(w.repoId)
      const branch = String(w.branch ?? '').replace(/^refs\/heads\//, '')
      if (key && branch) worktrees.push({ key, branch, path: String(w.path), env, main: Boolean(w.isMainWorktree) })
    }
  }
  return { projects, worktrees }
}

/** Project keys a story's labels name: `platform/frontend` matches `gitlab.com/nuuvem/platform/frontend`;
 *  a bare `frontend` matches the project shown with that name. */
export function suggestedKeys(labels: { name: string }[], projects: Project[]): string[] {
  const names = labels.map((l) => l.name.toLowerCase().trim())
  return projects
    .filter((p) =>
      names.some((n) => (n.includes('/') ? p.key.toLowerCase().endsWith(`/${n}`) : n === p.name.toLowerCase()))
    )
    .map((p) => p.key)
}

/** The folder Orca's "+" would give: the branch with `/` turned into `-`. */
export function folderFor(branch: string): string {
  return branch.replace(/\//g, '-')
}

/** Shows an existing worktree in the Orca app, on the host that holds it. */
export async function openWorktree(w: Worktree): Promise<void> {
  await orcaJson(['worktree', 'activate', '--worktree', `path:${w.path}`], w.env)
}

export type CreateArgs = {
  project: Project
  branch: string
  /** Kept in the worktree's Orca comment: its link field takes only PRs, MRs and issues. */
  comment: string
  /** Start from the branch already in GitLab instead of a new one off main. */
  fromRemote: boolean
  parent: { path: string; env: string | null } | null
  agent: { prompt: string } | null
  reveal: boolean
}

/** Creates it and answers where and on which branch (Orca adds `-2` when the branch is in use). */
export async function createWorktree(a: CreateArgs): Promise<{ path: string; branch: string }> {
  const args = [
    'worktree', 'create',
    '--repo', `id:${a.project.repoId}`,
    '--name', folderFor(a.branch),
    '--branch', a.branch,
    '--comment', a.comment
  ]
  if (a.fromRemote) args.push('--base-branch', `origin/${a.branch}`)
  if (a.parent) {
    args.push('--parent-worktree', `path:${a.parent.path}`)
    if (a.parent.env !== a.project.env) args.push('--parent-environment', a.parent.env ?? 'local')
  } else {
    args.push('--no-parent')
  }
  if (a.agent) args.push('--agent', 'claude', '--surface', 'chat', '--prompt', a.agent.prompt)
  if (a.reveal) args.push('--activate')
  const result = await orcaJson(args, a.project.env)
  const made = result.worktree ?? result
  return { path: String(made.path ?? ''), branch: String(made.branch ?? '').replace(/^refs\/heads\//, '') }
}
