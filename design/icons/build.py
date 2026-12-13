"""Build the app icons from the Snailspace mascot (idle pose).

Writes one SVG per variant next to this script, then renders the PNGs in web/icons/
with headless Chrome (needs Google Chrome installed):

    python3 design/icons/build.py

Variants
- any:      rounded square, transparent corners (icon-192, icon-512)
- full:     full-bleed square with the snail inside the maskable safe zone
            (icon-maskable-512, apple-touch-icon)
- favicon:  tighter crop and heavier lines so it still reads at 32 px
"""
import pathlib
import subprocess
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE.parent.parent / 'web' / 'icons'
CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

BG = '#0f0f10'      # app dark background
INK = '#f2efe9'     # app foreground
RED = '#e5484d'     # app accent
DOTS = '#4a4a50'    # the dotted road ahead


def snail(stroke, detail=True):
    """The mascot in rig coordinates (same parts as the pose sheet), idle pose."""
    spiral = ('M88 82 A5 5 0 0 1 98 82 A10 10 0 0 1 78 82 A15 15 0 0 1 108 82 A20 20 0 0 1 68 82 '
              'A25 25 0 0 1 118 82 A30 30 0 0 1 58 82 A35 35 0 0 1 128 82') if detail else \
             'M88 82 A7 7 0 0 1 102 82 A14 14 0 0 1 74 82 A21 21 0 0 1 116 82 A28 28 0 0 1 60 82'
    shine = (f'<path d="M58 58 Q66 46 80 41" fill="none" stroke="#fff" stroke-width="{stroke * 1.2:g}" '
             'stroke-linecap="round" opacity="0.9"/>') if detail else ''
    road = ''.join(f'<circle cx="{x}" cy="146" r="{stroke * 0.45:g}" fill="{DOTS}"/>' for x in (190, 200, 210)) if detail else ''
    trail = (f'<defs><linearGradient id="trail" gradientUnits="userSpaceOnUse" x1="-14" y1="0" x2="64" y2="0"><stop offset="0" stop-color="{RED}" stop-opacity="0"/>'
             f'<stop offset="1" stop-color="{RED}"/></linearGradient></defs>'
             f'<path d="M-14 146 H64" stroke="url(#trail)" stroke-width="{stroke * 1.1:g}" stroke-linecap="round"/>') if detail else ''
    s = f'stroke="{INK}" stroke-width="{stroke:g}"'
    return f'''
  {trail}
  {road}
  <g fill="none" {s} stroke-linecap="round">
    <path d="M161 72 Q163 62 160 52 Q158 43 153 37"/>
    <path d="M172 71 Q177 62 180 52 Q184 44 191 40"/>
  </g>
  <circle cx="153" cy="37" r="{stroke * 1.15:g}" fill="{INK}"/>
  <circle cx="191" cy="40" r="{stroke * 1.15:g}" fill="{INK}"/>
  <path d="M16 140 Q11 134 28 133 L118 129 Q136 127 144 106 Q152 76 164 71 Q177 67 177 90 L176 128 Q176 140 164 140 Z"
        fill="{BG}" {s} stroke-linejoin="round"/>
  <circle cx="88" cy="82" r="46" fill="{RED}" {s}/>
  <path d="{spiral}" fill="none" {s} stroke-linecap="round"/>
  {shine}'''


def icon(rounded, scale, stroke, detail=True, cx=100, cy=92):
    bg = f'<rect width="512" height="512" rx="112" fill="{BG}"/>' if rounded else f'<rect width="512" height="512" fill="{BG}"/>'
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  {bg}
  <g transform="translate(256 262) scale({scale:g}) translate({-cx} {-cy})">{snail(stroke, detail)}
  </g>
</svg>
'''


VARIANTS = {
    'any': icon(rounded=True, scale=1.78, stroke=4.2),
    'full': icon(rounded=False, scale=1.5, stroke=4.6),
    'favicon': icon(rounded=True, scale=2.1, stroke=8, detail=False, cx=104, cy=88),
}

RENDERS = [
    ('any', 'icon-192.png', 192),
    ('any', 'icon-512.png', 512),
    ('full', 'icon-maskable-512.png', 512),
    ('full', 'apple-touch-icon.png', 180),
    ('favicon', 'favicon-32.png', 32),
]


def render(svg_text, png_path, size):
    with tempfile.TemporaryDirectory() as tmp:
        page = pathlib.Path(tmp) / 'icon.html'
        page.write_text(
            '<!doctype html><html><head><style>html,body{margin:0;background:transparent}'
            f'svg{{display:block;width:{size}px;height:{size}px}}</style></head><body>{svg_text}</body></html>')
        subprocess.run([CHROME, '--headless=new', '--disable-gpu', '--hide-scrollbars',
                        '--default-background-color=00000000', '--force-device-scale-factor=1',
                        f'--window-size={size},{size}', f'--screenshot={png_path}', page.as_uri()],
                       check=True, capture_output=True)


if __name__ == '__main__':
    for name, text in VARIANTS.items():
        (HERE / f'icon-{name}.svg').write_text(text)
    for name, file, size in RENDERS:
        render(VARIANTS[name], OUT / file, size)
        print('wrote', OUT / file)
