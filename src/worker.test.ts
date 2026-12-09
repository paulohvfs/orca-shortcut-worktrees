// Runs src/worker.ts's activate(orca) over a mock host, with Shortcut and the orca CLI faked.
import { posix, win32 } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { cli, cliCandidates, folderFor, suggestedKeys } from './remote'
import { branchFor, http, mySquads, pullUpdate, pushedKeys, readWorkflows, SHORTCUT_API, storyIdFrom } from './shortcut'
import * as main from './worker'

type Call = { method: string; path: string; body?: unknown }

const FRONT = 'gitlab.com/nuuvem/platform/frontend'
const BACK = 'gitlab.com/nuuvem/platform/backend'
const COMMON = 'gitlab.com/nuuvem/platform/common'
const MDO = 'gitlab.com/nuuvem/platform/mdo'

const WORKFLOWS = [
  {
    id: 1,
    states: [
      { id: 5, name: 'Planned', type: 'unstarted', position: 1 },
      { id: 10, name: 'To Do', type: 'unstarted', position: 2 },
      { id: 20, name: 'In Development', type: 'started', position: 3 },
      { id: 30, name: 'Accepted / Merged', type: 'started', position: 4 },
      { id: 40, name: 'Delivered / In Production', type: 'started', position: 5 }
    ]
  }
]

const BYPASS = {
  id: 2,
  name: 'Bypass',
  app_url: 'https://s/2',
  workflow_state_id: 10,
  owner_ids: ['ana'],
  formatted_vcs_branch_name: 'sc-2/bypass',
  labels: [{ name: 'platform/backend' }, { name: 'platform/frontend' }, { name: 'skill set: dev backend' }],
  branches: [{ name: 'sc-2/bypass', deleted: false, url: `https://${BACK}/-/tree/sc-2/bypass` }]
}

const SHORTCUT: Record<string, unknown> = {
  '/member': { id: 'me', name: 'Eu' },
  '/workflows': WORKFLOWS,
  '/members': [{ id: 'me', profile: { name: 'Eu' } }, { id: 'ana', profile: { name: 'Ana' } }],
  '/groups': [
    { id: 'g-squad', name: 'Squad Dev Cega', member_ids: ['me', 'ana'] },
    { id: 'g-dev', name: 'Development Team', member_ids: ['me'] },
    { id: 'g-other', name: 'Squad Other', member_ids: ['ana'] }
  ],
  '/stories/search': [
    BYPASS,
    { id: 1, name: 'Mine', app_url: 'https://s/1', workflow_state_id: 20, owner_ids: ['me'], labels: [] },
    { id: 3, name: 'Merged', app_url: 'https://s/3', workflow_state_id: 30, owner_ids: ['me'], labels: [] },
    { id: 4, name: 'Planned one', app_url: 'https://s/4', workflow_state_id: 5, owner_ids: [], labels: [] }
  ],
  '/iterations': [{ id: 70, status: 'done', group_ids: ['g-squad'] }],
  '/stories/2': BYPASS,
  '/stories/9': { ...BYPASS, id: 9, formatted_vcs_branch_name: 'x; rm -rf /' }
}

function fakeShortcut(calls: Call[] = [], status = 200, routes = SHORTCUT) {
  http.fetch = async (url: string, init?: RequestInit) => {
    const path = url.replace(SHORTCUT_API, '')
    const method = init?.method ?? 'GET'
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    if (status !== 200) return new Response('{}', { status })
    if (method === 'PUT') return new Response('{}', { status: 200 })
    if (!(path in routes)) return new Response('{}', { status: 404 })
    return new Response(JSON.stringify(routes[path]), { status: 200 })
  }
}

const REPOS = {
  repos: [
    { id: 'r-back', kind: 'git', displayName: 'backend', gitRemoteIdentity: { canonicalKey: BACK } },
    { id: 'r-front', kind: 'git', displayName: 'frontend', gitRemoteIdentity: { canonicalKey: FRONT } },
    { id: 'r-common', kind: 'git', displayName: 'common', gitRemoteIdentity: { canonicalKey: COMMON } },
    { id: 'r-mdo', kind: 'git', displayName: 'mdo', gitRemoteIdentity: { canonicalKey: MDO } }
  ]
}

