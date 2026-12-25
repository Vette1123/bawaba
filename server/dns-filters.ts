/** What a DNS service can keep out. Speed is not on the list because it always counts: the fastest service that does everything asked wins. */
export const FILTERS = ['malware', 'adult', 'ads'] as const
export type DnsFilter = (typeof FILTERS)[number]

/** From each provider's own pages, read in December 2026. A claim the provider does not make is left out. */
const BLOCKS: Record<string, DnsFilter[]> = {
  quad9: ['malware'],
  'cloudflare-security': ['malware'],
  'cleanbrowsing-security': ['malware'],
  'opendns-family': ['adult'],
  'cloudflare-family': ['malware', 'adult'],
  'cleanbrowsing-family': ['malware', 'adult'],
  adguard: ['malware', 'ads'],
  'controld-ads': ['malware', 'ads'],
  'adguard-family': ['malware', 'adult', 'ads'],
  'controld-family': ['malware', 'adult', 'ads'],
}
export const blocks = (id: string): DnsFilter[] => BLOCKS[id] ?? []

/** Does everything asked. Stopping malware as well is a bonus, but sites or ads nobody asked to lose would look like a broken line. */
export const suits = (id: string, want: DnsFilter[]): boolean => {
  const b = blocks(id)
  return want.length ? want.every((w) => b.includes(w)) && b.every((x) => x === 'malware' || want.includes(x)) : !b.length
}
