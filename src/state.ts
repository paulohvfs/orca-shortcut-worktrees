// The panel's state and actions: what the worker last answered, what is ticked on each card,
// and the requests the buttons make. src/panel.tsx draws it.
import { atom, plugin, read, set } from 'orca'

export type Story = {
  id: number
  name: string
  url: string
  state: string
  started: boolean
  todo: boolean
  mine: boolean
  owners: string[]
  suggested: string[]
  existing: { key: string; path: string }[]
  pushed: string[]
}
export type Project = { key: string; name: string }
export type Scope = 'mine' | 'sprint'
export type Listing = { stories: Story[]; team: string | null }

export const TOKENS_PAGE = 'https://app.shortcut.com/settings/account/api-tokens'

export const hasToken = atom<boolean | null>(null)
export const draft = atom('')
export const lists = atom<Record<Scope, Listing | null>>({ mine: null, sprint: null })
export const projects = atom<Project[]>([])
export const loading = atom<Scope | null>(null)
export const busy = atom<number | null>(null)
export const message = atom<{ tone: 'success' | 'danger'; text: string } | null>(null)
export const lookupRef = atom('')
export const lookedUp = atom<Story | null>(null)
/** Per story: the ticked project keys, extra projects added by hand, and the pull choice. */
export const picked = atom<Record<number, string[]>>({})
export const extra = atom<Record<number, string[]>>({})
export const pulls = atom<Record<number, boolean>>({})
export const tab = atom<Scope>('tab', 'mine', { persist: 'plugin' })
export const openChat = atom('openChat', false, { persist: 'plugin' })

/** Shows a note above the lists. A success goes away by itself; an error stays until closed or the next action. */
export function notify(tone: 'success' | 'danger', text: string): void {
  const note = { tone, text }
  set(message, note)
  if (tone === 'success') setTimeout(() => read(message) === note && set(message, null), 6000)
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))
export const nameOf = (key: string) => read(projects).find((p) => p.key === key)?.name ?? key.split('/').pop() ?? key
export const hasWorktree = (s: Story, key: string) => s.existing.some((e) => e.key === key)
export const ticked = (s: Story) => read(picked)[s.id] ?? s.suggested.filter((k) => !hasWorktree(s, k))
export const pulling = (s: Story) => read(pulls)[s.id] ?? s.todo

export async function load(scope: Scope): Promise<void> {
  set(loading, scope)
  try {
    const answer = await plugin.request('stories.list', { scope })
    set(lists, { ...read(lists), [scope]: { stories: answer.stories, team: answer.team } })
    set(projects, answer.projects)
  } catch (error) {
    notify('danger', errorText(error))
  } finally {
    set(loading, null)
  }
}

export function showTab(value: string): void {
  const scope = value === 'sprint' ? 'sprint' : 'mine'
  set(tab, scope)
  if (read(lists)[scope] === null) void load(scope)
}

export async function lookup(): Promise<void> {
  set(message, null)
  try {
    const answer = await plugin.request('stories.lookup', { ref: read(lookupRef) })
    set(lookedUp, answer.story)
    set(projects, answer.projects)
  } catch (error) {
    notify('danger', errorText(error))
  }
}

export async function saveToken(): Promise<void> {
  try {
    const answer = await plugin.request('token.set', { token: read(draft) })
    set(draft, '')
    set(hasToken, true)
    notify('success', `Token salvo (${answer.name}).`)
    await load(read(tab))
  } catch (error) {
    notify('danger', errorText(error))
  }
}

export async function forgetToken(): Promise<void> {
  try {
    await plugin.request('token.clear')
  } catch (error) {
    notify('danger', errorText(error))
    return
  }
  set(hasToken, false)
  set(lists, { mine: null, sprint: null })
  set(lookedUp, null)
}

/** Creating several worktrees on a server can take a while: wait as long as Orca allows. */
const CREATE_TIMEOUT = 120_000

export async function create(story: Story): Promise<void> {
  set(busy, story.id)
  set(message, null)
  try {
    const input = { storyId: story.id, keys: ticked(story), openChat: read(openChat), pull: pulling(story) }
    const answer = await plugin.request('worktree.create', input, { timeoutMs: CREATE_TIMEOUT })
    const made = answer.created.filter((c) => !c.reused).map((c) => c.name)
    const kept = answer.created.filter((c) => c.reused).map((c) => c.name)
    const parts = [
      made.length ? `Worktree criada (${made.join(', ')}) na ${answer.branch}.` : '',
      kept.length ? `Já existia: ${kept.join(', ')}.` : '',
      answer.pulled ? 'Story puxada para você.' : '',
      answer.pullError ? `Mas a story não foi puxada: ${answer.pullError}` : '',
      ...answer.warnings
    ]
    notify(answer.pullError || answer.warnings.length ? 'danger' : 'success', parts.filter(Boolean).join(' '))
    set(picked, { ...read(picked), [story.id]: [] })
    set(lookedUp, null)
  } catch (error) {
    const late = (error as { code?: string }).code === 'timeout'
    notify('danger', late ? 'O Orca ainda está criando: espere um pouco e clique em Atualizar antes de tentar de novo.' : errorText(error))
  } finally {
    set(busy, null)
    // Created or not, what exists changed: the cards follow the real state.
    set(lists, { mine: null, sprint: null })
    await load(read(tab))
  }
}
