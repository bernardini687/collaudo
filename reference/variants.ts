/** Deliberately broken builds of the reference app, each with the stories it breaks. */
export const VARIANTS: { name: string; breaks: number[] }[] = [
  { name: "no-persistence", breaks: [13, 19, 28, 40] },
  { name: "blank-titles", breaks: [8, 23, 33] },
  { name: "escape-saves", breaks: [16, 24, 34] },
  { name: "cards-on-top", breaks: [32] },
  { name: "delete-no-cascade", breaks: [18, 25] },
  { name: "deep-link-fails", breaks: [13, 14, 18, 28, 40] },
];
