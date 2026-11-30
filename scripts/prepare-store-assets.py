"""Create review-only Play Store artwork from Pollos B3's existing Git-tracked brand.
Requires Pillow: python -m pip install Pillow
No new logos, photos, locations, offers, or claims. Output is not committed.
"""
from pathlib import Path
from PIL import Image, ImageOps

root = Path(__file__).resolve().parents[1]
out = root / "build" / "playstore-assets"
out.mkdir(parents=True, exist_ok=True)
icon_source = root / "app/src/main/res/drawable-nodpi/b3_brand_launcher.png"
logo_source = root / "app/src/main/assets/images/pollosb3-header-logo.png"

with Image.open(icon_source) as original:
    icon = ImageOps.contain(original.convert("RGBA"), (512, 512), Image.Resampling.LANCZOS)
canvas = Image.new("RGBA", (512, 512), (255, 255, 255, 255))
canvas.alpha_composite(icon, ((512-icon.width)//2, (512-icon.height)//2))
canvas.save(out / "play-icon-512.png", optimize=True)
if (out / "play-icon-512.png").stat().st_size > 1024*1024:
    raise RuntimeError("Play icon exceeds 1 MiB")

with Image.open(logo_source) as original:
    logo = ImageOps.contain(original.convert("RGBA"), (670, 350), Image.Resampling.LANCZOS)
feature = Image.new("RGBA", (1024, 500), (16, 11, 8, 255))
feature.alpha_composite(logo, ((1024-logo.width)//2, (500-logo.height)//2))
feature.convert("RGB").save(out / "feature-graphic-1024x500.png", optimize=True)
print(f"Draft artwork: {out}. Review brand appearance before upload.")
