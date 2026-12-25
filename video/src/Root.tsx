import { Composition, Still } from 'remotion'
import { Film, LENGTH, Social } from './Film'
import { Shot } from './Shot'

export const Root = () => (
  <>
  <Composition id="Film" component={Film} fps={60} durationInFrames={LENGTH} width={1920} height={1080} />
  <Still id="Social" component={Social} width={1280} height={640} />
  <Still id="SocialAr" component={Social} width={1280} height={640} defaultProps={{ lang: 'ar' as const }} />
  <Composition
    id="Shot" component={Shot} fps={30} durationInFrames={1} width={1440} height={900}
    defaultProps={{ url: 'http://localhost:4470/?demo&bare&fast&theme=dark&lang=en#/home', w: 1440, h: 900 }}
    calculateMetadata={({ props }) => ({ width: props.w, height: props.h })}
  />
  </>
)
