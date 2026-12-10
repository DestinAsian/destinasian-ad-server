import { mediaLibraryAPI } from "../services/api";

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".gif"];
const MB = 1024 * 1024;

export const mediaImageAccept = IMAGE_TYPES.join(",");

export const isFileDrag = (transfer) => Array.from(transfer?.types ?? []).includes("Files")
  || Boolean(transfer?.files?.length);

export async function readBannerImage(file) {
  const dotIndex = file.name.lastIndexOf(".");
  const extension = dotIndex >= 0 ? file.name.slice(dotIndex).toLowerCase() : "";
  if (!IMAGE_TYPES.includes(file.type) && !IMAGE_EXTENSIONS.includes(extension)) {
    throw new Error("Only PNG, JPG, JPEG, WebP, and GIF files are allowed.");
  }

  const isGif = file.type === "image/gif" || extension === ".gif";
  if (file.size > (isGif ? 10 : 1) * MB) {
    const fileSizeMB = (file.size / MB).toFixed(1);
    throw new Error(isGif
      ? `GIF files must be 10MB or smaller. Your file is ${fileSizeMB}MB.`
      : `PNG, JPG, JPEG, and WebP files must be 1MB or smaller. Your file is ${fileSizeMB}MB.`);
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const image = new Image();
      image.onload = () => {
        if (image.width !== image.height) {
          reject(new Error(`Image must be 1:1 (square). Your image is ${image.width}x${image.height}. Please crop it to a square.`));
          return;
        }
        resolve(reader.result);
      };
      image.onerror = () => reject(new Error("Failed to load image. Please try another image."));
      image.src = reader.result;
    };
    reader.onerror = () => reject(new Error("Failed to read image file"));
    reader.readAsDataURL(file);
  });
}

export async function uploadBannerImage(file, signal) {
  const imageUrl = await readBannerImage(file);
  if (signal.aborted) return null;

  const { data: asset } = await mediaLibraryAPI.upload({ name: file.name, imageUrl }, signal);
  return signal.aborted ? null : { asset, imageUrl };
}
