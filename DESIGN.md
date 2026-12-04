---
name: Annotate
description: A feedback layer for live web pages; the explainer page shows itself under review.
colors:
  ink: "#17161B"
  body-grey: "#56555D"
  paper: "#FFFFFF"
  pill-hover: "#2B2A31"
  rule: "rgba(23,22,27,.12)"
  review-ink: "#FF4D2E"
  resolved: "#2C9C6A"
typography:
  display:
    fontFamily: "Allo, system-ui, Segoe UI, Roboto, sans-serif"
    fontSize: "clamp(2.5rem, 6.23vw, 6rem)"
    fontWeight: 300
    lineHeight: 1
    letterSpacing: "-0.034em"
  headline:
    fontFamily: "Allo, system-ui, Segoe UI, Roboto, sans-serif"
    fontSize: "clamp(2rem, 5.3cqi, 3.25rem)"
    fontWeight: 300
    lineHeight: 1.06
    letterSpacing: "-0.03em"
  title:
    fontFamily: "Allo, system-ui, Segoe UI, Roboto, sans-serif"
    fontSize: "1.375rem"
    fontWeight: 500
    lineHeight: 1.25
    letterSpacing: "-0.012em"
  lede:
    fontFamily: "Allo, system-ui, Segoe UI, Roboto, sans-serif"
    fontSize: "clamp(1.1875rem, 1.784vw, 1.7125rem)"
    fontWeight: 400
    lineHeight: 1.533
  body:
    fontFamily: "Allo, system-ui, Segoe UI, Roboto, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 400
    lineHeight: 1.6
  body-small:
    fontFamily: "Allo, system-ui, Segoe UI, Roboto, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontFamily: "Allo, system-ui, Segoe UI, Roboto, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 500
    lineHeight: 1.35
  brand:
    fontFamily: "Allo, system-ui, Segoe UI, Roboto, sans-serif"
    fontSize: "clamp(1.5rem, 2.15vw, 2.0625rem)"
    fontWeight: 500
    lineHeight: 1
    letterSpacing: "-0.015em"
  nav:
    fontFamily: "Allo, system-ui, Segoe UI, Roboto, sans-serif"
    fontSize: "1.08rem"
    fontWeight: 400
    letterSpacing: "0.012em"
  mono-command:
    fontFamily: "ui-monospace, SF Mono, SFMono-Regular, Cascadia Mono, Consolas, Liberation Mono, monospace"
    fontSize: "clamp(0.9375rem, 1.3vw, 1.25rem)"
    lineHeight: 1.35
  mono-block:
    fontFamily: "ui-monospace, SF Mono, SFMono-Regular, Cascadia Mono, Consolas, Liberation Mono, monospace"
    fontSize: "0.875rem"
    lineHeight: 1.75
  mono-feed:
    fontFamily: "ui-monospace, SF Mono, SFMono-Regular, Cascadia Mono, Consolas, Liberation Mono, monospace"
    fontSize: "0.8125rem"
    lineHeight: 1.7
rounded:
  focus: "4px"
  line: "7px"
  image: "14px"
  card-phone: "18px"
  card: "22px"
  pill: "28px"
  full: "999px"
spacing:
  xs: "6px"
  sm: "10px"
  md: "22px"
  lg: "28px"
  xl: "36px"
  2xl: "56px"
  gutter: "clamp(20px, 5.08vw, 78px)"
  gutter-wide: "max(112px, 5.08vw)"
  section: "clamp(88px, 13cqi, 152px)"
  column: "980px"
  panel-reserve: "400px"
