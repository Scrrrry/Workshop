# ViewFinder

Pick a preset car and a view (Front, Front 3/4, Side, Rear 3/4, Rear). A 3D car model previews the angle, and the gallery shows real photos of that exact model, sorted by how well they match the angle.

## Run

Double-click `start.bat`. It starts a small local server (built-in Windows PowerShell, nothing to install) and opens `http://localhost:8080`.

- Internet is needed: photos come live from Wikimedia Commons.
- The first visit downloads the AI model (~150 MB, then cached by the browser). Photo analyses are cached in `data/`, so a car you've opened before loads instantly.
- Keyboard shortcuts: `1`–`5` switch the view, `M` mirrors the side.

## How it works

| Part | File |
|---|---|
| Preset cars → Wikimedia Commons category (only that model) + real dimensions for the 3D primitive | `cars.js` |
| Views, AI prompts | `views.js` |
| Non-interactive 3D preview (Three.js): one shared model, `trabant__-_low_poly_car_model.glb`, scaled to each preset car's length. A box primitive is the fallback if it can't load | `car3d.js` |
| Commons photos, saving to `data/` | `data.js` |
| CLIP image model in a Web Worker (transformers.js) | `clip-worker.js` |
| Angle scoring: prompts + per-car calibration + labelled examples | `scorer.js` |
| UI | `index.html`, `styles.css`, `app.js` |
| Local server with save endpoint | `server.ps1`, `start.bat` |

**Angle scoring.** CLIP rates each photo against short descriptions of visible cues (e.g. "headlights and grille, side doors visible"). Scores are calibrated per car, so no view is favoured just by wording. On top of that, the closest *labelled* photos vote. Labels come from:
- angle words in Commons file names ("… front left.jpg"), automatically
- your corrections: open a photo and press `1`–`5` (view), `0` (not exterior), `L`/`R` (visible side). They are saved in `data/labels.json` and immediately improve the sorting of the other photos.

Interior, detail, engine and distant shots are hidden.

**Left/right.** The AI can't reliably tell the left side from the right, so they're merged. Photos you tag with `L`/`R` are mirrored automatically to match the 3D preview's side.

## Adding a car

Add an entry to `PRESET_CARS` in `cars.js`. It needs one or more exact Commons category names in `categories` (check them at commons.wikimedia.org/wiki/Category:…; several are fetched in turn, e.g. the AE86 uses both the Corolla Levin and Sprinter Trueno categories), real dimensions (the 3D model is scaled to the length), and a body type and colour for the fallback box model.

## Measuring accuracy

Open `http://localhost:8080/?car=golf8&eval&pages=6`. When the photos are analysed, a table at the bottom compares scoring variants against photos whose file name states the angle.

## Earlier versions

`_prototype/` (3D studio prototype) and `_prototype/v2-text-search/` (free-text search).

## Credits

3D model: ["TRABANT – low poly car model"](https://sketchfab.com/3d-models/trabant-low-poly-car-model-0a79e91d3c3447e19c8c0c3339557a0b) by Jasmin Daniel, [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/). It is used as a stand-in for every preset car. To use a different model, change `CAR_MODEL` in `car3d.js`; `frontAxis` sets which way its nose points.