/** One paired server (`vps`) holds the projects; this machine's Orca has none. */
function fakeOrca(calls: string[][], failOn: string | null = null, mainOnBranch = false) {
  cli.ready = async () => {}
  cli.run = async (args: string[]) => {
    calls.push(args)
    const cmd = args.slice(0, 2).join(' ')
    const remote = args.includes('vps')
    if (cmd === 'environment list') return JSON.stringify({ ok: true, result: { environments: [{ name: 'vps' }] } })
    if (cmd === 'repo list') return JSON.stringify({ ok: true, result: remote ? REPOS : { repos: [] } })
    if (cmd === 'worktree list') {
      const worktrees = remote ? [{ repoId: 'r-common', branch: 'refs/heads/sc-2/bypass', path: '/w/common/sc-2-bypass' }] : []
      if (remote && mainOnBranch) worktrees.push({ repoId: 'r-back', branch: 'refs/heads/sc-2/bypass', path: '/p/backend', isMainWorktree: true } as never)
      return JSON.stringify({ ok: true, result: { worktrees } })
    }
    if (cmd === 'worktree activate') return JSON.stringify({ ok: true, result: { activated: true } })
    if (cmd === 'worktree create') {
      const repo = args[args.indexOf('--repo') + 1]
      if (repo === failOn) return JSON.stringify({ ok: false, error: { message: 'branch already exists' } })
      const branch = args[args.indexOf('--branch') + 1]
      return JSON.stringify({ ok: true, result: { worktree: { path: `/w/${repo}`, branch: `refs/heads/${branch}` } } })
    }
    throw new Error(`unexpected orca ${cmd}`)
  }
}

const host = () => mockHost({ secrets: { 'shortcut-token': 'tok' } })

test('helpers: labels by remote, folders, story refs, squads, merge line, pushed branches, pull', () => {
  const projects = REPOS.repos.map((r) => ({ key: r.gitRemoteIdentity.canonicalKey, name: r.displayName, env: 'vps', repoId: r.id }))
  assert.deepEqual(suggestedKeys([{ name: 'platform/frontend' }, { name: 'skill set: dev backend' }], projects), [FRONT])
  assert.equal(folderFor('sc-12345/some-story'), 'sc-12345-some-story')
  assert.deepEqual(['12345', ' sc-12345 ', 'https://app.shortcut.com/acme/story/12345/x', 'hi'].map(storyIdFrom), [12345, 12345, 12345, null])
  assert.deepEqual(mySquads(SHORTCUT['/groups'] as never[], 'me'), [{ id: 'g-squad', name: 'Squad Dev Cega' }])
  assert.deepEqual(
    mySquads([{ id: 'w', name: 'Webgaming Squad', member_ids: ['me'] }, { id: 'd', name: 'Development Team', member_ids: ['me'] }], 'me'),
    [{ id: 'w', name: 'Webgaming Squad' }]
  )
  assert.deepEqual(mySquads([{ id: 'd', name: 'Development Team', member_ids: ['me'] }], 'me'), [])
  const flows = readWorkflows(WORKFLOWS)
  assert.deepEqual([5, 10, 20, 30, 40].map((id) => flows.states.get(id)?.merged), [false, false, false, true, true])
  assert.deepEqual(pushedKeys(BYPASS, 'sc-2/bypass', [BACK, FRONT]), [BACK])
  assert.deepEqual(pullUpdate(BYPASS, 'me', flows), { owner_ids: ['ana', 'me'], workflow_state_id: 20 })
  assert.equal(pullUpdate({ owner_ids: ['me'], workflow_state_id: 20 }, 'me', flows), null)
  // Planned is not the sprint queue: pulling only adds you as an owner.
  assert.deepEqual(pullUpdate({ owner_ids: [], workflow_state_id: 5 }, 'me', flows), { owner_ids: ['me'] })
})

