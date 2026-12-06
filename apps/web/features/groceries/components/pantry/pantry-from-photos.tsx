"use client";

import type { DropZoneAreaProps } from "@/components/imports/drop-zone";
import { useState } from "react";
import Image from "next/image";
import { DropZone } from "@/components/imports/drop-zone";
import { showSafeErrorToast } from "@/lib/ui/safe-error-toast";
import { PhotoIcon, SparklesIcon, XMarkIcon } from "@heroicons/react/16/solid";
import { Button, Checkbox, CheckboxGroup, Description, Label, Modal, toast } from "@heroui/react";
import { useTranslations } from "next-intl";

import type { PantryIngredientDto } from "@norish/shared/contracts";
import type { SpellingRules } from "@norish/shared/lib/spelling-keys";
import { useUploadLimitsQuery } from "@norish/shared-react/config";
import { usePantryMutations, usePantryPhotoDetection } from "@norish/shared-react/groceries";
import { ALLOWED_OCR_MIME_TYPES, MAX_OCR_FILES } from "@norish/shared/contracts";
import { fitOcrCap, refuseOcrImage } from "@norish/shared/lib/ocr-images";
import { pantryIngredientFor } from "@norish/shared/lib/pantry";

interface Photo {
  id: string;
  file: File;
  preview: string;
}

/** A food the photos showed, and whether the Pantry already keeps it. */
interface Found {
  name: string;
  kept: boolean;
}

const PHOTO_ACCEPT = ALLOWED_OCR_MIME_TYPES.join(",");

/** Which detected names the Pantry already keeps, so the review starts with only the new ones ticked. */
export function reviewFoundFoods(
  names: readonly string[],
  items: readonly PantryIngredientDto[],
  rules: SpellingRules
): Found[] {
  return names.map((name) => ({
    name,
    kept: pantryIngredientFor(items, { ingredientName: name }, rules) !== null,
  }));
}

interface PantryFromPhotosProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  items: readonly PantryIngredientDto[];
  rules: SpellingRules;
}

/**
 * Pantry from photos: pick photos of a fridge, a shelf, a haul or a receipt, let
 * the AI read which foods they show, then keep the ones ticked. Nothing is added
 * until the member presses Add, and each food goes through the Pantry's own add,
 * so it resolves exactly as a typed name does.
 */
