// web/ui/home.jsx — the first page: the fleet as a sea (sea.jsx), every project a fleet on it.
//
// It is the desk's Projects screen, so it answers Projects' keys; the sea takes them itself,
// because what an arrow moves between depends on how close its camera is (sea.jsx, "the desk's
// keys"). The page is the sea's whole: no heading and no margin, and nothing above it, so what
// is open when the app opens is the sea and the box to search it.
//
// WHAT JARVIS WAITS ON A YES FOR is raised here too, as it was on the list's page: the owner
// answers Jarvis from the first page, and a raised thing opens as a sheet by itself, so a
// proposal that arrives opens without a tap, and one that was put away keeps a button that opens
// it again (assistant.jsx Proposals, the same sheet the assistant's panel draws). It sits BESIDE
// the sea, not in it: the sea contains its own paint, which would make it the box a sheet's
// scrim is placed in and stack it under the bar, so a sheet drawn inside covered the sea alone.
import { Sea } from './sea.jsx';
import { Proposals } from './assistant.jsx';
import { SinceYouLeft } from './since.jsx';
import { Asks } from './asks.jsx';

// SINCE YOU LEFT (since.jsx) is drawn over the sea, beside it like the proposals and for the same
// reason, and only after an absence: the first thing an owner coming back wants is what happened.
// THE PERMISSION DIALOGS (asks.jsx) sit at the bottom of the same page, whenever there are any: a
// tool call waits on nobody but the owner, and a push about one opens this page (web/src/sw.js).
export function Home({ projects, hosts }) {
  return (
    <div class="page home sea-page">
      <Sea projects={projects} hosts={hosts} />
      <Proposals compact />
      <SinceYouLeft />
      <Asks />
    </div>
  );
}
