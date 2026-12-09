// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

const FRONT = 'gitlab.com/nuuvem/platform/frontend'
const BACK = 'gitlab.com/nuuvem/platform/backend'
const COMMON = 'gitlab.com/nuuvem/platform/common'
const PROJECTS = [
  { key: BACK, name: 'backend' },
  { key: FRONT, name: 'frontend' },
  { key: COMMON, name: 'common' }
]
const TODO = {
  id: 2,
  name: 'Bypass',
  url: 'https://s/2',
  state: 'To Do',
  started: false,
  todo: true,
  mine: false,
  owners: [],
  suggested: [BACK, FRONT],
  existing: [{ key: COMMON, path: '/w/common' }],
  pushed: [BACK]
}

test('without a token, asks for one and lists stories once it is saved', async () => {
  let saved = ''
  const host = mockHost({
    requests: {
      'token.status': () => ({ hasToken: false, protection: 'os-keyring' }),
      'token.set': ({ token }) => ((saved = token), { name: 'Eu' }),
      'stories.list': () => ({ stories: [{ ...TODO, mine: true, todo: false, state: 'In Development' }], projects: PROJECTS, team: null })
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Salvar' }))
  assert.equal(view.find({ text: 'Atualizar' }), null)
  await view.type({ label: 'Token' }, 'abc')
  await view.press({ text: 'Salvar' })
  assert.equal(saved, 'abc')
  assert.ok(view.find({ text: 'Bypass' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('a To Do story: labels pre-ticked, one button pulls and creates what is ticked', async () => {
  const created: unknown[] = []
  const opened: unknown[] = []
  const host = mockHost({
    requests: {
      'token.status': () => ({ hasToken: true, protection: 'os-keyring' }),
      'stories.list': () => ({ stories: [TODO], projects: PROJECTS, team: 'Squad Dev Cega' }),
      'worktree.open': (input) => (opened.push(input), { opened: true }),
      'worktree.create': (input) => {
        created.push(input)
        return { branch: 'sc-2/bypass', created: [{ name: 'backend', path: '/w/b', reused: false }], pulled: true, pullError: null, warnings: [] }
      }
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Puxar e criar em 2 projetos' }))

  await view.press({ text: 'Abrir common' })
  assert.deepEqual(opened, [{ path: '/w/common' }])

  await view.toggle({ label: 'frontend' })
  await view.press({ text: 'Puxar e criar em backend' })
  assert.deepEqual(created, [{ storyId: 2, keys: [BACK], openChat: false, pull: true }])
  assert.ok(view.find({ text: 'Worktree criada (backend) na sc-2/bypass. Story puxada para você.' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('a story of mine already started: no pull, just create', async () => {
  const created: unknown[] = []
  const story = { ...TODO, mine: true, todo: false, started: true, state: 'In Development', suggested: [FRONT], existing: [] }
  const host = mockHost({
    requests: {
      'token.status': () => ({ hasToken: true, protection: 'os-keyring' }),
      'stories.list': () => ({ stories: [story], projects: PROJECTS, team: null }),
      'worktree.create': (input) => (created.push(input), { branch: 'sc-2/bypass', created: [], pulled: false, pullError: null, warnings: [] })
    }
  })
  const view = await mount(panel, { host })
  assert.equal(view.find({ text: 'Puxar: virar dono e mover para In Development' }), null)
  await view.press({ text: 'Criar em frontend' })
  assert.deepEqual(created, [{ storyId: 2, keys: [FRONT], openChat: false, pull: false }])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
