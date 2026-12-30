/** A new "please support my router" report on GitHub. `ask` is what its writer is asked to fill in. */
export function supportUrl(model: string, ask: string) {
  const title = `Router support: ${model === 'Router' ? '(model)' : model}`
  return `https://github.com/Vette1123/bawaba/issues/new?${new URLSearchParams({ title, body: ask })}`
}
