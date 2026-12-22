# lib/titled-border.awk — a pane as plain text, with the input box's TITLED top border
# rewritten to a plain rule. Run it in front of whatever looks for the box:
# `awk -f lib/titled-border.awk`, under LC_ALL=C. lib/titled-border.mjs is the same rule.
#
# A SESSION WITH A TITLE HAS IT DRAWN INTO THE BORDER. Every reader of the box finds it by a
# run of rule glyphs, and the title takes the run's place. Measured on 2.1.354: a title that
# fits is `──── <title> ─`, with as few as two glyphs before it, and one that is cut to the
# pane's width is ` <title>… ─`, with NONE. So an idle session read as "no input box" and was
# skipped by everything that asks whether it is safe to touch.
#
# THE TITLE IS ANYBODY'S TEXT, so nothing inside it is read. The line is known by its two
# ends (it starts with a rule glyph or with one space, and ends in ` ─`) and by WHAT IS UNDER
# IT: the box's own glyph in the first column, ❯ or the ! of shell mode. The second half is
# not decoration. A titled session draws the same line UNDER a permission or question dialog,
# where nothing follows it, and counted as a border it would pair with the dialog's top rule
# and make a box of the dialog. A draft cannot forge the line either: the box indents its
# continuation rows by two spaces.
#   An alternation and a group, never a bracket expression: under LC_ALL=C a ─ is three
# bytes.
{
  if (NR > 1) print ((prev ~ /^((─)+| [^ ]).* ─[ \t]*$/ && $0 ~ /^(❯|!)/) ? "──────────" : prev)
  prev = $0
}
END { if (NR) print prev }
