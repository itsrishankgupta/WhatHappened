export function parse(text: string): { kind: 'tx' | 'wallet'; id: string } | null
export function b58(bytes: Uint8Array): string
export const short: (a: string) => string
export const esc: (s: unknown) => string