test('finds the orca CLI: ORCA_CLI first, then where each platform installs it; on Windows the .exe, never orca.cmd', () => {
  const ORCA_EXE = 'C:\\Users\\ana\\AppData\\Local\\Programs\\orca\\Orca.exe'
  const BUNDLED = 'C:\\Users\\ana\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
  const onWinPath = (n: string) => [`C:\\bin\\${n}`]
  assert.deepEqual(cliCandidates('win32', ORCA_EXE, { LOCALAPPDATA: 'D:\\Local' }, 'C:\\Users\\ana', win32, onWinPath), [
    BUNDLED,
    'D:\\Local\\Programs\\orca\\resources\\bin\\orca.exe',
    'C:\\bin\\orca.exe'
  ])
  // The default per-user install: the bundled path and the LOCALAPPDATA one are the same, tried once.
  assert.deepEqual(cliCandidates('win32', ORCA_EXE, {}, 'C:\\Users\\ana', win32, () => []), [BUNDLED])
  // ORCA_CLI comes first; on Windows a .cmd/.bat wrapper is taken as the .exe beside it.
  assert.equal(cliCandidates('win32', ORCA_EXE, { ORCA_CLI: 'E:\\orca\\orca.CMD' }, 'C:\\Users\\ana', win32, () => [])[0], 'E:\\orca\\orca.exe')
  assert.equal(cliCandidates('linux', '/opt/orca/orca', { ORCA_CLI: '/opt/orca.cmd' }, '/home/ana', posix, () => [])[0], '/opt/orca.cmd')
  assert.deepEqual(cliCandidates('darwin', '/Applications/Orca.app/Contents/MacOS/Orca', {}, '/Users/ana', posix, () => []), [
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    '/Users/ana/Applications/Orca.app/Contents/Resources/bin/orca'
  ])
  assert.deepEqual(cliCandidates('linux', '/opt/orca/orca', {}, '/home/ana', posix, (n) => [`/usr/bin/${n}`]), ['/usr/bin/orca-ide'])
})

test('a token is stored only after Shortcut accepts it', async () => {
  const h = mockHost()
  const worker = await mountWorker(main, { host: h })
  fakeShortcut([], 401)
  await assert.rejects(worker.request('token.set', { token: 'bad' }))
  assert.deepEqual(h.data().secrets, {})
  fakeShortcut()
  assert.deepEqual(await worker.request('token.set', { token: ' good ' }), { name: 'Eu' })
  assert.deepEqual(h.data().secrets, { 'shortcut-token': 'good' })
  await worker.deactivate()
})

test('mine: before the merge, with projects from the paired server', async () => {
  fakeShortcut()
  fakeOrca([])
  const h1 = host()
  const worker = await mountWorker(main, { host: h1 })
  const answer = await worker.request('stories.list', { scope: 'mine' })
  assert.deepEqual(answer.projects.map((p) => p.name), ['backend', 'frontend', 'common', 'mdo'])
  const bypass = answer.stories.find((s) => s.id === 2)!
  assert.deepEqual(answer.stories.map((s) => s.id), [1, 4, 2])
  assert.deepEqual([bypass.todo, bypass.mine, bypass.owners, bypass.suggested, bypass.pushed], [true, false, ['Ana'], [BACK, FRONT], [BACK]])
  assert.deepEqual(worker.refusals, [])
  assert.deepEqual(bypass.existing, [{ key: COMMON, path: '/w/common/sc-2-bypass' }])
  await worker.deactivate()
})

test('opens an existing worktree on the host that holds it, and only a listed one', async () => {
  const orcaCalls: string[][] = []
  fakeShortcut()
  fakeOrca(orcaCalls)
  const worker = await mountWorker(main, { host: host() })
  await worker.request('worktree.open', { path: '/w/common/sc-2-bypass' })
  assert.deepEqual(orcaCalls.at(-1), ['worktree', 'activate', '--worktree', 'path:/w/common/sc-2-bypass', '--environment', 'vps', '--json'])
  await assert.rejects(worker.request('worktree.open', { path: '/etc' }))
  await worker.deactivate()
})

