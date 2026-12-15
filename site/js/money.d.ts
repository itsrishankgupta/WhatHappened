export const CURRENCIES: Record<string, [string, string]>
export function okCur(c: string | null | undefined): string
export function curForLocale(locale: string | undefined, zone?: string): string
export function money(n: number | null | undefined, cur?: string): string
export function num(n: number, cur?: string): string
