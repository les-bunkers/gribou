# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

An existing codebase answers it. The server is a Cloudflare Worker in TypeScript (`src/`) with static files in `public/`. The widget is plain TypeScript bundled by esbuild (`widget/`, `scripts/build-widget.mjs`) and draws inside a shadow root. Pages the server serves are plain HTML, CSS and JavaScript, with no framework and no build step beyond that bundle.

## Users

- **Installers** (primary for any page that presents Gribou; confirmed 2026-12-03). Developers, agency owners and freelancers who review web pages with clients, with teammates or with an AI agent. They arrive from the repository or from a link someone sent, and they decide whether to clone it and run it.
- **Reviewers.** Clients and teammates who are asked to comment on a page. Many use the widget once, with no training, on a page they did not build.
- **AI agents.** They read the same threads through the API and answer them, with a code a signed-in person hands them.

## Product Purpose

Gribou puts a feedback layer on a live web page. A reviewer draws on the page or picks an element and writes a comment. The mark becomes a numbered pin with a screenshot and a thread, everyone on the page sees it arrive, and an AI agent can read and answer the thread. It replaces screenshots pasted into chat and long emails that describe where on the page something is wrong.

## Positioning

The comment lives on the page it is about, attached to the element, with a picture of what the reviewer saw. People and AI agents work in the same threads through one API. The person who installs it owns it: it runs on one computer without any account, or on their own Cloudflare account for a team. The code is open under the MIT licence.

## Operating Context

- An installer adds one script tag to a page, or loads the browser extension to annotate pages that carry no tag.
- Reviews happen on deployed pages, on staging pages and on dev servers on the installer's own computer.
- Local mode (`npm run local`) serves one person and their AI agent from `http://127.0.0.1:8790`, with rooms and screenshots on disk.
- A deployed server serves a team. People sign in with an email code through Cloudflare Access and are owners or reviewers.
- Agents call the API with a session token (`scripts/mint-token.mjs`, or the AI code card in the widget).

## Capabilities and Constraints

- Marks: pick an element, box, arrow, freehand pen, highlighted text, an element dragged to a new place. One comment can hold several marks.
- Proposed changes: text and styles edited in place, kept as data with a picture before and after.
- Threads: replies, resolve and reopen, search, filters, a full-screen view.
- Video review: notes on a frame or a stretch of a video.
- Width mode: the page reloaded in a frame at a chosen width, with the tools beside it.
- Private comments, for their author and their AI alone.
- Dictation and image upload exist on deployed servers only. Local mode answers 501 for both.
- The page that explains Gribou ships inside Gribou (confirmed 2026-12-03): every server serves it, in local mode and on Cloudflare. It is written in French and in English, with a switch on the page (confirmed 2026-12-03).
- There is no hosted service to sign up for. A page must not suggest one.

## Brand Commitments

- The name is Gribou, from the French *gribouiller* (to scribble); its home is gribou.dev (decided 2026-12-04). It was called Annotate before. Internal identifiers keep `annotate` (storage keys, `data-annotate-*` attributes, `annotate.config.json`, the Worker name) so existing servers and pages keep working.
- The icon is a dark disc with a white pen and an orange-red dot (`extension/icons/`).
- The widget's look is the product's identity: its colours and type roles are the custom properties at `widget/widget.ts` (`:host{--accent…}`), and its typeface is Allo by Josh Puckett (`public/fonts/allo-1.1.0`, SIL Open Font License).
- The voice of the README: plain sentences, the reader addressed directly, features named by what a person does with them.

## Evidence on Hand

- The widget itself, which can run on any page, and the two test suites (`npm test`).
- The README, which documents every feature, the API and both ways to run it.
- No testimonials, customer names, usage numbers or benchmarks exist. None may be invented.

## Product Principles

- The page under review stays the subject. The tools sit beside the content and get out of the way.
- A reviewer who has never seen Gribou must be able to leave a comment without instructions.
- People and AI agents get the same threads and the same rights model.
- The installer keeps the data: their disk, or their Cloudflare account.
- A feature is described by what it does on a real page, and shown doing it.
