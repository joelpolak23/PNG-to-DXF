# PNG to DXF

Open **`png-to-dxf.html`** directly in a modern browser. The standalone file is about 50 KiB and works offline. The split-source version starts at `index.html`. Both versions process files locally and have zero runtime dependencies.

1. Drop a PNG, choose a file, or select **Try example**.
2. For jagged curves or lettering, enable **Geometry → Optimise edges for text and logos**. Compare the raster and CAD previews and adjust the other controls as needed. Enable **Invert foreground selection** for a light logo on an opaque dark background.
3. Set the drawing unit and edit either dimension. With aspect ratio locked, the last edited dimension sets the scale. Unlock it to set width and height independently.
4. Select **Download DXF**. The file contains closed, editable 2D polylines. Holes export as separate closed polylines.

**Scale to visible geometry** is enabled by default. It places the bottom-left of the surviving geometry's bounding box at the CAD origin and uses that box for the entered dimensions. When disabled, the dimensions and origin describe the full source image, including blank margins. The geometry report always shows the actual extents of the exported contours.

## Preprocessing and geometry controls

- **Brightness threshold** selects pixels at or below the threshold in monochrome mode. Inversion selects pixels at or above it. With transparency removal enabled and any pixel below 50% alpha, monochrome tracing uses 50% alpha coverage for the foreground. This preserves white and dark logos on transparent backgrounds. Turning transparency removal off composites onto white.
- **Image smoothing** applies a box filter to the monochrome mask or grayscale image, or a neighbourhood majority filter to multicolour labels. **Minimum feature** removes four-connected components smaller than the entered pixel count. **Minimum contour area** can remove small exterior or interior loops by enclosed area in px². The default settings preserve single-pixel components and holes.
- **Simplification** is an RDP tolerance in millimetres, regardless of the drawing unit. It is capped at one source pixel along the more tightly scaled axis. A separate **Curve smoothing** control rounds staircase corners by a fraction of a pixel. Exact collinear vertices are removed at every tolerance.
- **Optimise edges for text and logos** estimates subpixel edges from alpha or grayscale when the neighbouring samples bracket the cutoff. It applies a local fit and a pixel-based simplification tolerance, so it works independently of drawing size. Leave **Image smoothing** at zero to use the original antialiasing samples. Very narrow contours and shared multicolour borders retain their traced shape. The converter checks the new outline before accepting it and rescales the result to the requested visible dimensions.
- **Multicolour** traces up to eight representative colours from the interior of the artwork. **Remove solid background** is enabled by default and removes a mostly uniform opaque canvas inferred from the image border. It removes the same colour from enclosed cutouts too. Turn it off to keep the canvas as a colour layer. A transparent PNG uses its alpha channel to distinguish artwork and background.
- **Export solid colour fills** adds a solid DXF hatch to each filled region and shows the result in the preview. Enable **Multicolour** to export the traced PNG palette. Hatches preserve holes and use the same RGB values as their layers. Outlines remain separately editable. Hatches are non-associative, so editing an outline after import does not automatically update its fill. [Autodesk HATCH reference](https://help.autodesk.com/cloudhelp/2020/ENU/AutoCAD-DXF/files/GUID-C6C71CED-CE0F-4184-82A5-07AD6241F15B.htm)

## Architecture

ImageTracer.js was a candidate for multicolour tracing, and Potrace was a candidate for smooth monochrome curves. This implementation uses custom pixel-edge tracing because it preserves exact shared colour boundaries and pixel extents and feeds closed polylines directly into the CAD pipeline. The trade-off is that smooth contours use line segments with adjustable approximation.

- `geometry.js` implements thresholding, directed pixel-edge tracing, coordinate transformation and ASCII DXF writing. Edges keep their labelled region to the right. A right-turn rule handles diagonal contacts and repeated-corner walks split into simple rings. Winding in image coordinates distinguishes external rings and holes, including holes on nested islands.
- `processing.js` filters connected components, removes redundant vertices, and runs iterative Ramer–Douglas–Peucker in scaled coordinates between fixed extrema. It checks for self-intersections, intersections against neighbouring rings and changes in enclosure. A bounded validation budget retains the original cleaned ring whenever a candidate cannot be verified. Colour interfaces retain their exact traced geometry.
- `colour.js` uses 5-bit RGB histograms and prefers colours supported by interior pixels. It groups nearby shades and estimates edge coverage from the foreground colour and the inferred background colour. Optimisation can then fit subpixel boundaries against that removed background.
- `app.js` handles local PNG decoding through Canvas, the debounced worker pipeline, SVG rendering, controls and Blob download. The pipeline caches traced rings when only geometry or scale settings change. Preview and export share the same rounded CAD XY coordinates. The coordinate transformation subtracts the selected frame's left edge and measures Y upward from its bottom edge.
- `processing.js` produces a contour model that is independent of the DXF writer, leaving a place to add further CAD entity types.

## Static deployment and packaging

For GitHub Pages, publish the folder containing `index.html` via the repository's branch-based Pages settings. For Cloudflare Pages, deploy the same folder as static assets with no build command. Keep the split HTML, CSS and JavaScript together. You can also publish the standalone HTML by itself as `index.html`.

After editing the split source, run `./build.ps1` from PowerShell to regenerate `png-to-dxf.html`. The build script needs no packages. Users opening the generated file only need a browser.

## Validation

Open `tests/index.html` in a browser to run the geometry and DXF suite. It generates the fixtures on Canvas and checks every binary 3×3 mask, holes, nesting, scale, axis direction, antialiasing, layers, closure and segment validity. Open `tests/browser.html` from the same static origin as the converter for automated import, preview, unit conversion and Blob export checks. Chromium automation can also run that integration page from disk with same-origin file access enabled for the test session.

The suite also checks the optimiser on a diagonal shape and slanted lettering with a small subtitle. The **examples** folder contains 13 PNG and DXF pairs generated from the test fixtures. The white logo example uses inversion, the noise example uses a two-pixel minimum feature, and the colour example uses three colour layers.

## Limits and interoperability

- Export uses ASCII DXF R2004 (`AC1018`), with `$INSUNITS`, standard drawing tables, the `ACAD` application ID, named layers linked to the Normal plot-style object, and closed `LWPOLYLINE` entities in the XY plane. Curves are segmented. DXF holes are closed rings and can be selected as part of a region or hatch in a suitable CAD reader. [Autodesk layer reference](https://help.autodesk.com/cloudhelp/2021/ENU/AutoCAD-DXF/files/GUID-D94802B0-8BE8-4AC9-8054-17197688AFDB.htm) · [Autodesk LWPOLYLINE reference](https://help.autodesk.com/cloudhelp/2024/ENU/AutoCAD-DXF/files/GUID-748FC305-F3F2-4F74-825A-61F04D757A50.htm)
- Rings can meet at a single corner. Adjacent colour layers repeat a common border as part of each closed ring. Some CAD operations require merging or selecting individual layers first.
- Raster resolution sets the recoverable detail. Smoothing and area filters can intentionally remove small features, and heavy antialiasing or gradients can produce additional colour regions. Available CAD import options may override drawing units.
- Input is limited to 16 megapixels, 16,384 pixels per side, and 600,000 directed boundary edges. The converter reports when a limit is reached. Input resolution is preserved.
- Automated DXF structural checks and browser export parity were verified. A user-provided screenshot shows a shaded export opening in AutoCAD LT 2027. The local AutoCAD LT console stopped during profile setup, so automated AutoCAD import testing remains unavailable.

