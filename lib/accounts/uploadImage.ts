"use client";

import { friendlyError, supabase } from "@/lib/supabase/client";

const MAX_BYTES = 10 * 1024 * 1024; // 10 MB

/**
 * Taille au-delà de laquelle on refuse de replier l'image dans la base sous
 * forme de « data URL ». Les data URL gonflent d'environ 33 % une fois encodées
 * et sont stockées en clair sur la ligne de l'école : au-delà de ~1,5 Mo cela
 * devient trop lourd pour une image d'interface (un logo fait quelques Ko).
 */
const INLINE_MAX_BYTES = 1.5 * 1024 * 1024;

/** Vrai quand l'erreur de Supabase Storage signale un bucket absent. */
function isBucketMissing(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const message = "message" in error ? String((error as { message: unknown }).message) : "";
  const status = "statusCode" in error ? String((error as { statusCode: unknown }).statusCode) : "";
  return /bucket.*not found|not found.*bucket|bucket.*introuvable/i.test(message) || status === "404";
}

/** Encode le fichier en data URL (base64) pour l'embarquer directement. */
function toDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Lecture du fichier impossible."));
    reader.readAsDataURL(file);
  });
}

/**
 * Uploads the school logo or a matière illustration to Supabase Storage and
 * returns its public URL — that URL is what gets stored on the row, so the
 * image survives a reload and is visible from every device.
 *
 * Si le bucket n'existe pas encore sur le projet Supabase (cas « Bucket not
 * found »), on tente de le créer à la volée. Si la création échoue (la clé
 * publique n'a pas toujours ce droit), on replie l'image directement dans la
 * base sous forme de data URL : l'import réussit quand même et le logo
 * s'affiche partout, sans intervention sur le tableau de bord Supabase.
 */
export async function uploadImage(bucket: "logos" | "subjects", file: File): Promise<string> {
  if (file.size > MAX_BYTES) {
    throw new Error("Le fichier est trop volumineux (maximum 10 Mo).");
  }

  const extension = file.name.split(".").pop()?.toLowerCase() || "png";
  const path = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extension}`;
  const options = { cacheControl: "3600", upsert: false, contentType: file.type };

  const client = supabase();

  const tryUpload = async () => {
    const { error } = await client.storage.from(bucket).upload(path, file, options);
    return error;
  };

  let error = await tryUpload();

  // Bucket absent : on le crée (public) puis on réessaie l'upload.
  if (error && isBucketMissing(error)) {
    const { error: createError } = await client.storage.createBucket(bucket, {
      public: true,
      fileSizeLimit: MAX_BYTES,
    });
    if (!createError) {
      error = await tryUpload();
    }

    // Toujours bloqué par un bucket manquant → repli en data URL.
    if (error && isBucketMissing(error)) {
      if (file.size > INLINE_MAX_BYTES) {
        throw new Error(
          "Le stockage d'images n'est pas disponible et ce fichier est trop lourd pour être intégré. " +
            "Choisissez une image de moins de 1,5 Mo.",
        );
      }
      return toDataUrl(file);
    }
  }

  if (error) throw new Error(friendlyError(error));

  const { data } = client.storage.from(bucket).getPublicUrl(path);
  return data.publicUrl;
}
