import { useState } from 'react'
import { useDelayRender } from 'remotion'

export interface ShotProps extends Record<string, unknown> { url: string; w: number; h: number }

/** A picture of the running app in demo mode, sharp enough for the film and the README. */
export const Shot = ({ url, w, h }: ShotProps) => {
  const { delayRender, continueRender } = useDelayRender()
  const [handle] = useState(() => delayRender('app'))
  return <iframe src={url} width={w} height={h} style={{ border: 0 }} onLoad={() => setTimeout(() => continueRender(handle), 3000)} />
}