export function PantryFromPhotos({ isOpen, onOpenChange, items, rules }: PantryFromPhotosProps) {
  const t = useTranslations("groceries.pantry.photos");
  const tImage = useTranslations("common.import.image");
  const tErrors = useTranslations("common.errors");
  const { limits } = useUploadLimitsQuery();
  const { detect, isDetecting, reset } = usePantryPhotoDetection();
  const { addPantryIngredient } = usePantryMutations();
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [found, setFound] = useState<Found[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);

  const addPhotos = (selected: File[] | FileList | null) => {
    if (!selected) return;
    const fresh: Photo[] = [];

    Array.from(selected).forEach((file, i) => {
      const refusal = refuseOcrImage(file, limits.maxImageSize);

      if (refusal) {
        toast(refusal === "type" ? tImage("invalidType") : tImage("tooLarge"), {
          description:
            refusal === "type"
              ? tImage("notSupported", { name: file.name })
              : tImage("exceeds", { name: file.name }),
          variant: "danger",
        });

        return;
      }
      fresh.push({ id: `${Date.now()}-${i}-${file.name}`, file, preview: URL.createObjectURL(file) });
    });

    setPhotos((prev) => {
      const { kept, dropped } = fitOcrCap(prev.length, fresh);

      if (dropped.length > 0) {
        dropped.forEach((photo) => URL.revokeObjectURL(photo.preview));
        toast(tImage("tooMany"), {
          description: tImage("maxFiles", { max: MAX_OCR_FILES }),
          variant: "warning",
        });
      }

      return [...prev, ...kept];
    });
  };

  const removePhoto = (id: string) =>
    setPhotos((prev) => {
      const photo = prev.find((p) => p.id === id);

      if (photo) URL.revokeObjectURL(photo.preview);

      return prev.filter((p) => p.id !== id);
    });

  const clear = () => {
    photos.forEach((photo) => URL.revokeObjectURL(photo.preview));
    setPhotos([]);
    setFound(null);
    setPicked([]);
    reset();
  };

  const handleOpenChange = (open: boolean) => {
    if (!open) clear();
    onOpenChange(open);
  };

  const analyze = async () => {
    try {
      const names = await detect(photos.map((photo) => photo.file));
      const review = reviewFoundFoods(names, items, rules);

      setFound(review);
      setPicked(review.filter((food) => !food.kept).map((food) => food.name));
    } catch (error) {
      showSafeErrorToast({
        title: t("failed"),
        description: tErrors("technicalDetails"),
        color: "danger",
        error,
        context: "pantry-from-photos:detect",
      });
    }
  };

  const keepPicked = () => {
    // Each through the Pantry's own add: optimistic, resolved by the server, a
    // failure toasted by name.
    picked.forEach((name) => void addPantryIngredient(name, name));
    toast(t("added", { count: picked.length }), { variant: "success" });
    handleOpenChange(false);
  };

  const handleDrop: NonNullable<DropZoneAreaProps["onDrop"]> = (event) => {
    void (async () => {
      const dropped: File[] = [];

      for (const item of event.items) {
        if (item.kind === "file") dropped.push(await item.getFile());
      }
      addPhotos(dropped);
    })();
  };
  const getDropOperation: NonNullable<DropZoneAreaProps["getDropOperation"]> = (types) =>
    ALLOWED_OCR_MIME_TYPES.some((type) => types.has(type)) ? "copy" : "cancel";

  return (
    <Modal.Backdrop className="z-[1099]" isOpen={isOpen} onOpenChange={handleOpenChange}>
      <Modal.Container className="z-[1100]" size="lg">
        <Modal.Dialog>
          {() => (
            <>
              <Modal.CloseTrigger />
              <Modal.Header className="flex flex-col gap-1">{t("title")}</Modal.Header>
              <Modal.Body>
                {found === null ? (
                  <>
                    <p className="text-muted mb-3 text-sm">{t("intro")}</p>
                    <DropZone className="w-full">
                      <DropZone.Area getDropOperation={getDropOperation} onDrop={handleDrop}>
                        <DropZone.Icon>
                          <PhotoIcon />
                        </DropZone.Icon>
                        <DropZone.Label>{t("dropzone")}</DropZone.Label>
                        <DropZone.Description>{tImage("formats")}</DropZone.Description>
                        <DropZone.Trigger>{tImage("library")}</DropZone.Trigger>
                      </DropZone.Area>
                      <DropZone.Input
                        multiple
                        accept={PHOTO_ACCEPT}
                        data-testid="pantry-photos-input"
                        onSelect={addPhotos}
                      />
                    </DropZone>
                    {photos.length > 0 && (
                      <div className="mt-4 grid grid-cols-4 gap-2" data-testid="pantry-photos">
                        {photos.map(({ id, file, preview }) => (
                          <div key={id} className="group relative">
                            <Image
                              alt={file.name}
                              className="h-20 w-full rounded-lg object-cover"
                              height={80}
                              src={preview}
                              width={160}
                            />
                            <button
                              aria-label={t("removePhoto", { name: file.name })}
                              className="bg-danger absolute -top-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full text-white opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100"
                              type="button"
                              onClick={() => removePhoto(id)}
                            >
                              <XMarkIcon className="h-3 w-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                ) : found.length === 0 ? (
                  <p className="text-muted py-4 text-center" data-testid="pantry-photos-none">
                    {t("noneFound")}
                  </p>
                ) : (
                  <CheckboxGroup
                    aria-label={t("reviewLabel")}
                    data-testid="pantry-photos-found"
                    value={picked}
                    variant="secondary"
                    onChange={setPicked}
                  >
                    {found.map((food) => (
                      <Checkbox key={food.name} value={food.name}>
                        <Checkbox.Content>
                          <Checkbox.Control>
                            <Checkbox.Indicator />
                          </Checkbox.Control>
                          <Label>{food.name}</Label>
                        </Checkbox.Content>
                        {food.kept && <Description>{t("alreadyKept")}</Description>}
                      </Checkbox>
                    ))}
                  </CheckboxGroup>
                )}
              </Modal.Body>
              <Modal.Footer>
                {found === null ? (
                  <Button
                    data-testid="pantry-photos-analyze"
                    isDisabled={photos.length === 0}
                    isPending={isDetecting}
                    variant="primary"
                    onPress={() => void analyze()}
                  >
                    {!isDetecting && <SparklesIcon className="h-4 w-4" />}
                    {isDetecting ? t("analyzing") : t("analyze")}
                  </Button>
                ) : (
                  <>
                    <Button variant="ghost" onPress={clear}>
                      {t("again")}
                    </Button>
                    <Button
                      data-testid="pantry-photos-add"
                      isDisabled={picked.length === 0}
                      variant="primary"
                      onPress={keepPicked}
                    >
                      {t("addPicked", { count: picked.length })}
                    </Button>
                  </>
                )}
              </Modal.Footer>
            </>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
