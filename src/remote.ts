// The Orca side: projects and worktrees on this machine's Orca and on every paired Orca server,
// read and created through the `orca` CLI (it reaches paired servers with `--environment` and
// takes `--branch`, which the host API's workspace.create does not). The CLI runs through
// execFile: no shell, so no value is interpreted.
import { fail } from './shortcut'

type Json = any // eslint-disable-line @typescript-eslint/no-explicit-any

/** The orca CLI: $ORCA_CLI when set and present; on macOS the one inside the running Orca.app (or
 *  the usual installs), then `orca` on the PATH; on Windows `orca.exe` next to the running
 *  Orca.exe (or in the per-user install), then on the PATH; on Linux `orca-ide` on the PATH (a
 *  plain `orca` there is often the GNOME screen reader). */
export async function cliPath(): Promise<string> {
  const { existsSync } = await import('node:fs')
  const { delimiter, dirname, join } = await import('node:path')
  const { homedir } = await import('node:os')
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const onPath = (name: string) => dirs.map((d) => join(d, name))
  return (
    cliCandidates(process.platform, process.execPath, process.env, homedir(), { dirname, join }, onPath).find((p) => existsSync(p)) ??
    fail(
      process.platform === 'win32'
        ? 'Não achei o comando do Orca (orca.exe): reinstale o Orca, ou defina ORCA_CLI com o caminho do orca.exe, e reabra o Orca.'
        : 'Não achei o comando do Orca: instale o CLI dele (orca-ide no Linux) no PATH, ou defina ORCA_CLI com o caminho, e reabra o Orca.'
    )
  )
}

/** Where to look for the CLI, in order and without repeats: $ORCA_CLI, then where each platform's
 *  installer puts it. On Windows it is always the native `orca.exe`, never `orca.cmd` (an
 *  ORCA_CLI naming the .cmd wrapper, as `where orca` prints, is taken as the .exe beside it):
 *  Node's execFile refuses .cmd/.bat without a shell (CVE-2024-27980), and cmd.exe would reparse
 *  the arguments. */
export function cliCandidates(
  platform: string,
  execPath: string,
  env: Record<string, string | undefined>,
  home: string,
  path: { dirname: (p: string) => string; join: (...p: string[]) => string },
  onPath: (name: string) => string[]
): string[] {
  const own = env.ORCA_CLI ? [platform === 'win32' ? env.ORCA_CLI.replace(/\.(cmd|bat)$/i, '.exe') : env.ORCA_CLI] : []
  let installed: string[]
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
    installed = [
      path.join(path.dirname(execPath), 'resources', 'bin', 'orca.exe'),
      path.join(localAppData, 'Programs', 'orca', 'resources', 'bin', 'orca.exe'),
      ...onPath('orca.exe')
    ]
  } else if (platform === 'darwin') {
    const app = execPath.includes('.app/') ? `${execPath.split('.app/')[0]}.app/Contents/Resources/bin/orca` : ''
    installed = [app, '/Applications/Orca.app/Contents/Resources/bin/orca', path.join(home, 'Applications/Orca.app/Contents/Resources/bin/orca'), ...onPath('orca')]
  } else {
    installed = onPath('orca-ide')
  }
  return [...new Set([...own, ...installed].filter(Boolean))]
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
