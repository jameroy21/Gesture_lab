# Gesture Lab

Draw, write and plan in the air with hand gestures. Runs in the browser, hand tracking is on device (MediaPipe).

## Gestures
| Gesture | Action |
| --- | --- |
| Index finger up | Draw (Draw mode) or write (Write mode) |
| Fist | Erase strokes, or hold over a card to delete it |
| Pinch | Grab and move a card |
| Pinch and hold still | Radial menu: DRAW, PLAN, WRITE, COLOR, UNDO, CLEAR, SAVE, FLIP |
| Two hands pinch one card | Scale and rotate |
| Peace sign, hold (Plan mode) | Create a card |

Dropping a card near another links them. Rough circles, ellipses, rectangles and lines snap to clean shapes (toggle with SNAP).
Voice (MIC button): say a color, "draw", "plan", "write", "undo", "clear", "save", or dictate text into a new card.
Touch and mouse also work as a fallback, double tap a card to edit its text.

## The Workshop
A five act portfolio you play with your hands. Open it from the start screen, the WORKSHOP button, or by saying "workshop" with the mic on.

| Gesture | Action |
| --- | --- |
| Swipe an open hand sideways | Scan, clear a layer, continue, close a card |
| Pinch and move | Turn the hologram |
| Pinch a part, lift, let go | Place a machine part |
| Tilt an open hand | Level the coil, upright is level |
| Fist, hold, then open | Ignite the core |
| Point and hold | Press any button |
| Voice, mic on | Say what a button says |

Taps and drags work too. The page itself is [workshop/index.html](workshop/README.md), which also runs alone as a single file. Gesture Lab plays it in a frame, so one edit changes both.

## Run on your phone
1. Create a GitHub repo and push these files to the root of `main`.
2. Repo Settings, Pages, deploy from branch `main`, folder `/ (root)`.
3. Open `https://<your-username>.github.io/<repo>/` on the phone, allow the camera.
4. Add to Home Screen to install it as an app.

The camera only works over HTTPS or localhost, which GitHub Pages provides.

## Run locally
`python3 -m http.server 8000` then open http://localhost:8000

## Notes
- First launch downloads the hand model (about 8 MB) from a CDN, then it is cached for offline use.
- Write mode uses Tesseract.js (loaded on first use). Air handwriting is hard to read, so write large block letters.
- Files: `js/geom.js` (gestures, smoothing, shape snap), `js/app.js` (modes, rendering, camera, voice).
- `js/workshop.js` turns hands into taps, drags and slider moves for The Workshop.
- Hand tracking slows itself on weaker phones and stops when the tab is hidden.
- `node tests/hands.js` plays The Workshop with made up hands. It needs Playwright.
