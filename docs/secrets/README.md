# Secret request review

Ready for lead review; leave the PR unmerged until the screenshots have been reviewed.

The original secret flow, the owner's UI-design addition, and the Ghosts naming note are
implemented. The requester still displays its current fleet socket/session name. This
feature works independently of Ghosts mode and with every fleet agent, including Codex.

## Flow and boundaries

`fleet-secret request NAME "why"` writes only pending metadata and waits. The shared
screen opens the existing `Modal` as a desktop dialog or phone sheet. The owner's input
goes directly to the authenticated `/api/secrets/answer`; the CLI receives only saved,
declined or timeout. Values never enter the verb audit/inbox path, chat, push payloads
or fleet memory. `run` injects environment variables and masks exact byte occurrences
on both output streams, including chunk boundaries. There is no value-reading verb or
API route. Settings lists metadata and deletes names.

The store uses AES-256-GCM and an atomic 0600 file. macOS uses a generic Keychain item
specific to the canonical profile directory; Linux uses a 0600 key file. Work-profile
paths are refused, including canonicalized paths. Store mutations are locked; answered
requests cannot be replayed to replace a value.

Secret notifications bypass the keyboard-presence hold: keyboard activity does not
prove the request modal was seen. Screen reads still suppress notifications. Requests
held by the debounce or quiet window are retried while pending rather than discarded.

This prevents accidental transcript/context disclosure. It does not prevent an agent
from deliberately transforming a value to print it, writing a file, sending it over the
network, or otherwise abusing its same-user authority. See the full operational limits
in [OPERATIONS.md](../OPERATIONS.md#secrets-ask-in-a-modal-use-by-name).

## Screenshots

All screenshots use a throwaway demo daemon, fake values, and placeholder identities.
They were opened and inspected before recording their binary review digests.

| State | Desktop | Phone |
| --- | --- | --- |
| Request | [1280 modal](1280-secret-request.png) | [390 sheet](390-secret-request.png) |
| Pending Save | [1280 pending](1280-pending.png) | [390 pending](390-pending.png) |
| Failed Save, input retained | [1280 error](1280-error.png) | [390 error](390-error.png) |
| Long request, body scrolled and Save pinned | — | [375 × 667](375-long-request.png) |

The live browser check measures the underlying Settings heading before and after arrival.
It does not move. It also checks masking/Show, browser Save reaching the waiting CLI,
retry after a simulated slow failure, no value in browser storage, Settings deletion,
and pinned actions with long content.

## UI-design audit

Scope: the secret form within existing screens. Base: the shared `Modal`, session
details sheet and Settings. Essence retained: dark terminal canvas, teal primary action,
pixel title bar, Inter body, mono names, square desktop windows and the existing phone
sheet transition. Dials: variance 2, motion 2, density 5. Load path: unchanged.

The form tokens extend `web/ui/skin.css`; they do not replace the locked skin. Save is
the only filled primary action. Decline and Show are quiet. Controls have 44px targets,
the input keeps the existing mobile 16px floor, and the field edge has sufficient
contrast. The title and actions stay outside the body scroller. Pending states disable
duplicate submission; failures preserve the masked input for retry. The input is cleared
on completion or unmount, and is never retained in shared read caches or browser storage.

Fix passes: added immediate pending feedback and retry retention; strengthened the
field edge; put the name first; pinned actions; normalized scoped button gaps; and
reserved at least 36px below phone actions to cover the 34px home-indicator inset.

The skill's `look.mjs` audited snapshots of the **actual rendered component DOM** with
the actual bundled styles and fonts inlined. Only the unchanged Settings backdrop was
removed from these scoped audits. The full-app screenshots above retain it. Before
snapshots were captured before the design pass, with demo identities normalized.

| Audit | Errors / warnings | Evidence |
| --- | --- | --- |
| 1280 × 900 | 0 / 0 | [audit](audit/1280-modal.png), [before/after](audit/1280-modal.compare.png) |
| 1920 × 1080 | 0 / 0 | [audit](audit/1920-modal.png), [before/after](audit/1920-modal.compare.png) |
| 390 × 900, touch and reduced motion | 0 / 0 | [audit](audit/390-sheet.png), [before/after](audit/390-sheet.compare.png), [usable-height check](audit/390-sheet.fit-390x900.png) |

All three pass the light/dark brand comparison, motion preservation and reduced-motion
checks. The phone fit check reserves a 34px home indicator; content ends at y=848,
above the usable bottom at y=866. Its generic “no tab bar” reminder is expected: this
web shell uses a sidebar/drawer and has no bottom tab bar. The Expo launch checker was
run but is inapplicable to this Preact web app; its missing Expo splash setting is not
a web defect.

Visual review: the primary is immediately identifiable, secondary actions are quieter,
errors are adjacent to the input, long content stays contained, and no extra card is
inserted into the page. Web-form review: Good, with no identified Critical or High
findings in the changed surface. This is a fixed-height web sheet, not a native sheet
with resizable detents. The existing component provides keyboard trapping and dismissal.
Real iPhone keyboard behavior and VoiceOver were not verified on a device. The review
uses Apple's [Sheets](https://developer.apple.com/design/human-interface-guidelines/sheets),
[Buttons](https://developer.apple.com/design/human-interface-guidelines/buttons), and
[Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)
guidance for the short task, clear exit, primary action and accessible controls.

## Validation

All seven original required security rows were observed red before implementation and
then green. Replay and work-profile isolation rows were also observed red, then fixed.
All four screen rows were observed red with the modal removed, then green; the design
pass additionally exposed and fixed the missing pending/retry states.

Tests use throwaway homes/fleet directories and force the file-key fallback. They do
not access production credentials or the login Keychain. The actual macOS Keychain
backend was not exercised. Only targeted suite groups and self-sweeps were run; the
full suite was not run. The PR body records the final commands and results.

- Main targeted run: **304 passed, 0 failed, 0 skipped**. The client-version comparison
  was inapplicable before the first feature commit; all functional and build checks ran.
- Existing push/API regression, with the fixture's opening and closing groups, rerun
  together with the secret group after the notification fix:
  **73 passed, 0 failed, 0 skipped**.
- The post-commit web/build/version group passed **100 checks**, including the now
  applicable comparison of client v129 against staging v128.
- Final pipe/counter/name self-sweeps after adding the notification row:
  **82 passed, 0 failed, 0 skipped**.
- `npm run build` succeeded; the committed client and its service-worker hash/version
  were updated together.