test("sprint: only my squad's To Do", async () => {
  const calls: Call[] = []
  fakeShortcut(calls)
  fakeOrca([])
  const worker = await mountWorker(main, { host: host() })
  const answer = await worker.request('stories.list', { scope: 'sprint' })
  assert.equal(answer.team, 'Squad Dev Cega')
  assert.deepEqual(answer.stories.map((s) => s.id), [2])
  assert.deepEqual(calls.find((c) => c.path === '/stories/search')?.body, {
    group_ids: ['g-squad'],
    workflow_state_types: ['unstarted'],
    archived: false
  })
  await worker.deactivate()
})

test('sprint: a team with a running iteration shows only that iteration', async () => {
  const routes = {
    ...SHORTCUT,
    '/iterations': [
      { id: 70, status: 'done', group_ids: ['g-squad'] },
      { id: 71, status: 'started', group_ids: ['g-squad'] },
      { id: 72, status: 'started', group_ids: ['g-other'] }
    ],
    '/stories/search': [
      { ...BYPASS, iteration_id: 71 },
      { ...BYPASS, id: 5, iteration_id: 72 },
      { ...BYPASS, id: 6, iteration_id: null }
    ]
  }
  fakeShortcut([], 200, routes)
  fakeOrca([])
  const worker = await mountWorker(main, { host: host() })
  const answer = await worker.request('stories.list', { scope: 'sprint' })
  assert.deepEqual(answer.stories.map((s) => s.id), [2])
  await worker.deactivate()
})

test('creates several worktrees under the first, continues a pushed branch, then pulls the story', async () => {
  const calls: Call[] = []
  const orcaCalls: string[][] = []
  fakeShortcut(calls)
  fakeOrca(orcaCalls)
  const worker = await mountWorker(main, { host: host() })
  const answer = await worker.request('worktree.create', { storyId: 2, keys: [BACK, FRONT], openChat: true, pull: true })
  assert.deepEqual(answer.created.map((c) => c.name), ['backend', 'frontend'])
  assert.equal(answer.pulled, true)
  const creates = orcaCalls.filter((a) => a[1] === 'create')
  assert.deepEqual(creates[0].slice(0, 12), [
    'worktree', 'create', '--repo', 'id:r-back', '--name', 'sc-2-bypass', '--branch', 'sc-2/bypass',
    '--comment', 'sc-2: Bypass https://s/2', '--base-branch', 'origin/sc-2/bypass'
  ])
  assert.ok(creates[0].includes('--agent') && creates[0].includes('--activate') && creates[0].includes('vps'))
  assert.ok(creates[1].includes('--parent-worktree') && creates[1].includes('path:/w/id:r-back'))
  assert.ok(!creates[1].includes('--agent') && !creates[1].includes('--base-branch') && !creates[1].includes('--activate'))
  assert.deepEqual(calls.filter((c) => c.method === 'PUT'), [
    { method: 'PUT', path: '/stories/2', body: { owner_ids: ['ana', 'me'], workflow_state_id: 20 } }
  ])
  await worker.deactivate()
})

