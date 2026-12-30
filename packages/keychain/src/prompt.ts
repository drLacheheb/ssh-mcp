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
      if (text.includes('\u0003')) {
        cleanup()
        reject(new Error('Secret entry cancelled.'))
        return
      }
      const nl = text.search(/[\r\n]/)
      if (nl >= 0) {
        chars += text.slice(0, nl)
        cleanup()
        resolve(chars)
        return
      }
      chars = text === '\u007f' || text === '\b' ? chars.slice(0, -1) : `${chars}${text}`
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
