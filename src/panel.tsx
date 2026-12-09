// The sidebar panel: Shortcut stories in two tabs (yours; your squad's To Do) plus any story by
// number. Each card has the story's projects as checkboxes (the labels' ones pre-ticked) and one
// button that creates what is ticked, and pulls the story when it is not yours yet.
// No build step: Orca compiles it when it loads.
import {
  Badge,
  Button,
  Callout,
  Card,
  Checkbox,
  EmptyState,
  Heading,
  Input,
  Link,
  plugin,
  read,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Switch,
  Tab,
  Tabs,
  Text,
  type PanelContext
} from 'orca'
import {
  busy,
  create,
  draft,
  extra,
  forgetToken,
  hasToken,
  hasWorktree,
  lists,
  load,
  loading,
  lookedUp,
  lookup,
  lookupRef,
  message,
  nameOf,
  notify,
  openChat,
  picked,
  projects,
  pulling,
  pulls,
  saveToken,
  showTab,
  tab,
  ticked,
  errorText,
  TOKENS_PAGE,
  type Scope,
  type Story
} from './state'


export function setup(_ctx: PanelContext): void {
  plugin
    .request('token.status')
    .then((answer) => {
      set(hasToken, answer.hasToken)
      if (answer.hasToken) void load(read(tab))
    })
    .catch((error) => {
      set(hasToken, false)
      notify('danger', errorText(error))
    })
}

function TokenForm() {
  return (
    <Card title="Token do Shortcut" description="Fica no cofre do Orca neste computador. Ao gerar, marque Read e Write › Create Stories (só para puxar a story). Admin não precisa.">
      <Stack gap="sm">
        <Input label="Token" type="password" value={read(draft)} onChange={(v) => set(draft, v)} onSubmit={saveToken} />
        <Row gap="sm" justify="between">
          <Button onPress={saveToken} disabled={!read(draft).trim()}>
            Salvar
          </Button>
          <Link href={TOKENS_PAGE}>Gerar token</Link>
        </Row>
      </Stack>
    </Card>
  )
}

function actionLabel(story: Story, keys: string[]): string {
  if (read(busy) === story.id) return 'Criando…'
  const verb = pulling(story) ? 'Puxar e criar' : 'Criar'
  if (keys.length === 0) return verb
  return keys.length === 1 ? `${verb} em ${nameOf(keys[0])}` : `${verb} em ${keys.length} projetos`
}

function StoryCard({ story }: { story: Story }) {
  const keys = ticked(story)
  const shown = [...new Set([...story.suggested, ...(read(extra)[story.id] ?? [])])].filter((k) => !hasWorktree(story, k))
  const addable = read(projects).filter((p) => !shown.includes(p.key) && !hasWorktree(story, p.key))
  const toggle = (key: string, on: boolean) =>
    set(picked, { ...read(picked), [story.id]: on ? [...keys, key] : keys.filter((k) => k !== key) })
  const add = (key: string) => {
    set(extra, { ...read(extra), [story.id]: [...(read(extra)[story.id] ?? []), key] })
    toggle(key, true)
  }
  return (
    <Card>
      <Stack gap="xs">
        <Row gap="xs" justify="between">
          <Link href={story.url}>sc-{story.id}</Link>
          <Badge tone={story.started ? 'accent' : 'neutral'}>{story.state || '-'}</Badge>
        </Row>
        <Text size="sm" weight="medium">
          {story.name}
        </Text>
        <Text size="xs" muted>
          {story.owners.length ? story.owners.join(', ') : 'Sem dono'}
        </Text>
        {story.existing.length ? (
          <Row gap="xs" wrap>
            {story.existing.map((e) => (
              <Button
                key={e.key}
                size="sm"
                variant="ghost"
                icon="open-external"
                onPress={() => plugin.request('worktree.open', { path: e.path }).catch((error) => notify('danger', errorText(error)))}
              >
                Abrir {nameOf(e.key)}
              </Button>
            ))}
          </Row>
        ) : null}
        {shown.map((key) => (
          <Checkbox
            key={key}
            label={nameOf(key)}
            description={story.pushed.includes(key) ? 'Continua a branch que já está no GitLab' : undefined}
            checked={keys.includes(key)}
            onChange={(on) => toggle(key, on)}
          />
        ))}
        {addable.length ? (
          <Select
            label="Adicionar projeto"
            labelHidden
            placeholder="Adicionar projeto…"
            value=""
            options={addable.map((p) => ({ value: p.key, label: p.name }))}
            onChange={add}
          />
        ) : null}
        {!story.mine || story.todo ? (
          <Checkbox
            label={story.todo ? 'Puxar: virar dono e mover para In Development' : 'Entrar como dono da story'}
            checked={pulling(story)}
            onChange={(on) => set(pulls, { ...read(pulls), [story.id]: on })}
          />
        ) : null}
        <Button disabled={!keys.length || read(busy) !== null} icon="branch" onPress={() => create(story)}>
          {actionLabel(story, keys)}
        </Button>
      </Stack>
    </Card>
  )
}

