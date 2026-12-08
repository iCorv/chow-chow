"use client";

import { useLocale } from "next-intl";

/**
 * The Assistant's own strings. Kept here rather than in `@norish/i18n` so the fork
 * never edits upstream's per-locale message registry: German for the German
 * locales, English for every other.
 */
const en = {
  title: "Assistant",
  intro:
    "Ask for recipe ideas from your library: by description, by what you have at home, or from photos of your food. It can also plan meals and fill your pantry and shopping list.",
  aiOff: "The assistant needs AI, which is turned off on this server.",
  placeholder: "What would you like to cook?",
  send: "Send",
  addPhotos: "Add photos",
  removePhoto: "Remove photo",
  thinking: "Looking through your recipes…",
  failed: "The assistant could not answer. Please try again.",
  newChat: "New chat",
  memory: "Memory",
  memoryTitle: "What the assistant remembers",
  memoryIntro:
    "Lasting preferences of your household. The assistant adds them when you tell it, e.g. “we don't eat pork”. Everyone in the household sees them.",
  memoryEmpty: "Nothing yet.",
  forget: "Forget",
  close: "Close",
  photosOnly: "(photos)",
  tooManyPhotos: "At most 4 photos per message",
  invalidPhoto: "This photo cannot be used",
  minutes: "min",
  kcal: "kcal",
  areas: { plan: "Meal plan", pantry: "Pantry", shopping: "Shopping list" },
  actions: {
    planned: "Planned",
    moved: "Moved",
    added: "Added",
    edited: "Changed",
    checked: "Ticked off",
    unchecked: "Back on the list",
  },
  removeTitle: "Remove these?",
  removeConfirm: "Remove",
  removeKeep: "Keep",
  removing: "Removing…",
  removed: (removed: number, skipped: number) =>
    skipped
      ? `Removed ${removed}; ${skipped} had changed meanwhile and stayed.`
      : `Removed ${removed}.`,
  kept: "Kept.",
  removeFailed: "Could not remove them. Please try again.",
  examples: [
    "Plan three dinners for next week and put them on the shopping list",
    "A seasonal salad",
    "Something under 500 kcal per serving",
    "What can I cook with what's in my pantry?",
    "Quick vegetarian dinner, max 30 minutes",
  ],
};

const de: typeof en = {
  title: "Assistent",
  intro:
    "Frag nach Rezeptideen aus deiner Sammlung: per Beschreibung, nach dem, was du zu Hause hast, oder mit Fotos deiner Lebensmittel. Er kann auch Essen einplanen und Vorratskammer und Einkaufsliste füllen.",
  aiOff: "Der Assistent braucht KI, und die ist auf diesem Server ausgeschaltet.",
  placeholder: "Was möchtest du kochen?",
  send: "Senden",
  addPhotos: "Fotos hinzufügen",
  removePhoto: "Foto entfernen",
  thinking: "Ich schaue deine Rezepte durch…",
  failed: "Der Assistent konnte nicht antworten. Bitte versuch es noch einmal.",
  newChat: "Neuer Chat",
  memory: "Gedächtnis",
  memoryTitle: "Was der Assistent sich merkt",
  memoryIntro:
    "Dauerhafte Vorlieben eures Haushalts. Der Assistent merkt sie sich, wenn du es ihm sagst, z. B. „wir essen kein Schweinefleisch“. Alle im Haushalt sehen sie.",
  memoryEmpty: "Noch nichts.",
  forget: "Vergessen",
  close: "Schließen",
  photosOnly: "(Fotos)",
  tooManyPhotos: "Höchstens 4 Fotos pro Nachricht",
  invalidPhoto: "Dieses Foto kann nicht verwendet werden",
  minutes: "Min.",
  kcal: "kcal",
  areas: { plan: "Essensplan", pantry: "Vorratskammer", shopping: "Einkaufsliste" },
  actions: {
    planned: "Eingeplant",
    moved: "Verschoben",
    added: "Hinzugefügt",
    edited: "Geändert",
    checked: "Abgehakt",
    unchecked: "Wieder auf der Liste",
  },
  removeTitle: "Das entfernen?",
  removeConfirm: "Entfernen",
  removeKeep: "Behalten",
  removing: "Wird entfernt…",
  removed: (removed: number, skipped: number) =>
    skipped
      ? `${removed} entfernt; ${skipped} hatten sich inzwischen geändert und sind geblieben.`
      : `${removed} entfernt.`,
  kept: "Behalten.",
  removeFailed: "Konnte nicht entfernt werden. Bitte versuch es noch einmal.",
  examples: [
    "Plane drei Abendessen für nächste Woche und setz sie auf die Einkaufsliste",
    "Ein saisonaler Salat",
    "Etwas unter 500 kcal pro Portion",
    "Was kann ich mit meinem Vorrat kochen?",
    "Schnelles vegetarisches Abendessen, max. 30 Minuten",
  ],
};

export type AssistantStrings = typeof en;

export function useAssistantStrings(): AssistantStrings {
  return useLocale().startsWith("de") ? de : en;
}
