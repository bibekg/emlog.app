/**
 * Image prep in the browser before upload: decode (HEIC via a lazy-loaded
 * converter when the browser can't), cap the longest edge, and re-encode as
 * JPEG. Re-encoding through a canvas drops all EXIF, including location.
 */

export const MAX_EDGE = 2400;

export type Prepared = { blob: Blob; width: number; height: number };

function isHeic(file: File): boolean {
  return /image\/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name);
}

async function decode(file: Blob): Promise<ImageBitmap> {
  // imageOrientation applies the EXIF rotation before we throw EXIF away.
  return createImageBitmap(file, { imageOrientation: "from-image" });
}

async function toBitmap(file: File): Promise<ImageBitmap> {
  try {
    return await decode(file);
  } catch (err) {
    if (!isHeic(file)) throw err;
    const { heicTo } = await import("heic-to");
    const jpeg = await heicTo({ blob: file, type: "image/jpeg", quality: 0.92 });
    return decode(jpeg);
  }
}

export async function prepareImage(file: File, maxEdge = MAX_EDGE): Promise<Prepared> {
  const bitmap = await toBitmap(file);
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff"; // transparent PNGs become white, not black
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't encode image"))), "image/jpeg", 0.86),
  );
  return { blob, width, height };
}

export function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || isHeic(file);
}

/** Uploads with progress (fetch can't report upload progress). */
export function uploadImage(
  prepared: Prepared,
  postId: string | null,
  onProgress: (fraction: number) => void,
): Promise<{ id: string; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const qs = new URLSearchParams({ width: String(prepared.width), height: String(prepared.height) });
    if (postId) qs.set("post_id", postId);
    xhr.open("POST", `/api/images?${qs}`);
    xhr.setRequestHeader("Content-Type", "image/jpeg");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(JSON.parse(xhr.responseText));
      else reject(new Error(JSON.parse(xhr.responseText || "{}").error ?? `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("Upload failed: check your connection."));
    xhr.send(prepared.blob);
  });
}