function StoryList({ scope }: { scope: Scope }) {
  const listing = read(lists)[scope]
  if (listing === null) return <Spinner label="Buscando stories" />
  if (!listing.stories.length) {
    if (scope === 'mine') {
      return <EmptyState title="Nenhuma story sua em aberto" description="Aparecem as suas que ainda não foram mergeadas." />
    }
    return !listing.team ? (
      <EmptyState title="Você não está em nenhum squad" description='A aba mostra o To Do dos times do Shortcut com "Squad" no nome dos quais você é membro.' />
    ) : (
      <EmptyState title="Nada em To Do" description="Stories do seu squad em To Do, prontas para puxar." />
    )
  }
  return (
    <Stack gap="sm">
      {listing.team ? (
        <Text size="xs" muted>
          {listing.team}: em To Do, para puxar
        </Text>
      ) : null}
      {listing.stories.map((story) => (
        <StoryCard key={story.id} story={story} />
      ))}
    </Stack>
  )
}

export default function Panel() {
  const token = read(hasToken)
  const note = read(message)
  const found = read(lookedUp)
  if (token === null) return <Spinner label="Carregando" />
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Shortcut</Heading>
        {token ? (
          <Button size="sm" variant="ghost" icon="refresh" disabled={read(loading) !== null} onPress={() => load(read(tab))}>
            Atualizar
          </Button>
        ) : null}
      </Row>
      {note ? (
        <Stack gap="xs">
          <Callout tone={note.tone}>{note.text}</Callout>
          <Button size="sm" variant="ghost" onPress={() => set(message, null)}>
            Fechar
          </Button>
        </Stack>
      ) : null}
      {!token ? <TokenForm /> : null}
      {token ? (
        <Row gap="xs">
          <Input label="Story" labelHidden placeholder="sc-12345 ou link" value={read(lookupRef)} onChange={(v) => set(lookupRef, v)} onSubmit={lookup} />
          <Button size="sm" variant="outline" disabled={!read(lookupRef).trim()} onPress={lookup}>
            Buscar
          </Button>
        </Row>
      ) : null}
      {token && found ? <StoryCard story={found} /> : null}
      {token ? <Switch label="Abrir o chat do Claude na worktree nova" checked={read(openChat)} onChange={(v) => set(openChat, v)} /> : null}
      {token ? (
        <Tabs label="Stories" value={read(tab)} onChange={showTab}>
          <Tab value="mine" label="Minhas">
            <StoryList scope="mine" />
          </Tab>
          <Tab value="sprint" label="Sprint (To Do)">
            <StoryList scope="sprint" />
          </Tab>
        </Tabs>
      ) : null}
      {token ? (
        <Button size="sm" variant="ghost" tone="danger" onPress={forgetToken}>
          Trocar token
        </Button>
      ) : null}
    </Stack>
  )
}
