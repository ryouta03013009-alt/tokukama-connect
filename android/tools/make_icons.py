#!/usr/bin/env python3
"""tokukama Connect オリジナルアイコン生成（吹き出しモチーフ、Discord素材不使用）"""
from PIL import Image, ImageDraw
import os

BASE = os.path.join(os.path.dirname(__file__), '..', 'app', 'src', 'main', 'res')
SIZES = {'mipmap-mdpi': 48, 'mipmap-hdpi': 72, 'mipmap-xhdpi': 96,
         'mipmap-xxhdpi': 144, 'mipmap-xxxhdpi': 192}

def draw(size):
    s = size * 4  # supersample
    img = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # 背景: 角丸スクエア + 縦グラデーション（インディゴ→パープル）
    top, bottom = (88, 101, 242), (140, 82, 255)
    grad = Image.new('RGB', (1, s))
    for y in range(s):
        t = y / s
        grad.putpixel((0, y), tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)))
    grad = grad.resize((s, s))
    mask = Image.new('L', (s, s), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.22), fill=255)
    img.paste(grad, (0, 0), mask)
    d = ImageDraw.Draw(img)
    # 吹き出し（白）
    bx0, by0, bx1, by1 = s * 0.18, s * 0.24, s * 0.82, s * 0.66
    d.rounded_rectangle([bx0, by0, bx1, by1], radius=int(s * 0.10), fill=(255, 255, 255, 255))
    d.polygon([(s * 0.30, by1 - 2), (s * 0.30, s * 0.82), (s * 0.52, by1 - 2)], fill=(255, 255, 255, 255))
    # 3つのドット
    cy = (by0 + by1) / 2
    r = s * 0.045
    for cx in (0.35, 0.50, 0.65):
        d.ellipse([s * cx - r, cy - r, s * cx + r, cy + r], fill=(88, 101, 242, 255))
    return img.resize((size, size), Image.LANCZOS)

for folder, size in SIZES.items():
    path = os.path.join(BASE, folder)
    os.makedirs(path, exist_ok=True)
    draw(size).save(os.path.join(path, 'ic_launcher.png'))
print('icons generated')
