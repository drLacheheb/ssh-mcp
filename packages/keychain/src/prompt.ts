import process from 'node:process'
import { createInterface } from 'node:readline/promises'

async function readPipedText(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'))
  }
  return Buffer.concat(chunks)
    .toString('utf8')
    .replace(/\r?\n$/, '')
}

export function applySecretInput(current: string, text: string): string {
  if (text.startsWith('\u001b')) {
    return current
  }
  let next = current
  for (const ch of text) {
    next = ch === '\u007f' || ch === '\b' ? next.slice(0, -1) : `${next}${ch}`
  }
  return next
}

function readHiddenTtyLine(prompt: string): Promise<string> {
  process.stderr.write(prompt)
  return new Promise((resolve, reject) => {
    const stdin = process.stdin
    let chars = ''
    const cleanup = () => {
      stdin.off('data', onData)
      stdin.setRawMode(false)
      stdin.pause()
      process.stderr.write('\n')
    }
    const onData = (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      if (text.includes('\u0003') || text.includes('\u0004')) {
        cleanup()
        reject(new Error('Secret entry cancelled.'))
        return
      }
      const nl = text.search(/[\r\n]/)
      if (nl >= 0) {
        chars = applySecretInput(chars, text.slice(0, nl))
        cleanup()
        resolve(chars)
        return
      }
      chars = applySecretInput(chars, text)
    }
    stdin.setRawMode(true)
    stdin.resume()
    stdin.on('data', onData)
  })
}

export function readSecretFromTerminal(prompt: string): Promise<string> {
  return process.stdin.isTTY ? readHiddenTtyLine(prompt) : readPipedText()
}

export async function readLineFromTerminal(prompt: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  try {
    return (await rl.question(prompt)).trim()
  } finally {
    rl.close()
  }
}