components:
  command-pill:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    typography: "{typography.mono-command}"
    rounded: "{rounded.pill}"
    padding: "10px 20px 10px 24px"
    height: "55px"
  command-pill-hover:
    backgroundColor: "{colors.pill-hover}"
    textColor: "{colors.paper}"
  command-block:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    typography: "{typography.mono-block}"
    rounded: "{rounded.card}"
    padding: "18px 18px 18px 24px"
  command-block-hover:
    backgroundColor: "{colors.pill-hover}"
  api-feed:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    typography: "{typography.mono-feed}"
    rounded: "{rounded.card}"
    padding: "16px 24px 20px"
  nav-link:
    textColor: "{colors.body-grey}"
    typography: "{typography.nav}"
  nav-link-hover:
    textColor: "{colors.ink}"
  text-link:
    textColor: "{colors.ink}"
  fact-row:
    textColor: "{colors.body-grey}"
    typography: "{typography.body}"
    padding: "22px 0 26px"
  screenshot-frame:
    backgroundColor: "{colors.paper}"
    rounded: "{rounded.image}"
---

# Design System: Annotate

## Overview

**Creative North Star: "The Page Under Review"**

The page is a white sheet of reading matter caught in the middle of its own review. Its own voice is quiet: near-black type in Allo, light and large for headings, regular for reading, one ink-black pill for each command. Everything loud on the page belongs to the review laid over it. The orange-red pins, dashed tinted boxes, pen loops and arrows come from the real Annotate widget, which runs on the page in a sandbox, and the page keeps that colour for them so the marks read as marks.

Density is low and the measure is narrow. One column of at most 980 px carries the content; on a wide screen it moves left to leave 400 px for the widget's comments card, and it centres again when the card closes. Sections are separated by generous air and hairline rules, never by boxes. Headings sit light and tight against long, grey running text, and the only filled shapes the page itself draws are ink pills and ink blocks for commands and API output.

Scope: this system covers the explainer page `public/about/` and future pages that present Annotate. The widget's own components (round button, tool stack, pins, comments card) are the product, styled in `widget/widget.ts`, and are not page components. The dashboard inside `src/index.ts` keeps its older styling and is out of scope.

**Key Characteristics:**
- White paper, ink-black type, a single grey for running text.
- Light display type (weight 300) at large sizes with tight negative tracking.
- Orange-red and green appear only as review ink and review state.
- Commands live in ink-black pills and blocks set in the system monospace.
- Hairline top rules between entries; no bordered cards.
- One quiet motion grammar for every interactive element: 160 ms in, 240 ms out, 80 ms press.

## Colors

A near-monochrome page whose only colour arrives as ink drawn on top of it.

### Primary
- **Review Orange-Red** (`review-ink`): the widget's mark colour, shown on the page in pins, dashed boxes, pen loops, arrows and the widget's action buttons, and painted at 3.5 px with round caps into the staged screenshot by `sandbox.js`. The page's own CSS never applies it. The one sanctioned appearance outside review ink is the dot of the Annotate icon, a brand commitment.

### Secondary
- **Resolved Green** (`resolved`): marks a settled thread: the green box of resolved thread 1, the widget's resolved label and Resolve action. Like the orange-red, it is review state and never decoration.

### Neutral
- **Ink** (`ink`): headings, labels, emphasis, inline code, link text, the focus ring, and the fill of every command pill, command block and API feed.
- **Body Grey** (`body-grey`): running text, lede, notes, navigation links at rest, footer copy. About 7.3:1 on paper.
- **Paper** (`paper`): the page ground, and the text colour inside ink fills.
- **Pill Hover** (`pill-hover`): the lifted ink of a command pill or block under the pointer.
- **Rule** (`rule`): ink at 12 percent. Every divider on paper uses it: the top rule of a fact entry, a run row, the footer, and the hairline ring around the screenshot. Inside ink surfaces the equivalent divider is white at 16 percent.

### Named Rules
**The Review Ink Rule.** Orange-red and green belong to the review. Page chrome, links, buttons, headings and illustrations never use them, so any orange on the page is something a reviewer drew.

**The One Rule Colour Rule.** Adjacent dividers on paper share the `rule` token; a divider that changes shade between two neighbouring entries is a defect.

## Typography

**Display Font:** Allo (variable, 100 to 900, served from `/fonts/allo-1.1.0/`, SIL OFL), with system-ui, Segoe UI, Roboto, sans-serif
**Body Font:** Allo, same stack
**Label/Mono Font:** the system monospace (ui-monospace, SF Mono, Cascadia Mono, Consolas, Liberation Mono)

