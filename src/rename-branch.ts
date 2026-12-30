import { run } from './run'

const rename = async (cwd: string, branch: string, name: string) => {
  const git = (...args: string[]) => run('git', args, { cwd })
  const refs = async (...patterns: string[]) => {
    const names = await git('for-each-ref', '--format=%(refname)', ...patterns)
    return names.split('\n').filter(Boolean)
  }

  const current = (await git('branch', '--show-current')).trim()
  const pushed = await refs(`refs/remotes/*/${branch}`)
  if (current !== branch || pushed.length) return undefined

  const similar = await refs(`refs/heads/${name}*`, `refs/remotes/*/${name}*`)
  const taken = similar.map((ref) => ref.replace(/^refs\/(heads|remotes\/[^/]+)\//, ''))
  let free = name
  for (let n = 2; taken.includes(free); n++) free = `${name}-${n}`
  await git('branch', '-m', branch, free)
  return free
}

let last: Promise<unknown> = Promise.resolve()

/**
 * Renames the branch checked out in `cwd`, and numbers the name if it is taken. Resolves with the
 * new name, or with nothing when someone has renamed, left or pushed the branch.
 */
export const renameBranch = (cwd: string, branch: string, name: string) => {
  // One at a time: Git locks the repository's configuration for it, and two could pick one name.
  const renamed = last.then(() => rename(cwd, branch, name))
  last = renamed.catch(() => {})
  return renamed
}
