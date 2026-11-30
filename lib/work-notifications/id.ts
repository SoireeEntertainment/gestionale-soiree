import { randomBytes } from 'node:crypto'

/** ID compatto stile cuid-like senza dipendenze extra. */
export function createId(): string {
  return `wn_${Date.now().toString(36)}_${randomBytes(8).toString('hex')}`
}
