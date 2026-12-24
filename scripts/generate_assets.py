#!/usr/bin/env python3
"""Deterministic pixel-art PNG asset generator for Bedrock TickingArea Atlas.

Generates byte-identical RGBA PNGs using Pillow with zero external font files and zero randomness:
  - packs/BP/pack_icon.png                    (128x128 RGBA)
  - packs/RP/pack_icon.png                    (128x128 RGBA)
  - packs/RP/textures/items/control_atlas.png (16x16 RGBA)
"""

from __future__ import annotations

import argparse
import hashlib
import io
import sys
from pathlib import Path
from PIL import Image, ImageDraw

# Built-in 5-row x 3-col pixel font (zero external font dependencies)
PIXEL_FONT: dict[str, list[str]] = {
    "B": [
        "110",
        "101",
        "110",
        "101",
        "110",
    ],
    "P": [
        "110",
        "101",
        "110",
        "100",
        "100",
    ],
    "R": [
        "110",
        "101",
        "110",
        "101",
        "101",
    ],
}


def hex_rgba(hex_color: str, alpha: int = 255) -> tuple[int, int, int, int]:
    h = hex_color.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), alpha)


def draw_pixel_text(
    img: Image.Image, text: str, x0: int, y0: int, color: tuple[int, int, int, int]
) -> None:
    px = img.load()
    cursor_x = x0
    for ch in text:
        glyph = PIXEL_FONT[ch]
        for row_idx, row in enumerate(glyph):
            for col_idx, bit in enumerate(row):
                if bit == "1":
                    px[cursor_x + col_idx, y0 + row_idx] = color
        cursor_x += 4


def build_bp_icon() -> Image.Image:
    """128x128 RGBA Behavior Pack icon (32x32 logical grid upscaled 4x NEAREST)."""
    base = Image.new("RGBA", (32, 32), hex_rgba("#121826"))
    draw = ImageDraw.Draw(base)

    # Chunk grid every 8 logical px
    grid_col = hex_rgba("#1E2B45")
    for g in (8, 16, 24):
        draw.line([(g, 2), (g, 29)], fill=grid_col)
        draw.line([(2, g), (29, g)], fill=grid_col)

    # Outer chamfered frame + inner bevel
    draw.rectangle([(0, 0), (31, 31)], outline=hex_rgba("#2C3B59"))
    draw.rectangle([(1, 1), (30, 30)], outline=hex_rgba("#425882"))
    # Subtle corner rivets
    for cx, cy in ((1, 1), (30, 1), (1, 30), (30, 30)):
        base.putpixel((cx, cy), hex_rgba("#121826"))

    # Glowing emerald ticking-area square [6..25, 6..25]
    overlay = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
    odraw = ImageDraw.Draw(overlay)
    odraw.rectangle([(7, 7), (24, 24)], fill=(31, 214, 126, 42))
    base = Image.alpha_composite(base, overlay)
    draw = ImageDraw.Draw(base)

    draw.rectangle([(5, 5), (26, 26)], outline=hex_rgba("#0A4D30"))
    draw.rectangle([(6, 6), (25, 25)], outline=hex_rgba("#1FD67E"))

    # 4 bright gold corner beacon markers (2x2 each)
    gold = hex_rgba("#FFD94A")
    gold_hi = hex_rgba("#FFF3A1")
    for bx, by in ((5, 5), (25, 5), (5, 25), (25, 25)):
        draw.rectangle([(bx, by), (bx + 1, by + 1)], fill=gold)
        base.putpixel((bx, by), gold_hi)

    # Central redstone-compass core around (16, 16)
    draw.ellipse([(10, 10), (22, 22)], fill=hex_rgba("#0E1420"), outline=hex_rgba("#D9A426"))
    draw.arc([(10, 10), (22, 22)], start=200, end=340, fill=hex_rgba("#FFE066"))
    # Cardinal ticks
    for tx, ty in ((16, 11), (16, 21), (11, 16), (21, 16)):
        base.putpixel((tx, ty), hex_rgba("#64748B"))
    # Redstone north needle + silver south needle
    for ny in (12, 13, 14, 15):
        base.putpixel((16, ny), hex_rgba("#EF4444"))
    base.putpixel((15, 14), hex_rgba("#DC2626"))
    base.putpixel((17, 14), hex_rgba("#DC2626"))
    base.putpixel((15, 15), hex_rgba("#EF4444"))
    base.putpixel((17, 15), hex_rgba("#EF4444"))
    for sy in (17, 18, 19, 20):
        base.putpixel((16, sy), hex_rgba("#E2E8F0"))
    base.putpixel((15, 17), hex_rgba("#CBD5E1"))
    base.putpixel((17, 17), hex_rgba("#CBD5E1"))
    # Glowing center pivot
    base.putpixel((16, 16), hex_rgba("#FFFFFF"))

    # Bottom-right "BP" pill badge
    draw.rectangle([(21, 23), (30, 30)], fill=hex_rgba("#0B101C"), outline=hex_rgba("#1FD67E"))
    draw_pixel_text(base, "BP", 23, 25, hex_rgba("#E6FFF3"))

    return base.resize((128, 128), Image.Resampling.NEAREST)


