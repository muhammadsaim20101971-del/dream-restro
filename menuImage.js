// Address of an item's photo. The ?v= part changes whenever the photo changes, so browsers refresh it.
export const menuImage = (item) => (item.image ? `/api/menu/${item.id}/image?v=${item.image}` : null);

// Same for a deal's photo
export const dealImage = (deal) => (deal.image ? `/api/deals/${deal.id}/image?v=${deal.image}` : null);

// Shrinks a chosen photo in the browser (max 640 px, JPEG) so uploads stay small and fast.
export function resizePhoto(file, max = 800) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith("image/")) return reject(new Error("Please choose a photo (JPEG, PNG or WebP)."));
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      // 1) find the real picture: ignore plain white / transparent margins around it
      const probe = document.createElement("canvas");
      const ps = Math.min(1, 400 / Math.max(img.width, img.height));
      probe.width = Math.max(1, Math.round(img.width * ps));
      probe.height = Math.max(1, Math.round(img.height * ps));
      const pctx = probe.getContext("2d", { willReadFrequently: true });
      pctx.drawImage(img, 0, 0, probe.width, probe.height);
      const px = pctx.getImageData(0, 0, probe.width, probe.height).data;
      const blank = (x, y) => {
        const i = (y * probe.width + x) * 4;
        return px[i + 3] < 25 || (px[i] > 238 && px[i + 1] > 238 && px[i + 2] > 238);
      };
      let x0 = probe.width, y0 = probe.height, x1 = -1, y1 = -1;
      for (let y = 0; y < probe.height; y++)
        for (let x = 0; x < probe.width; x++)
          if (!blank(x, y)) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      let sx = 0, sy = 0, sw = img.width, sh = img.height;
      if (x1 > x0 && y1 > y0 && (x1 - x0) * (y1 - y0) > probe.width * probe.height * 0.15) {
        sx = Math.floor(x0 / ps); sy = Math.floor(y0 / ps);
        sw = Math.min(img.width - sx, Math.ceil((x1 - x0 + 1) / ps));
        sh = Math.min(img.height - sy, Math.ceil((y1 - y0 + 1) / ps));
      }
      // 2) crop to the 4:3 shape the menu cards use (centred), so every photo fills its card
      const target = 4 / 3;
      if (sw / sh > target) { const w = Math.round(sh * target); sx += Math.round((sw - w) / 2); sw = w; }
      else { const h = Math.round(sw / target); sy += Math.round((sh - h) / 2); sh = h; }
      const scale = Math.min(1, max / sw);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(sw * scale));
      canvas.height = Math.max(1, Math.round(sh * scale));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/jpeg", 0.82));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("That file could not be read as a photo."));
    };
    img.src = url;
  });
}

// Re-processes a photo that is already stored (used by the "Tidy photos" button)
export async function tidyStoredPhoto(src) {
  const blob = await (await fetch(src)).blob();
  return resizePhoto(new File([blob], "photo", { type: blob.type || "image/jpeg" }));
}
