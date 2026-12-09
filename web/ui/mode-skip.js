// web/ui/mode-skip.js — when the first question (mode.jsx) is not asked.
//
// A NEW INSTALL IS NOT ASKED. The question is for someone with projects to choose between; a fleet
// with none has nothing for "everything" to show, and Ghosts is where their helpers are. Only a
// list that has arrived and is empty decides it: `undefined` is a list still on its way (the
// phone's first read), and `null` a server with no projects to read (the team's spaces mode), so
// neither is taken for an empty fleet.
export const skipsChooser = (projects) => Array.isArray(projects) && projects.length === 0;
export const awaitsProjects = (projects) => projects === undefined;
