"""Draws the brand images that are files, not code, from the same five-bar mark and colours as web/static/icons/icon.svg:
favicon.ico, the notification badge, the Telegram bot picture and the home page's link preview cards (Arabic, English).
Run from the repo root: python3 scripts/brand-images.py (needs Pillow built with raqm for Arabic)."""
from PIL import Image, ImageChops, ImageDraw, ImageFont

ICONS = "web/static/icons/"
BARS = [[(10, 20), (32, 55), (32, 150), (10, 150)], [(38, 95), (60, 70), (60, 150), (38, 150)],
        [(66, 62), (88, 35), (88, 150), (66, 150)], [(94, 70), (116, 95), (116, 150), (94, 150)],
        [(122, 55), (144, 20), (144, 150), (122, 150)]]
INK, MUTED = "#082d25", "#3f5f55"
SS = 4  # drawn larger, then shrunk, for smooth edges


def blend(a, b, t):
    a, b = (tuple(int(c[i:i + 2], 16) for i in (1, 3, 5)) for c in (a, b))
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))


def gradient(size, stops, diagonal=False):
    w, h = size
    line = Image.new("RGB", (1, 256))
    for y in range(256):
        t = y / 255
        (p0, c0), (p1, c1) = next((a, b) for a, b in zip(stops, stops[1:]) if t <= b[0])
        line.putpixel((0, y), blend(c0, c1, (t - p0) / (p1 - p0)))
    if not diagonal:
        return line.resize(size)
    big = line.resize((w + h, w + h)).rotate(45, resample=Image.BICUBIC)
    return big.crop(((big.width - w) // 2, (big.height - h) // 2, (big.width - w) // 2 + w, (big.height - h) // 2 + h))


def mark(width, white=False):
    """The mark alone, `width` pixels wide, on transparency."""
    k = width * SS / 134
    size = (round(134 * k), round(130 * k))
    out = Image.new("RGBA", size, (0, 0, 0, 0))
    for i, pts in enumerate(BARS):
        pts = [((x - 10) * k, (y - 20) * k) for x, y in pts]
        mask = Image.new("L", size, 0)
        ImageDraw.Draw(mask).polygon(pts, fill=255)
        x0, y0, x1, y1 = (round(v) for v in mask.getbbox())
        bar = (x1 - x0, y1 - y0)
        if white:
            fill = Image.new("RGB", bar, "white")
        elif i == 2:
            fill = gradient(bar, [(0, "#e2c16a"), (.52, "#c29741"), (1, "#9e752a")], diagonal=True)
        else:
            fill = gradient(bar, [(0, "#087b62"), (1, "#096e61")])
        layer = Image.new("RGBA", size, (0, 0, 0, 0))
        layer.paste(fill, (x0, y0))
        layer.putalpha(mask)
        out.alpha_composite(layer)
    return out.resize((width, round(width * 130 / 134)), Image.LANCZOS)


def ground(size, cy=.32, reach=.72):
    """The icon's soft mint wash."""
    w, h = size
    r = round(reach * max(w, h))
    dist = Image.radial_gradient("L").resize((2 * r, 2 * r))
    d = Image.new("L", size, 255)
    d.paste(dist, (w // 2 - r, round(h * cy) - r))
    lut = [blend("#ffffff", "#f2faf6", t / 140.25) if t / 255 <= .55 else blend("#f2faf6", "#dcefe6", min(1, (t / 255 - .55) / .45)) for t in range(256)]
    return Image.merge("RGB", [d.point([c[i] for c in lut]) for i in range(3)])


def tile(size, mark_share, rounded=False):
    out = ground((size, size)).convert("RGBA")
    m = mark(round(size * mark_share))
    out.alpha_composite(m, ((size - m.width) // 2, (size - m.height) // 2))
    if rounded:
        mask = Image.new("L", (size * SS, size * SS), 0)
        ImageDraw.Draw(mask).rounded_rectangle((0, 0, size * SS - 1, size * SS - 1), radius=size * SS * 96 // 512, fill=255)
        out.putalpha(mask.resize((size, size), Image.LANCZOS))
    return out


def card(lang):
    W, H = 1200, 630
    out = ground((W, H), cy=.2).convert("RGBA")
    m = mark(230)
    out.alpha_composite(m, ((W - m.width) // 2, 75))
    draw = ImageDraw.Draw(out)
    rtl = lang == "ar"

    def text(y, value, px, colour, weight):
        font = ImageFont.truetype(f"fonts/Cairo-{weight}.ttf", px, layout_engine=ImageFont.Layout.RAQM)
        draw.text((W / 2, y), value, font=font, fill=colour, anchor="mm", direction="rtl" if rtl else "ltr")

    text(388, "وحدات هب" if rtl else "Wehdat Hub", 86, INK, "ExtraBold")
    text(478, "برنامج العقارات للبروكر والشركات في مصر" if rtl else "Real estate CRM for brokers and agencies in Egypt", 38, MUTED, "Bold")
    text(555, "wehdathub.com", 28, "#087b62", "Bold")
    return out.convert("RGB")


if __name__ == "__main__":
    tile(256, .66, rounded=True).save(ICONS + "favicon.ico", sizes=[(48, 48), (32, 32), (16, 16)])
    badge = Image.new("RGBA", (96, 96), (0, 0, 0, 0))
    white = mark(80, white=True)
    badge.alpha_composite(white, ((96 - white.width) // 2, (96 - white.height) // 2))
    badge.save(ICONS + "badge-96.png", optimize=True)
    tile(1024, .575).convert("RGB").save(ICONS + "telegram-logo.png", optimize=True)
    for lang in ("ar", "en"):
        card(lang).save(f"web/static/landing/og-{lang}.jpg", quality=90, optimize=True)