**Character:** One family carries the whole page by weight alone: hairline-light headlines that feel drawn rather than shouted, and calm regular text beneath. The system monospace is kept for things a reader copies or a machine returns.

### Hierarchy
- **Display** (300, up to 96 px, line height 1, tracking -0.034em): the page headline only, each line set as its own block. On a phone it scales with the window (clamp(2.25rem, 11.3vw, 4rem)).
- **Headline** (300, up to 52 px against the content width, line height 1.06, tracking -0.03em): section headings, balanced, at most 17em wide. In a two-column section the heading stays in view (sticky, 44 px from the top).
- **Title** (500, 22 px, line height 1.25): headings of the run rows.
- **Lede** (400, up to 27 px, line height 1.533, Body Grey): the paragraph under the headline, at most 25.8em.
- **Body** (400, 18 px, line height 1.6, Body Grey): section text and fact descriptions, at most 34em. The page base is 17 px at 1.55.
- **Body Small** (400, 16 px, line height 1.6): the sandbox note, captions under the feed, the footer.
- **Label** (500, 18 px, line height 1.35, Ink): the term of a fact entry, and inline emphasis inside body text, which sets weight 500 in Ink rather than italics.
- **Brand** (500, up to 33 px, tracking -0.015em): the word Annotate beside the icon.
- **Nav** (400, 17 px, tracking 0.012em): GitHub and the FR / EN switch.
- **Mono** (command pill up to 20 px; command block 14 px at 1.75; API feed 13 px at 1.7; inline code 0.875em in Ink, never wrapped).

### Named Rules
**The Light Display Rule.** Headings at 32 px and above are set at weight 300 with negative tracking. Weight 500 is reserved for small headings, fact terms, emphasis and the brand word.

**The Copy-Means-Mono Rule.** Text a reader can copy or a machine returns is set in the monospace; nothing else is.

## Layout

A single reading column, `column` wide at most, with its left edge at `max(gutter, centred)`. From 1000 px the gutter grows to `gutter-wide` (at least 112 px) so the column, the dashed box around the headline included, clears the widget's button stack at the left edge. From 1180 px, while the comments card is open, the layout reserves `panel-reserve` on the right with a 24 px right margin and the column slides over with a 420 ms ease-out shift.

The header is one row (76 to 92 px tall, following the window) with the brand on the left and navigation on the right, 40 px between links (22 px below 1000 px). The first screen holds headline, lede, the clone pill and the sandbox note, and fills the window height up to 900 px from 1000 px wide. Its vertical gaps scale with the window (28 to 51 px) so the first viewport keeps its proportions from 1280 to 1600 px wide.

Sections open with `section` of top padding. The sections area is an inline-size container: from 860 px of content width a section splits into a 5:7 grid with a 56 px column gap (36 px row gap when stacked), heading on the left. Entry lists and run rows stack with a hairline top rule and 22 to 34 px of vertical padding, the last entry losing its bottom padding.

Below 1000 px the footer gains 112 px of bottom padding so the last lines can scroll clear of the widget's round button. Below 720 px the note under the clone pill drops 104 px so the arrow and pin coming up from the pill stand clear of the text.

## Elevation & Depth

The page is flat. Depth comes from tone (ink fills on paper) and from the widget, whose frosted comments card floats over the page with its own deep soft shadow; that shadow belongs to the widget. The page draws one shadow of its own, on the screenshot it shows, so the picture reads as a captured page lying on this one.

### Shadow Vocabulary
- **Screenshot lift** (`box-shadow: 0 0 0 1px rgba(23,22,27,.12), 0 24px 48px -24px rgba(23,22,27,.36)`): the staged screenshot only, a hairline ring in the rule colour plus a soft drop beneath.

### Named Rules
**The Flat Paper Rule.** Text, rows and command fills sit flat on the paper; elevation is reserved for pictures of pages and for the widget.

## Shapes

