import { useMutation } from "@tanstack/react-query";

import { uploadForm } from "@norish/shared/lib/upload-form";

import { useTRPC } from "../trpc";

/**
 * Pantry from photos: send photos, get back the names of the foods they show.
 * It only reads; the caller keeps the names the member picks, each through the
 * Pantry's own add.
 */
export function usePantryPhotoDetection() {
  const trpc = useTRPC();
  const mutation = useMutation(trpc.pantry.detectFromPhotos.mutationOptions());

  return {
    detect: async (photos: readonly Blob[]): Promise<string[]> => {
      const { names } = await mutation.mutateAsync(
        uploadForm(Object.fromEntries(photos.map((photo, i) => [`file${i}`, photo])))
      );

      return names;
    },
    isDetecting: mutation.isPending,
    reset: mutation.reset,
  };
}
