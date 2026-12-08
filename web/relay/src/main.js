// web/relay/src/main.js — the bootstrap's one entry (scripts/build-relay.mjs).
//
// The stylesheets are the phone client's own, in its order (web/src/phone.jsx), bundled into one
// file the page links: brand/tokens.css is the palette the skin is written in, web/ui/ui.css and
// skin.css are the components the gate, the harbour and the dialogs are drawn with, and the fonts
// are the vendored ones (web/fonts). relay.css is only what the bootstrap has that the client
// does not: its machine list and the frame. No colour is set anywhere in it.
import '../../fonts/fonts.css';
import '../../../brand/tokens.css';
import '../../ui/ui.css';
import '../../ui/skin.css';
import '../relay.css';
import { start } from './app.js';

start();
