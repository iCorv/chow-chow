"""Draws the ChowChow wordmark to outlines (wordmark.json) for generate.mjs.

Fraunces (SIL Open Font License) as the app ships it, at wght 680, opsz 72, SOFT 100, WONK 0:

    python3 -m venv /tmp/fv && /tmp/fv/bin/pip install fonttools brotli
    /tmp/fv/bin/python docs/brand/wordmark.py \
      node_modules/.pnpm/@fontsource-variable+fraunces@*/node_modules/@fontsource-variable/fraunces/files/fraunces-latin-full-normal.woff2
"""

import json
import sys
from pathlib import Path

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

font = instancer.instantiateVariableFont(
    TTFont(sys.argv[1]), {"wght": 680, "opsz": 72, "SOFT": 100, "WONK": 0}
)
glyphs, cmap, hmtx = font.getGlyphSet(), font.getBestCmap(), font["hmtx"]
scale, tracking = 330 / font["head"].unitsPerEm, -6
pen, bounds = SVGPathPen(None), BoundsPen(glyphs)
x = 0.0
for ch in "ChowChow":
    name = cmap[ord(ch)]
    move = (scale, 0, 0, -scale, x, 0)
    glyphs[name].draw(TransformPen(pen, move))
    glyphs[name].draw(TransformPen(bounds, move))
    x += hmtx[name][0] * scale + tracking
x -= tracking
_, min_y, _, max_y = bounds.bounds
out = Path(__file__).with_name("wordmark.json")
out.write_text(json.dumps({"d": pen.getCommands(), "width": x, "minY": min_y, "maxY": max_y}))
