import { execFile } from 'node:child_process'

const TIMEOUT_MS = 60_000

type Options = { cwd?: string; input?: string }

/** Runs a command and resolves with what it printed, or rejects with the reason it gave. */
export const run = (file: string, args: string[], { cwd, input }: Options = {}) =>
  new Promise<string>((resolve, reject) => {
    const child = execFile(file, args, { cwd, timeout: TIMEOUT_MS }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout)
      const reason = error.killed
        ? `${file} が ${TIMEOUT_MS / 1000} 秒以内に終わりませんでした。`
        : // `claude` prints its reason to stdout.
          stderr.trim() || stdout.trim() || error.message
      reject(new Error(reason))
    })
    // A command that fails before it has read everything closes the pipe.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
