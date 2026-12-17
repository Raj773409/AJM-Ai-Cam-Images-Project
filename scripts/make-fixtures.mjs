// Builds the synthetic face test set from the two Phase 2 design mockups in design/.
// Every person in them is AI-generated (not a real person), which is why they are used for automated tests.
// Identity "A" appears in phase2-mockup-flow.png, identity "B" in phase2-mockup-steps.png.
// Usage: node scripts/make-fixtures.mjs
import sharp from "sharp";
import { mkdir, writeFile } from "node:fs/promises";

const FLOW = "design/phase2-mockup-flow.png";
const STEPS = "design/phase2-mockup-steps.png";
const OUT = "tests/fixtures";

/** [file, source, left, top, width, height, people present] */
const crops = [
  ["selfie-a.jpg", FLOW, 1108, 118, 265, 213, ["A"]],
  ["selfie-b.jpg", STEPS, 36, 625, 435, 375, ["B"]],
  ["events/a-lightbox.jpg", FLOW, 1075, 507, 505, 410, ["A"]],
  ["events/a-santa.jpg", FLOW, 482, 142, 176, 192, ["A"]],
  ["events/a-01.jpg", FLOW, 264, 628, 165, 120, ["A"]],
  ["events/a-02.jpg", FLOW, 439, 628, 165, 120, ["A"]],
  ["events/a-03.jpg", FLOW, 614, 628, 165, 120, ["A"]],
  ["events/a-04.jpg", FLOW, 789, 628, 165, 120, ["A"]],
  ["events/a-05.jpg", FLOW, 264, 761, 165, 121, ["A"]],
  ["events/a-06.jpg", FLOW, 439, 761, 165, 121, ["A"]],
  ["events/a-07.jpg", FLOW, 614, 761, 165, 121, ["A"]],
  ["events/a-08.jpg", FLOW, 789, 761, 165, 121, ["A"]],
  ["events/b-01.jpg", STEPS, 813, 688, 248, 153, ["B"]],
  ["events/b-02.jpg", STEPS, 1068, 690, 220, 151, ["B", "B", "B"]],
  ["events/b-03.jpg", STEPS, 1295, 690, 212, 151, ["B", "B", "B"]],
  ["events/b-04.jpg", STEPS, 813, 848, 159, 152, ["B"]],
  ["events/b-05.jpg", STEPS, 1173, 848, 195, 152, ["B"]],
  ["events/n-cross.jpg", STEPS, 979, 848, 187, 152, []]
];

await mkdir(`${OUT}/events`, { recursive: true });
const labels = {};
for (const [file, src, left, top, width, height, people] of crops) {
  await sharp(src).extract({ left, top, width, height }).jpeg({ quality: 92 }).toFile(`${OUT}/${file}`);
  labels[file] = people;
}
// Two site photos with no people in them (CC0, from public/scenes).
for (const name of ["m-tree", "m-lights"]) {
  await sharp(`public/scenes/${name}-900.webp`).jpeg({ quality: 90 }).toFile(`${OUT}/events/n-${name}.jpg`);
  labels[`events/n-${name}.jpg`] = [];
}
await writeFile(`${OUT}/labels.json`, JSON.stringify(labels, null, 2) + "\n");
console.log(`wrote ${Object.keys(labels).length} fixtures`);
