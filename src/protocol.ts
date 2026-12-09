// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {}

declare module 'orca' {
  /** A git project Orca reaches, keyed by its remote (`gitlab.com/nuuvem/platform/frontend`). */
  type ProjectRow = { key: string; name: string }
  type StoryRow = {
    id: number
    name: string
    url: string
    state: string
    started: boolean
    /** In To Do: pulling it moves it to In Development. */
    todo: boolean
    /** You are one of its owners. */
    mine: boolean
    owners: string[]
    /** Project keys the story's labels name (`platform/frontend`). */
    suggested: string[]
    /** Projects that already have a worktree on the story's branch, and where it is. */
    existing: { key: string; path: string }[]
    /** Project keys where the story's branch is already in GitLab (the worktree continues it). */
    pushed: string[]
  }
  interface PluginRequests {
    /** Whether a Shortcut token is stored, and how Orca protects secrets on this machine. */
    'token.status': { output: { hasToken: boolean; protection: string } }
    /** Checks the token against Shortcut, then stores it; answers the member's name. */
    'token.set': { input: { token: string }; output: { name: string } }
    'token.clear': { output: { cleared: true } }
    /** Yours not merged yet (`mine`), or your squad's To Do, the queue to pull from (`sprint`). */
    'stories.list': {
      input: { scope: 'mine' | 'sprint' }
      output: { stories: StoryRow[]; projects: ProjectRow[]; team: string | null }
    }
    /** Any story by number, `sc-<number>` or link, whoever owns it and whatever its state. */
    'stories.lookup': { input: { ref: string }; output: { story: StoryRow; projects: ProjectRow[] } }
    /** Shows an existing worktree in Orca. */
    'worktree.open': { input: { path: string }; output: { opened: true } }
    /** Creates the story's worktrees in the chosen projects (the first is the parent of the rest);
     *  with `pull`, then makes you an owner and moves the story from To Do to In Development. */
    'worktree.create': {
      input: { storyId: number; keys: string[]; openChat: boolean; pull: boolean }
      output: {
        branch: string
        /** `reused`: it already existed on the branch and was kept. */
        created: { name: string; path: string; reused: boolean }[]
        pulled: boolean
        /** The worktrees exist, but updating the story failed. */
        pullError: string | null
        warnings: string[]
      }
    }
  }
}