def build_rp_icon() -> Image.Image:
    """128x128 RGBA Resource Pack icon (32x32 logical grid upscaled 4x NEAREST)."""
    base = Image.new("RGBA", (32, 32), hex_rgba("#4A2E1B"))
    draw = ImageDraw.Draw(base)

    # Warm wooden atlas frame
    draw.rectangle([(0, 0), (31, 31)], outline=hex_rgba("#4A2E1B"))
    draw.rectangle([(1, 1), (30, 30)], outline=hex_rgba("#7C4D2B"))
    draw.rectangle([(2, 2), (29, 29)], outline=hex_rgba("#5E3920"))
    for rx, ry in ((1, 1), (30, 1), (1, 30), (30, 30)):
        base.putpixel((rx, ry), hex_rgba("#A86E40"))

    # Top-down Minecraft terrain map inside [3..28, 3..28]
    plains = hex_rgba("#4EA832")
    forest = hex_rgba("#2F7D24")
    water_deep = hex_rgba("#2B78D4")
    water_shallow = hex_rgba("#4CA6E8")
    sand = hex_rgba("#E6D38A")
    stone = hex_rgba("#8C949E")
    stone_hi = hex_rgba("#AAB3BD")

    px = base.load()
    for y in range(3, 29):
        for x in range(3, 29):
            # Winding diagonal river across the map
            river_center = 10 + (y - 3) * 0.48 + (2 if (y // 4) % 2 == 0 else -1)
            dist = abs(x - river_center)
            if dist < 1.8:
                col = water_deep
            elif dist < 2.9:
                col = water_shallow
            elif dist < 4.0:
                col = sand
            elif x >= 22 and y <= 13:
                col = stone_hi if (x + y) % 3 == 0 else stone
            elif (x <= 12 and y >= 15) or ((x * 3 + y * 5) % 11 == 0 and x > 14 and y > 13):
                col = forest
            else:
                col = plains
            px[x, y] = col

    # Subtle translucent chunk grid every 6 px
    grid_overlay = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(grid_overlay)
    for g in (9, 15, 21, 27):
        gdraw.line([(g, 3), (g, 28)], fill=(15, 23, 42, 70))
        gdraw.line([(3, g), (28, g)], fill=(15, 23, 42, 70))
    # Translucent cyan fill inside ticking-area highlight [9..22, 9..22]
    gdraw.rectangle([(10, 10), (21, 21)], fill=(34, 227, 255, 40))
    base = Image.alpha_composite(base, grid_overlay)
    draw = ImageDraw.Draw(base)

    # Luminous cyan demarcation outline [9..22, 9..22] with bright gold corners
    draw.rectangle([(9, 9), (22, 22)], outline=hex_rgba("#22E3FF"))
    for cx, cy in ((9, 9), (22, 9), (9, 22), (22, 22)):
        base.putpixel((cx, cy), hex_rgba("#FFEA59"))
    for cx, cy in ((8, 9), (9, 8), (23, 9), (22, 8), (8, 22), (9, 23), (23, 22), (22, 23)):
        base.putpixel((cx, cy), hex_rgba("#0E4A5C"))

    # Small white-bordered player arrow marker at (15, 15)
    arrow_outline = hex_rgba("#0F172A")
    arrow_fill = hex_rgba("#FFFFFF")
    for ax, ay in ((15, 12), (14, 13), (16, 13), (13, 14), (17, 14), (13, 15), (17, 15), (14, 16), (15, 16), (16, 16)):
        base.putpixel((ax, ay), arrow_outline)
    for ax, ay in ((15, 13), (14, 14), (15, 14), (16, 14), (14, 15), (15, 15), (16, 15)):
        base.putpixel((ax, ay), arrow_fill)
    base.putpixel((15, 14), hex_rgba("#EF4444"))

    # Bottom-right "RP" pill badge
    draw.rectangle([(21, 23), (30, 30)], fill=hex_rgba("#1B120C"), outline=hex_rgba("#22E3FF"))
    draw_pixel_text(base, "RP", 23, 25, hex_rgba("#E0FCFF"))

    return base.resize((128, 128), Image.Resampling.NEAREST)


def build_control_atlas_item() -> Image.Image:
    """Native 16x16 RGBA survival item texture with transparent outer corners."""
    img = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    outline = hex_rgba("#1A1320")
    leather = hex_rgba("#6B3E26")
    leather_hi = hex_rgba("#8C5435")
    leather_dark = hex_rgba("#4A2918")
    parchment = hex_rgba("#DFC99B")
    parchment_sh = hex_rgba("#C8AE7C")
    green = hex_rgba("#4EA832")
    blue = hex_rgba("#2B78D4")
    emerald = hex_rgba("#1FE084")
    yellow = hex_rgba("#FFE44D")
    clasp = hex_rgba("#F2C138")

    # Upright bound atlas book silhouette [1..13, 1..14] with transparent outer corners
    draw.rectangle([(2, 1), (12, 14)], fill=outline)
    draw.rectangle([(1, 2), (13, 13)], fill=outline)

    # Leather spine on left [2..4, 2..13]
    draw.rectangle([(2, 2), (4, 13)], fill=leather)
    draw.line([(2, 2), (2, 13)], fill=leather_dark)
    draw.line([(3, 3), (3, 12)], fill=leather_hi)
    # Spine bindings
    for by in (4, 11):
        img.putpixel((2, by), clasp)
        img.putpixel((3, by), clasp)

    # Inset parchment map face [5..12, 2..13]
    draw.rectangle([(5, 2), (12, 13)], fill=parchment)
    draw.line([(5, 13), (12, 13)], fill=parchment_sh)
    draw.line([(12, 2), (12, 13)], fill=parchment_sh)

    # Tiny terrain pixels on parchment
    for tx, ty in ((6, 3), (7, 3), (6, 4), (10, 3), (11, 3), (6, 10), (7, 11)):
        img.putpixel((tx, ty), green)
    for tx, ty in ((9, 3), (9, 4), (10, 4), (11, 5), (6, 11), (7, 12)):
        img.putpixel((tx, ty), blue)

    # Crisp 4x4 glowing emerald ticking-area box [6..9, 5..8] with yellow corners
    draw.rectangle([(6, 5), (9, 8)], outline=emerald)
    for cx, cy in ((6, 5), (9, 5), (6, 8), (9, 8)):
        img.putpixel((cx, cy), yellow)

    # Gold clasp on right edge
    img.putpixel((12, 7), clasp)
    img.putpixel((13, 7), clasp)

    # Bottom-right miniature compass dial overlay [9..14, 9..14]
    gold_ring = hex_rgba("#E8B828")
    dial_bg = hex_rgba("#182030")
    red_pip = hex_rgba("#F04438")
    glint = hex_rgba("#FFFFFF")

    draw.rectangle([(10, 9), (13, 14)], fill=gold_ring)
    draw.rectangle([(9, 10), (14, 13)], fill=gold_ring)
    draw.rectangle([(10, 10), (13, 13)], fill=dial_bg)
    img.putpixel((12, 10), red_pip)
    img.putpixel((12, 11), red_pip)
    img.putpixel((11, 12), hex_rgba("#CBD5E1"))
    img.putpixel((11, 11), glint)
    # Dark outer pixels on compass corners for contrast while keeping (15,15) transparent
    img.putpixel((9, 9), outline)
    img.putpixel((14, 9), outline)
    img.putpixel((9, 14), outline)

    return img


def build_line_white_texture() -> Image.Image:
    """Solid 4x4 pure white RGBA texture for overlay wireframe border lines."""
    return Image.new("RGBA", (4, 4), (255, 255, 255, 255))


ASSETS = {
    "bp": ("packs/BP/pack_icon.png", (128, 128), build_bp_icon),
    "rp": ("packs/RP/pack_icon.png", (128, 128), build_rp_icon),
    "item": ("packs/RP/textures/items/control_atlas.png", (16, 16), build_control_atlas_item),
    "line_white": ("packs/RP/textures/particle/ta_line_white.png", (4, 4), build_line_white_texture),
}


def encode_png_bytes(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def main(argv: list[str] | None = None) -> int:
    default_root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description="Generate deterministic Bedrock TickingArea Atlas PNG assets.")
    parser.add_argument("--root", type=Path, default=default_root, help="Repository root directory")
    parser.add_argument("--out-root", type=Path, default=None, help="Output root directory (defaults to --root)")
    parser.add_argument(
        "--only",
        type=str,
        default="bp,rp,item,line_white",
        help="Comma-separated subset of assets to process: bp,rp,item,line_white",
    )
    parser.add_argument("--check", action="store_true", help="Verify existing files on disk match generated bytes")
    parser.add_argument("--dry-run", action="store_true", help="Generate and verify in memory without writing files")
    args = parser.parse_args(argv)

    out_root = (args.out_root or args.root).resolve()
    selected = [k.strip().lower() for k in args.only.split(",") if k.strip()]
    if not selected:
        print(
            f"[ERROR] Empty --only asset selection (expected one or more of: {', '.join(ASSETS)})",
            file=sys.stderr,
        )
        return 1
    unknown = [k for k in selected if k not in ASSETS]
    if unknown:
        print(f"[ERROR] Unknown --only asset key(s): {', '.join(unknown)}", file=sys.stderr)
        return 1

    mismatches = 0
    for key in selected:
        rel_path, expected_size, builder = ASSETS[key]
        img = builder()
        if img.mode != "RGBA" or img.size != expected_size:
            print(
                f"[ERROR] Internal asset spec violation for {rel_path}: mode={img.mode} size={img.size}",
                file=sys.stderr,
            )
            return 1
        data = encode_png_bytes(img)
        digest = hashlib.sha256(data).hexdigest()
        dest = out_root / rel_path

        if args.check:
            if not dest.exists():
                print(f"[FAIL] Missing asset: {dest}", file=sys.stderr)
                mismatches += 1
                continue
            existing = dest.read_bytes()
            if existing != data:
                print(
                    f"[FAIL] Asset byte mismatch for {dest} (disk sha256={hashlib.sha256(existing).hexdigest()[:16]} vs expected={digest[:16]})",
                    file=sys.stderr,
                )
                mismatches += 1
                continue
            print(f"[OK]   {rel_path} ({expected_size[0]}x{expected_size[1]} RGBA, {len(data)} B, sha256={digest[:16]})")
        elif args.dry_run:
            print(f"[DRY]  {rel_path} ({expected_size[0]}x{expected_size[1]} RGBA, {len(data)} B, sha256={digest[:16]})")
        else:
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
            print(f"[WROTE] {dest} ({expected_size[0]}x{expected_size[1]} RGBA, {len(data)} B, sha256={digest[:16]})")

    if args.check and mismatches > 0:
        print(f"FAIL ({mismatches} asset check failure(s))", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
