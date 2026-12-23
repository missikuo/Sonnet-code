"""Volta 小尺寸图标（16/24/32px）生成与 Windows ico 重建。

小尺寸几何按像素网格逐尺寸手调（整数线宽、行上沿落在整像素），由 volta-app.svg 简化派生，待设计师复核。
用法（仓库根目录）：pip install resvg-py pillow && python assets/brand/icon/build-small-icon.py
产物：volta-app-small.svg（16）、volta-app-small-24.svg、volta-app-small-32.svg 与对应 PNG，
volta-app.ico（16/24/32 取小尺寸版，48/64/128/256 取资源包原图 PNG），
并复制到 src-tauri/icons/icon.ico 与 public/favicon-32.png。
"""
import io
import shutil
from pathlib import Path

import resvg_py
from PIL import Image

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
BG, INK, TURN = "#EDEAE3", "#282724", "#B84635"

# 每个尺寸一套像素网格坐标：线宽为整数、每行上沿落在整像素上（偶数线宽时中心取整数）。
# rows: (中心 y, 起点 x, 终点 x, 是否转折笔)；转折笔在终点后以圆角向上抬到 hook_top，位于 hook_x。
GEOM = {
    16: dict(rx=3.5, w=2, hook_x=13, hook_top=6.5,
             rows=[(4, 4, 12, 0), (7, 3, 10, 0), (10, 4, 11, 1), (13, 6, 10, 0)]),
    24: dict(rx=5.25, w=2, hook_x=19, hook_top=9,
             rows=[(4, 6, 18, 0), (8, 5, 15, 0), (12, 6, 15, 0), (16, 6, 16, 1), (20, 9, 15, 0)]),
    32: dict(rx=7, w=2, hook_x=25, hook_top=13,
             rows=[(6, 8, 24, 0), (10, 6, 22, 0), (14, 8, 21, 0), (18, 6, 21, 0), (22, 9, 22, 1), (26, 12, 20, 0)]),
}

def svg(n):
    g = GEOM[n]
    ink = []
    hook = ""
    for y, a, b, turn in g["rows"]:
        if turn:
            hx = g["hook_x"]
            r = hx - b
            hook = f"M{a} {y}H{b}Q{hx} {y} {hx} {y - r}V{g['hook_top']}"
        else:
            ink.append(f"M{a} {y}H{b}")
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {n} {n}" width="{n}" height="{n}">'
        f'<rect width="{n}" height="{n}" rx="{g["rx"]}" fill="{BG}"/>'
        f'<g fill="none" stroke-width="{g["w"]}" stroke-linecap="round" stroke-linejoin="round">'
        f'<path d="{"".join(ink)}" stroke="{INK}"/>'
        f'<path d="{hook}" stroke="{TURN}"/>'
        f"</g></svg>"
    )


def render(svg_text, n):
    png = bytes(resvg_py.svg_to_bytes(svg_string=svg_text, width=n, height=n))
    return Image.open(io.BytesIO(png)).convert("RGBA")


def main():
    note = "<!-- Volta 小尺寸适配（{n}px 像素网格）：由 volta-app.svg 简化派生，待设计师复核。-->\n"
    names = {16: "volta-app-small.svg", 24: "volta-app-small-24.svg", 32: "volta-app-small-32.svg"}
    frames = {}
    for n, name in names.items():
        text = svg(n)
        (HERE / name).write_text(note.format(n=n) + text + "\n", encoding="utf-8")
        frames[n] = render(text, n)
        frames[n].save(HERE / f"volta-app-small-{n}.png")
    for n in (48, 64, 128, 256):
        frames[n] = Image.open(HERE / f"volta-app-{n}.png").convert("RGBA")
    order = [256, 128, 64, 48, 32, 24, 16]
    ico = HERE / "volta-app.ico"
    frames[256].save(ico, format="ICO", sizes=[(n, n) for n in order],
                     append_images=[frames[n] for n in order[1:]])
    shutil.copy(ico, ROOT / "src-tauri" / "icons" / "icon.ico")
    shutil.copy(HERE / "volta-app-small-32.png", ROOT / "public" / "favicon-32.png")


if __name__ == "__main__":
    main()