test('mdo gets the branch with hyphens (Render preview URLs); the other repos keep the slash', async () => {
  assert.equal(branchFor(MDO, 'sc-2/bypass'), 'sc-2-bypass')
  assert.equal(branchFor(BACK, 'sc-2/bypass'), 'sc-2/bypass')
  const story = { branches: [
    { name: 'sc-2-bypass', deleted: false, url: `https://${MDO}/-/tree/sc-2-bypass` },
    { name: 'sc-2/bypass', deleted: false, url: `https://${MDO}/-/tree/sc-2/bypass` }
  ] }
  assert.deepEqual(pushedKeys(story, 'sc-2/bypass', [MDO, BACK]), [MDO])
  assert.deepEqual(pushedKeys({ branches: [story.branches[1]] }, 'sc-2/bypass', [MDO]), [])
  const calls: Call[] = []
  const orcaCalls: string[][] = []
  fakeShortcut(calls)
  fakeOrca(orcaCalls)
  const worker = await mountWorker(main, { host: host() })
  const answer = await worker.request('worktree.create', { storyId: 2, keys: [MDO, BACK], openChat: false, pull: false })
  assert.deepEqual(answer.warnings, [])
  const creates = orcaCalls.filter((a) => a[1] === 'create')
  assert.deepEqual(creates[0].slice(2, 8), ['--repo', 'id:r-mdo', '--name', 'sc-2-bypass', '--branch', 'sc-2-bypass'])
  assert.deepEqual(creates[1].slice(2, 8), ['--repo', 'id:r-back', '--name', 'sc-2-bypass', '--branch', 'sc-2/bypass'])
  await worker.deactivate()
})

test('a failure stops the rest and leaves the story alone', async () => {
  const calls: Call[] = []
  fakeShortcut(calls)
  fakeOrca([], 'id:r-front')
  const worker = await mountWorker(main, { host: host() })
  await assert.rejects(
    worker.request('worktree.create', { storyId: 2, keys: [BACK, FRONT], openChat: false, pull: true }),
    /frontend: .*branch already exists.*Já existem: backend.*não foi alterada/
  )
  assert.equal(calls.filter((c) => c.method === 'PUT').length, 0)
  await worker.deactivate()
})

test('keeps a worktree already on the branch as the parent of the new ones', async () => {
  const orcaCalls: string[][] = []
  fakeShortcut()
  fakeOrca(orcaCalls)
  const worker = await mountWorker(main, { host: host() })
  const answer = await worker.request('worktree.create', { storyId: 2, keys: [COMMON, FRONT], openChat: false, pull: false })
  assert.deepEqual(answer.created, [
    { name: 'common', path: '/w/common/sc-2-bypass', reused: true },
    { name: 'frontend', path: '/w/id:r-front', reused: false }
  ])
  const creates = orcaCalls.filter((a) => a[1] === 'create')
  assert.equal(creates.length, 1)
  assert.ok(creates[0].includes('path:/w/common/sc-2-bypass'))
  await worker.deactivate()
})

test('refuses a main checkout on the branch, an unknown project and an odd branch', async () => {
  const orcaCalls: string[][] = []
  fakeShortcut()
  fakeOrca(orcaCalls, null, true)
  const worker = await mountWorker(main, { host: host() })
  await assert.rejects(worker.request('worktree.create', { storyId: 2, keys: [BACK], openChat: false, pull: false }), /checkout principal de backend/)
  await assert.rejects(worker.request('worktree.create', { storyId: 2, keys: ['gitlab.com/x/y'], openChat: false, pull: false }))
  await assert.rejects(worker.request('worktree.create', { storyId: 9, keys: [FRONT], openChat: false, pull: false }), /Branch inesperada/)
  assert.equal(orcaCalls.filter((a) => a[1] === 'create').length, 0)
  await worker.deactivate()
})

test('a read-only token: worktrees exist, the pull reports 403', async () => {
  fakeOrca([])
  const worker = await mountWorker(main, { host: host() })
  http.fetch = async (url: string, init?: RequestInit) => {
    const path = url.replace(SHORTCUT_API, '')
    if (init?.method === 'PUT') return new Response('{}', { status: 403 })
    return new Response(JSON.stringify(SHORTCUT[path]), { status: 200 })
  }
  const answer = await worker.request('worktree.create', { storyId: 2, keys: [FRONT], openChat: false, pull: true })
  assert.equal(answer.created.length, 1)
  assert.equal(answer.pulled, false)
  assert.match(answer.pullError ?? '', /403/)
  await worker.deactivate()
})

test('without a token, listing asks for one', async () => {
  const worker = await mountWorker(main, { host: mockHost() })
  await assert.rejects(worker.request('stories.list', { scope: 'mine' }), /token/)
  await worker.deactivate()
})
