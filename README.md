# Shortcut worktrees (plugin do Orca)

Painel na barra lateral direita do Orca que transforma uma story do Shortcut em worktrees prontas,
para quem usa Orca na Nuuvem, com os projetos no próprio computador ou num servidor Orca pareado.
Versão de teste: conta o que achou ou o que quebrou.

- **Abas:** "Minhas" (stories em que você é dono, antes do merge) e "Sprint (To Do)" (a fila do
  seu squad para puxar). Acima delas, um campo para buscar qualquer story por número ou link.
- **Projetos:** cada card mostra os projetos da story como caixas, já marcados os que as labels
  indicam (`platform/frontend` casa com o repo cujo remoto é `gitlab.com/nuuvem/platform/frontend`,
  qualquer que seja o nome da pasta). "Adicionar projeto…" cobre o resto. Projeto que já tem
  worktree na branch da story aparece como "Abrir".
- **Um botão:** cria o que está marcado, com a branch que o Shortcut sugere (no mdo, com hífen no lugar da barra: o Render usa o nome da branch na URL do preview, e o `AGENTS.md` dele pede `sc-XXXX-nome`), a pasta com o mesmo
  nome trocando `/` por `-` e a story (número, título e link) no comentário da worktree. Com
  vários projetos, o primeiro vira o pai e os outros ficam agrupados sob ele. Se o Shortcut já
  lista a branch daquele repo (story retomada ou de colega, com a integração do GitLab), a
  worktree continua essa branch em vez de criar outra a partir da `main`.
- **Puxar:** numa story em To Do, o botão vira "Puxar e criar": depois que as worktrees existem,
  você entra como dono e a story vai para In Development. Em outro estado, a caixa "Entrar como
  dono" é opcional e não muda o estado. Se a criação falhar, a story não muda; se só a mudança na
  story falhar, as worktrees ficam e o painel avisa.
- **Clicar de novo é seguro:** worktree que já existe na branch é mantida (e vira o pai das
  novas). Se o checkout principal de um projeto estiver na branch da story, o painel recusa, em
  vez de deixar o Orca criar uma `<branch>-2`.
- **Chat:** opcionalmente, abre o chat do Claude na primeira worktree, já com o link e o título
  da story.

## Instalar

1. Orca 1.4.292 ou mais novo, no macOS, no Linux ou no Windows (no Windows, testado com os
   projetos no WSL).
2. No terminal:

   ```sh
   orca plugin install paulohvfs/orca-shortcut-worktrees
   ```

   O Orca mostra o que o plugin pode fazer (o worker roda com o seu usuário, como qualquer
   programa) e o comando para repetir com `--approve <código>`.
3. Abra o painel "Shortcut worktrees" na barra da direita, gere um token em Shortcut › Settings ›
   API & OAuth Tokens, com as permissões de [O token do Shortcut](#o-token-do-shortcut), e cole
   no painel. O token fica no cofre do Orca neste computador (chaveiro do sistema) e só vai para
   `api.app.shortcut.com`.

### O token do Shortcut

Em Shortcut › Settings › API & OAuth Tokens › Create Token, escolha **Custom permissions** e marque:

- **Read** (Read all workspace data): listar e ler stories, estados, squads e sprints.
- **Write › Create Stories** (Create and update stories): só para puxar a story. Sem ela, o
  plugin lista e cria worktrees normalmente, e só o "Puxar" falha (`403`), com aviso no painel.

Não precisa de **Create Story Comments**, **Admin** nem **Full access**. Dê um nome que diga
onde ele é usado ("Orca"), para revogar só ele se precisar.

O que o plugin faz com ele, e nada além disso:

| Chamada | Para quê |
|---|---|
| `GET /member`, `/members`, `/workflows`, `/groups`, `/iterations` | saber quem é você, os nomes dos donos, os estados, seus squads e a sprint em andamento |
| `GET /stories/{id}` e `POST /stories/search` | ler stories (o `POST` é só a busca, não altera nada) |
| `PUT /stories/{id}` | **a única escrita**, só ao puxar uma story: entra você como dono e, se ela estiver em To Do, move para o primeiro estado "started" (In Development) |

Atualizar: `orca plugin update`. Remover: `orca plugin uninstall <nome>`, com o nome que
`orca plugin list` mostra.

## Como funciona

- `src/worker.ts` roda neste computador, dentro do Orca (nada fica rodando à parte). Ele chama a
  API do Shortcut (`src/shortcut.ts`) e cria e abre worktrees pelo CLI do próprio Orca
  (`src/remote.ts`): `orca worktree create --repo id:<repo> --name <pasta> --branch <branch>
  --comment <story> [--base-branch origin/<branch>] [--parent-worktree path:<pai>] --activate`,
  com `--environment <servidor>` quando o projeto está num servidor pareado. O CLI roda por
  `execFile` (sem shell) e a branch é conferida contra um padrão de nome de ref.
- Projetos: os do Orca local e os de cada servidor pareado (`orca environment list`), menos os
  escondidos da barra lateral. Servidor que não responde em 15 s fica de fora da lista.
- `src/panel.tsx` desenha o painel; `src/state.ts` guarda o estado e as ações;
  `src/protocol.ts` tipa os pedidos entre painel e worker.

Por que o CLI e não a API de plugin (`workspace.create`, `workspace.list`): ela não alcança
projetos de servidor pareado e não recebe o nome da branch.

Onde o plugin procura o CLI, nesta ordem:

- `ORCA_CLI`, se estiver definida e o arquivo existir (senão, segue para os próximos);
- no macOS, dentro do Orca.app e depois `orca` no PATH;
- no Windows, o `orca.exe` em `resources\bin` ao lado do `Orca.exe` (ou na instalação por
  usuário, em `%LOCALAPPDATA%\Programs\orca`) e depois `orca.exe` no PATH. Nunca o `orca.cmd`:
  o Node não roda `.cmd` sem shell. Um `ORCA_CLI` apontando para o `orca.cmd` (o que o
  `where orca` mostra) vale como o `orca.exe` ao lado dele;
- no Linux, `orca-ide` no PATH (um `orca` solto no Linux costuma ser o leitor de tela do GNOME).

Sem o CLI, o painel diz isso em vez de mostrar uma lista vazia.

"Sprint" é o To Do dos times do Shortcut com "Squad" no nome dos quais você é membro ("Squad Dev
Cega", "Webgaming Squad"). Time que usa iterations (o spawnd) vê só a sprint em andamento. Fora de
qualquer squad, a aba diz isso.

Testado de verdade no macOS, com projetos num servidor pareado e com projetos locais, e no
Windows com projetos no WSL (que o Orca trata como servidor pareado). Linux ainda não foi testado.

## Desenvolver

```sh
orca plugin validate .
orca plugin test .          # worker e painel, com Shortcut e CLI simulados
orca plugin check .         # desenha o painel (formulário do token)
orca plugin dev load .      # mostra o fingerprint; repetir com --approve <fingerprint>
orca plugin dev request . stories.list --data '{"scope":"sprint"}'
```

As typings vão para `.orca/types/` (ignorado pelo git), por `orca plugin types .` ou `dev load`.

O `package.json` da raiz só existe para o Windows com o código no WSL: ao carregar o plugin de
`\\wsl.localhost\...`, o Node procura o `package.json` mais próximo subindo as pastas e, sem
nenhum no caminho, quebra ao chegar em `\\wsl.localhost\package.json` (`ERR_INVALID_PACKAGE_CONFIG`).
Com ele na raiz, a busca para ali. No Windows, rode o CLI com o caminho do Windows:
`orca plugin dev load \\wsl.localhost\<distro>\<caminho>`.
