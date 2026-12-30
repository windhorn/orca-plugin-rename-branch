import type { OrcaWorkerApi, PluginHooks } from 'orca/worker'
import { nameBranch } from './branch-name'
import { renameBranch } from './rename-branch'
import { run } from './run'

type Request = PluginHooks['workspace.create.before']['event']

type WorkItem = { provider: string; type: string; number: number; title: string; url: string }

/** What `orca worktree show` says about a workspace, as far as it is used here. */
type Worktree = {
  hostId: string
  displayName: string
  linkedWorkItem: WorkItem | null
  /** Only in a workspace of several repositories, which share one branch name that Orca keeps. */
  taskFolderMembers?: unknown[]
}

/** Whether `text` is `name`, or `name` with the number Orca adds when it is taken. */
const isNamed = (text: string, name: string) =>
  text.startsWith(name) && /^(-\d+)?$/.test(text.slice(name.length))

/** Whether `branch` is what Orca makes of a request. */
const leadsTo = (request: Request, branch: string) => {
  if (request.branch) return isNamed(branch, request.branch)
  const leaf = branch.slice(branch.lastIndexOf('/') + 1)
  // Git allows no branch name that ends in `.lock`.
  return isNamed(leaf, request.name.replace(/-?\.lock$/, '-lock'))
}

/** The GitHub issue that Orca named a workspace after, unless the person typed the name. */
const findIssue = async (workspaceId: string, requestedName: string) => {
  const shown = await run('orca', ['worktree', 'show', '--worktree', `id:${workspaceId}`, '--json'])
  const worktree: Worktree = JSON.parse(shown).result.worktree
  const { hostId, displayName, linkedWorkItem: item, taskFolderMembers } = worktree
  if (hostId !== 'local' || taskFolderMembers) return undefined
  if (item?.provider !== 'github' || item.type !== 'issue') return undefined
  // Orca labels a workspace with the name that was typed, and otherwise after the issue. The two
  // look alike only if the title could be a branch name as it is.
  const typed = isNamed(requestedName, displayName) && displayName !== item.title
  return typed ? undefined : item
}

export default function activate(orca: OrcaWorkerApi): void {
  /** What Orca was asked to create and has not reported yet. It does not say when one fails. */
  const requests: Request[] = []

  /** Takes the request that led to a workspace; there is none if it was restored. */
  const takeRequest = (workspaceId: string, branch: string) => {
    const possible = requests.filter(
      (request) => workspaceId.startsWith(`${request.projectId}::`) && leadsTo(request, branch)
    )
    // If in doubt, the person chose the branch.
    const request = possible.find(({ branch }) => branch) ?? possible.at(-1)
    if (request) requests.splice(requests.indexOf(request), 1)
    return request
  }

  orca.hooks.on('workspace.create.before', (request) => {
    requests.push(request)
  })

  orca.events.on('workspace.created', async ({ workspaceId, path, branch }) => {
    const request = takeRequest(workspaceId, branch)
    if (!request || request.branch) return
    try {
      const issue = await findIssue(workspaceId, request.name)
      if (!issue) return
      const renamed = await renameBranch(path, branch, await nameBranch(issue))
      orca.log(renamed ? `${branch} -> ${renamed}` : `${branch} was changed or pushed meanwhile`)
    } catch (error) {
      const reason = `${branch}: ${error instanceof Error ? error.message : String(error)}`
      orca.log(reason)
      await orca.host.call('notifications.show', {
        title: 'ブランチ名を変更できませんでした',
        // Orca refuses more.
        body: reason.slice(0, 1000)
      })
    }
  })
}
