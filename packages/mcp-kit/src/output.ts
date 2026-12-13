/**
 * Streaming output buffer.
 *
 * The buffer only ever keeps the first `max` characters of the real stream and
 * counts everything it receives. The truncation note is added once, when the
 * value is rendered — appending it while streaming used to be cut in half by
 * the next chunk and reported the clipped length as the original size.
 */
export class OutputBuffer {
  private text = ''
  private total = 0
  private clipped = false

  constructor(private readonly max: number) {}

  get value(): string {
    return this.text
  }

  get truncated(): boolean {
    return this.clipped
  }

  /** Total characters received, including the part that is not retained. */
  get received(): number {
    return this.total
  }

  append(chunk: string): void {
    if (!chunk) return
    this.total += chunk.length
    if (this.clipped) return

    const room = Math.max(0, this.max - this.text.length)
    if (chunk.length <= room) {
      this.text += chunk
      return
    }
    this.text += chunk.slice(0, room)
    this.clipped = true
  }

  render(): string {
    if (!this.clipped) return this.text
    return `${this.text}\n…[输出被截断，原始长度 ${this.total} 字符]`
  }
}

/** Convenience for one-shot strings (already-buffered values such as job output). */
export function clipText(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}\n…[输出被截断，原始长度 ${text.length} 字符]`
}