Soft, generous corners on everything the page fills, and none on the page's structure. Fills follow the widget's card geometry: the single-line command is a full pill (28 px radius, 22 px on a phone); multi-line command blocks and the API feed take the widget card corner (22 px, 18 px on a phone); the screenshot takes 14 px; a highlighted feed line 7 px; focused links 4 px. Structure is drawn with lines, never containers: hairline top rules separate entries, and no element on paper carries a full border. Icons are inline stroked SVG at 2 px with round caps and joins, matching the pen of the brand mark.

## Components

### Buttons
Commands are the page's buttons: a click copies the command.
- **Shape:** full pill (28 px radius) for one line; 22 px corners for a block of several lines.
- **Primary (command pill):** Ink fill, Paper text in the monospace, 55 px minimum height, padding 10 px 20 px 10 px 24 px, an 18 px gap before a 20 px copy icon in white at 62 percent.
- **Command block:** same ink, full width, padding 18 px 18 px 18 px 24 px, each line indented with a 2ch hanging indent so wrapped lines read as continuations.
- **Hover / Press:** fill lifts to Pill Hover and the icon goes full white (160 ms in, 240 ms out); press dips `scale` to 0.975 for the pill and 0.985 for the block (80 ms). Copied: the copy icon shrinks out and a check grows in (200 ms) for 1.8 s, announced through a polite live region; without clipboard access the command is selected instead.
- **Focus:** a 2 px Ink outline offset 3 px, on every focusable element.

### Navigation
- **Style:** Nav type in Body Grey, 40 px apart; the language switch is two short links around a slash, the current one in Ink.
- **States:** hover turns the link Ink and adds a 1 px underline offset 0.28em (160 ms in, 240 ms out); press dips `scale` to 0.96 (80 ms). The brand lockup scales its icon to 1.06 on hover and 0.94 on press.

### Text links
- Ink text with a 1 px underline in ink at 36 percent, offset 0.24em; hover brings the underline to full Ink; press dips to 0.96. Same timing as every control.

### Fact list
A definition list of what a mark carries: each entry is a Label term over a Body description, separated by a hairline `rule` top border and 22 px / 26 px vertical padding. No boxes, no icons.

### API feed (signature)
A thread written out as the API returns it to an agent, kept live with the sandbox. Ink block with 22 px corners and monospace text; a request bar on top (padding 16 px 24px 15px, white at 70 percent, divided from the body by white at 16 percent); keys in white at 70 percent, punctuation at 56 percent, values full white. A newly arrived line fades and rises 8 px and flashes a white wash that clears over 2.2 s.

### Screenshot frame
The picture attached to pin 2, shown as the widget shows it: 14 px corners, paper behind, the Screenshot lift shadow.

## Do's and Don'ts

### Do:
- **Do** keep orange-red (`review-ink`) and green (`resolved`) for review ink and review state, with the icon's dot as the only other use.
- **Do** set headings of 32 px and above at weight 300 with negative tracking, in Allo.
- **Do** put every copyable command in an Ink pill or block in the monospace, with the copy icon and a copied state.
- **Do** separate entries with a hairline top rule in the `rule` token and let whitespace do the rest.
- **Do** give every filled or bordered region inner padding on the text side: at least 12 px for rows and boxes, 6 px for chips.
- **Do** animate every interactive element in four states with `cubic-bezier(.2,0,0,1)`: hover in 160 ms, hover out and release 240 ms, press 80 ms through the standalone `scale` property; keep the reduced-motion override that turns transitions and animations off.
- **Do** hold every text and background pair to WCAG AA.
- **Do** leave the left gutter (at least 112 px from 1000 px) and the right reserve free for the widget.

### Don't:
- **Don't** put a full border around a group of content; this page uses no bordered cards.
- **Don't** use orange-red or green on links, buttons, headings, highlights, text selection or illustrations of the page itself. Selected text takes Ink at 16 percent, and white at 30 percent on an Ink fill.
- **Don't** draw shadows on text, rows or command fills; the screenshot lift is the page's only shadow.
- **Don't** restyle or re-skin the widget for a page; it is the product and shows as it ships.
- **Don't** set display headings in a heavy weight or in a system face.
