# Langton's Ant — web port

A Vite + TypeScript port of `chicken.c`. The original 8-direction turmite runs
on a `<canvas>` instead of an SDL texture, with the same palette, movement
rules, step loop and adjustable `OPS_PER_FRAME`. The header tagline updates to
show how many states the current rule string defines (for example
“2-state eight-way bitmap turmite” for `RL`), and the status pill shows the
simulation state, smoothed frames per second and `ops/sec` (fps × ops/frame).
The header logo/title and dynamic tagline link to the
[Wikipedia article on Langton's Ant](https://en.wikipedia.org/wiki/Langton%27s_ant)
in a new tab, with a “Click for Wikipedia page” hint beneath the tagline.

## Run it

```sh
npm install
npm run dev      # start the Vite dev server
npm run build    # type-check and build to dist/
npm run preview  # serve the production build
npm test         # run the simulation and URL-state unit tests
```

## Controls

- **Rule string** (single-line input directly below the canvas): 1–12 steps
  made of `L` (quarter turn left), `R` (quarter turn right), `U` (180° turn),
  `0` (go straight, no turn), `\` (eighth turn left) and `/` (eighth turn
  right). Quarter turns keep the ant on the four cardinal directions, `U`
  reverses it, `0` keeps its current direction, and the eighth turns move it
  onto the diagonals, giving all eight compass directions. Each step is the
  rule for one logical colour, up to the 12 palette entries. Only `L`, `l`,
  `R`, `r`, `U`, `u`, `0`, `/` and `\` are accepted: lowercase letters are
  immediately shown as uppercase, and every other typed or pasted character is
  ignored. Steps beyond the 12th are ignored too.
- **Global rule keys** (outside fullscreen): pressing `R`, `L`, `U`, `/` or `\`
  while focus is outside the rule box focuses the rule string and appends that
  step. The `0` key does the same from the page body or buttons, but is not
  stolen from other inputs (WIDTH, HEIGHT, trail fade, share URL, etc.), so `0`
  can be typed normally in those fields. When the rule string itself has focus,
  all rule keys and `Backspace` have no global special behavior: editing is
  normal inside the rule input (insert at the caret, delete selections or the
  character before the caret, move the caret normally), with the rule alphabet
  filtering and uppercase display still applied. Pressing `Backspace` with
  focus elsewhere focuses the rule string, removes its last character and
  leaves the caret at the end; inside WIDTH, HEIGHT, trail and share controls,
  `0` and `Backspace` edit or behave normally.
- **WIDTH / HEIGHT**: canvas dimensions in pixels, from 1 to 4096 each, with a
  combined maximum of 4,194,304 pixels (for example 4096 × 1024) to keep the
  browser responsive. Focusing either box pops up a pick list of common
  resolutions directly above the dimension fields (320 × 240, 640 × 480,
  800 × 450, 1024 × 576, 1280 × 720 and 1920 × 1080). Picking one is optional:
  both inputs are replaced with the chosen resolution and the simulation
  restarts; typing in the inputs works exactly as before. Clicking elsewhere or
  pressing `Esc` closes the list.
- Changing any valid parameter immediately **resets the canvas** and the ant
  (blank background, centre cell, facing east) and updates the URL. An empty
  rule string or an invalid dimension shows a message and is discarded on blur.
- **Double-clicking the canvas** also resets the simulation, placing the ant at
  the clicked cell (still facing east) instead of the centre. This works in
  both windowed and fullscreen modes; clicks in fullscreen letterbox margins
  are ignored.
- `Space` pauses/resumes, `↑` / `↓` double/halve operations per frame (1 to
  2,000,000), and `F` or `F11` toggles fullscreen. Arrow keys always adjust the
  speed, and `F` / `F11` always toggle fullscreen, including while the rule
  string or a WIDTH/HEIGHT input has focus (so arrows never move the caret or
  step a number field, and F11 toggles the canvas rather than browser chrome).
  Pause, Reset, speed and fullscreen are also available as buttons in the top
  bar. (The C version's `R` reset key is now used for rule entry; use the Reset
  button.)
- **Display and panning**: the windowed canvas uses the same display scale
  (dots per simulation pixel) that fullscreen uses when fitting the canvas to
  the screen with its aspect ratio preserved. Because the windowed stage is
  smaller than the screen, the stage shows scrollbars and supports mouse/pen
  drag-to-pan (touch devices scroll natively) to explore the canvas; the view
  is centred so that after leaving fullscreen it lines up with the fullscreen
  placement. In fullscreen the canvas fills the viewport as large as possible
  while preserving its aspect ratio. All scaling uses nearest-neighbour
  rendering (`image-rendering: pixelated`) with image smoothing disabled, so
  pixels stay crisp instead of blurring.
- **Ant trail overlay**: a transparent WebGL canvas overlays the simulation
  canvas. It marks the ant's current cell in a bright, fully opaque colour and
  fades recent visits to completely transparent, showing where the ant has
  recently travelled. Resets clear the trail.
- **Trail controls** (in the parameter deck): a colour picker changes the
  trail colour live. A fade slider paired with a millisecond number entry
  controls the fade duration. The slider ranges from 0 to 1000 ms; the number
  entry also accepts values above 1000, but grabbing the slider resets it to
  the 1000 ms maximum. At 0 ms only the ant's current cell remains visible at
  100% alpha. The **Exponential** checkbox switches the fade from linear
  (default) to exponential decay over the selected duration. The default trail
  fade time is **50 ms**. Keyboard shortcuts respect these controls: Backspace
  edits the fade number normally instead of triggering the rule-string
  shortcut. Defaults are configurable via `TRAIL_COLOR` and `TRAIL_FADE_MS` at
  the top of `src/trail.ts`.
- **Fullscreen hint and sharing**: directly under the canvas viewport is the
  prominent hint “Press F or F11 for full screen experience.” with a share
  icon next to it. Clicking the share icon opens a box showing the current URL
  in a read-only input (select/copy manually), a copy-icon button next to it,
  and an **open in fullscreen** checkbox below that controls whether
  `fsm=true` is included in the URL. Opening a URL with `fsm=true` attempts to
  enter fullscreen automatically; if the browser requires a user interaction,
  a “Click here for fullscreen” dialog appears with **OK** and **Cancel**
  buttons (OK requests fullscreen, Cancel dismisses it).
- **Fullscreen** shows the canvas by itself; the header, inputs, status and
  controls are all hidden and inert. Press `F`, `F11`, `Esc`, or the fullscreen
  button to leave fullscreen and change parameters. Inside fullscreen, `↑` / `↓`
  still change operations per frame, while `R`, `L`, `U`, `0`, `/`, `\` and
  `Backspace` have no effect.

## Shareable URL

Every setting is kept in the query string using abbreviated names and
`history.replaceState`, so copying the address bar reproduces the exact setup:

```text
?rs=RLRLR&w=640&h=360&tc=ffff00&tf=50&te=0&zf=1.0&zx=0&zy=0
```

| Parameter | Meaning | Default |
| --- | --- | --- |
| `rs` | rule string (`L`, `R`, `U`, `0`, `/`, `\`) | `RL` |
| `w` | WIDTH in pixels | `640` |
| `h` | HEIGHT in pixels | `360` |
| `tc` | trail colour, hex without `#` | `ffff00` |
| `tf` | trail fade duration in milliseconds (0 and values over 1000 allowed) | `50` |
| `te` | trail exponential fade (`1` = exponential, `0` = linear) | `0` |
| `zf` | zoom factor (0.25–16; scaled on top of fullscreen fit) | `1.0` |
| `zx` | view-centre X offset from canvas centre, in simulation pixels | `0` |
| `zy` | view-centre Y offset from canvas centre, in simulation pixels | `0` |
| `fsm` | full screen mode (`true` when “open in fullscreen” is checked; omitted otherwise) | omitted |

Invalid or missing URL parameters fall back to defaults, unrelated query
parameters/fragments are preserved, and `tc` also accepts a leading `#` or
shorthand hex. Old long-form links using `rules`, `width` and `height` still
load and are canonicalised to the abbreviated names.

## Zoom and panning

- **Windowed:** scrollbars, mouse/pen drag, and single-finger touch drag pan the
  view; two-finger pinch zooms on touchscreens/tablets/phones. The scroll/touch
  pan updates `zx`/`zy` in the URL.
- **Fullscreen:** the mouse wheel zooms around the pointer; mouse/pen drag,
  single-finger touch drag, and two-finger pinch zoom/pan also work. The current
  zoom and pan offsets are written to `zf`, `zx`, and `zy` in the URL. Inside
  fullscreen, `Ctrl+0` (or `Cmd+0` on macOS) resets zoom/pan back to the
  initial fitted view (`zf=1.0`, `zx=0`, `zy=0`); outside fullscreen the
  browser's own `Ctrl+0` zoom-reset shortcut is left untouched.
- Zooming keeps the simulation point under the pointer/pinch midpoint fixed.
  Changing WIDTH or HEIGHT resets `zx`/`zy` to centre the new canvas while
  keeping the zoom factor.

## Code map

- `src/chicken.ts` — direct port of the C simulation. Keeps the analogous names
  `PALETTE`, `dirx`, `diry`, `pixels`, `wcolors`, `chx`, `chy`, `chdir`,
  `chrulestring`, `nrules` and `OPS_PER_FRAME` on `ChickenSimulation`.
  ARGB palette colours are converted to packed RGBA words for a shared
  `ImageData` buffer, which `putImageData` uploads to the canvas each frame.
- `src/trail.ts` — WebGL ping-pong trail overlay: fragment-shader fade,
  ant/visited-cell stamping, configurable colour and fade time.
- `src/urlState.ts` — parsing/building of the abbreviated URL parameters
  (`rs`, `w`, `h`, `tc`, `tf`, `te`, `zf`, `zx`, `zy`, `fsm`), including legacy
  `rules`/`width`/`height` compatibility.
- `src/main.ts` — inputs, URL sync, keyboard/button controls and the
  `requestAnimationFrame` loop (with the same `0.99`/`0.01` FPS smoothing as
  the C title bar).
- `src/style.css`, `index.html` — page layout, scrollable/1:1 canvas stage,
  resolution picker and styling.

One deliberate tidy-up from the original: pressing the C `r` key reset `chdir`
to `0`, while start-up used `2`. Here every reset (input change or Reset
button) uses the initial `chdir = 2`.
