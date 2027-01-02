import { Component, type ReactNode } from 'react'
import { Failure } from './bits.tsx'

/** A page whose code did not arrive: React remembers that, so only loading Bawaba again asks for it again. */
const MISSING = /dynamically imported module|module script/i

/** One page that breaks says so in its own place, and the rest of Bawaba keeps working. */
export class Safe extends Component<{ children: ReactNode }, { error: unknown }> {
  override state = { error: null as unknown }
  static getDerivedStateFromError(error: unknown) { return { error } }
  override render() {
    return this.state.error ? <Failure error={this.state.error} retry={() => (MISSING.test(String(this.state.error)) ? location.reload() : this.setState({ error: null }))} /> : this.props.children
  }
}
